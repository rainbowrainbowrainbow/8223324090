'use strict';

// Every way of sending applies the same rules, server-owned metadata cannot be forged,
// and a message the user may not read gives 403/404 without side effects.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');

const SECRET = 'chat-route-guards-secret';
const originalJwtSecret = process.env.JWT_SECRET;
const MOCKED = ['../db', '../middleware/auth', '../routes/chat', '../services/chatService', '../services/websocket',
    '../services/chat-bot', '../services/guardian', '../services/linkPreview', '../services/chatMessageEffects',
    '../services/chatPush', '../services/gamification'];

let server;
let baseUrl;
let state;

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    for (const modulePath of MOCKED) delete require.cache[require.resolve(modulePath)];
}

async function call(method, path, body, userId = 1) {
    const token = jwt.sign({ id: userId, userId, username: `user-${userId}`, role: 'creator' }, SECRET, { expiresIn: '1h' });
    const res = await fetch(`${baseUrl}/api/chat${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: res.status, data: await res.json().catch(() => null) };
}

const soon = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();
const ago = () => new Date(Date.now() - 1000).toISOString();

function resetState() {
    state = {
        blocked: false, role: 'creator', direct: false, pins: [], announce: false, edits: [], deletes: [],
        members: new Set(['10:1', '20:1']), // channel 30 is foreign
        messages: new Map([
            [100, { id: 100, channel_id: 20, user_id: 5, content: 'Оригінал', content_type: 'text', metadata: {} }],
            [101, { id: 101, channel_id: 30, user_id: 5, content: 'Чужа таємниця', content_type: 'text', metadata: {} }],
            [102, { id: 102, channel_id: 20, user_id: 5, content: 'Видалене', deleted_at: ago() }],
            [103, { id: 103, channel_id: 20, user_id: 5, content: 'Зникле', expires_at: ago() }],
            [104, { id: 104, channel_id: 20, user_id: 5, content: 'Майбутнє', is_scheduled: true }]
        ]),
        sent: [], writes: [], spent: 0, reactions: []
    };
}

function query(sql, params = []) {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    const access = parkChatFixtureQuery(text, params, { isMember: (c, u) => state.members.has(`${c}:${u}`) });
    if (access) {
        // The shared fixture grants a creator membership; the test user keeps its own role.
        if (text.includes('FROM organization_memberships om')) access.rows = access.rows.map(row => ({ ...row, role: state.role }));
        return access;
    }
    if (/SELECT\s+is_active,\s*session_revoked_at,/i.test(text)) return { rows: [{ is_active: true, session_revoked_at: null }], rowCount: 1 };
    if (/SELECT\s+id,\s*username,\s*role,\s*extra_roles/i.test(text)) {
        const id = Number(params[0]);
        return { rows: [{
            id, username: `user-${id}`, name: `User ${id}`, role: state.role, extra_roles: [], page_allowlist: [], page_denylist: [],
            action_allowlist: [], action_denylist: [], business_contexts: ['event_genix'], default_business_context: 'event_genix', is_active: true
        }], rowCount: 1 };
    }
    if (/AS is_private FROM chat_messages cm/.test(text)) {
        return { rows: [{ author_name: 'Автор з бази', author_username: 'author', channel_name: 'Канал з бази', is_private: false }], rowCount: 1 };
    }
    if (/is_announce/.test(text)) return { rows: [{ is_announce: false }], rowCount: 1 };
    if (/next_chat_seq/.test(text) && text.startsWith('SELECT')) return { rows: [{ seq: 7 }], rowCount: 1 };
    if (/^(INSERT|UPDATE) /.test(text) && !/last_activity_at|last_seen_at/.test(text)) {
        state.writes.push({ text, params });
        return { rows: [{ id: 900, created_at: new Date(), votes: [] }], rowCount: 1 };
    }
    if (/FROM chat_messages cm JOIN users u/.test(text)) return { rows: [{ id: 900, channel_id: 10, user_id: 1 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
}

before(async () => {
    process.env.JWT_SECRET = SECRET;
    resetState();
    clearModules();
    const pool = { query: async (...args) => query(...args), connect: async () => ({ query: async (...args) => query(...args), release() {} }) };
    installMock('../db', { pool, query: pool.query });
    installMock('../services/chatService', {
        isMember: async (c, u) => state.members.has(`${c}:${u}`),
        getChannelById: async id => ({ id, type: 'channel', is_dm: state.direct, is_announce: state.announce }),
        pinMessage: async (c, id) => { state.pins.push(['pin', Number(id)]); },
        unpinMessage: async (c, id) => { state.pins.push(['unpin', Number(id)]); },
        editMessage: async ({ id }, userId, content) => { state.edits.push(content); return { message: { id, channelId: 20, content }, unmentionedUserIds: [] }; },
        deleteMessage: async id => { state.deletes.push(id); return { id, channel_id: 20, user_id: 1 }; },
        getChannelPreview: async () => null,
        getMessageById: async id => state.messages.get(Number(id)) || null,
        findClientMessage: async () => null,
        lockClientMessageKey: async () => {},
        mapMessageRow: row => row,
        getActiveChatBlock: async () => (state.blocked ? { mutedUntil: soon() } : null),
        updateActivityStats: async () => {},
        addReaction: async (messageId, userId, emoji) => { state.reactions.push(emoji); return []; },
        sendMessage: async (channelId, userId, message) => {
            state.sent.push({ channelId, userId, ...message });
            return { message: { id: 900, channelId, userId, ...message }, mentionedUserIds: [] };
        }
    });
    installMock('../services/websocket', {
        broadcastToChannel() {}, broadcast() {}, sendToUser() {}, getOnlineUserIds: () => [], getLastSeen: () => null
    });
    installMock('../services/chat-bot', { processMessage: async () => null });
    installMock('../services/guardian', {
        preCheckMessage: async () => ({ blocked: false })
    });
    installMock('../services/chatMessageEffects', { runChatMessageEffects: async () => {} });
    installMock('../services/gamification', { spendCoins: async () => { state.spent += 1; } });
    const app = express();
    app.use(express.json());
    app.use('/api/chat', require('../routes/chat'));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

const realNow = Date.now;
let skew = 0;
// Each test starts a fresh rate-limit minute.
beforeEach(() => { resetState(); skew += 61000; Date.now = () => realNow() + skew; });

after(async () => {
    Date.now = realNow;
    await new Promise(resolve => server.close(resolve));
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    clearModules();
});

describe('client metadata', () => {
    it('drops the keys only the server may write and keeps the known labels', async () => {
        const res = await call('POST', '/channels/10/messages', {
            content: 'Привіт',
            metadata: {
                actions: [{ label: 'Видалити', action: 'ban' }], linkPreview: { title: 'Банк', url: 'https://example.com' },
                taskReminder: { taskId: 1 }, guardian: true, ephemeral: true,
                gifPreview: 'javascript:alert(1)', assistantSessionId: 'session-1', page: 'chat'
            }
        });
        assert.equal(res.status, 201, JSON.stringify(res.data));
        assert.deepEqual(state.sent[0].metadata, { assistantSessionId: 'session-1', page: 'chat' });
    });

    it('takes the forwarded text, author and channel from the database', async () => {
        const res = await call('POST', '/channels/10/messages', {
            content: 'Підроблена цитата',
            metadata: { forwarded: { fromMessageId: 100, fromChannelId: 1, fromChannelName: 'Каса', fromUsername: 'Директор' } }
        });
        assert.equal(res.status, 201, JSON.stringify(res.data));
        assert.equal(state.sent[0].content, 'Оригінал');
        assert.deepEqual(state.sent[0].metadata.forwarded, {
            fromChannelId: 20, fromMessageId: 100, fromChannelName: 'Канал з бази', fromUsername: 'Автор з бази'
        });
    });

    it('sends an ordinary message without the label when the source cannot be read', async () => {
        for (const fromMessageId of [101, 102, 103, 104, 999, 'x']) {
            skew += 1000;
            const res = await call('POST', '/channels/10/messages', {
                content: 'Мій текст', metadata: { forwarded: { fromMessageId, fromUsername: 'Директор' } }
            });
            assert.equal(res.status, 201, `${fromMessageId}: ${JSON.stringify(res.data)}`);
            assert.equal(state.sent.at(-1).content, 'Мій текст');
            assert.equal(state.sent.at(-1).metadata, null);
        }
    });
});

describe('messages the user may not read', () => {
    const routes = [
        ['POST', id => `/messages/${id}/remind`, () => ({ remindAt: soon() })],
        ['POST', id => `/messages/${id}/super-reaction`, () => ({ emoji: '🔥' })],
        ['POST', id => `/messages/${id}/reactions`, () => ({ emoji: '🔥' })],
        ['POST', id => `/messages/${id}/forward`, () => ({ channelId: 10 })],
        ['POST', id => `/messages/${id}/thread`, () => ({ content: 'x' })],
        ['GET', id => `/messages/${id}/thread`, () => undefined],
        ['GET', id => `/messages/${id}/readers`, () => undefined],
        ['PUT', id => `/messages/${id}`, () => ({ content: 'x' })],
        ['DELETE', id => `/messages/${id}`, () => undefined]
    ];
    for (const [method, path, body] of routes) {
        it(`${method} ${path(':id')} answers 403 for a foreign and 404 for a hidden message`, async () => {
            assert.equal((await call(method, path(101), body())).status, 403);
            for (const id of [102, 103, 104, 999]) assert.equal((await call(method, path(id), body())).status, 404, String(id));
            assert.deepEqual([state.writes, state.sent, state.reactions, state.spent], [[], [], [], 0]);
        });
    }

    it('answers 403 on every channel route of a foreign channel', async () => {
        for (const [method, path, body] of [
            ['GET', '/channels/30/messages'], ['POST', '/channels/30/messages', { content: 'x' }],
            ['POST', '/channels/30/upload', {}], ['PUT', '/channels/30/read', { seq: 1 }], ['GET', '/channels/30/read-receipts'],
            ['GET', '/channels/30/members'], ['GET', '/channels/30/pinned'], ['POST', '/channels/30/pinned', { messageId: 100 }],
            ['POST', '/channels/30/ephemeral', { content: 'x', expiresInMinutes: 5 }],
            ['POST', '/channels/30/schedule', { content: 'x', scheduledAt: soon() }],
            ['POST', '/channels/30/poll', { question: 'x', options: ['1', '2'] }],
            ['GET', '/channels/30/changes?afterSeq=0'], ['GET', '/channels/30/messages/after/1']
        ]) {
            const res = await call(method, path, body);
            assert.equal(res.status, 403, `${method} ${path}: ${res.status} ${JSON.stringify(res.data)}`);
        }
        assert.deepEqual([state.writes, state.sent], [[], []]);
    });
});

describe('pinning', () => {
    const pin = id => call('POST', '/channels/20/pinned', { messageId: id });
    const unpin = id => call('DELETE', `/channels/20/pinned/${id}`);

    beforeEach(() => {
        state.messages.set(110, { id: 110, channel_id: 20, user_id: 1, content: 'Моє', content_type: 'text', metadata: {} });
    });

    it('a member pins and unpins only their own message in a group', async () => {
        state.role = 'animator';
        for (const res of [await pin(100), await unpin(100)]) {
            assert.equal(res.status, 403);
            assert.equal(res.data.code, 'chat_pin_forbidden');
            assert.match(res.data.error, /автор або модератор/);
        }
        assert.deepEqual(state.pins, []);
        assert.equal((await pin(110)).status, 200);
        assert.equal((await unpin(110)).status, 200);
        assert.deepEqual(state.pins, [['pin', 110], ['unpin', 110]]);
    });

    it('a moderator pins any message', async () => {
        assert.equal((await pin(100)).status, 200);
        assert.equal((await unpin(100)).status, 200);
    });

    it('both people pin in a private dialog', async () => {
        state.role = 'animator';
        state.direct = true;
        assert.equal((await pin(100)).status, 200);
        assert.equal((await unpin(100)).status, 200);
    });
});

describe('editing', () => {
    const edit = id => call('PUT', `/messages/${id}`, { content: 'Новий текст' });

    beforeEach(() => {
        state.role = 'animator';
        state.messages.set(110, { id: 110, channel_id: 20, user_id: 1, content: 'Моє', content_type: 'text', metadata: {} });
    });

    it('changes only an own message', async () => {
        assert.equal((await edit(110)).status, 200);
        assert.equal((await edit(100)).status, 403);
        assert.deepEqual(state.edits, ['Новий текст']);
    });

    it('is closed while writing is blocked, deleting is not', async () => {
        state.blocked = true;
        const res = await edit(110);
        assert.equal(res.status, 403);
        assert.equal(res.data.code, 'chat_muted');
        assert.deepEqual(state.edits, []);
        assert.equal((await call('DELETE', '/messages/110')).status, 200);
        assert.deepEqual(state.deletes, [110]);
    });

    it('never changes a forwarded message, whatever the client sends, deleting works', async () => {
        state.role = 'creator';
        state.messages.get(110).metadata = { forwarded: { fromMessageId: 100, fromUsername: 'Автор' } };
        const res = await call('PUT', '/messages/110', { content: 'Підміна', metadata: {} });
        assert.equal(res.status, 403);
        assert.equal(res.data.code, 'chat_forwarded_readonly');
        assert.deepEqual(state.edits, []);
        assert.equal((await call('DELETE', '/messages/110')).status, 200);
        state.messages.get(110).metadata = {};
        const own = await call('PUT', '/messages/110', { content: 'Своє', metadata: { forwarded: { fromMessageId: 100 } } });
        assert.equal(own.status, 200);
    });

    it('needs the right to post in an announcement channel, deleting does not', async () => {
        state.announce = true;
        const res = await edit(110);
        assert.equal(res.status, 403);
        assert.match(res.data.error, /оголошень/);
        assert.deepEqual(state.edits, []);
        assert.equal((await call('DELETE', '/messages/110')).status, 200);
        state.role = 'senior_manager';
        assert.equal((await edit(110)).status, 200);
    });
});

describe('side ways of sending', () => {
    const tooLong = 'я'.repeat(4001);

    it('self-destruct messages check the text and the time', async () => {
        for (const body of [
            { content: tooLong, expiresInMinutes: 5 }, { content: '   ', expiresInMinutes: 5 }, { content: { a: 1 }, expiresInMinutes: 5 },
            { content: 'x', expiresInMinutes: 'soon' }, { content: 'x', expiresInMinutes: -5 }, { content: 'x', expiresInMinutes: 1e12 }
        ]) assert.equal((await call('POST', '/channels/10/ephemeral', body)).status, 400);
        assert.deepEqual(state.writes, []);
        assert.equal((await call('POST', '/channels/10/ephemeral', { content: 'x', expiresInMinutes: 5 })).status, 201);
    });

    it('thread replies check the text', async () => {
        for (const content of [tooLong, '  ', { a: 1 }, 5]) {
            assert.equal((await call('POST', '/messages/100/thread', { content })).status, 400);
        }
        assert.deepEqual(state.writes, []);
    });

    it('polls check the question, the options and the time', async () => {
        for (const body of [
            { question: tooLong, options: ['1', '2'] }, { question: { a: 1 }, options: ['1', '2'] },
            { question: 'x', options: ['1', null] }, { question: 'x', options: ['1', {}] }, { question: 'x', options: ['1', 'я'.repeat(501)] },
            { question: 'x', options: ['1', '2'], expiresInMinutes: 'soon' }
        ]) assert.equal((await call('POST', '/channels/10/poll', body)).status, 400);
        assert.deepEqual(state.writes, []);
    });

    it('a blocked user cannot send a poll', async () => {
        state.blocked = true;
        const res = await call('POST', '/channels/10/poll', { question: 'x', options: ['1', '2'] });
        assert.equal(res.status, 403);
        assert.equal(res.data.code, 'chat_muted');
        assert.deepEqual(state.writes, []);
    });

    it('limits every way of sending per minute and channel', async () => {
        let last;
        for (let i = 0; i < 61; i += 1) last = await call('POST', '/channels/10/ephemeral', { content: 'x', expiresInMinutes: 5 });
        assert.equal(last.status, 429);
        assert.equal(last.data.code, 'rate_limited');
        assert.equal((await call('POST', '/channels/10/poll', { question: 'x', options: ['1', '2'] })).status, 429);
    });
});

describe('push subscriptions', () => {
    const keys = { p256dh: 'BPq_-k', auth: 'a1B2==' };

    it('keeps the services browsers use and refuses any other address', async () => {
        for (const endpoint of [
            'http://fcm.googleapis.com/fcm/send/x', 'https://127.0.0.1/x', 'https://example.com/x', 'https://fcm.googleapis.com.example.com/x',
            'https://evilpush.apple.com/x', 'https://fcm.googleapis.com:8443/x', 'https://u:p@fcm.googleapis.com/x', { href: 'x' }, ''
        ]) assert.equal((await call('POST', '/push/subscribe', { endpoint, keys })).status, 400, JSON.stringify(endpoint));
        assert.equal((await call('POST', '/push/subscribe', { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: {}, auth: 'a' } })).status, 400);
        assert.deepEqual(state.writes, []);
        const real = ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x',
            'https://web.push.apple.com/x', 'https://wns2-par02p.notify.windows.com/w/?token=x'];
        for (const endpoint of real) assert.equal((await call('POST', '/push/subscribe', { endpoint, keys })).status, 200, endpoint);
        assert.deepEqual(state.writes.map(write => write.params[1]), real);
    });
});

describe('values shown to other people', () => {
    it('accepts only a short symbol as a reaction', async () => {
        for (const emoji of ['<img src=x>', '"onclick', 'a b', '🔥'.repeat(11), { a: 1 }, '']) {
            assert.equal((await call('POST', '/messages/100/reactions', { emoji })).status, 400);
            assert.equal((await call('POST', '/messages/100/super-reaction', { emoji })).status, 400);
        }
        assert.equal((await call('POST', '/messages/100/reactions', { emoji: '👨‍👩‍👧' })).status, 200);
        assert.deepEqual([state.reactions, state.spent], [['👨‍👩‍👧'], 0]);
    });

    it('saves an avatar color only as #rrggbb', async () => {
        assert.equal((await call('PATCH', '/users/me/avatar', { avatarColor: 'red;background:url(//x)' })).status, 400);
        assert.equal((await call('PATCH', '/users/me/avatar', { avatarEmoji: '<b>' })).status, 400);
        assert.deepEqual(state.writes, []);
        assert.equal((await call('PATCH', '/users/me/avatar', { avatarColor: '#10b981', avatarEmoji: '🦊' })).status, 200);
        assert.deepEqual(state.writes[0].params, ['🦊', '#10b981', 1]);
    });
});
