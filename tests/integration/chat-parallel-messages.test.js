'use strict';

// Many writers at once in one chat, on a real database: nothing is lost, doubled or counted wrong, and nobody waits for each other in a circle.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

test('messages written to one chat at the same time', async t => {
    const f = await createParkWorkFixture();
    const { db, root, actors: [a, b], api } = f;
    const { pool } = require('../../db');
    const chat = require('../../services/chatService');
    const { claimDueScheduledChatMessages } = require('../../services/chatScheduledAccess');
    const { createPoll } = require('../../services/chatPolls');
    const { syncBookingChatMembers } = require('../../services/bookingChatMembership');
    const { processGuardianDeliveryEvent, GUARDIAN_DIRECTOR_DM_REQUESTED } = require('../../services/guardianDelivery');
    const times = (count, make) => Promise.allSettled(Array.from({ length: count }, (_, i) => make(i)));
    const failures = results => results.filter(item => item.status === 'rejected').map(item => item.reason.code || item.reason.message);
    let rooms = 0;
    const room = async (fields = {}) => {
        const { rows: [{ id }] } = await db.query(`INSERT INTO chat_channels (slug, name, is_default, type, linked_entity_type, linked_entity_key)
            VALUES ($1, 'Synthetic parallel', false, 'group', $2, $3) RETURNING id`, [`parallel-${++rooms}-${f.suffix}`, fields.type || null, fields.key || null]);
        for (const person of [root, a, b]) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, person.id]);
        return id;
    };
    const stored = async id => (await db.query('SELECT id, seq, content, client_message_id FROM chat_messages WHERE channel_id = $1 ORDER BY seq', [id])).rows;
    const assertNumbered = (rows, count) => assert.deepEqual(rows.map(row => row.seq), Array.from({ length: count }, (_, i) => i + 1));

    try {
        await t.test('every service message is stored, more of them than there are connections', async () => {
            const id = await room();
            const results = await times(40, i => chat.sendBotMessage(id, 'Synthetic arrival ' + i));
            assert.deepEqual(failures(results), []);
            const rows = await stored(id);
            assertNumbered(rows, 40);
            assert.equal(new Set(rows.map(row => row.content)).size, 40);
            const listed = (await api(a, 'GET', '/api/chat/channels')).data.find(item => item.id === id);
            assert.equal(listed.unreadCount, 0, 'service messages of a shared chat are quiet');
        });

        await t.test('people, polls, files and rules write together with the service messages', async () => {
            const id = await room();
            const kinds = [
                i => chat.sendBotMessage(id, 'bot ' + i),
                i => chat.sendMessage(id, a.id, { content: 'person ' + i }),
                i => chat.sendFileMessage(id, b.id, 'file ' + i, 'file', { file: { url: '/synthetic' } }),
                i => createPoll(pool, { channelId: id, userId: a.id, question: 'poll ' + i, options: ['1', '2'], pollType: 'single', isAnonymous: false, expiresAt: null })
            ];
            const opening = await chat.sendBotMessage(id, 'opening');
            const web = [
                ['ephemeral', { content: 'short', expiresInMinutes: 5 }],
                ['schedule', { content: 'later', scheduledAt: new Date(Date.now() + 3600_000).toISOString() }]
            ].map(([path, body]) => api(b, 'POST', `/api/chat/channels/${id}/${path}`, body));
            web.push(api(a, 'POST', `/api/chat/messages/${opening.id}/thread`, { content: 'in the thread' }));
            const results = await times(32, i => kinds[i % kinds.length](i));
            assert.deepEqual(failures(results), []);
            assert.deepEqual((await Promise.all(web)).map(item => item.status), [201, 201, 201]);
            const rows = await stored(id);
            assertNumbered(rows, 36);
            const { rows: [reader] } = await db.query('SELECT last_read_seq FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [id, a.id]);
            const own = await db.query('SELECT MAX(seq) AS seq FROM chat_messages WHERE channel_id = $1 AND user_id = $2', [id, a.id]);
            assert.equal(reader.last_read_seq, own.rows[0].seq, 'the read position is the last own message, never an earlier one');
        });

        await t.test('a repeat at the same moment writes nothing twice', async () => {
            const id = await room();
            const same = await times(12, () => chat.sendBotMessage(id, 'Synthetic once', { clientMessageId: 'synthetic-once' }));
            assert.deepEqual(failures(same), []);
            assert.equal(same.filter(item => !item.value.duplicate).length, 1);
            assertNumbered(await stored(id), 1);

            const talk = { conversationId: 'synthetic-' + f.suffix, messages: ['one', 'two', 'three'].map((text, i) => ({ id: 'm' + i, role: 'user', text })) };
            await chat.getOrCreateAssistantChannel(a.id);
            const imports = await times(6, () => chat.importAssistantTranscript(a.id, talk));
            assert.deepEqual(failures(imports), []);
            const { rows } = await db.query("SELECT client_message_id, COUNT(*)::int AS copies FROM chat_messages WHERE channel_id = $1 AND client_message_id LIKE 'asst:%' GROUP BY 1",
                [imports[0].value.channel.id]);
            assert.deepEqual(rows.map(row => row.copies), [1, 1, 1]);
        });

        await t.test('a message waits only for its own chat, and is numbered in the order it becomes visible', async () => {
            const [busy, quiet] = [await room(), await room()];
            let release;
            const held = new Promise(resolve => { release = resolve; });
            let entered;
            const inside = new Promise(resolve => { entered = resolve; });
            const first = chat.sendBotMessage(busy, 'first', { withStored: async () => { entered(); await held; } });
            await inside;
            const second = chat.sendBotMessage(busy, 'second');
            try {
                const other = await Promise.race([chat.sendBotMessage(quiet, 'other chat'), new Promise(resolve => setTimeout(resolve, 3000, 'late'))]);
                assert.equal(other.seq, 1, 'another chat does not wait');
                assert.deepEqual(await stored(busy), []);
            } finally { release(); }
            assert.deepEqual([(await first).seq, (await second).seq], [1, 2]);
        });

        await t.test('planned messages of several chats go out while the service messages arrive', async () => {
            const ids = [await room(), await room(), await room()];
            for (const id of [...ids].reverse()) {
                for (let i = 0; i < 3; i++) {
                    await db.query(`INSERT INTO chat_messages (channel_id, user_id, seq, content, is_scheduled, scheduled_at)
                        VALUES ($1, $2, next_chat_seq($1), 'planned', true, NOW() - INTERVAL '1 minute')`, [id, root.id]);
                }
            }
            const [claimed, ...bots] = await Promise.allSettled([
                claimDueScheduledChatMessages(pool, new Date()),
                ...Array.from({ length: 15 }, (_, i) => chat.sendBotMessage(ids[i % 3], 'bot ' + i))
            ]);
            assert.deepEqual(failures([claimed, ...bots]), []);
            assert.equal(claimed.value.filter(row => ids.includes(row.channel_id)).length, 9);
            for (const id of ids) {
                const rows = await stored(id);
                assert.equal(rows.length, 8);
                assert.equal(new Set(rows.map(row => row.seq)).size, 8);
            }
        });

        await t.test('a refused or failed message leaves no gap and lets the next one in', async () => {
            const id = await room();
            const results = await times(9, i => chat.sendBotMessage(id, 'Synthetic ' + i, i % 3 === 1 ? { beforeInsert: async () => false }
                : i % 3 === 2 ? { withStored: async () => { throw new Error('synthetic failure'); } } : {}));
            assert.deepEqual(failures(results), Array(3).fill('synthetic failure'));
            assertNumbered(await stored(id), 3);
        });

        await t.test('changing the members of an event chat while they write does not lock both', async () => {
            const key = 'BK-PARALLEL-' + f.suffix;
            const id = await room({ type: 'booking', key });
            await db.query("DELETE FROM chat_channel_members WHERE channel_id = $1 AND user_id = ANY($2::int[])", [id, [a.id, b.id]]);
            let notices = 0;
            for (let round = 0; round < 12; round++) {
                const results = await Promise.allSettled([
                    syncBookingChatMembers(pool, { bookingId: key, staffUserIds: round % 2 ? [] : [a.id, b.id] }),
                    ...Array.from({ length: 4 }, (_, i) => chat.sendMessage(id, i % 2 ? a.id : b.id, { content: `round ${round} ${i}` }))
                ]);
                assert.deepEqual(failures(results), [], 'round ' + round);
                notices++;
            }
            assertNumbered(await stored(id), 12 * 4 + notices);
        });

        await t.test('one alert of the director sent twice at once is one message', async () => {
            const id = await room();
            await db.query("INSERT INTO users (username, password_hash, name, role) VALUES ('guardian', 'x', 'Guardian', 'bot') ON CONFLICT (username) DO NOTHING");
            const event = { event_type: GUARDIAN_DIRECTOR_DM_REQUESTED, idempotency_key: 'synthetic-alert-' + f.suffix, payload: { content: 'Synthetic alert' } };
            const guardedPool = { connect: () => pool.connect(), query: async (sql, params) => (/FROM users/.test(sql) && !/username/.test(sql)
                ? { rows: [{ id: root.id }] } : pool.query(sql, params)) };
            const sent = await times(8, () => processGuardianDeliveryEvent(event, {
                pool: guardedPool, provisionGuardianDirectorDm: async () => ({ channelId: id }), broadcastToChannel: () => {}
            }));
            assert.deepEqual(failures(sent), []);
            assertNumbered(await stored(id), 1);
        });
    } finally {
        await pool.end();
        await db.end();
    }
});
