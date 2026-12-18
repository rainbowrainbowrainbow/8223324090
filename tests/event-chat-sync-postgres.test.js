'use strict';

// Runs the real backfill query and the real syncBookingChatMembers against PostgreSQL, because the
// fake db in event-chat-sync.test.js never executes the SQL. Uses TEMP tables on one connection, so
// nothing outside the session is touched. Skipped unless EVENT_CHAT_TEST_DATABASE_URL points at a
// disposable loopback database (set REQUIRE_EVENT_CHAT_POSTGRES_TESTS=1 to make a missing URL fail).

const test = require('node:test');
const assert = require('node:assert/strict');
const { assertSafeTestDatabaseUrl } = require('../scripts/test-db-safety');
const config = require('../config/eventChat');
const { runEventChatSync, findBackfillEvents } = require('../services/eventChatSync');

const url = String(process.env.EVENT_CHAT_TEST_DATABASE_URL || '').trim();
const required = process.env.REQUIRE_EVENT_CHAT_POSTGRES_TESTS === '1';
const NOW = new Date('2026-12-17T07:00:00Z');

const SCHEMA = `
    CREATE TEMP TABLE users (id integer PRIMARY KEY, is_active boolean DEFAULT true);
    CREATE TEMP TABLE employee_profiles (user_id integer, staff_id integer, is_active boolean DEFAULT true);
    CREATE TEMP TABLE bookings (id text PRIMARY KEY, date text, status text, linked_to text, line_id text, second_animator text);
    CREATE TEMP TABLE chat_channels (id serial PRIMARY KEY, slug text UNIQUE, name text, description text, is_default boolean,
        type text, linked_entity_type text, linked_entity_key text, is_archived boolean DEFAULT false,
        created_by integer, updated_at timestamptz DEFAULT now());
    CREATE TEMP TABLE chat_channel_members (channel_id integer, user_id integer, managed_by text, PRIMARY KEY (channel_id, user_id));
`;

test('event chat backfill against real PostgreSQL', { skip: !url && !required ? 'EVENT_CHAT_TEST_DATABASE_URL is not set' : false }, async (t) => {
    assert.ok(url, 'EVENT_CHAT_TEST_DATABASE_URL is required');
    const target = assertSafeTestDatabaseUrl(url, process.env);
    assert.ok(target.isLocal, 'needs a loopback disposable database');
    const { Client } = require('pg');
    const client = new Client({ connectionString: url, ssl: false });
    await client.connect();
    t.after(() => client.end());
    await client.query(SCHEMA);
    const db = { query: (sql, params) => client.query(sql, params), connect: async () => ({ query: (sql, params) => client.query(sql, params), release() {} }) };

    const day = '2026-12-20';
    const staffUser = 100;
    await client.query('INSERT INTO users (id) SELECT generate_series(100, 130)');
    await client.query('INSERT INTO employee_profiles (user_id, staff_id) SELECT g, g FROM generate_series(100, 130) g');
    // 12 bookings at the front: staff joined by hand (managed_by NULL) in 6, archived chat in 6.
    for (let i = 0; i < 12; i += 1) {
        const id = `a${String(i).padStart(2, '0')}`;
        await client.query('INSERT INTO bookings (id, date, status, line_id) VALUES ($1, $2, $3, $4)', [id, '2026-12-18', 'confirmed', String(staffUser + i)]);
        const archived = i >= 6;
        const channel = await client.query(
            `INSERT INTO chat_channels (slug, name, description, is_default, type, linked_entity_type, linked_entity_key, is_archived)
             VALUES ($1, $1, '', false, 'booking', 'booking', $2, $3) RETURNING id`,
            [`event-2026-12-18-${id}`, id, archived]
        );
        if (!archived) await client.query('INSERT INTO chat_channel_members (channel_id, user_id, managed_by) VALUES ($1, $2, NULL)', [channel.rows[0].id, staffUser + i]);
    }
    // A later booking that really needs a chat, plus a cancelled one that must be ignored.
    await client.query('INSERT INTO bookings (id, date, status, line_id) VALUES ($1, $2, $3, $4), ($5, $2, $6, $7)', ['z-later', day, 'confirmed', '120', 'z-cancelled', 'cancelled', '121']);

    const rows = await findBackfillEvents(db, NOW);
    assert.deepEqual(rows.map((row) => row.id), ['z-later'], 'hand-added staff and archived chats do not match; cancelled is ignored');

    const stats = await runEventChatSync(db, { now: NOW, enabled: true, failures: new Map() });
    assert.equal(stats.backfilled, 1);
    const chat = await client.query("SELECT id, is_archived FROM chat_channels WHERE linked_entity_key = 'z-later'");
    assert.equal(chat.rows.length, 1);
    const members = await client.query('SELECT user_id, managed_by FROM chat_channel_members WHERE channel_id = $1', [chat.rows[0].id]);
    assert.deepEqual(members.rows, [{ user_id: 120, managed_by: config.MEMBER_MANAGED_BY }]);
    assert.equal((await client.query("SELECT count(*)::int AS n FROM chat_channels WHERE linked_entity_key LIKE 'a%' AND is_archived")).rows[0].n, 6, 'archived chats stay archived');
    assert.equal((await client.query("SELECT count(*)::int AS n FROM chat_channel_members WHERE managed_by IS NULL")).rows[0].n, 6, 'hand-added members stay as they were');

    const again = await runEventChatSync(db, { now: NOW, enabled: true, failures: new Map() });
    assert.equal(again.backfilled, 0, 'a second tick finds nothing to do');
});
