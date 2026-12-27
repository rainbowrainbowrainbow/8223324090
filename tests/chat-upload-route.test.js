const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');
const realChatUploadStorage = require('../services/chatUploadStorage');
const path = require('node:path');

const TEST_JWT_SECRET = 'chat-upload-route-secret';

let server;
let baseUrl;
let state;

const originalJwtSecret = process.env.JWT_SECRET;

function listen(app) {
    return new Promise(resolve => {
        const s = app.listen(0, '127.0.0.1', () => {
            resolve({ server: s, baseUrl: `http://127.0.0.1:${s.address().port}` });
        });
    });
}

function close(s) {
    return new Promise((resolve, reject) => {
        s.close(err => err ? reject(err) : resolve());
    });
}

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    [
        '../db',
        '../middleware/auth',
        '../routes/chat',
        '../services/chatService',
        '../services/chatUploadStorage',
        '../services/websocket',
        '../services/chat-bot',
        '../services/guardian',
        '../services/linkPreview',
        '../services/gamification'
    ].forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function tokenFor(userId = 1, role = 'creator') {
    return jwt.sign(
        { id: userId, userId, username: `user-${userId}`, name: `User ${userId}`, role },
        TEST_JWT_SECRET,
        { expiresIn: '1h' }
    );
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

async function upload(pathname, filename, mimeType, content = mimeType === 'image/png' ? png : 'file-bytes', fields = {}) {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.append(name, value);
    body.append('file', new Blob([Buffer.from(content)], { type: mimeType }), filename);
    const res = await fetch(`${baseUrl}${pathname}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenFor(1)}` },
        body
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
}

async function uploadWithoutAuth(pathname, filename, mimeType, content = 'file-bytes') {
    const body = new FormData();
    body.append('file', new Blob([Buffer.from(content)], { type: mimeType }), filename);
    const res = await fetch(`${baseUrl}${pathname}`, {
        method: 'POST',
        body
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
}

function resetState() {
    state = {
        memberships: new Set(['1:1']),
        uploads: [],
        sentFiles: [],
        broadcasts: [],
        role: 'creator',
        announce: new Set(),
        // `channelId:userId:clientMessageId` -> the message already stored for that key.
        stored: new Map()
    };
}

function fakeChatService() {
    return {
        isMember: async (channelId, userId) => state.memberships.has(`${channelId}:${userId}`),
        // 41 is live in channel 1, 42 was deleted there, 43 belongs to another channel.
        getMessageById: async (id) => ({
            41: { id: 41, channel_id: 1, deleted_at: null },
            42: { id: 42, channel_id: 1, deleted_at: '2026-12-01' },
            43: { id: 43, channel_id: 2, deleted_at: null }
        })[id] || null,
        findExistingClientMessage: async (channelId, userId, key) => state.stored.get(`${channelId}:${userId}:${key}`) || null,
        ensureDefaultMemberships: async () => {},
        updateActivityStats: async () => {},
        sendFileMessage: async (channelId, userId, content, contentType, metadata) => {
            state.sentFiles.push({ channelId, userId, content, contentType, metadata });
            return {
                message: {
                    id: 501,
                    channelId,
                    userId,
                    content,
                    contentType,
                    metadata
                },
                mentionedUserIds: []
            };
        },
        sendFileMessageWithUpload: async (channelId, userId, content, contentType, metadata, upload) => {
            state.sentFiles.push({ channelId, userId, content, contentType, metadata, upload });
            return {
                message: {
                    id: 501,
                    channelId,
                    userId,
                    content,
                    contentType,
                    metadata
                },
                mentionedUserIds: [],
                storage: upload.storage
            };
        }
    };
}

function fakeChatUploadStorage() {
    return {
        ...realChatUploadStorage,
        validateChatUploadFile(file) {
            const ext = path.extname(file.originalname || '').toLowerCase();
            if (ext === '.svg') {
                const err = new Error('Unsupported file type');
                err.statusCode = 400;
                throw err;
            }
            if (ext === '.webm' && file.mimetype === 'audio/webm') return { kind: 'audio', contentType: 'audio/webm' };
            if (ext !== '.png' || file.mimetype !== 'image/png') {
                const err = new Error('File extension and MIME type do not match');
                err.statusCode = 400;
                throw err;
            }
            return { kind: 'image', contentType: 'image/png' };
        },
        prepareChatUploadBlob(file, options) {
            state.uploads.push({ originalname: file.originalname, mimetype: file.mimetype, channelId: options.channelId });
            const audio = file.mimetype === 'audio/webm';
            const key = `channels/${options.channelId}/${audio ? 'voice.webm' : 'photo.png'}`;
            return {
                provider: 'postgres',
                bucket: 'chat_upload_blobs',
                key,
                path: key,
                publicUrl: `/uploads/chat/${key}`,
                contentType: audio ? 'audio/webm' : 'image/png',
                kind: audio ? 'audio' : 'image'
            };
        }
    };
}

describe('chat upload route storage and safety', () => {
    before(async () => {
        process.env.JWT_SECRET = TEST_JWT_SECRET;
        resetState();
        clearModules();

        const pool = {
            query: async (sql, params = []) => {
                if (String(sql).includes('SELECT checksum_sha256 FROM chat_upload_blobs')) {
                    assert.deepEqual(params, [1, 77, 'channels/1/photo.png']);
                    return { rows: [{ checksum_sha256: require('node:crypto').createHash('sha256').update(png).digest('hex') }] };
                }
                const access = parkChatFixtureQuery(String(sql).replace(/\s+/g, ' ').trim(), params, {
                    isMember: (channelId, userId) => state.memberships.has(`${channelId}:${userId}`)
                });
                if (access) {
                    // The shared fixture grants a creator membership; the test user keeps its own role.
                    if (String(sql).includes('FROM organization_memberships om')) {
                        access.rows = access.rows.map(row => ({ ...row, role: state.role }));
                    }
                    return access;
                }
                if (/SELECT\s+is_active,\s*session_revoked_at,/i.test(String(sql))) {
                    const rows = Number(params[0]) === 1 ? [{ is_active: true, session_revoked_at: null }] : [];
                    return { rows, rowCount: rows.length };
                }
                if (/SELECT\s+id,\s*username,\s*role,\s*extra_roles/i.test(String(sql))) {
                    const rows = Number(params[0]) === 1 ? [{
                        id: 1, username: 'user-1', name: 'User 1', role: state.role,
                        extra_roles: [], page_allowlist: [], page_denylist: [],
                        action_allowlist: [], action_denylist: [],
                        business_contexts: ['event_genix'], default_business_context: 'event_genix',
                        is_active: true
                    }] : [];
                    return { rows, rowCount: rows.length };
                }
                if (/SELECT is_announce FROM chat_channels/i.test(String(sql))) {
                    return { rows: [{ is_announce: state.announce.has(Number(params[0])) }], rowCount: 1 };
                }
                if (/FROM organization_memberships om|FROM businesses b JOIN organizations o/i.test(String(sql))) {
                    // This upload fixture models an account before organization bootstrap.
                    return { rows: [], rowCount: 0 };
                }
                return { rows: [], rowCount: 0 };
            }
        };
        installMock('../db', { pool, query: pool.query.bind(pool) });
        installMock('../services/chatService', fakeChatService());
        installMock('../services/chatUploadStorage', fakeChatUploadStorage());
        installMock('../services/websocket', {
            broadcastToChannel: (...args) => state.broadcasts.push(args),
            sendToUser: () => {},
            getOnlineUserIds: () => [],
            getLastSeen: () => null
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

    beforeEach(() => {
        resetState();
    });

    after(async () => {
        if (server) await close(server);
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
        clearModules();
    });

    it('stores member uploads with durable storage metadata on the chat message', async () => {
        const res = await upload('/api/chat/channels/1/upload', 'photo.png', 'image/png');

        assert.equal(res.status, 201);
        assert.equal(state.uploads.length, 1);
        assert.equal(state.uploads[0].channelId, 1);
        assert.equal(state.sentFiles.length, 1);
        assert.equal(state.sentFiles[0].metadata.file.storageProvider, 'postgres');
        assert.equal(state.sentFiles[0].metadata.file.storageBucket, 'chat_upload_blobs');
        assert.equal(state.sentFiles[0].metadata.file.storageKey, 'channels/1/photo.png');
        assert.equal(state.sentFiles[0].metadata.file.url, '/uploads/chat/channels/1/photo.png');
        assert.equal(state.sentFiles[0].upload.file.originalname, 'photo.png');
        assert.equal(state.sentFiles[0].upload.storage.provider, 'postgres');
        assert.equal(state.broadcasts[0][1], 'chat:message');
    });

    it('keeps a Ukrainian file name readable', async () => {
        const res = await upload('/api/chat/channels/1/upload', 'Схема залу.png', 'image/png');

        assert.equal(res.status, 201);
        assert.equal(state.uploads[0].originalname, 'Схема залу.png');
        assert.equal(state.sentFiles[0].metadata.file.name, 'Схема залу.png');
    });

    it('passes the quoted message on, and sends without a quote when the field is empty', async () => {
        const quoted = await upload('/api/chat/channels/1/upload', 'photo.png', 'image/png', png, { replyTo: '41' });
        assert.equal(quoted.status, 201);
        assert.equal(state.sentFiles[0].upload.replyTo, 41);
        const plain = await upload('/api/chat/channels/1/upload', 'photo.png', 'image/png', png, { replyTo: '' });
        assert.equal(plain.status, 201);
        assert.equal(state.sentFiles[1].upload.replyTo, null);
    });

    it('refuses a deleted, foreign, unknown or malformed quote before storing the file', async () => {
        for (const replyTo of ['42', '43', '999', 'abc']) {
            const res = await upload('/api/chat/channels/1/upload', 'photo.png', 'image/png', png, { replyTo });
            assert.equal(res.status, 400, replyTo);
            assert.equal(res.data.code, 'reply_unavailable');
        }
        assert.deepEqual(state.uploads, []);
        assert.deepEqual(state.sentFiles, []);
    });

    const attachments = [
        ['file', 'photo.png', 'image/png'],
        ['voice message', 'voice.webm', 'audio/webm']
    ];

    for (const [label, filename, mimeType] of attachments) {
        it(`refuses a ${label} in an announce channel from a member without the posting right`, async () => {
            state.role = 'animator';
            state.announce.add(1);
            const res = await upload('/api/chat/channels/1/upload', filename, mimeType);

            assert.equal(res.status, 403);
            assert.equal(res.data.error, '📢 Цей канал тільки для оголошень. Тільки адміністратори можуть писати.');
            assert.deepEqual(state.uploads, []);
            assert.deepEqual(state.sentFiles, []);
            assert.deepEqual(state.broadcasts, []);
        });

        it(`stores a ${label} in an announce channel from a holder of the posting right`, async () => {
            state.role = 'senior_manager';
            state.announce.add(1);
            const res = await upload('/api/chat/channels/1/upload', filename, mimeType);

            assert.equal(res.status, 201);
            assert.equal(state.sentFiles.length, 1);
        });

        it(`keeps a ${label} from an ordinary member working in a normal channel`, async () => {
            state.role = 'animator';
            const res = await upload('/api/chat/channels/1/upload', filename, mimeType);

            assert.equal(res.status, 201);
            assert.equal(state.sentFiles.length, 1);
        });
    }

    it('answers a resend of a stored file before the announce check', async () => {
        const clientMessageId = '7b0d7c1e-5d0f-4c0a-9a55-0f0b6a1c2d3e';
        state.role = 'animator';
        state.announce.add(1);
        state.stored.set(`1:1:${clientMessageId}`, { id: 77, channelId: 1 });
        const res = await upload('/api/chat/channels/1/upload', 'photo.png', 'image/png', 'x', { clientMessageId });

        assert.equal(res.status, 200);
        assert.equal(res.data.id, 77);
        assert.deepEqual(state.sentFiles, []);
    });

    it('rejects broken image bytes before sending a message', async () => {
        const res = await upload('/api/chat/channels/1/upload', 'photo.png', 'image/png', png.subarray(0, 14));
        assert.equal(res.status, 400);
        assert.match(res.data.error, /пошкоджене/);
        assert.deepEqual(state.sentFiles, []);
        assert.deepEqual(state.broadcasts, []);
    });

    it('checks stored bytes and display name for a replay with a linked blob', async () => {
        const fields = { clientMessageId: 'photo-key' };
        state.stored.set('1:1:photo-key', {
            id: 77, channelId: 1, metadata: { file: { name: 'photo.png', storageKey: 'channels/1/photo.png' } }
        });
        const send = (name, bytes) => upload('/api/chat/channels/1/upload', name, 'image/png', bytes, fields);
        assert.equal((await send('photo.png', png)).status, 200);
        assert.equal((await send('other.png', png)).status, 409);
        const changed = await send('photo.png', 'different bytes');
        assert.equal(changed.status, 409);
        assert.equal(changed.data.code, 'chat_upload_conflict');
        assert.deepEqual(state.sentFiles, []);
        assert.deepEqual(state.broadcasts, []);
    });

    it('denies unauthenticated upload before storage is attempted', async () => {
        const res = await uploadWithoutAuth('/api/chat/channels/1/upload', 'photo.png', 'image/png');

        assert.equal(res.status, 401);
        assert.deepEqual(state.uploads, []);
        assert.deepEqual(state.sentFiles, []);
    });

    it('rejects SVG uploads before storage or message creation', async () => {
        const res = await upload('/api/chat/channels/1/upload', 'bad.svg', 'image/svg+xml', '<svg></svg>');

        assert.equal(res.status, 400);
        assert.match(res.data.error, /Unsupported file type/);
        assert.deepEqual(state.uploads, []);
        assert.deepEqual(state.sentFiles, []);
    });

    it('denies non-members before upload storage is attempted', async () => {
        const res = await upload('/api/chat/channels/99/upload', 'photo.png', 'image/png');

        assert.equal(res.status, 403);
        assert.deepEqual(state.uploads, []);
        assert.deepEqual(state.sentFiles, []);
    });
});
