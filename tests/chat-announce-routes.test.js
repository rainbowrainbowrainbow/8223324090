const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');

const TEST_JWT_SECRET = 'chat-announce-routes-secret';
const REFUSAL = '📢 Цей канал тільки для оголошень. Тільки адміністратори можуть писати.';
const originalJwtSecret = process.env.JWT_SECRET;
const MOCKED = ['../db', '../middleware/auth', '../routes/chat', '../services/chatService', '../services/websocket',
    '../services/chat-bot', '../services/guardian', '../services/linkPreview', '../services/gamification'];

let server;
let baseUrl;
let state;

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    for (const modulePath of MOCKED) {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    }
}

function resetState() {
    // `stored` is the message already saved for a clientMessageId, as a database row.
    state = { role: 'animator', announce: true, stored: new Map(), inserted: [], broadcasts: [] };
}

function rowsOf(rows) {
    return { rows, rowCount: rows.length };
}

async function query(sql, params = []) {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    if (text.startsWith('SELECT c.id FROM chat_channels c')) return rowsOf([{ id: 1 }]);
    const access = parkChatFixtureQuery(text, params, { isMember: (channelId, userId) => channelId === 1 && userId === 1 });
    if (access) {
        // The shared fixture grants a creator membership; the test user keeps its own role.
        if (text.includes('FROM organization_memberships om')) access.rows = access.rows.map(row => ({ ...row, role: state.role }));
        return access;
    }
    if (/SELECT is_active, session_revoked_at,/i.test(text)) return rowsOf([{ is_active: true, session_revoked_at: null }]);
    if (/SELECT id, username, role, extra_roles/i.test(text)) {
        return rowsOf([{
            id: 1, username: 'user-1', name: 'User 1', role: state.role, extra_roles: [], page_allowlist: [], page_denylist: [],
            action_allowlist: [], action_denylist: [], business_contexts: ['event_genix'],
            default_business_context: 'event_genix', is_active: true
        }]);
    }
    if (/SELECT is_announce FROM chat_channels/i.test(text)) return rowsOf([{ is_announce: state.announce }]);
    if (/next_chat_seq/i.test(text)) return rowsOf([{ seq: 7 }]);
    if (/cm\.client_message_id = \$3/i.test(text)) return rowsOf([state.stored.get(params[2])].filter(Boolean));
    if (/^INSERT INTO chat_messages/i.test(text)) {
        const row = { id: 500 + state.inserted.length, channel_id: 1, user_id: 1, seq: 7, content: 'stored' };
        state.inserted.push(row);
        return rowsOf([row]);
    }
    if (/^INSERT INTO chat_polls/i.test(text)) return rowsOf([{ id: 900, channel_id: 1, question: params[2] }]);
    if (/FROM chat_messages cm JOIN users u ON u\.id = cm\.user_id WHERE cm\.id = \$1/i.test(text)) {
        return rowsOf(state.inserted.filter(row => row.id === params[0]));
    }
    return rowsOf([]);
}

const ROUTES = [
    { name: 'a thread reply', path: '/api/chat/messages/41/thread', body: { content: 'Привіт' }, ok: 201, resend: true },
    { name: 'a self-destruct message', path: '/api/chat/channels/1/ephemeral', body: { content: 'Привіт', expiresInMinutes: 5 }, ok: 201, resend: true },
    { name: 'a poll', path: '/api/chat/channels/1/poll', body: { question: 'Коли?', options: ['Так', 'Ні'] }, ok: 200 }
];

async function post(path, body) {
    const token = jwt.sign({ id: 1, userId: 1, username: 'user-1', name: 'User 1', role: state.role }, TEST_JWT_SECRET, { expiresIn: '1h' });
    const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    return { status: res.status, data: await res.json() };
}

describe('announce channels on the other message routes', () => {
    before(async () => {
        process.env.JWT_SECRET = TEST_JWT_SECRET;
        resetState();
        clearModules();
        installMock('../db', { pool: { query, connect: async () => ({ query, release: () => {} }) }, query });
        installMock('../services/chatService', {
            isMember: async (channelId, userId) => Number(channelId) === 1 && Number(userId) === 1,
            getMessageById: async id => (Number(id) === 41 ? { id: 41, channel_id: 1, deleted_at: null } : null),
            findExistingClientMessage: async (channelId, userId, key) => {
                const row = state.stored.get(key);
                return row ? { id: row.id, channelId: row.channel_id, content: row.content } : null;
            },
            lockClientMessageKey: async () => {},
            ensureDefaultMemberships: async () => {},
            getChannels: async () => [{ id: 1, name: 'Synthetic', isAnnounce: state.announce }],
            updateActivityStats: async () => {},
            loadFullMessage: async (_db, id) => ({ id, channelId: 1, content: 'stored' }),
            mapMessageRow: row => ({ id: row.id, channelId: row.channel_id, content: row.content })
        });
        installMock('../services/websocket', {
            broadcastToChannel: (...args) => state.broadcasts.push(args),
            sendToUser: () => {}, getOnlineUserIds: () => [], getLastSeen: () => null
        });
        installMock('../services/chat-bot', { processMessage: async () => null });
        installMock('../services/guardian', { preCheckMessage: async () => ({ blocked: false }) });
        installMock('../services/linkPreview', { fetchPreview: async () => null });
        installMock('../services/gamification', { spendCoins: async () => true });

        const app = express();
        app.use(express.json());
        app.use('/api/chat', require('../routes/chat'));
        server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    beforeEach(resetState);

    after(async () => {
        if (server) await new Promise(resolve => server.close(resolve));
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
        clearModules();
    });

    it('tells in the list where the person may write, by the same rule', async () => {
        const canPost = async () => {
            const token = jwt.sign({ id: 1, userId: 1, username: 'user-1', name: 'User 1', role: state.role }, TEST_JWT_SECRET, { expiresIn: '1h' });
            const res = await fetch(`${baseUrl}/api/chat/channels`, { headers: { Authorization: `Bearer ${token}` } });
            return (await res.json()).map((channel) => channel.canPost);
        };
        assert.deepEqual(await canPost(), [false]);
        state.announce = false;
        assert.deepEqual(await canPost(), [true]);
        Object.assign(state, { announce: true, role: 'admin' });
        assert.deepEqual(await canPost(), [true]);
    });

    for (const route of ROUTES) {
        it(`refuses ${route.name} without the posting right`, async () => {
            const res = await post(route.path, route.body);
            assert.equal(res.status, 403);
            assert.equal(res.data.error, REFUSAL);
            assert.equal(state.inserted.length, 0);
            assert.equal(state.broadcasts.length, 0);
        });

        it(`accepts ${route.name} with the posting right`, async () => {
            state.role = 'admin';
            assert.equal((await post(route.path, route.body)).status, route.ok);
            assert.equal(state.inserted.length, 1);
        });

        it(`accepts ${route.name} in a normal channel`, async () => {
            state.announce = false;
            assert.equal((await post(route.path, route.body)).status, route.ok);
            assert.equal(state.inserted.length, 1);
        });

        if (route.resend) {
            it(`answers a resend of ${route.name} that is already stored`, async () => {
                state.stored.set('key-12345678', { id: 77, channel_id: 1, user_id: 1, content: 'Привіт' });
                const res = await post(route.path, { ...route.body, clientMessageId: 'key-12345678' });
                assert.equal(res.status, 200);
                assert.equal(res.data.id, 77);
                assert.equal(state.inserted.length, 0);
            });
        }
    }
});
