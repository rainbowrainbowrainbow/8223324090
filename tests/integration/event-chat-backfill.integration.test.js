'use strict';

// Real-PostgreSQL contract for the event chat sync (scheduler job checkEventChats): the migrated
// schema, the real findRecentEvents / findBackfillEvents SQL and the real syncBookingChatMembers.
// Run by scripts/run-isolated-postgres-tests.js (modes `my-day` and `event-chat`), which sets
// RUN_EVENT_CHAT_BACKFILL_INTEGRATION=true. Under the runner (REQUIRE_ISOLATED_TEST_TARGET=true) a
// missing flag or database FAILS instead of skipping, so CI cannot pass by skipping.
// All fixtures use the `egpg-` id prefix and dates in 2031, so other suites sharing the database
// cannot crowd out the per-tick cap or leak into the assertions.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');
const config = require('../../config/eventChat');
const { runEventChatSync, findRecentEvents, findBackfillEvents } = require('../../services/eventChatSync');

const underRunner = process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';
const flagOn = process.env.RUN_EVENT_CHAT_BACKFILL_INTEGRATION === 'true';
const NOW = new Date('2031-03-01T07:00:00Z');
const OLD = new Date(NOW.getTime() - 3 * 24 * 60 * 60 * 1000);
const RECENT = new Date(NOW.getTime() - 5 * 60 * 1000);
const ids = (rows) => rows.map((row) => row.id).filter((id) => id.startsWith('egpg-')).sort();

test('event chat sync and backfill on the migrated PostgreSQL schema', { skip: !underRunner && !flagOn }, async (t) => {
    assert.ok(flagOn, 'RUN_EVENT_CHAT_BACKFILL_INTEGRATION must be true under the isolated runner');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    assertSafeIsolatedTestUrl(process.env.TEST_URL || process.env.TEST_DATABASE_URL);
    // The runner passes a local database as PGHOST/PGDATABASE/... with an empty DATABASE_URL; pg reads those.
    assert.ok(process.env.DATABASE_URL || process.env.PGDATABASE, 'DATABASE_URL or PGDATABASE is required');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    const suffix = Date.now().toString(36);
    const userIds = [];
    const staffIds = [];
    const cleanup = async () => {
        try {
            await pool.query("DELETE FROM chat_channels WHERE linked_entity_key LIKE 'egpg-%' OR slug LIKE 'event-2031-%egpg-%'");
            await pool.query("DELETE FROM bookings WHERE id LIKE 'egpg-%'");
            if (userIds.length) await pool.query('DELETE FROM employee_profiles WHERE user_id = ANY($1::int[])', [userIds]);
            if (staffIds.length) await pool.query('DELETE FROM staff WHERE id = ANY($1::int[])', [staffIds]);
            if (userIds.length) await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [userIds]);
        } catch (err) {
            console.warn(`event chat fixture cleanup failed: ${err.message}`);
        }
        await pool.end();
    };
    t.after(cleanup);

    let seq = 0;
    const makeStaff = async () => {
        seq += 1;
        const user = await pool.query(
            `INSERT INTO users (username, name, password_hash, role) VALUES ($1, $2, 'unused-fixture', 'animator') RETURNING id`,
            [`egpg_${suffix}_${seq}`, `EGPG ${seq}`]);
        const staff = await pool.query(
            `INSERT INTO staff (name, department, position) VALUES ($1, 'animation', 'animator') RETURNING id`, [`EGPG ${seq}`]);
        userIds.push(user.rows[0].id);
        staffIds.push(staff.rows[0].id);
        await pool.query(
            `INSERT INTO employee_profiles (user_id, staff_id, full_name, role, department, is_active)
             VALUES ($1, $2, $3, 'employee', 'animation', true)
             ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO UPDATE SET staff_id = EXCLUDED.staff_id, is_active = true`,
            [user.rows[0].id, staff.rows[0].id, `EGPG ${seq}`]);
        return { userId: user.rows[0].id, staffId: staff.rows[0].id };
    };
    const addBooking = async (id, date, staff, at, status = 'confirmed') => {
        await pool.query(
            `INSERT INTO bookings (id, date, time, line_id, status, room, room_resource_id, created_at, updated_at)
             VALUES ($1, $2, '12:00', $3, $4, 'EGPG room', 'egpg-room', $5, $5)`,
            [id, date, String(staff.staffId), status, at]);
    };
    const addChannel = async (id, date, { archived, key = id, type = 'booking' }) => {
        const res = await pool.query(
            `INSERT INTO chat_channels (slug, name, description, is_default, type, linked_entity_type, linked_entity_key, is_archived)
             VALUES ($1, $1, '', false, 'booking', $2, $3, $4) RETURNING id`,
            [`event-${date}-${id}`, type, key, archived]);
        return res.rows[0].id;
    };

    // Old bookings (outside the 20-minute recent window), so they only go through the backfill.
    // 6 with staff who joined by hand (managed_by NULL) and 6 with an archived chat, all ahead of the real one.
    for (let i = 0; i < 12; i += 1) {
        const id = `egpg-a${String(i).padStart(2, '0')}`;
        const staff = await makeStaff();
        await addBooking(id, '2031-03-02', staff, OLD);
        if (i < 6) {
            const channelId = await addChannel(id, '2031-03-02', { archived: false });
            await pool.query('INSERT INTO chat_channel_members (channel_id, user_id, managed_by) VALUES ($1, $2, NULL)', [channelId, staff.userId]);
        } else {
            await addChannel(id, '2031-03-02', { archived: true });
        }
    }
    // Legacy: archived channel that owns the event slug but has no linked_entity_key.
    const legacyStaff = await makeStaff();
    await addBooking('egpg-legacy', '2031-03-03', legacyStaff, OLD);
    const legacyChannel = await addChannel('egpg-legacy', '2031-03-03', { archived: true, key: null });
    // Bookings without any chat: an old one, a freshly edited one and a cancelled one. The manager decides,
    // so the job must leave all three alone.
    const laterStaff = await makeStaff();
    await addBooking('egpg-z-later', '2031-03-06', laterStaff, OLD);
    const recentStaff = await makeStaff();
    await addBooking('egpg-z-recent', '2031-03-07', recentStaff, RECENT);
    // Existing chats that lack a staff member: an old booking (backfill) and a freshly edited one (recent pass).
    const chatOldStaff = await makeStaff();
    await addBooking('egpg-y-old', '2031-03-04', chatOldStaff, OLD);
    await addChannel('egpg-y-old', '2031-03-04', { archived: false });
    const chatRecentStaff = await makeStaff();
    await addBooking('egpg-y-recent', '2031-03-05', chatRecentStaff, RECENT);
    await addChannel('egpg-y-recent', '2031-03-05', { archived: false });
    await addBooking('egpg-z-cancelled', '2031-03-08', await makeStaff(), OLD, 'cancelled');

    // Pass 1 looks only at the recently edited booking with a chat; the backfill finds both chats that lack
    // staff and skips bookings without a chat, hand-added staff, archived chats and the cancelled booking.
    assert.deepEqual(ids(await findRecentEvents(pool, NOW)), ['egpg-y-recent']);
    assert.deepEqual(ids(await findBackfillEvents(pool, NOW)), ['egpg-y-old', 'egpg-y-recent']);

    const broadcasts = [];
    const stats = await runEventChatSync(pool, {
        now: NOW, enabled: true, failures: new Map(), broadcast: async (notice) => { broadcasts.push(notice); }
    });
    assert.equal(stats.failed, 0);
    assert.ok(stats.synced >= 2);

    for (const [id, staff] of [['egpg-y-old', chatOldStaff], ['egpg-y-recent', chatRecentStaff]]) {
        const chat = await pool.query("SELECT id, is_archived FROM chat_channels WHERE linked_entity_key = $1", [id]);
        assert.equal(chat.rows.length, 1, `${id} keeps its one chat`);
        assert.equal(chat.rows[0].is_archived, false);
        const members = await pool.query('SELECT user_id, managed_by FROM chat_channel_members WHERE channel_id = $1', [chat.rows[0].id]);
        assert.deepEqual(members.rows, [{ user_id: staff.userId, managed_by: config.MEMBER_MANAGED_BY }]);
    }
    const chatless = await pool.query("SELECT count(*)::int AS n FROM chat_channels WHERE linked_entity_key LIKE 'egpg-z-%' OR slug LIKE 'event-2031-%egpg-z-%'");
    assert.equal(chatless.rows[0].n, 0, 'a booking without a chat does not get one');
    const archived = await pool.query("SELECT count(*)::int AS n FROM chat_channels WHERE linked_entity_key LIKE 'egpg-a%' AND is_archived");
    assert.equal(archived.rows[0].n, 6, 'archived chats stay archived');
    const handAdded = await pool.query(
        `SELECT count(*)::int AS n FROM chat_channel_members m JOIN chat_channels c ON c.id = m.channel_id
          WHERE c.linked_entity_key LIKE 'egpg-a%' AND m.managed_by IS NULL`);
    assert.equal(handAdded.rows[0].n, 6, 'hand-added members stay as they were');
    const legacy = await pool.query('SELECT is_archived, linked_entity_key FROM chat_channels WHERE id = $1', [legacyChannel]);
    assert.deepEqual(legacy.rows, [{ is_archived: true, linked_entity_key: null }], 'legacy archived slug is left alone');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM chat_channel_members WHERE channel_id = $1', [legacyChannel])).rows[0].n, 0);
    const cancelled = await pool.query("SELECT count(*)::int AS n FROM chat_channels WHERE linked_entity_key = 'egpg-z-cancelled' OR slug LIKE '%egpg-z-cancelled'");
    assert.equal(cancelled.rows[0].n, 0, 'a cancelled booking gets no chat');

    // Only the freshly edited booking tells its chat about the change; the backfill is silent.
    const notices = await pool.query(
        `SELECT c.linked_entity_key AS key FROM chat_messages m JOIN chat_channels c ON c.id = m.channel_id
          WHERE c.linked_entity_key LIKE 'egpg-%' OR c.slug LIKE 'event-2031-%egpg-%'`);
    assert.deepEqual(notices.rows, [{ key: 'egpg-y-recent' }]);
    assert.equal(broadcasts.length, 1);

    // Following ticks: nothing in the fixture matches any more, so the backfill cannot loop.
    for (let tick = 0; tick < 2; tick += 1) {
        assert.deepEqual(ids(await findBackfillEvents(pool, NOW)), [], `tick ${tick + 2}: nothing matches`);
        await runEventChatSync(pool, { now: NOW, enabled: true, failures: new Map() });
    }
    const total = await pool.query("SELECT count(*)::int AS n FROM chat_channels WHERE linked_entity_key LIKE 'egpg-%'");
    assert.equal(total.rows[0].n, 14, '12 old + y-old + y-recent, the job never adds a chat');

    // Migration 502 archives only the chats the job used to create. It has no fixture filter, so it runs
    // inside a rolled back transaction and other suites on this database keep their rows.
    const archiveSql = fs.readFileSync(path.join(__dirname, '../../db/migrations/502_archive_auto_event_chats.sql'), 'utf8');
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(
            `INSERT INTO chat_channels (slug, name, description, type, linked_booking_id)
             VALUES ('event-2031-manual-egpg-y-old', 'EGPG manual', '', 'booking', 'egpg-y-old')`);
        await client.query(
            `INSERT INTO chat_channels (slug, name, description, type, linked_entity_type, linked_entity_key)
             VALUES ('event-2031-other-egpg-other', 'EGPG other', '', 'general', 'egpg_other', 'egpg-other')`);
        const before = await client.query("SELECT count(*)::int AS n FROM chat_messages WHERE channel_id IN (SELECT id FROM chat_channels WHERE linked_entity_key LIKE 'egpg-%')");
        await client.query(archiveSql);
        const state = await client.query(
            `SELECT COALESCE(linked_booking_id::text, linked_entity_key) AS key, linked_booking_id IS NOT NULL AS manual, is_archived
               FROM chat_channels WHERE linked_entity_key LIKE 'egpg-%' OR linked_booking_id::text LIKE 'egpg-%'`);
        const active = state.rows.filter((row) => row.is_archived !== true).map((row) => [row.key, row.manual]).sort();
        assert.deepEqual(active, [['egpg-other', false], ['egpg-y-old', true]], 'only the manager chat and the other chat stay active');
        assert.equal(state.rows.length, 16, 'no chat is deleted');
        const after = await client.query("SELECT count(*)::int AS n FROM chat_messages WHERE channel_id IN (SELECT id FROM chat_channels WHERE linked_entity_key LIKE 'egpg-%')");
        assert.deepEqual(after.rows, before.rows, 'messages stay');
        assert.deepEqual(ids(await findRecentEvents(client, NOW)), [], 'the job has nothing left to keep');
        assert.equal((await client.query(archiveSql)).rowCount, 0, 'a second run changes nothing');
    } finally {
        await client.query('ROLLBACK');
        client.release();
    }
});
