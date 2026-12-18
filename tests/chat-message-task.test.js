'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    isChatMessageSource,
    lockChatMessageTask,
    findChatMessageTask,
    describeChatMessageTask,
    SOURCE_UNAVAILABLE_LABEL
} = require('../services/chatMessageTask');

// In-memory Postgres stand-in: advisory xact locks are real mutexes released on COMMIT/ROLLBACK,
// so two parallel "create" flows only see each other's row the way two transactions would.
function createFakeDb({ messages = {} } = {}) {
    const tasks = [];
    const locks = new Map();
    let nextId = 1;
    const db = {
        tasks,
        connect() {
            const held = [];
            const client = {
                async query(sql, params = []) {
                    if (/^BEGIN/.test(sql)) return { rows: [] };
                    if (/^COMMIT|^ROLLBACK/.test(sql)) {
                        while (held.length) held.pop()();
                        return { rows: [] };
                    }
                    if (/pg_advisory_xact_lock/.test(sql)) {
                        const key = params[0];
                        while (locks.get(key)) await locks.get(key).promise;
                        let release;
                        const promise = new Promise((r) => { release = r; });
                        locks.set(key, { promise });
                        held.push(() => { locks.delete(key); release(); });
                        return { rows: [] };
                    }
                    return db.query(sql, params);
                },
                release() {}
            };
            return Promise.resolve(client);
        },
        async query(sql, params = []) {
            if (/FROM tasks t/.test(sql)) {
                const [type, sourceId, actor, ctx] = params;
                const rows = tasks.filter((t) => t.source_type === type && String(t.source_id) === sourceId
                    && t.created_by_user_id === actor && (t.business_context || 'event_genix') === ctx
                    && !['done', 'archived', 'cancelled'].includes(t.status || 'todo'));
                return { rows: rows.slice(0, 1) };
            }
            if (/FROM chat_messages/.test(sql)) {
                const row = messages[params[0]];
                return { rows: row ? [row] : [] };
            }
            throw new Error(`unexpected sql: ${sql}`);
        }
    };
    return db;
}

// What POST /api/tasks does for a chat-message source (lock → replay or insert → commit).
async function createFromMessage(db, { actor, messageId, title = 'Task', owner = 7 }) {
    const client = await db.connect();
    await client.query('BEGIN');
    const existing = await lockChatMessageTask(client, { actorUserId: actor, sourceId: messageId, businessContext: 'event_genix' });
    if (existing) {
        await client.query('COMMIT');
        return { replayed: true, id: existing.id };
    }
    await new Promise((r) => setImmediate(r)); // widen the race window
    const row = {
        id: db.tasks.length + 1, title, status: 'todo', source_type: 'chat_message', source_id: String(messageId),
        created_by_user_id: actor, owner_user_id: owner, business_context: 'event_genix'
    };
    db.tasks.push(row);
    await client.query('COMMIT');
    return { replayed: false, id: row.id };
}

test('two tabs pressing «create task» at once make one task', async () => {
    const db = createFakeDb();
    const results = await Promise.all([
        createFromMessage(db, { actor: 5, messageId: 900, title: 'Tab A' }),
        createFromMessage(db, { actor: 5, messageId: 900, title: 'Tab B, other title' })
    ]);
    assert.equal(db.tasks.length, 1);
    assert.equal(results.filter((r) => !r.replayed).length, 1);
    assert.equal(results[0].id, results[1].id);
});

test('twenty parallel retries still make one task', async () => {
    const db = createFakeDb();
    await Promise.all(Array.from({ length: 20 }, () => createFromMessage(db, { actor: 5, messageId: 901 })));
    assert.equal(db.tasks.length, 1);
});

test('another creator or another message gets its own task', async () => {
    const db = createFakeDb();
    await Promise.all([
        createFromMessage(db, { actor: 5, messageId: 902 }),
        createFromMessage(db, { actor: 6, messageId: 902 }),
        createFromMessage(db, { actor: 5, messageId: 903 })
    ]);
    assert.equal(db.tasks.length, 3);
});

test('a finished task does not block a new one from the same message', async () => {
    const db = createFakeDb();
    await createFromMessage(db, { actor: 5, messageId: 904 });
    db.tasks[0].status = 'done';
    const again = await createFromMessage(db, { actor: 5, messageId: 904 });
    assert.equal(again.replayed, false);
    assert.equal(db.tasks.length, 2);
});

test('only chat_message sources with a numeric id are handled', () => {
    assert.equal(isChatMessageSource('chat_message', '12'), true);
    assert.equal(isChatMessageSource('Chat_Message', 12), true);
    assert.equal(isChatMessageSource('manual', 12), false);
    assert.equal(isChatMessageSource('chat_message', 'abc'), false);
    assert.equal(isChatMessageSource('chat_message', ''), false);
});

test('lookup ignores invalid input', async () => {
    const db = createFakeDb();
    assert.equal(await findChatMessageTask(db, { actorUserId: 0, sourceId: 3 }), null);
    assert.equal(await lockChatMessageTask(await db.connect(), { actorUserId: 5, sourceId: 'x' }), null);
});

test('preview shows assignee and deadline, deleted source reads «Джерело недоступне»', async () => {
    const db = createFakeDb({ messages: {
        10: { id: 10, channel_id: 1, deleted_at: null, expires_at: null, is_scheduled: false },
        11: { id: 11, channel_id: 1, deleted_at: new Date(), expires_at: null, is_scheduled: false }
    } });
    db.tasks.push({ id: 1, title: 'T', status: 'todo', source_type: 'chat_message', source_id: '10',
        created_by_user_id: 5, owner_user_id: 7, owner_display_name: 'Anna', deadline: '2026-12-18 11:00', business_context: 'event_genix' });
    const ok = await describeChatMessageTask(db, { actorUserId: 5, messageId: 10, businessContext: 'event_genix', canReadChannel: async () => true });
    assert.equal(ok.source.available, true);
    assert.equal(ok.task.ownerName, 'Anna');
    assert.equal(ok.task.deadline, '2026-12-18 11:00');

    const gone = await describeChatMessageTask(db, { actorUserId: 5, messageId: 11, businessContext: 'event_genix', canReadChannel: async () => true });
    assert.equal(gone.source.available, false);
    assert.equal(gone.source.label, SOURCE_UNAVAILABLE_LABEL);

    const noAccess = await describeChatMessageTask(db, { actorUserId: 5, messageId: 10, businessContext: 'event_genix', canReadChannel: async () => false });
    assert.equal(noAccess.source.available, false);
    assert.equal(noAccess.task.id, 1);

    const missing = await describeChatMessageTask(db, { actorUserId: 5, messageId: 999, businessContext: 'event_genix' });
    assert.equal(missing.source.label, SOURCE_UNAVAILABLE_LABEL);
});
