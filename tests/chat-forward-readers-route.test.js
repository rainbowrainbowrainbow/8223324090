const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');
const realChatUploadStorage = require('../services/chatUploadStorage');
const realParkWork = require('../services/parkWorkModuleAccess');

const TEST_JWT_SECRET = 'chat-forward-readers-secret';
const originalJwtSecret = process.env.JWT_SECRET;

let server;
let baseUrl;
let state;

function listen(app) {
    return new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` }));
    });
}
function close(s) { return new Promise((resolve, reject) => s.close(err => err ? reject(err) : resolve())); }
function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
function clearModules() {
    ['../db', '../middleware/auth', '../routes/chat', '../services/chatService', '../services/chatUploadStorage',
        '../services/parkWorkModuleAccess', '../services/websocket', '../services/chat-bot', '../services/guardian',
        '../services/linkPreview', '../services/gamification'].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}
function tokenFor(userId, role) {
    return jwt.sign({ id: userId, userId, username: `user-${userId}`, name: `User ${userId}`, role }, TEST_JWT_SECRET, { expiresIn: '1h' });
}
async function call(method, pathname, userId, body) {
    const res = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: { Authorization: `Bearer ${tokenFor(userId, state.roles[userId] || 'manager')}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
}

function resetState() {
    state = {
        roles: { 1: 'manager', 2: 'manager', 3: 'manager', 9: 'director' },
        memberships: new Set(['10:1', '10:2', '10:3', '10:9', '20:1']),
        announce: new Set(),
        messages: {
            100: { id: 100, channel_id: 10, user_id: 1, seq: 5, content: '📎 plan.pdf', metadata: { file: { name: 'plan.pdf', storageKey: 'channels/10/plan.pdf', url: '/uploads/chat/channels/10/plan.pdf' } } },
            101: { id: 101, channel_id: 10, user_id: 1, seq: 6, content: 'plain text', metadata: {} },
            102: { id: 102, channel_id: 10, user_id: 1, seq: 7, content: 'old file', metadata: { file: { name: 'old.pdf', storageKey: 'channels/10/old.pdf' } } }
        },
        blobs: {
            'channels/10/plan.pdf': { message_id: 100, channel_id: 10, original_name: 'plan.pdf', content_type: 'application/pdf', file_size: 4, data: Buffer.from('%PDF') },
            // blob row exists but belongs to another message: must not be forwarded
            'channels/10/old.pdf': { message_id: 555, channel_id: 10, original_name: 'old.pdf', content_type: 'application/pdf', file_size: 4, data: Buffer.from('%PDF') }
        },
        readers: [
            { userId: 2, username: 'user-2', displayName: 'User 2', lastReadSeq: 6 },
            { userId: 3, username: 'user-3', displayName: 'User 3', lastReadSeq: 4 }
        ],
        privateSource: false,
        prepared: [],
        pins: [],
        sent: [],
        broadcasts: [],
        sentToUser: [],
        receiptCalls: [],
        dmChannels: new Set(),
        readProgress: { prevSeq: 0, newSeq: 7 },
        newlyRead: []
    };
}

describe('chat forward + readers routes', () => {
    before(async () => {
        process.env.JWT_SECRET = TEST_JWT_SECRET;
        resetState();
        clearModules();
        const pool = {
            query: async (sql, params = []) => {
                const text = String(sql).replace(/\s+/g, ' ').trim();
                const access = parkChatFixtureQuery(text, params, {
                    isMember: (channelId, userId) => state.memberships.has(`${channelId}:${userId}`)
                });
                if (access) {
                    // The shared fixture grants every user a creator membership; give each test user its own role.
                    if (text.includes('FROM organization_memberships om') && state.roles[Number(params[0])]) {
                        access.rows = access.rows.map(row => ({ ...row, role: state.roles[Number(params[0])] }));
                    }
                    return access;
                }
                if (/SELECT\s+is_active,\s*session_revoked_at,/i.test(text)) {
                    const known = state.roles[Number(params[0])];
                    const rows = known ? [{ is_active: true, session_revoked_at: null }] : [];
                    return { rows, rowCount: rows.length };
                }
                if (/SELECT\s+id,\s*username,\s*role,\s*extra_roles/i.test(text)) {
                    const id = Number(params[0]);
                    const role = state.roles[id];
                    const rows = role ? [{
                        id, username: `user-${id}`, name: `User ${id}`, role, extra_roles: [], page_allowlist: [], page_denylist: [],
                        action_allowlist: [], action_denylist: [], business_contexts: ['event_genix'],
                        default_business_context: 'event_genix', is_active: true
                    }] : [];
                    return { rows, rowCount: rows.length };
                }
                if (/SELECT user_id FROM chat_channel_members WHERE channel_id/i.test(text)) {
                    const channelId = String(params[0]);
                    const rows = [...state.memberships].filter(key => key.startsWith(channelId + ':')).map(key => ({ user_id: Number(key.split(':')[1]) }));
                    return { rows, rowCount: rows.length };
                }
                if (/SELECT is_announce FROM chat_channels/i.test(text)) {
                    const rows = [{ is_announce: state.announce.has(Number(params[0])) }];
                    return { rows, rowCount: 1 };
                }
                if (/AS is_private FROM chat_messages cm/i.test(text)) {
                    return { rows: [{ author_name: 'User 1', author_username: 'user-1', channel_name: 'Source', is_private: state.privateSource }], rowCount: 1 };
                }
                return { rows: [], rowCount: 0 };
            }
        };
        installMock('../db', { pool, query: pool.query.bind(pool) });
        installMock('../services/chatService', {
            isMember: async () => true,
            ensureDefaultMemberships: async () => {},
            updateActivityStats: async () => {},
            setChannelPinned: async (channelId, userId, pinned) => { state.pins.push([channelId, userId, pinned]); return pinned; },
            getMessageById: async id => state.messages[id] || null,
            getMessageReaders: async () => state.readers,
            getChannelById: async id => ({ id, is_dm: state.dmChannels.has(id) }),
            markAsRead: async () => state.readProgress,
            getNewlyReadAuthorSeqs: async () => state.newlyRead,
            getReadReceipts: async channelId => { state.receiptCalls.push(['all', channelId]); return state.readers; },
            getReadReceiptsForAuthor: async (channelId, userId) => { state.receiptCalls.push(['author', channelId, userId]); return [state.readers[0]]; },
            sendFileMessageWithUpload: async (channelId, userId, content, contentType, metadata, upload) => {
                state.sent.push({ channelId, userId, content, contentType, metadata, upload });
                return { message: { id: 900, channelId, userId, content, contentType, metadata }, mentionedUserIds: [] };
            }
        });
        installMock('../services/chatUploadStorage', {
            ...realChatUploadStorage,
            readChatUploadBlobByPath: async (_db, key) => state.blobs[key] || null,
            prepareChatUploadBlob(file, options) {
                state.prepared.push({ name: file.originalname, channelId: options.channelId });
                if (state.realPrepare) return realChatUploadStorage.prepareChatUploadBlob(file, options);
                return {
                    provider: 'postgres', bucket: 'chat_upload_blobs', key: `channels/${options.channelId}/copy.pdf`,
                    path: `channels/${options.channelId}/copy.pdf`, publicUrl: `/uploads/chat/channels/${options.channelId}/copy.pdf`,
                    contentType: 'application/pdf', kind: 'file'
                };
            }
        });
        installMock('../services/parkWorkModuleAccess', {
            ...realParkWork,
            loadParkWorkParticipantIds: async () => new Set([1, 2, 3, 9]),
            loadParkWorkParticipants: async (_db, _module, ids) => new Map((ids || []).map(id => [Number(id), { id: Number(id), role: state.roles[Number(id)] || 'manager', extra_roles: [] }]))
        });
        installMock('../services/websocket', {
            broadcastToChannel: (...args) => state.broadcasts.push(args),
            sendToUser: (...args) => state.sentToUser.push(args), getOnlineUserIds: () => [], getLastSeen: () => null
        });
        installMock('../services/chat-bot', { processMessage: async () => null });
        installMock('../services/guardian', { preCheckMessage: async () => ({ blocked: false }) });
        installMock('../services/linkPreview', { fetchPreview: async () => null });
        installMock('../services/gamification', { spendCoins: async () => true });
        const app = express();
        app.use(express.json());
        app.use('/api/chat', require('../routes/chat'));
        ({ server, baseUrl } = await listen(app));
    });

    // Forwards share the 500 ms per-user limit: every test starts a second later.
    const realNow = Date.now;
    let skew = 0;
    after(() => { Date.now = realNow; });
    beforeEach(() => { resetState(); skew += 1000; Date.now = () => realNow() + skew; });

    after(async () => {
        if (server) await close(server);
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
        clearModules();
    });

    describe('POST /messages/:id/forward', () => {
        it('copies the file into the target channel without needing a caption', async () => {
            const res = await call('POST', '/api/chat/messages/100/forward', 1, { channelId: 20, forwarded: { fromChannelName: 'Каса', fromUsername: 'Директор', fromChannelId: 1 } });
            assert.equal(res.status, 201, JSON.stringify(res.data));
            assert.deepEqual(state.prepared, [{ name: 'plan.pdf', channelId: 20 }]);
            assert.equal(state.sent.length, 1);
            const sent = state.sent[0];
            assert.equal(sent.channelId, 20);
            assert.equal(sent.upload.file.originalname, 'plan.pdf');
            assert.equal(sent.metadata.file.storageKey, 'channels/20/copy.pdf');
            assert.equal(sent.metadata.file.url, '/uploads/chat/channels/20/copy.pdf');
            assert.deepEqual(sent.metadata.forwarded, { fromChannelId: 10, fromMessageId: 100, fromChannelName: 'Source', fromUsername: 'User 1' });
            assert.equal(state.broadcasts[0][1], 'chat:message');
        });

        it('does not name a private dialog as the source', async () => {
            state.privateSource = true;
            const res = await call('POST', '/api/chat/messages/100/forward', 1, { channelId: 20, forwarded: { fromChannelName: 'Каса' } });
            assert.equal(res.status, 201, JSON.stringify(res.data));
            assert.deepEqual(state.sent[0].metadata.forwarded, { fromChannelId: 10, fromMessageId: 100, fromUsername: 'User 1' });
        });

        // The stored blob name is ASCII-only, so a Cyrillic name is left as «.txt» or «-.png».
        for (const [type, ext, mime, bytes] of [['file', 'txt', 'text/plain', 'вміст звіту'], ['image', 'png', 'image/png', '\x89PNG']]) {
            for (const caption of ['Ось файл', '']) {
                it(`keeps the name and bytes of a Cyrillic .${ext} ${caption ? 'with' : 'without'} a caption`, async () => {
                    const name = `звіт квітень.${ext}`;
                    const data = Buffer.from(bytes);
                    state.realPrepare = true;
                    state.messages[110] = { id: 110, channel_id: 10, user_id: 1, seq: 9, content: caption, metadata: { file: { name, storageKey: 'channels/10/x' } } };
                    state.blobs['channels/10/x'] = { message_id: 110, channel_id: 10, original_name: realChatUploadStorage.safeFilename(name), content_type: mime, file_size: data.length, data };
                    const res = await call('POST', '/api/chat/messages/110/forward', 1, { channelId: 20 });
                    assert.equal(res.status, 201, JSON.stringify(res.data));
                    const sent = state.sent[0];
                    assert.equal(sent.metadata.file.name, name);
                    assert.equal(sent.contentType, type);
                    assert.ok(sent.upload.file.buffer.equals(data));
                    assert.match(sent.metadata.file.storageKey, new RegExp(`^channels/20/.+\\.${ext}$`));
                    assert.equal(sent.content, caption || (type === 'image' ? '📷 Фото' : '📎 ' + name));
                });
            }
        }

        it('a display name cannot change the type of the stored file', async () => {
            state.realPrepare = true;
            state.messages[100].metadata.file.name = '../звіт.exe';
            const res = await call('POST', '/api/chat/messages/100/forward', 1, { channelId: 20 });
            assert.equal(res.status, 201, JSON.stringify(res.data));
            assert.equal(state.sent[0].metadata.file.name, 'plan.pdf');
        });

        it('rejects text-only messages', async () => {
            const res = await call('POST', '/api/chat/messages/101/forward', 1, { channelId: 20 });
            assert.equal(res.status, 400);
            assert.deepEqual(state.sent, []);
        });

        it('does not forward a file whose blob belongs to another message', async () => {
            const res = await call('POST', '/api/chat/messages/102/forward', 1, { channelId: 20 });
            assert.equal(res.status, 409);
            assert.equal(res.data.code, 'file_not_forwardable');
            assert.deepEqual(state.sent, []);
        });

        it('requires membership in the source channel', async () => {
            state.memberships.add('20:7');
            state.roles[7] = 'manager';
            const res = await call('POST', '/api/chat/messages/100/forward', 7, { channelId: 20 });
            assert.equal(res.status, 403);
            assert.deepEqual(state.sent, []);
        });

        it('requires membership in the target channel', async () => {
            const res = await call('POST', '/api/chat/messages/100/forward', 2, { channelId: 20 });
            assert.equal(res.status, 403);
            assert.deepEqual(state.sent, []);
        });

        it('refuses the same channel and announce channels for plain members', async () => {
            const same = await call('POST', '/api/chat/messages/100/forward', 1, { channelId: 10 });
            assert.equal(same.status, 400);
            state.announce.add(20);
            const announce = await call('POST', '/api/chat/messages/100/forward', 1, { channelId: 20 });
            assert.equal(announce.status, 403);
            assert.deepEqual(state.sent, []);
        });
    });

    describe('GET /messages/:id/readers', () => {
        it('lets the author see who read and who has not', async () => {
            const res = await call('GET', '/api/chat/messages/101/readers', 1);
            assert.equal(res.status, 200);
            assert.deepEqual(res.data.readBy.map(r => r.userId), [2]);
            assert.deepEqual(res.data.unreadBy.map(r => r.userId), [3]);
            assert.equal(res.data.total, 2);
        });

        it('hides it from management for someone else\'s message', async () => {
            const res = await call('GET', '/api/chat/messages/101/readers', 9);
            assert.equal(res.status, 403);
            assert.equal(res.data.readBy, undefined);
        });

        it('hides it from other members', async () => {
            const res = await call('GET', '/api/chat/messages/101/readers', 2);
            assert.equal(res.status, 403);
            assert.equal(res.data.readBy, undefined);
        });
    });

    describe('read receipts privacy', () => {
        it('gives a plain member only the author-scoped receipts', async () => {
            const res = await call('GET', '/api/chat/channels/10/read-receipts', 2);
            assert.equal(res.status, 200);
            assert.deepEqual(state.receiptCalls, [['author', 10, 2]]);
        });

        it('gives management the full list', async () => {
            const res = await call('GET', '/api/chat/channels/10/read-receipts', 9);
            assert.equal(res.status, 200);
            assert.deepEqual(state.receiptCalls, [['all', 10]]);
            assert.equal(res.data.length, 2);
        });

        it('keeps the full list in a direct message', async () => {
            state.dmChannels.add(10);
            const res = await call('GET', '/api/chat/channels/10/read-receipts', 2);
            assert.equal(res.status, 200);
            assert.deepEqual(state.receiptCalls, [['all', 10]]);
        });

        it('syncs the reader privately and limits other receipts to management and authors', async () => {
            state.newlyRead = [{ userId: 1, seq: 6 }];
            const res = await call('PUT', '/api/chat/channels/10/read', 2, { seq: 7 });
            assert.equal(res.status, 200);
            assert.deepEqual(state.broadcasts.filter(b => b[1] === 'chat:read'), []);
            const toUser = state.sentToUser.filter(args => args[1] === 'chat:read');
            const manager = toUser.find(args => args[0] === 9);
            assert.deepEqual(manager[2], { channelId: 10, seq: 7, userId: 2 });
            const author = toUser.find(args => args[0] === 1);
            assert.deepEqual(author[2], { channelId: 10, seq: 6 });
            assert.deepEqual(toUser.find(args => args[0] === 2)[2], { channelId: 10, userId: 2, seq: 7 });
            assert.deepEqual(toUser.map(args => args[0]).sort(), [1, 2, 9]);
        });

        it('still broadcasts the read position in a direct message', async () => {
            state.dmChannels.add(10);
            const res = await call('PUT', '/api/chat/channels/10/read', 2, { seq: 7 });
            assert.equal(res.status, 200);
            const reads = state.broadcasts.filter(b => b[1] === 'chat:read');
            assert.equal(reads.length, 1);
            assert.deepEqual(reads[0][2], { channelId: 10, userId: 2, seq: 7 });
            assert.deepEqual(state.sentToUser, [[2, 'chat:read', { channelId: 10, userId: 2, seq: 7 }]]);
        });

        it('sends nothing when nothing new was read', async () => {
            state.readProgress = { prevSeq: 7, newSeq: 7 };
            const res = await call('PUT', '/api/chat/channels/10/read', 2, { seq: 7 });
            assert.equal(res.status, 200);
            assert.equal(state.sentToUser.length, 0);
            assert.equal(state.broadcasts.length, 0);
        });
    });

    it('a person pins a chat only in their own list and only a chat they can open', async () => {
        assert.deepEqual(await call('PUT', '/api/chat/channels/10/list-pin', 1, { pinned: true }), { status: 200, data: { pinned: true } });
        assert.deepEqual(await call('PUT', '/api/chat/channels/10/list-pin', 1, { pinned: false }), { status: 200, data: { pinned: false } });
        assert.deepEqual(state.pins, [[10, 1, true], [10, 1, false]]);
        assert.equal((await call('PUT', '/api/chat/channels/10/list-pin', 1, { pinned: 'yes' })).status, 400);
        assert.equal((await call('PUT', '/api/chat/channels/20/list-pin', 2, { pinned: true })).status, 403);
        assert.equal(state.pins.length, 2);
    });

    it('activity statistics and the team ranking are gone', async () => {
        for (const path of ['/api/chat/stats/me', '/api/chat/stats/leaderboard']) {
            assert.equal((await call('GET', path, 1)).status, 404, path);
        }
        const fs = require('node:fs');
        const path = require('node:path');
        for (const file of ['routes/chat.js', 'services/chatService.js', 'js/chat-page.js', 'css/chat.css', 'chat.html']) {
            const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
            assert.doesNotMatch(source, /chat-stats|chatStats|ActivityStats|ActivityLeaderboard|chat_activity_stats/, file);
        }
    });
});
