'use strict';

// Route contract for built-in sticker/GIF messages: the client names a catalog ID, the
// server validates it and stores a placeholder plus metadata.catalogMedia.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');

const TEST_JWT_SECRET = 'chat-media-route-secret';
const USERNAMES = { 1: 'user-1', 2: 'user-2', 3: 'user-3', 4: 'user-4', 5: 'user-5', 6: 'test.manager', 7: 'user-7', 8: 'user-8', 9: 'user-9' };

let server;
let baseUrl;
let state;
let channelSeq = 100;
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

describe('chat media catalog messages', () => {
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

    // The route throttles one user to a message per 500 ms, so each call waits that out.
    async function post(userId, body) {
        await new Promise((resolve) => setTimeout(resolve, 520));
        channelSeq += 1;
        return call('POST', '/api/chat/channels/' + channelSeq + '/messages', userId, body);
    }

    it('stores a catalog sticker as a placeholder with its id in metadata', async () => {
        const res = await post(6, { content: 'ignored', contentType: 'sticker', catalogMediaId: 'eg-s-cake', clientMessageId: 'media-a-0001' });

        assert.equal(res.status, 201);
        assert.equal(state.sent.length, 1);
        const opts = state.sent[0].options;
        assert.equal(opts.contentType, 'sticker');
        assert.match(opts.content, /^Стікер «/);
        assert.deepEqual(opts.metadata.catalogMedia, { id: 'eg-s-cake', kind: 'sticker' });
    });

    it('stores a catalog GIF, and ignores any client-supplied content', async () => {
        const res = await post(6, { content: 'https://evil.example/x.gif', contentType: 'gif', catalogMediaId: 'eg-g-cake', clientMessageId: 'media-b-0001' });

        assert.equal(res.status, 201);
        const opts = state.sent[0].options;
        assert.equal(opts.contentType, 'gif');
        assert.match(opts.content, /^GIF «/);
        assert.doesNotMatch(opts.content, /evil/);
        assert.deepEqual(opts.metadata.catalogMedia, { id: 'eg-g-cake', kind: 'gif' });
    });

    it('accepts a catalog id from any user', async () => {
        const res = await post(9, { contentType: 'sticker', catalogMediaId: 'eg-s-thanks', clientMessageId: 'media-c-0001' });

        assert.equal(res.status, 201);
        assert.equal(state.sent[0].options.metadata.catalogMedia.id, 'eg-s-thanks');
    });

    it('rejects an unknown id, a URL used as an id and a kind mismatch', async () => {
        const unknown = await post(6, { contentType: 'sticker', catalogMediaId: 'eg-s-nope' });
        const url = await post(6, { contentType: 'gif', catalogMediaId: 'https://evil.example/x.gif' });
        const mismatch = await post(6, { contentType: 'gif', catalogMediaId: 'eg-s-cake' });

        assert.equal(unknown.status, 400);
        assert.equal(url.status, 400);
        assert.equal(mismatch.status, 400);
        assert.equal(state.sent.length, 0);
    });

    it('does not let a client write catalogMedia metadata by hand', async () => {
        const res = await post(6, { content: 'hi', metadata: { catalogMedia: { id: 'eg-s-cake', kind: 'sticker' } } });

        assert.equal(res.status, 400);
        assert.equal(state.sent.length, 0);
    });

    it('rejects a new outside sticker link for every user', async () => {
        const pilot = await post(6, { content: 'https://cdn.example/s/1.png', contentType: 'sticker' });
        const regular = await post(9, { content: 'https://cdn.example/s/1.png', contentType: 'sticker' });

        assert.equal(pilot.status, 400);
        assert.equal(regular.status, 400);
        assert.equal(state.sent.length, 0);
    });

    it('still sends emoji stickers and GIPHY GIFs, and rejects other GIF hosts', async () => {
        const emoji = await post(6, { content: '👍', contentType: 'sticker' });
        const giphy = await post(6, { content: 'https://media.giphy.com/media/abc/giphy.gif', contentType: 'gif' });
        const other = await post(6, { content: 'https://evil.example/x.gif', contentType: 'gif' });

        assert.equal(emoji.status, 201);
        assert.equal(giphy.status, 201);
        assert.equal(other.status, 400);
    });

    it('serves the mediaCatalog flag to pilot users', async () => {
        const pilot = await call('GET', '/api/chat/features', 6);

        assert.equal(pilot.data.features.mediaCatalog, true);
    });
});
