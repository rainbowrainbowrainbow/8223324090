'use strict';

// Route contract for reliable chat receive: the catch-up endpoint checks its params
// and membership, and a delete is broadcast with what lists and badges need.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');

const TEST_JWT_SECRET = 'chat-reliable-receive-route-secret';
const USERNAMES = { 1: 'user-1', 2: 'user-2', 3: 'user-3' };
const MEMBERS = new Set(['10:1', '10:2']);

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

async function call(method, pathname, userId) {
    const res = await fetch(baseUrl + pathname, {
        method,
        headers: { Authorization: 'Bearer ' + tokenFor(userId) }
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
}

function resetState() {
    state = { changesCalls: [], broadcasts: [], previewFails: false };
}

function fakeChatService() {
    return {
        isMember: async (channelId, userId) => MEMBERS.has(channelId + ':' + userId),
        ensureDefaultMemberships: async () => {},
        getChannelById: async (id) => ({ id, type: 'group', is_dm: false, created_by: 1 }),
        getMessageById: async (id) => ({ id, channel_id: 10, user_id: 1, seq: 7, is_scheduled: false, deleted_at: null }),
        deleteMessage: async (id) => ({ id, channel_id: 10, user_id: 1, seq: 7, ...state.deletedReply }),
        getChannelPreview: async () => {
            if (state.previewFails) throw new Error('preview down');
            return { lastMessageContent: 'earlier', lastMessageAt: '2026-12-17T10:00:00.000Z', lastMessageUser: 'User 2' };
        },
        getChannelChanges: async (channelId, options) => {
            state.changesCalls.push({ channelId, options });
            return { messages: [], changed: [], cursor: '2026-12-17 10:00:00', hasMore: false };
        }
    };
}

describe('chat reliable receive routes', () => {
    before(async () => {
        process.env.JWT_SECRET = TEST_JWT_SECRET;
        resetState();
        clearModules();
        const pool = {
            query: async (sql, params = []) => {
                const text = String(sql).replace(/\s+/g, ' ').trim();
                const access = parkChatFixtureQuery(text, params, {
                    isMember: (channelId, userId) => MEMBERS.has(channelId + ':' + userId)
                });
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
        installMock('../services/guardian', new Proxy({}, { get() { return async () => null; } }));
        installMock('../services/linkPreview', { fetchPreview: async () => null, processMessageLinks: async () => null });
        installMock('../services/gamification', { spendCoins: async () => true });

        const app = express();
        app.use(express.json());
        app.use('/api/chat', require('../routes/chat'));
        ({ server, baseUrl } = await new Promise((resolve) => {
            const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: 'http://127.0.0.1:' + s.address().port }));
        }));
    });

    after(async () => {
        if (server) await new Promise((resolve) => server.close(resolve));
        clearModules();
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
    });

    beforeEach(() => resetState());

    it('rejects a catch-up without a valid afterSeq', async () => {
        assert.equal((await call('GET', '/api/chat/channels/10/changes', 1)).status, 400);
        assert.equal((await call('GET', '/api/chat/channels/10/changes?afterSeq=-1', 1)).status, 400);
        assert.equal(state.changesCalls.length, 0);
    });

    it('refuses a catch-up for a conversation the user is not in', async () => {
        const res = await call('GET', '/api/chat/channels/10/changes?afterSeq=0', 3);
        assert.equal(res.status, 403);
        assert.equal(state.changesCalls.length, 0);
    });

    it('passes afterSeq and the cursor through to the service', async () => {
        const res = await call('GET', '/api/chat/channels/10/changes?afterSeq=5&since=' + encodeURIComponent('2026-12-17 09:00:00'), 2);
        assert.equal(res.status, 200);
        assert.equal(res.data.cursor, '2026-12-17 10:00:00');
        assert.deepEqual(state.changesCalls, [{ channelId: 10, options: { afterSeq: 5, since: '2026-12-17 09:00:00', userId: 2 } }]);
    });

    it('broadcasts a delete with seq, author and the new list preview', async () => {
        const res = await call('DELETE', '/api/chat/messages/55', 1);
        assert.equal(res.status, 200);
        assert.equal(state.broadcasts.length, 1);
        const [channelId, event, payload] = state.broadcasts[0];
        assert.equal(channelId, 10);
        assert.equal(event, 'chat:delete');
        assert.deepEqual(payload, {
            channelId: 10, messageId: 55, seq: 7, userId: 1, threadRootId: null, threadReplyCount: null,
            preview: { lastMessageContent: 'earlier', lastMessageAt: '2026-12-17T10:00:00.000Z', lastMessageUser: 'User 2' }
        });
    });

    it('tells the open chats how many replies are left after a thread reply is deleted', async () => {
        state.deletedReply = { thread_root_id: 40, thread_root_reply_count: 0 };
        const res = await call('DELETE', '/api/chat/messages/55', 1);
        assert.equal(res.status, 200);
        const payload = state.broadcasts[0][2];
        assert.deepEqual([payload.threadRootId, payload.threadReplyCount], [40, 0]);
    });

    it('still deletes and broadcasts when the preview lookup fails', async () => {
        state.previewFails = true;
        const res = await call('DELETE', '/api/chat/messages/55', 1);
        assert.equal(res.status, 200);
        assert.equal(state.broadcasts.length, 1);
        assert.equal(state.broadcasts[0][2].preview, null);
    });
});
