'use strict';

// Messages in the search of the whole CRM: only from the person's own chats. Running app and real PostgreSQL.
// Spec: docs/specs/chat-global-search.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { MAX_RUNNING } = require('../../services/globalMessageSearch');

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
        const found = await api(person, 'GET', '/api/search/messages?q=' + encodeURIComponent(query), undefined, context);
        assert.equal(found.status, 200, JSON.stringify(found.data));
        return found.data.messages;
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
        const elsewhere = await api(f.root, 'GET', '/api/search/messages?businessContext=dar&q=SYNTHHERON', undefined, 'dar');
        assert.deepEqual(elsewhere.data?.messages || [], []);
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

    await t.test('a slow chat holds back nothing and is stopped', async () => {
        const hall = await newChannel([manager, waiter]);
        await write(hall, manager, 'SYNTHSWAN');
        // Nobody can read chat_messages meanwhile: the slowest chat there can be.
        const lock = await db.connect();
        try {
            await lock.query('BEGIN');
            await lock.query('LOCK TABLE chat_messages IN ACCESS EXCLUSIVE MODE');
            const slow = api(waiter, 'GET', '/api/search/messages?q=SYNTHSWAN');
            const started = Date.now();
            const rest = await api(waiter, 'GET', '/api/search?q=SYNTHSWAN');
            assert.equal(rest.status, 200);
            assert.equal(rest.data.results.messages, undefined);
            assert.ok(Date.now() - started < 3000, 'the rest does not wait');
            assert.equal((await slow).status, 504);
            assert.ok(Date.now() - started < 10000, 'stopped by the database');
        } finally {
            await lock.query('ROLLBACK');
            lock.release();
        }
        assert.equal((await find(waiter, 'SYNTHSWAN')).length, 1, 'and it works again');
    });

    await t.test('many searches at once take a few connections, and the rest of the CRM answers', async () => {
        const lock = await db.connect();
        try {
            await lock.query('BEGIN');
            await lock.query('LOCK TABLE chat_messages IN ACCESS EXCLUSIVE MODE');
            const many = Promise.all(Array.from({ length: 30 }, () => api(waiter, 'GET', '/api/search/messages?q=SYNTHSWAN')));
            await new Promise(resolve => setTimeout(resolve, 1000));
            const { rows: [{ busy }] } = await db.query(
                "SELECT COUNT(*)::int AS busy FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%SELECT cm.%'");
            assert.equal(busy, MAX_RUNNING);
            const started = Date.now();
            assert.equal((await api(waiter, 'GET', '/api/search?q=SYNTHSWAN')).status, 200);
            assert.ok(Date.now() - started < 1000, 'the main search does not wait for a connection');
            const statuses = (await many).map(answer => answer.status);
            assert.equal(statuses.filter(status => status === 504).length, MAX_RUNNING);
            assert.equal(statuses.filter(status => status === 503).length, 30 - MAX_RUNNING, 'the others are told soon');
        } finally {
            await lock.query('ROLLBACK');
            lock.release();
        }
        const after = await Promise.all(Array.from({ length: 12 }, () => find(waiter, 'SYNTHSWAN')));
        assert.ok(after.every(hits => hits.length === 1), 'every place is free again, and a short queue is not refused');
    });
});
