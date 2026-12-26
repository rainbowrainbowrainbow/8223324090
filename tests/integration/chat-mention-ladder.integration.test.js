'use strict';

// Real-PostgreSQL contract for the mention ladder: the claim and the unread query on the migrated
// schema. Two server instances run at once and every step still reaches a person once. Senders are
// stubs: nothing leaves the process.
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

test('an unread mention climbs the ladder once, also with two server instances', {
    skip: process.env.RUN_CHAT_MENTION_LADDER_INTEGRATION !== 'true'
}, async (t) => {
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL || process.env.TEST_DATABASE_URL);
    const { checkChatMentionLadder } = require('../../services/chatMentionLadder');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const suffix = randomBytes(4).toString('hex');
    const userIds = [];
    let channelId = null;
    t.after(async () => {
        if (channelId) await pool.query('DELETE FROM chat_channels WHERE id = $1', [channelId]);
        if (userIds.length) await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [userIds]);
        await pool.end();
    });

    const makeUser = async (name) => {
        const { rows: [user] } = await pool.query(`INSERT INTO users (username, name, password_hash, role, telegram_chat_id)
            VALUES ($1, $2, 'unused-fixture', 'animator', $3) RETURNING id`, [`ladder_${suffix}_${name}`, name, 990000000 + userIds.length]);
        userIds.push(user.id);
        return user.id;
    };
    const sender = await makeUser('Sender');
    const unread = await makeUser('Unread');
    const reader = await makeUser('Reader');
    const left = await makeUser('Left');
    const ordinary = await makeUser('Ordinary');
    const { rows: [channel] } = await pool.query(
        'INSERT INTO chat_channels (slug, name) VALUES ($1, $2) RETURNING id', [`ladder-${suffix}`, 'Ladder fixture']);
    channelId = channel.id;
    const { rows: [message] } = await pool.query(
        `INSERT INTO chat_messages (channel_id, user_id, seq, content) VALUES ($1, $2, 7, 'fixture') RETURNING id`, [channelId, sender]);
    await pool.query(`INSERT INTO chat_channel_members (channel_id, user_id, last_read_seq, muted)
        VALUES ($1, $2, 7, false), ($1, $3, 0, true), ($1, $4, 7, false), ($1, $5, 0, false)`, [channelId, sender, unread, reader, ordinary]);
    await pool.query('INSERT INTO chat_mentions (message_id, user_id) SELECT $1::int, UNNEST($2::int[])', [message.id, [unread, reader, left]]);
    // An ordinary mention, as chatService.storeMentions writes it: a NULL step is never due.
    await pool.query('INSERT INTO chat_mentions (message_id, user_id, ladder_step) VALUES ($1, $2, NULL)', [message.id, ordinary]);

    const told = [];
    const tick = () => checkChatMentionLadder({
        pool,
        sendPush: async ({ userId }) => { told.push(`push ${userId}`); },
        sendTelegram: async (chatId) => { told.push(`telegram ${chatId}`); },
        loadRecipients: async (ids) => new Map(ids.map((id) => [id, { id }])),
        canReadChannel: async () => true
    });
    const twoInstances = async () => {
        told.length = 0;
        await Promise.all([tick(), tick()]);
        return told.filter((line) => userIds.some((id, index) => line === `push ${id}` || line === `telegram ${990000000 + index}`));
    };
    const pass = (minutes) => pool.query(
        `UPDATE chat_mentions SET ladder_at = ladder_at - make_interval(mins => $2) WHERE message_id = $1`, [message.id, minutes]);

    assert.deepEqual(await twoInstances(), [], 'nothing before the first interval');
    await pass(6);
    assert.deepEqual(await twoInstances(), [`push ${unread}`], 'a muted chat still repeats; readers and people who left do not');
    assert.deepEqual(await twoInstances(), [], 'the Telegram interval starts at the repeat');
    await pass(11);
    assert.deepEqual(await twoInstances(), ['telegram 990000001']);
    await pass(600);
    assert.deepEqual(await twoInstances(), [], 'the ladder ends after Telegram');

    await pool.query('UPDATE chat_mentions SET ladder_step = 0, ladder_at = NOW() - INTERVAL \'2 days\' WHERE message_id = $1 AND user_id <> $2', [message.id, ordinary]);
    assert.deepEqual(await twoInstances(), [], 'a step found a day late is closed silently');
});
