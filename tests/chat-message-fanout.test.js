'use strict';

// Every way of sending a chat message and what it tells other people. One row per path.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { parkChatFixtureQuery } = require('./helpers/park-chat-access-fixture');
const realChatUploadStorage = require('../services/chatUploadStorage');
const realParkWork = require('../services/parkWorkModuleAccess');

const SECRET = 'chat-message-fanout-secret';
const TEXT = 'Привіт, @olena';
const MOCKED = ['../db', '../middleware/auth', '../routes/chat', '../services/chatService', '../services/websocket',
    '../services/chatPush', '../services/chat-bot', '../services/guardian', '../services/linkPreview', '../services/gamification',
    '../services/chatUploadStorage', '../services/parkWorkModuleAccess', '../services/chatScheduledAccess', '../services/scheduler',
    '../services/telegram', '../services/booking', '../services/backup', '../services/templates',
    '../services/chatMessageEffects', '../services/chatMessageFanout'];
const originalJwtSecret = process.env.JWT_SECRET;

let server;
let baseUrl;
let log;
let storedMentions;
let due;
let duplicate;
let clock = 0;
const realNow = Date.now;

function mock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    for (const modulePath of MOCKED) {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    }
}

const rowsOf = rows => ({ rows, rowCount: rows.length });
const stored = (id, channelId, extra = {}) => ({
    id, channelId, userId: 1, username: 'user-1', displayName: 'User 1', content: TEXT, ...extra
});

async function query(sql, params = []) {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    const access = parkChatFixtureQuery(text, params, { isMember: () => true });
    if (access) return access;
    if (/SELECT is_active, session_revoked_at,/i.test(text)) return rowsOf([{ is_active: true, session_revoked_at: null }]);
    if (/SELECT id, username, role, extra_roles/i.test(text)) {
        return rowsOf([{
            id: 1, username: 'user-1', name: 'User 1', role: 'creator', extra_roles: [], page_allowlist: [], page_denylist: [],
            action_allowlist: [], action_denylist: [], business_contexts: ['event_genix'],
            default_business_context: 'event_genix', is_active: true
        }]);
    }
    if (/SELECT is_announce FROM chat_channels/i.test(text)) return rowsOf([{ is_announce: false }]);
    if (/next_chat_seq/i.test(text)) return rowsOf([{ seq: 7 }]);
    if (/^INSERT INTO chat_messages/i.test(text)) return rowsOf([{ id: 500, channel_id: 1, user_id: 1, content: TEXT }]);
    if (/^INSERT INTO chat_polls/i.test(text)) return rowsOf([{ id: 900, question: TEXT }]);
    if (/FROM chat_messages cm JOIN users u ON u\.id = cm\.user_id WHERE cm\.id = \$1/i.test(text)) {
        return rowsOf([{ id: params[0], channel_id: 1, user_id: 1, content: TEXT }]);
    }
    return rowsOf([]);
}

function installMocks() {
    clearModules();
    mock('../db', { pool: { query, connect: async () => ({ query, release: () => {} }) }, query });
    mock('../services/chatService', {
        isMember: async () => true,
        getMessageById: async id => ({
            id: Number(id), channel_id: 1, user_id: 1, deleted_at: null, content: TEXT, metadata: { file: { name: 'a.pdf', storageKey: 'k' } }
        }),
        findExistingClientMessage: async () => (duplicate ? stored(499, 1) : null),
        lockClientMessageKey: async () => {},
        ensureDefaultMemberships: async () => {},
        updateActivityStats: async () => {},
        mapMessageRow: row => stored(row.id, row.channel_id),
        loadFullMessage: async (_db, id) => stored(id, 1),
        sendMessage: async channelId => ({ message: stored(500, channelId), mentionedUserIds: [8], duplicate: false }),
        sendFileMessageWithUpload: async channelId => ({ message: stored(500, channelId), mentionedUserIds: [], duplicate: false }),
        storeMentions: async (_db, event) => { storedMentions.push(event.messageId); return [8]; }
    });
    mock('../services/websocket', {
        broadcastToChannel: (channelId, type, payload, exclude, audience) => log.push(
            [`live ${type} to ${channelId}`, payload.rootMessageId && `root ${payload.rootMessageId}`,
                payload.message?.poll && 'with poll', exclude && `except ${exclude}`,
                audience && !payload.message.automatic && 'loud', audience && `for ${[7, 8].filter(id => audience.has(id))}`].filter(Boolean).join(', ')),
        sendToUser: (userId, type) => log.push(`personal ${type} to ${userId}`),
        getOnlineUserIds: () => [], getLastSeen: () => null
    });
    mock('../services/chatPush', {
        sendPushToChannel: async (channelId, senderId, name, _text, { mentionedUserIds = [], onlyUserIds = null } = {}) => log.push(
            [`push ${channelId} from ${senderId} ${name}`, mentionedUserIds.length && `mention ${mentionedUserIds}`,
                onlyUserIds && _text.isBot && !mentionedUserIds.length && !_text.metadata.personalCard && `only ${onlyUserIds}`].filter(Boolean).join(', ')),
        initChatPush: () => {}, getPublicVapidKey: () => '', checkSubscription: async () => ({}), sendTestPush: async () => ({}),
        getPushStatus: async () => ({}), isPushSubscription: () => true
    });
    mock('../services/chat-bot', { processMessage: async message => log.push(`bot ${message.id}`) });
    mock('../services/linkPreview', { fetchPreview: async () => null, processMessageLinks: async id => { log.push(`links ${id}`); } });
    mock('../services/guardian', { preCheckMessage: async () => ({ blocked: false }) });
    mock('../services/gamification', { spendCoins: async () => true });
    const key = { provider: 'postgres', bucket: 'b', key: 'k', path: 'k', publicUrl: '/uploads/chat/k', contentType: 'application/pdf', kind: 'file' };
    mock('../services/chatUploadStorage', {
        ...realChatUploadStorage,
        validateChatUploadFile: () => ({ kind: 'file', contentType: 'application/pdf' }),
        prepareChatUploadBlob: () => key,
        readChatUploadBlobByPath: async () => ({
            message_id: 41, channel_id: 1, data: Buffer.from('x'), original_name: 'a.pdf', content_type: 'application/pdf', file_size: 1
        })
    });
    mock('../services/parkWorkModuleAccess', {
        ...realParkWork,
        loadParkWorkParticipants: async (_db, _module, ids) => new Map((ids || []).map(id => [Number(id), { id: Number(id), role: 'creator', extra_roles: [] }]))
    });
    mock('../services/chatScheduledAccess', { claimDueScheduledChatMessages: async () => due.splice(0) });
    mock('../services/telegram', { sendTelegramMessage: async () => { throw new Error('Telegram must stay silent'); }, getConfiguredChatId: async () => null });
    mock('../services/booking', { getKyivDate: () => new Date(), getKyivDateStr: () => '2026-12-19', getKyivTimeStr: () => '12:00' });
    mock('../services/backup', {});
    mock('../services/templates', {});
}

async function post(path, body, form = false) {
    const token = jwt.sign({ id: 1, userId: 1, username: 'user-1', name: 'User 1', role: 'creator' }, SECRET, { expiresIn: '1h' });
    const res = await fetch(`${baseUrl}/api/chat${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, ...(form ? {} : { 'Content-Type': 'application/json' }) },
        body: form ? body : JSON.stringify(body)
    });
    const data = await res.json();
    await new Promise(resolve => setImmediate(resolve));
    return { status: res.status, data };
}

function fileForm() {
    const form = new FormData();
    form.append('clientMessageId', 'key-1');
    form.append('file', new Blob([require('./helpers/upload-pdf')], { type: 'application/pdf' }), 'a.pdf');
    return form;
}

const SEND = {
    'a normal message': () => post('/channels/1/messages', { content: TEXT, clientMessageId: 'key-1' }),
    'a file': () => post('/channels/1/upload', fileForm(), true),
    'a forwarded file': () => post('/messages/41/forward', { channelId: 2, clientMessageId: 'key-1' }),
    'a thread reply': () => post('/messages/41/thread', { content: TEXT, clientMessageId: 'key-1' }),
    'a self-destruct message': () => post('/channels/1/ephemeral', { content: TEXT, expiresInMinutes: 5, clientMessageId: 'key-1' }),
    'a poll': () => post('/channels/1/poll', { question: TEXT, options: ['Так', 'Ні'] }),
    'a scheduled message': async () => {
        due.push({ id: 500, channel_id: 1, user_id: 1, content: TEXT, actor: { id: 1, role: 'creator' } });
        await require('../services/scheduler').checkScheduledChatMessages();
        await new Promise(resolve => setImmediate(resolve));
        return { status: 201 };
    }
};

const TOLD = {
    'a normal message': ['live chat:message to 1', 'push 1 from 1 User 1, mention 8', 'personal chat:mention to 8', 'bot 500', 'links 500'],
    'a file': ['live chat:message to 1', 'push 1 from 1 User 1'],
    'a forwarded file': ['live chat:message to 2', 'push 2 from 1 User 1'],
    'a thread reply': ['live chat:thread-reply to 1, root 41', 'push 1 from 1 User 1, mention 8', 'personal chat:mention to 8'],
    'a self-destruct message': ['live chat:message to 1', 'push 1 from 1 User 1, mention 8', 'personal chat:mention to 8'],
    'a poll': ['live chat:message to 1, with poll, except 1', 'push 1 from 1 User 1'],
    'a scheduled message': ['live chat:message to 1', 'personal chat:scheduled-changed to 1', 'push 1 from 1 User 1, mention 8',
        'personal chat:mention to 8', 'bot 500', 'links 500']
};

const STORES_MENTIONS_AFTER_SENDING = ['a thread reply', 'a self-destruct message', 'a scheduled message'];

describe('who is told about a new chat message', () => {
    before(async () => {
        process.env.JWT_SECRET = SECRET;
        Date.now = () => realNow() + clock;
        log = [];
        installMocks();
        const app = express();
        app.use(express.json());
        app.use('/api/chat', require('../routes/chat'));
        server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
        baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    // The route keeps half a second between two sends of one person: move the clock, do not wait.
    beforeEach(() => { log = []; storedMentions = []; due = []; duplicate = false; clock += 1000; });

    after(async () => {
        Date.now = realNow;
        await new Promise(resolve => server.close(resolve));
        if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalJwtSecret;
        clearModules();
    });

    for (const [name, send] of Object.entries(SEND)) {
        it(`${name}: every effect, in order`, async () => {
            const res = await send();
            assert.ok([200, 201].includes(res.status), JSON.stringify(res));
            assert.deepEqual(log, TOLD[name]);
            assert.deepEqual(storedMentions, STORES_MENTIONS_AFTER_SENDING.includes(name) ? [500] : []);
        });
    }

    it('an automatic message is live for everybody and rings only for the people it mentions', async () => {
        const { fanOutChatMessage } = require('../services/chatMessageFanout');
        const message = stored(500, 1, { isBot: true, automatic: true, metadata: { card: { id: 1 } } });
        const tell = extra => fanOutChatMessage({ via: 'card', channelId: 1, message, senderId: 0, ...extra });
        await tell();
        assert.deepEqual(log.splice(0), ['live chat:message to 1']);
        await tell({ mentionedUserIds: [8] });
        assert.deepEqual(log.splice(0), ['live chat:message to 1', 'push 1 from 0 User 1, mention 8', 'personal chat:mention to 8']);
        await tell({ callUserIds: [7] });
        assert.deepEqual(log.splice(0), ['live chat:message to 1, for 8', 'live chat:message to 1, loud, for 7', 'push 1 from 0 User 1, only 7'], 'called: rings for them alone');
        await tell({ callUserIds: [7], onlyUserIds: [7, 8] });
        assert.deepEqual(log.splice(0), ['personal chat:message to 7', 'personal chat:message to 8', 'push 1 from 0 User 1, only 7']);
        await tell({ message: { ...message, metadata: { personalCard: { id: 1 } } }, onlyUserIds: [8] });
        assert.deepEqual(log, ['personal chat:message to 8', 'push 1 from 0 User 1'], 'a card of the conversation «CRM» rings');
    });

    for (const name of ['a normal message', 'a file', 'a forwarded file', 'a thread reply', 'a self-destruct message']) {
        it(`${name}: a repeated request tells nobody again`, async () => {
            duplicate = true;
            assert.equal((await SEND[name]()).status, 200);
            assert.deepEqual(log, []);
        });
    }
});
