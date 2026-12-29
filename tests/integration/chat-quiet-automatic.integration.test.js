'use strict';

// Automatic messages of the CRM in shared chats do not count as unread and ring no phone; people do.
// Running app and real PostgreSQL. Spec: docs/specs/chat-quiet-automatic.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('automatic messages of shared chats', { skip: !enabled }, async t => {
    const f = await createParkWorkFixture(['manager', 'waiter']);
    const { db, api } = f;
    const [manager, waiter] = f.actors;
    const chat = require('../../services/chatService');
    const { pool } = require('../../db');
    t.after(async () => { await db.end(); await pool.end(); });
    let number = 0;
    const newChannel = async (extra = {}) => {
        const { rows: [channel] } = await db.query(
            `INSERT INTO chat_channels (slug, name, is_default, type, is_dm, dm_user_ids) VALUES ($1, 'Synthetic quiet', false, $2, $3, $4) RETURNING id`,
            [`quiet-${f.suffix}-${++number}`, extra.type || 'public', extra.dm === true, extra.dm ? [manager.id, waiter.id] : null]);
        for (const person of [manager, waiter]) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [channel.id, person.id]);
        return Number(channel.id);
    };
    const system = Number((await db.query(
        `INSERT INTO users (username, password_hash, name, role) VALUES ('system', 'x', 'CRM', 'user')
         ON CONFLICT (username) DO UPDATE SET username = EXCLUDED.username RETURNING id`)).rows[0].id);
    const write = async (channel, userId, content, { bot = false, metadata = null } = {}) => (await db.query(
        `INSERT INTO chat_messages (channel_id, user_id, seq, content, is_bot, metadata)
         VALUES ($1, $2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM chat_messages WHERE channel_id = $1), $3, $4, $5) RETURNING *`,
        [channel, userId, content, bot, metadata])).rows[0];
    // The list («Непрочитані») and the badge must always say the same.
    const unread = async (person, channel) => {
        const list = (await api(person, 'GET', '/api/chat/channels')).data.find(row => Number(row.id) === channel);
        const badge = (await api(person, 'GET', '/api/chat/unread')).data;
        if (list.listed) assert.equal(badge.channels[channel], list.unreadCount);
        return list.unreadCount;
    };

    await t.test('both ways the CRM writes: by a rule and by a bot; only a person counts', async () => {
        const channel = await newChannel();
        await write(channel, system, 'SYNTHETIC new booking');
        await chat.sendBotMessage(channel, 'SYNTHETIC payment');
        assert.equal(await unread(waiter, channel), 0);
        await write(channel, manager.id, 'SYNTHETIC from a person');
        await chat.sendBotMessage(channel, 'SYNTHETIC change');
        assert.equal(await unread(waiter, channel), 1);
        const read = (await api(waiter, 'GET', `/api/chat/channels/${channel}/messages`)).data;
        assert.deepEqual(read.map(message => message.automatic === true), [true, true, false, true], 'the page gets the same answer');
    });

    await t.test('a mention of this very person counts, for nobody else', async () => {
        const channel = await newChannel();
        const message = await write(channel, system, 'SYNTHETIC for one');
        await db.query('INSERT INTO chat_mentions (message_id, user_id) VALUES ($1, $2)', [message.id, waiter.id]);
        assert.deepEqual([await unread(waiter, channel), await unread(manager, channel)], [1, 0]);
    });

    await t.test('personal chats, personal cards and answers of the assistant count as before', async () => {
        const dm = await newChannel({ dm: true });
        await write(dm, system, 'SYNTHETIC in person', { bot: true });
        assert.equal(await unread(waiter, dm), 1);
        const channel = await newChannel();
        await write(channel, system, 'SYNTHETIC card', { bot: true, metadata: { personalCard: { id: 1, kind: 'announcement' } } });
        await write(channel, system, 'SYNTHETIC answer', { bot: true, metadata: { source: 'assistant' } });
        assert.equal(await unread(waiter, channel), 2);
    });

    await t.test('reading and deleting keep the count right', async () => {
        const channel = await newChannel();
        const auto = await chat.sendBotMessage(channel, 'SYNTHETIC auto');
        const human = await write(channel, manager.id, 'SYNTHETIC human');
        await chat.deleteMessage(auto.id, null, true);
        assert.equal(await unread(waiter, channel), 1);
        await api(waiter, 'PUT', `/api/chat/channels/${channel}/read`, { seq: human.seq });
        await chat.sendBotMessage(channel, 'SYNTHETIC later');
        assert.equal(await unread(waiter, channel), 0);
    });
});
