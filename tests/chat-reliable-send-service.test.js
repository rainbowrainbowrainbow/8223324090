'use strict';

// Idempotent chat sends: one (channel, sender, client_message_id) gives one row,
// also when the same key arrives concurrently. Uses an in-memory pg stand-in that
// yields between queries so unguarded check-then-insert code would race.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules() {
    ['../db', '../services/chatService'].forEach((modulePath) => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function createFakeDb() {
    const db = {
        rows: [],
        nextId: 1,
        seq: new Map(),
        locks: new Map(),
        failNextInsertWithSeqCollision: false,
        advisoryLockCalls: 0
    };

    async function acquire(key, holder) {
        while (db.locks.has(key)) await db.locks.get(key).released;
        let release;
        const released = new Promise((resolve) => { release = resolve; });
        db.locks.set(key, { released, release });
        holder.push(key);
    }

    function releaseAll(holder) {
        for (const key of holder.splice(0)) {
            const lock = db.locks.get(key);
            db.locks.delete(key);
            if (lock) lock.release();
        }
    }

    function fullRow(id) {
        const row = db.rows.find((r) => r.id === id);
        return row ? { ...row, username: 'user-' + row.user_id, display_name: 'User ' + row.user_id } : null;
    }

    async function query(sql, params = [], session) {
        await tick();
        const text = String(sql).replace(/\s+/g, ' ').trim();
        if (text === 'BEGIN') return { rows: [] };
        if (text === 'COMMIT') {
            if (session) { session.inserted = []; releaseAll(session.locks); }
            return { rows: [] };
        }
        if (text === 'ROLLBACK') {
            if (session) {
                db.rows = db.rows.filter((r) => !session.inserted.includes(r.id));
                session.inserted = [];
                releaseAll(session.locks);
            }
            return { rows: [] };
        }
        if (text.includes('pg_advisory_xact_lock')) {
            db.advisoryLockCalls += 1;
            await acquire(params[0], session.locks);
            return { rows: [{}] };
        }
        if (text.startsWith('SELECT id FROM chat_messages WHERE channel_id = $1 AND user_id = $2 AND client_message_id = $3')) {
            const found = db.rows
                .filter((r) => r.channel_id === params[0] && r.user_id === params[1] && r.client_message_id === params[2])
                .sort((a, b) => a.id - b.id);
            return { rows: found.slice(0, 1).map((r) => ({ id: r.id })) };
        }
        if (text.startsWith('SELECT next_chat_seq')) {
            const next = (db.seq.get(params[0]) || 0) + 1;
            db.seq.set(params[0], next);
            return { rows: [{ seq: next }] };
        }
        if (text.startsWith('INSERT INTO chat_messages')) {
            await tick();
            if (db.failNextInsertWithSeqCollision) {
                db.failNextInsertWithSeqCollision = false;
                throw Object.assign(new Error('duplicate seq'), { code: '23505', constraint: 'chat_messages_channel_id_seq_key' });
            }
            const columns = text.match(/INSERT INTO chat_messages \(([^)]+)\)/)[1].split(',').map((c) => c.trim());
            const row = { id: db.nextId++, created_at: new Date().toISOString() };
            columns.forEach((column, index) => { row[column] = params[index] === undefined ? null : params[index]; });
            if (typeof row.metadata === 'string') row.metadata = JSON.parse(row.metadata);
            db.rows.push(row);
            if (session) session.inserted.push(row.id);
            return { rows: [row] };
        }
        if (text.startsWith('SELECT 1 FROM chat_channels') && text.includes("type = 'crm'")) return { rows: [] };
        if (text.startsWith('UPDATE chat_channel_members')) return { rows: [] };
        if (text.startsWith('UPDATE chat_messages SET metadata')) return { rows: [] };
        if (text.includes('FROM chat_messages cm') && text.includes('WHERE cm.id = $1')) {
            const row = fullRow(params[0]);
            return { rows: row ? [row] : [] };
        }
        if (text.includes('FROM chat_mutes')) {
            const now = Date.now();
            const rows = (db.mutes || [])
                .filter((m) => m.channel_id === params[0] && m.user_id === params[1] && new Date(m.muted_until).getTime() > now);
            return { rows };
        }
        throw new Error('Unexpected SQL in fake db: ' + text.slice(0, 120));
    }

    const pool = {
        query: (sql, params) => query(sql, params, null),
        connect: async () => {
            const session = { locks: [], inserted: [] };
            return {
                query: (sql, params) => query(sql, params, session),
                release: () => releaseAll(session.locks)
            };
        }
    };
    return { db, pool };
}

describe('chat service idempotent sends', () => {
    let fake;
    let chat;

    before(() => {
        clearModules();
    });

    beforeEach(() => {
        clearModules();
        fake = createFakeDb();
        installMock('../db', { pool: fake.pool, query: fake.pool.query });
        chat = require('../services/chatService');
    });

    after(() => {
        clearModules();
    });

    it('stores one row for concurrent sends of one client message id', async () => {
        const send = () => chat.sendMessage(7, 3, { content: 'hello', clientMessageId: 'msg-1700000000000-abc' });
        const results = await Promise.all([send(), send(), send()]);

        assert.equal(fake.db.rows.length, 1);
        const ids = new Set(results.map((r) => r.message.id));
        assert.equal(ids.size, 1);
        assert.equal(results.filter((r) => r.duplicate === true).length, 2);
        assert.ok(fake.db.advisoryLockCalls >= 3);
    });

    it('keeps sends from different users with the same client id apart', async () => {
        await chat.sendMessage(7, 3, { content: 'a', clientMessageId: 'shared-key-0001' });
        const other = await chat.sendMessage(7, 4, { content: 'b', clientMessageId: 'shared-key-0001' });

        assert.equal(fake.db.rows.length, 2);
        assert.notEqual(other.duplicate, true);
        assert.equal(other.message.content, 'b');
    });

    it('keeps metadata and content type when retrying a seq collision', async () => {
        fake.db.failNextInsertWithSeqCollision = true;
        const result = await chat.sendMessage(7, 3, {
            content: 'https://media.example/cat.gif',
            clientMessageId: 'gif-1700000000000-x1',
            metadata: { assistantReply: { mode: 'draft' } },
            contentType: 'gif'
        });

        assert.equal(fake.db.rows.length, 1);
        assert.equal(fake.db.rows[0].content_type, 'gif');
        assert.deepEqual(fake.db.rows[0].metadata, { assistantReply: { mode: 'draft' } });
        assert.equal(fake.db.rows[0].client_message_id, 'gif-1700000000000-x1');
        assert.equal(result.message.contentType, 'gif');
    });

    it('deduplicates file messages by client message id', async () => {
        const first = await chat.sendFileMessage(7, 3, '🎤 Голосове', 'voice', { duration: 2 }, { clientMessageId: 'voice-1700000000000-q' });
        const second = await chat.sendFileMessage(7, 3, '🎤 Голосове', 'voice', { duration: 2 }, { clientMessageId: 'voice-1700000000000-q' });

        assert.equal(fake.db.rows.length, 1);
        assert.equal(second.duplicate, true);
        assert.equal(second.message.id, first.message.id);
    });

    it('deduplicates uploads before storing a second blob', async () => {
        const upload = { clientMessageId: 'file-1700000000000-z' };
        const first = await chat.sendFileMessageWithUpload(7, 3, '📷 Фото', 'image', { file: { name: 'a.png' } }, upload, { database: fake.pool });
        const second = await chat.sendFileMessageWithUpload(7, 3, '📷 Фото', 'image', { file: { name: 'a.png' } }, upload, { database: fake.pool });

        assert.equal(fake.db.rows.length, 1);
        assert.equal(second.duplicate, true);
        assert.equal(second.storage, null);
        assert.equal(second.message.id, first.message.id);
    });

    it('rejects client ids that cannot be stored', () => {
        assert.equal(chat.normalizeClientMessageId(undefined), null);
        assert.equal(chat.normalizeClientMessageId('  '), null);
        assert.equal(chat.normalizeClientMessageId(' msg-1 '), 'msg-1');
        assert.throws(() => chat.normalizeClientMessageId('x'.repeat(65)), (err) => err.statusCode === 400);
        assert.throws(() => chat.normalizeClientMessageId('bad key'), (err) => err.statusCode === 400);
        assert.throws(() => chat.normalizeClientMessageId({}), (err) => err.statusCode === 400);
    });

    it('finds the active manual chat block', async () => {
        fake.db.mutes = [
            { channel_id: 7, user_id: 3, muted_until: new Date(Date.now() + 60000).toISOString(), reason: 'manual' },
            { channel_id: 7, user_id: 4, muted_until: new Date(Date.now() - 60000).toISOString(), reason: 'old' }
        ];
        const active = await chat.getActiveChatBlock(7, 3);
        const expired = await chat.getActiveChatBlock(7, 4);

        assert.equal(active.reason, 'manual');
        assert.equal(expired, null);
    });
});
