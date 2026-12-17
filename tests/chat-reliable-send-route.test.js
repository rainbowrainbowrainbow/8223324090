'use strict';

// Route contract for reliable chat sends: resends answer with the stored message and
// no side effects, automatic moderation is off, manual blocks still apply, and the
// pilot flag is served from GET /api/chat/features.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');

const TEST_JWT_SECRET = 'chat-reliable-send-route-secret';
const USERNAMES = { 1: 'user-1', 2: 'user-2', 3: 'user-3', 4: 'user-4', 5: 'user-5', 6: 'test.manager', 7: 'user-7', 8: 'user-8', 9: 'user-9' };

let server;
let baseUrl;
let state;
const originalJwtSecret = process.env.JWT_SECRET;

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    ['../db', '../middleware/auth', '../routes/chat', '../services/chatService', '../services/websocket',
        '../services/chat-bot', '../services/guardian', '../services/linkPreview', '../services/gamification']
        .forEach((modulePath) => {
            try { delete require.cache[require.resolve(modulePath)]; } catch {}
        });
}

function tokenFor(userId) {
    return jwt.sign(
        { id: userId, userId, username: USERNAMES[userId], name: 'User ' + userId, role: 'creator' },
        TEST_JWT_SECRET,
        { expiresIn: '1h' }
    );
}

async function call(method, pathname, userId, body) {
    const res = await fetch(baseUrl + pathname, {
        method,
        headers: { Authorization: 'Bearer ' + tokenFor(userId), 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
}

function resetState() {
    state = {
        sent: [],
        stored: new Map(),
        broadcasts: [],
        guardianCalls: 0,
        blocks: new Map(),
        addedMembers: []
    };
}

function fakeChatService() {
    return {
        isMember: async () => true,
        ensureDefaultMemberships: async () => {},
        updateActivityStats: async () => {},
        getChannelById: async (id) => ({ id, type: 'group', is_dm: false, created_by: 1 }),
        addMember: async (channelId, userId) => { state.addedMembers.push([channelId, userId]); },
        normalizeClientMessageId: require('../services/chatService').normalizeClientMessageId,
        findExistingClientMessage: async (channelId, userId, key) => state.stored.get(channelId + ':' + userId + ':' + key) || null,
        getActiveChatBlock: async (channelId, userId) => state.blocks.get(channelId + ':' + userId) || null,
        sendMessage: async (channelId, userId, options) => {
            state.sent.push({ channelId, userId, options });
            if (options.clientMessageId === 'raced-key-0001') {
                return { message: { id: 900, channelId, userId, content: options.content }, mentionedUserIds: [], duplicate: true };
            }
            const message = { id: 100 + state.sent.length, channelId, userId, content: options.content, username: USERNAMES[userId] };
            if (options.clientMessageId) state.stored.set(channelId + ':' + userId + ':' + options.clientMessageId, message);
            return { message, mentionedUserIds: [] };
        }
    };
}

describe('chat reliable send routes', () => {
    before(async () => {
        process.env.JWT_SECRET = TEST_JWT_SECRET;
        resetState();
        clearModules();
        const pool = {
            query: async (sql, params = []) => {
                const text = String(sql).replace(/\s+/g, ' ').trim();
                const access = parkChatFixtureQuery(text, params, { isMember: () => true });
                if (access) return access;
                if (/SELECT\s+is_active,\s*session_revoked_at,/i.test(text)) {
                    return { rows: [{ is_active: true, session_revoked_at: null }], rowCount: 1 };
                }
                if (/SELECT\s+id,\s*username,\s*role,\s*extra_roles/i.test(text)) {
                    const id = Number(params[0]);
                    if (!USERNAMES[id]) return { rows: [], rowCount: 0 };
                    return {
                        rows: [{
                            id, username: USERNAMES[id], name: 'User ' + id, role: 'creator',
                            extra_roles: [], page_allowlist: [], page_denylist: [],
                            action_allowlist: [], action_denylist: [],
                            business_contexts: ['event_genix'], default_business_context: 'event_genix',
                            is_active: true
                        }],
                        rowCount: 1
                    };
                }
                return { rows: [], rowCount: 0 };
            }
        };
        installMock('../db', { pool, query: pool.query.bind(pool) });
        installMock('../services/chatService', fakeChatService());
        installMock('../services/websocket', {
            broadcastToChannel: (...args) => state.broadcasts.push(args),
            sendToUser: () => {},
            getOnlineUserIds: () => [],
            getLastSeen: () => null
        });
        installMock('../services/chat-bot', { processMessage: async () => null });
        installMock('../services/guardian', new Proxy({}, {
            get() { return async () => { state.guardianCalls += 1; return { blocked: true, message: 'blocked by guardian' }; }; }
        }));
        installMock('../services/linkPreview', { fetchPreview: async () => null, processMessageLinks: async () => null });
        installMock('../services/gamification', { spendCoins: async () => true });

        const app = express();
        app.use(express.json());
        app.use('/api/chat', require('../routes/chat'));
        ({ server, baseUrl } = await new Promise((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: 'http://127.0.0.1:' + s.address().port }));
        }));
    });

    beforeEach(() => resetState());

    after(async () => {
        if (server) await new Promise((resolve) => server.close(resolve));
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
        clearModules();
    });

    it('sends without automatic moderation', async () => {
        const res = await call('POST', '/api/chat/channels/5/messages', 1, { content: 'дурень', clientMessageId: 'msg-a-0001' });

        assert.equal(res.status, 201);
        assert.equal(state.guardianCalls, 0);
        assert.equal(state.sent.length, 1);
        assert.equal(state.sent[0].options.clientMessageId, 'msg-a-0001');
    });

    it('answers a resend with the stored message, before rate limits and side effects', async () => {
        const first = await call('POST', '/api/chat/channels/5/messages', 2, { content: 'one', clientMessageId: 'msg-b-0001' });
        const again = await call('POST', '/api/chat/channels/5/messages', 2, { content: 'one', clientMessageId: 'msg-b-0001' });

        assert.equal(first.status, 201);
        assert.equal(again.status, 200);
        assert.equal(again.data.id, first.data.id);
        assert.equal(state.sent.length, 1);
        assert.equal(state.broadcasts.filter((b) => b[1] === 'chat:message').length, 1);
    });

    it('does not broadcast a message a concurrent request already stored', async () => {
        const res = await call('POST', '/api/chat/channels/5/messages', 3, { content: 'x', clientMessageId: 'raced-key-0001' });

        assert.equal(res.status, 200);
        assert.equal(res.data.id, 900);
        assert.equal(state.broadcasts.length, 0);
    });

    it('rejects a client id that cannot be stored', async () => {
        const res = await call('POST', '/api/chat/channels/5/messages', 4, { content: 'x', clientMessageId: 'k'.repeat(65) });

        assert.equal(res.status, 400);
        assert.equal(res.data.code, 'invalid_client_message_id');
        assert.equal(state.sent.length, 0);
    });

    it('applies an active manual chat block', async () => {
        state.blocks.set('5:5', { mutedUntil: new Date(Date.now() + 3600000).toISOString(), reason: 'manual' });
        const res = await call('POST', '/api/chat/channels/5/messages', 5, { content: 'x', clientMessageId: 'msg-c-0001' });

        assert.equal(res.status, 403);
        assert.equal(res.data.code, 'chat_muted');
        assert.ok(res.data.mutedUntil);
        assert.equal(state.sent.length, 0);
    });

    it('marks rate limit refusals with a code the client can retry on', async () => {
        await call('POST', '/api/chat/channels/5/messages', 7, { content: 'a', clientMessageId: 'msg-d-0001' });
        const res = await call('POST', '/api/chat/channels/5/messages', 7, { content: 'b', clientMessageId: 'msg-d-0002' });

        assert.equal(res.status, 429);
        assert.equal(res.data.code, 'rate_limited');
    });

    it('no longer invites the guardian bot into channels', async () => {
        const res = await call('POST', '/api/chat/channels/5/members', 8, { username: 'guardian' });

        assert.equal(res.status, 409);
        assert.equal(res.data.code, 'guardian_disabled');
        assert.deepEqual(state.addedMembers, []);
    });

    it('serves the chat features on for everyone, listed or not', async () => {
        const pilot = await call('GET', '/api/chat/features', 6);
        const regular = await call('GET', '/api/chat/features', 9);

        assert.equal(pilot.status, 200);
        assert.equal(pilot.data.pilot, true);
        assert.equal(pilot.data.features.reliableSendUi, true);
        assert.equal(regular.status, 200);
        assert.equal(regular.data.pilot, true);
        assert.equal(regular.data.features.reliableSendUi, true);
    });

    it('keeps guardian out of the chat route module', () => {
        const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'chat.js'), 'utf8');
        assert.doesNotMatch(source, /require\('\.\.\/services\/guardian'\)/);
        assert.doesNotMatch(source, /guardian\.(preCheckMessage|processMessage)/);
    });
});

describe('chat pilot list', () => {
    const {
        isChatPilotUser, isListedPilotLogin, getChatFeatures, PILOT_LOGINS, PILOT_FOR_EVERYONE, CHAT_PILOT_FEATURES
    } = require('../config/chatPilot');

    it('is on for everyone: any login gets pilot true and every feature on', () => {
        assert.equal(PILOT_FOR_EVERYONE, true);
        for (const user of [{ username: 'regular.staff' }, { username: 'sergey2' }, {}, null]) {
            assert.equal(isChatPilotUser(user), true, JSON.stringify(user));
            const result = getChatFeatures(user);
            assert.equal(result.pilot, true);
            assert.ok(CHAT_PILOT_FEATURES.length > 0);
            for (const name of CHAT_PILOT_FEATURES) assert.equal(result.features[name], true, name);
        }
    });

    it('keeps the list for a rollback: QA accounts matched trimmed and case-insensitively', () => {
        for (const login of ['codex_verifier', 'codex.qa', 'test.manager', 'test.animator', 'test.accountant', 'test.admin']) {
            assert.ok(PILOT_LOGINS.includes(login), login);
        }
        assert.equal(isListedPilotLogin({ username: '  Codex.QA ' }), true);
        assert.equal(isListedPilotLogin({ username: 'regular.staff' }), false);
        assert.equal(isListedPilotLogin({}), false);
    });

    it('keeps the owner pilot staff in the list whatever case the login is stored in', () => {
        for (const login of ['Sergey', 'sergey', ' SERGEY ', 'Anna', 'anna', 'ANNA ']) {
            assert.equal(isListedPilotLogin({ username: login }), true, login);
        }
        assert.equal(isListedPilotLogin({ username: 'sergey2' }), false);
    });
});
