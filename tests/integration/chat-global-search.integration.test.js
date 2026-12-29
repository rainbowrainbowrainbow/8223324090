'use strict';

// Messages in the search of the whole CRM: only from the person's own chats. Running app and real PostgreSQL.
// Spec: docs/specs/chat-global-search.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('messages in the global search', { skip: !enabled }, async t => {
    const f = await createParkWorkFixture(['manager', 'waiter', 'cook']);
    const { db, api } = f;
    const [manager, waiter, cook] = f.actors;
    t.after(() => db.end());
    let number = 0;
    const newChannel = async (members, { name = 'Synthetic hall', dm = false, archived = false } = {}) => {
        const { rows: [channel] } = await db.query(
            `INSERT INTO chat_channels (slug, name, is_default, type, is_dm, dm_user_ids, is_archived) VALUES ($1, $2, false, $3, $4, $5, $6) RETURNING id`,
            [`find-${f.suffix}-${++number}`, name, dm ? 'dm' : 'public', dm, dm ? members.map(person => person.id) : null, archived]);
        for (const person of members) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [channel.id, person.id]);
        return Number(channel.id);
    };
    const write = async (channel, person, content, { bot = false, root = null, deleted = false, planned = false } = {}) => (await db.query(
        `INSERT INTO chat_messages (channel_id, user_id, seq, content, is_bot, thread_root_id, deleted_at, is_scheduled)
         VALUES ($1, $2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM chat_messages WHERE channel_id = $1), $3, $4, $5, CASE WHEN $6::boolean THEN NOW() END, $7) RETURNING id, seq`,
        [channel, person.id, content, bot, root, deleted, planned])).rows[0];
    const find = async (person, query, context) => {
        const found = await api(person, 'GET', '/api/search?limit=10&q=' + encodeURIComponent(query), undefined, context);
        assert.equal(found.status, 200, JSON.stringify(found.data));
        return found.data.results.messages;
    };
    const word = 'SYNTHFLAMINGO';

    await t.test('finds what a person wrote in an own chat, and strangers find nothing', async () => {
        const hall = await newChannel([manager, waiter]);
        const text = `${'long beginning '.repeat(10)}${word} one ${'long end '.repeat(30)}`;
        const message = await write(hall, manager, text);
        const [hit, ...rest] = await find(waiter, word.toLowerCase());
        assert.deepEqual(rest, []);
        assert.equal(hit.type, 'message');
        assert.equal(hit.id, message.id);
        assert.match(hit.title, new RegExp(`^….*${word}.*…$`));
        assert.match(hit.subtitle, /^Synthetic work manager · Synthetic hall · /);
        assert.equal(hit.href, `/chat?channelId=${hall}&messageId=${message.id}&seq=${message.seq}`);
        assert.deepEqual(await find(cook, word), [], 'not a member');
        await db.query('DELETE FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [hall, waiter.id]);
        assert.deepEqual(await find(waiter, word), [], 'left the chat');
    });

    await t.test('a personal chat is called by the other person; a third one never finds it', async () => {
        const dm = await newChannel([manager, waiter], { name: 'dm-technical', dm: true });
        await write(dm, waiter, 'SYNTHPELICAN in person');
        assert.match((await find(manager, 'SYNTHPELICAN'))[0].subtitle, /Особисті: Synthetic work waiter/);
        assert.match((await find(waiter, 'SYNTHPELICAN'))[0].subtitle, /Особисті: Synthetic work manager/);
        assert.deepEqual(await find(cook, 'SYNTHPELICAN'), []);
    });

    await t.test('no deleted, planned, automatic and archived messages, no limited cards, no other business', async () => {
        const hall = await newChannel([manager, waiter]);
        await write(hall, manager, 'SYNTHHERON deleted', { deleted: true });
        await write(hall, manager, 'SYNTHHERON planned', { planned: true });
        await write(hall, manager, 'SYNTHHERON automatic', { bot: true });
        await write(await newChannel([manager, waiter], { archived: true }), manager, 'SYNTHHERON archived');
        const limited = await write(hall, manager, 'SYNTHHERON for one');
        await db.query("INSERT INTO chat_record_cards (message_id, kind, record_id, limited) VALUES ($1, 'cleaning', '1', true)", [limited.id]);
        await db.query('INSERT INTO chat_record_card_people (message_id, user_id) VALUES ($1, $2)', [limited.id, waiter.id]);
        const reply = await write(hall, waiter, 'SYNTHHERON reply', { root: limited.id });
        const seen = (await find(waiter, 'SYNTHHERON'));
        assert.deepEqual(seen.map(hit => hit.id), [reply.id, limited.id]);
        assert.match(seen[0].href, new RegExp(`threadRootId=${limited.id}$`));
        assert.deepEqual(await find(manager, 'SYNTHHERON'), [], 'the card and its thread are not for this person');
        const elsewhere = await api(f.root, 'GET', '/api/search?businessContext=dar&q=SYNTHHERON', undefined, 'dar');
        assert.deepEqual(elsewhere.data?.results?.messages || [], []);
    });

    await t.test('five newest, and signs of a pattern are ordinary letters', async () => {
        const hall = await newChannel([manager, waiter]);
        for (let i = 1; i <= 7; i += 1) {
            const { id } = await write(hall, manager, `SYNTHSTORK ${i}`);
            await db.query('UPDATE chat_messages SET created_at = NOW() + make_interval(secs => $2) WHERE id = $1', [id, i]);
        }
        assert.deepEqual((await find(waiter, 'SYNTHSTORK')).map(hit => hit.title), [7, 6, 5, 4, 3].map(i => `SYNTHSTORK ${i}`));
        assert.deepEqual(await find(waiter, 'SYNTH%STORK'), []);
    });
});
