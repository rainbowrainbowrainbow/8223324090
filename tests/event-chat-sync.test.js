'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runEventChatSync, kyivDate, findBackfillEvents } = require('../services/eventChatSync');
const config = require('../config/eventChat');

const NOW = new Date('2026-12-17T07:00:00Z');

function makeDb(rows, backfillRows = []) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push({ sql, params });
            return { rows: /event-chat-backfill/.test(sql) ? backfillRows : rows };
        }
    };
}

const event = (over = {}) => {
    const row = { id: 'B1', date: '2026-12-20', staff_ids: [1, 2], managed_ids: [1, 2], has_channel: true, has_archived: false, ...over };
    return { member_ids: row.managed_ids, ...row };
};

test('the rollback switch is on by default and, when off, nothing is queried', async () => {
    assert.equal(config.EVENT_CHAT_ENABLED, true);
    const db = makeDb([event({ managed_ids: [] })]);
    const stats = await runEventChatSync(db, { now: NOW, enabled: false, sync: async () => { throw new Error('must not run'); } });
    assert.deepEqual(stats, { checked: 0, synced: 0, failed: 0, backfilled: 0 });
    assert.equal(db.calls.length, 0);
});

test('only events whose staff differ from the managed members are synced', async () => {
    const synced = [];
    const db = makeDb([
        event({ id: 'same' }),
        event({ id: 'changed', staff_ids: [1, 3], managed_ids: [1, 2] }),
        event({ id: 'new', staff_ids: [4], managed_ids: [], has_channel: false }),
        event({ id: 'no-staff-no-chat', staff_ids: [], managed_ids: [], has_channel: false }),
        event({ id: 'staff-left', staff_ids: [], managed_ids: [2], has_channel: true })
    ]);
    const stats = await runEventChatSync(db, { now: NOW, sync: async (args) => { synced.push(args); } });
    assert.deepEqual(synced.map((s) => s.bookingId), ['changed', 'new', 'staff-left']);
    assert.deepEqual(synced[1].staffUserIds, [4]);
    assert.deepEqual(stats, { checked: 5, synced: 3, failed: 0, backfilled: 0 });
});

test('one failing event does not stop the others and is counted', async () => {
    const synced = [];
    const db = makeDb([event({ id: 'a', staff_ids: [9] }), event({ id: 'b', staff_ids: [8] })]);
    const stats = await runEventChatSync(db, {
        now: NOW,
        sync: async (args) => { if (args.bookingId === 'a') throw new Error('boom'); synced.push(args.bookingId); }
    });
    assert.deepEqual(synced, ['b']);
    assert.equal(stats.failed, 1);
    assert.equal(stats.synced, 1);
});

test('a tick syncs at most MAX_PER_TICK events', async () => {
    const rows = Array.from({ length: config.MAX_PER_TICK + 10 }, (_, i) => event({ id: `E${i}`, staff_ids: [7], managed_ids: [] }));
    let count = 0;
    const stats = await runEventChatSync(makeDb(rows), { now: NOW, sync: async () => { count += 1; } });
    assert.equal(count, config.MAX_PER_TICK);
    assert.equal(stats.synced, config.MAX_PER_TICK);
});

test('the query only looks at recent changes, never writes, and maps staff like booking visibility', async () => {
    const db = makeDb([]);
    await runEventChatSync(db, { now: NOW, sync: async () => {} });
    const { sql, params } = db.calls[0];
    assert.doesNotMatch(sql, /event-chat-backfill/);
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE)\b/);
    assert.match(sql, /x\.line_id = ep\.staff_id::text OR x\.second_animator = ep\.staff_id::text/);
    assert.match(sql, /NOT IN \('cancelled', 'canceled', 'deleted'\)/);
    assert.equal(params[0], '2026-12-17');
    assert.equal(new Date(params[4]).toISOString(), new Date(NOW.getTime() - config.RECENT_CHANGE_MINUTES * 60000).toISOString());
    assert.equal(params[2], 'event_staff');
    assert.equal(kyivDate(new Date('2026-12-17T23:30:00Z')), '2026-12-18');
});

test('backfill creates chats for upcoming bookings silently, within the shared per-tick budget', async () => {
    const synced = [];
    const backfillRows = Array.from({ length: config.MAX_PER_TICK + 10 }, (_, i) => event({ id: `old${i}`, staff_ids: [5], managed_ids: [], has_channel: false }));
    const db = makeDb([event({ id: 'recent', staff_ids: [3], managed_ids: [] })], backfillRows);
    const stats = await runEventChatSync(db, { now: NOW, broadcast: async () => {}, sync: async (args) => { synced.push(args); } });
    assert.equal(synced.length, 1 + config.BACKFILL_MAX_PER_TICK, 'one recent + backfill capped at BACKFILL_MAX_PER_TICK');
    assert.equal(config.BACKFILL_MAX_PER_TICK, 10);
    assert.equal(synced[0].bookingId, 'recent');
    assert.equal(synced[0].silent, false);
    assert.ok(typeof synced[0].broadcast === 'function', 'recent pass keeps its member notice');
    for (const call of synced.slice(1)) {
        assert.equal(call.silent, true);
        assert.equal(call.broadcast, null, 'backfill never broadcasts');
    }
    assert.equal(stats.backfilled, config.BACKFILL_MAX_PER_TICK);
});

test('backfill is skipped when the recent pass used the whole budget or the switch is off', async () => {
    const recent = Array.from({ length: config.MAX_PER_TICK }, (_, i) => event({ id: `r${i}`, staff_ids: [1], managed_ids: [] }));
    const full = makeDb(recent, [event({ id: 'old', staff_ids: [2], managed_ids: [], has_channel: false })]);
    await runEventChatSync(full, { now: NOW, sync: async () => {} });
    assert.ok(!full.calls.some((c) => /event-chat-backfill/.test(c.sql)));
    const off = makeDb([], []);
    await runEventChatSync(off, { now: NOW, backfill: false, sync: async () => {} });
    assert.ok(!off.calls.some((c) => /event-chat-backfill/.test(c.sql)));
    assert.equal(config.BACKFILL_ENABLED, true);
});

test('backfill rows already in sync are not synced again (idempotent)', async () => {
    const synced = [];
    const db = makeDb([], [event({ id: 'done' }), event({ id: 'todo', staff_ids: [4], managed_ids: [], has_channel: false })]);
    await runEventChatSync(db, { now: NOW, sync: async (a) => { synced.push(a.bookingId); } });
    assert.deepEqual(synced, ['todo']);
});

test('the backfill query is read-only, bounded, skips cancelled bookings and uses the lookahead window', async () => {
    const db = makeDb([], []);
    await findBackfillEvents(db, NOW, 7);
    const { sql, params } = db.calls[0];
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE)\b/);
    assert.match(sql, /NOT IN \('cancelled', 'canceled', 'deleted'\)/);
    assert.match(sql, /b\.linked_to IS NULL/);
    assert.match(sql, /linked_entity_type = 'booking' AND c\.linked_entity_key = r\.id/);
    assert.deepEqual(params, ['2026-12-17', kyivDate(new Date(NOW.getTime() + config.LOOKAHEAD_DAYS * 86400000)), 'event_staff', 7, []]);
});

test('silent membership sync creates the chat and adds members without a notice message', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'services/bookingChatMembership.js'), 'utf8');
    assert.match(src, /silent = false/);
    assert.match(src, /&& !created && !silent\)/);
});

test('the sync never touches booking files and the migration is additive', () => {
    const root = path.join(__dirname, '..');
    const src = fs.readFileSync(path.join(root, 'services/eventChatSync.js'), 'utf8') + fs.readFileSync(path.join(root, 'services/bookingChatMembership.js'), 'utf8');
    assert.doesNotMatch(src, /UPDATE bookings|INSERT INTO bookings|DELETE FROM bookings/);
    const sql = fs.readFileSync(path.join(root, 'db/migrations/481_chat_member_managed_by.sql'), 'utf8');
    for (const header of ['MIGRATION_KIND:', 'SAFETY:', 'ROLLBACK:']) assert.ok(sql.includes(header), header);
    assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM|TRUNCATE/i);
});

test('hand-added staff and archived chats do not need a sync; real gaps do', () => {
    const { eventNeedsSync } = require('../services/eventChatSync');
    // staff member joined by hand (managed_by NULL): in member_ids but not managed_ids
    assert.equal(eventNeedsSync(event({ staff_ids: [5], managed_ids: [], member_ids: [5] })), false);
    // archived chat only: never created or filled again
    assert.equal(eventNeedsSync(event({ staff_ids: [5], managed_ids: [], member_ids: [], has_channel: false, has_archived: true })), false);
    // staff missing from every member, ex-staff still managed, brand-new chat
    assert.equal(eventNeedsSync(event({ staff_ids: [5], managed_ids: [], member_ids: [9] })), true);
    assert.equal(eventNeedsSync(event({ staff_ids: [], managed_ids: [2], member_ids: [2] })), true);
    assert.equal(eventNeedsSync(event({ staff_ids: [5], managed_ids: [], member_ids: [], has_channel: false })), true);
    // a hand-added ex-staff member is never removed
    assert.equal(eventNeedsSync(event({ staff_ids: [], managed_ids: [], member_ids: [2] })), false);
});

test('backfill: a booking whose sync fails is set aside and does not block later ones', async () => {
    const stuck = Array.from({ length: config.BACKFILL_MAX_PER_TICK + 2 }, (_, i) => event({ id: `stuck${i}`, staff_ids: [8], managed_ids: [], member_ids: [] }));
    const later = event({ id: 'later', date: '2026-12-30', staff_ids: [9], managed_ids: [], member_ids: [], has_channel: false });
    const seen = [];
    const db = {
        async query(sql, params) {
            if (!/event-chat-backfill/.test(sql)) return { rows: [] };
            seen.push(params[4]);
            return { rows: [...stuck, later].filter((row) => !params[4].includes(row.id)) };
        }
    };
    const synced = [];
    const failures = new Map();
    const sync = async (args) => { if (args.bookingId.startsWith('stuck')) throw new Error('boom'); synced.push(args.bookingId); };
    const first = await runEventChatSync(db, { now: NOW, sync, failures, enabled: true });
    assert.equal(first.failed, stuck.length);
    assert.deepEqual(synced, ['later'], 'failures do not use up the backfill budget');
    const second = await runEventChatSync(db, { now: NOW, sync, failures, enabled: true });
    assert.equal(second.failed, 0, 'failed bookings are excluded during the cooldown');
    assert.equal(seen[1].length, stuck.length);
});
