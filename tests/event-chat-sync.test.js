'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runEventChatSync, kyivDate } = require('../services/eventChatSync');
const config = require('../config/eventChat');

const NOW = new Date('2026-12-17T07:00:00Z');

function makeDb(rows) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push({ sql, params });
            return { rows };
        }
    };
}

const event = (over = {}) => ({ id: 'B1', date: '2026-12-20', staff_ids: [1, 2], managed_ids: [1, 2], has_channel: true, ...over });

test('the rollback switch is on by default and, when off, nothing is queried', async () => {
    assert.equal(config.EVENT_CHAT_ENABLED, true);
    const db = makeDb([event({ managed_ids: [] })]);
    const stats = await runEventChatSync(db, { now: NOW, enabled: false, sync: async () => { throw new Error('must not run'); } });
    assert.deepEqual(stats, { checked: 0, synced: 0, failed: 0 });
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
    assert.deepEqual(stats, { checked: 5, synced: 3, failed: 0 });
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
    assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE)\b/);
    assert.match(sql, /x\.line_id = ep\.staff_id::text OR x\.second_animator = ep\.staff_id::text/);
    assert.match(sql, /NOT IN \('cancelled', 'canceled', 'deleted'\)/);
    assert.equal(params[0], '2026-12-17');
    assert.equal(new Date(params[2]).toISOString(), new Date(NOW.getTime() - config.RECENT_CHANGE_MINUTES * 60000).toISOString());
    assert.equal(params[3], 'event_staff');
    assert.equal(kyivDate(new Date('2026-12-17T23:30:00Z')), '2026-12-18');
});

test('the sync never touches booking files and the migration is additive', () => {
    const root = path.join(__dirname, '..');
    const src = fs.readFileSync(path.join(root, 'services/eventChatSync.js'), 'utf8') + fs.readFileSync(path.join(root, 'services/bookingChatMembership.js'), 'utf8');
    assert.doesNotMatch(src, /UPDATE bookings|INSERT INTO bookings|DELETE FROM bookings/);
    const sql = fs.readFileSync(path.join(root, 'db/migrations/477_chat_member_managed_by.sql'), 'utf8');
    for (const header of ['MIGRATION_KIND:', 'SAFETY:', 'ROLLBACK:']) assert.ok(sql.includes(header), header);
    assert.doesNotMatch(sql, /DROP TABLE|DELETE FROM|TRUNCATE/i);
});
