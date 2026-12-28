'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const config = require('../config/taskOverdueSignals');
const { addWorkingMinutes, ownerLead, runTaskOverdueSignals } = require('../services/taskOverdueSignals');

const MIN = 60 * 1000;
const NOW = new Date('2026-12-22T14:00:00Z'); // Tuesday, 16:00 Kyiv
const HOURS = { weekday: { start: '12:00', end: '20:00' }, weekend: { start: '10:00', end: '20:00' } };
const inMinutes = minutes => new Date(NOW.getTime() + minutes * MIN);
const makeTask = (id, minutes, extra = {}) => ({
    id, title: `Задача ${id}`, deadline: inMinutes(minutes), created_at: inMinutes(-5000),
    owner_user_id: 11, co_assignee_user_ids: [], business_context: 'event_genix', ...extra
});

function makeDb(tasks) {
    const signals = new Map();
    const key = ([id, due, user, kind]) => [id, new Date(due).toISOString(), user, kind].join('|');
    const hasDutySignal = task => [...signals.keys()].some(entry =>
        entry.startsWith(`${task.id}|${task.deadline.toISOString()}|`) && entry.includes('|duty_'));
    return {
        signals, kinds: () => [...signals.keys()].map(entry => entry.split('|').slice(2).join(':')),
        async query(sql, params) {
            await new Promise(resolve => setImmediate(resolve));
            const now = new Date(params[0]).getTime();
            if (/JOIN users ou/.test(sql) && /t\.deadline > \$1::timestamptz\s+AND t\.deadline <=/.test(sql)) {
                return { rows: tasks.filter(t => t.deadline > now && t.deadline <= now + params[1] * MIN) };
            }
            if (/LEFT JOIN users ou/.test(sql)) {
                return { rows: tasks.filter(t => t.deadline <= now && t.deadline > now - params[1] * 60 * MIN && !hasDutySignal(t)) };
            }
            if (/INSERT INTO task_overdue_signals/.test(sql)) {
                if (signals.has(key(params))) return { rows: [] };
                signals.set(key(params), 'claimed');
                return { rows: [{ task_id: params[0] }] };
            }
            if (/UPDATE task_overdue_signals/.test(sql)) { signals.set(key(params), params[5]); return { rows: [] }; }
            if (/SELECT 1 FROM tasks/.test(sql)) {
                const found = tasks.find(t => t.id === params[0]);
                return { rows: found && !found.closed && found.deadline.getTime() === new Date(params[1]).getTime() ? [{}] : [] };
            }
            throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
        }
    };
}

const people = { admin: { id: 21 }, manager: { id: 31 } };
const pickOwner = async (_db, { professions }) => ({ owner: professions.includes('admin') ? people.admin : people.manager });
function run(db, extra = {}) {
    const sent = [];
    return runTaskOverdueSignals(db, {
        now: NOW, mode: 'send', workingHours: HOURS, pickOwner,
        deliverers: { crm: async message => { sent.push(message); return sent.length; } }, ...extra
    }).then(stats => ({ stats, sent }));
}

test('it ships in journal mode: signals are recorded and nobody is messaged', async () => {
    assert.equal(config.MODE, 'log');
    const db = makeDb([makeTask(1, 25), makeTask(2, 0, { source_type: 'booking' })]);
    const { stats, sent } = await run(db, { mode: undefined });
    assert.equal(sent.length, 0);
    assert.equal(stats.logged, 2);
    assert.deepEqual([...db.signals.values()], ['logged', 'logged']);
    const off = await run(makeDb([makeTask(1, 25)]), { mode: 'off' });
    assert.equal(off.stats.checked, 0);
});

test('the assignee hears about the nearest mark only', () => {
    assert.deepEqual([61, 60, 45, 30, 29, 10, 1, 0, -5].map(left => ownerLead(inMinutes(left), NOW)),
        [null, 60, 60, 30, 30, 10, 10, null, null]);
});

test('a checklist keeps its own hour reminder and a fresh short task gets no late mark', async () => {
    const db = makeDb([
        makeTask(1, 60, { has_hour_reminder: true }), makeTask(2, 30, { has_hour_reminder: true }),
        makeTask(3, 25, { created_at: inMinutes(-1) }), makeTask(4, 60)
    ]);
    await run(db);
    assert.deepEqual(db.kinds(), ['11:owner_30', '11:owner_60']);
});

test('two runs, also at the same time, signal once', async () => {
    const db = makeDb([makeTask(1, 10), makeTask(2, 0, { source_type: 'booking' })]);
    const both = await Promise.all([run(db), run(db)]);
    const third = await run(db);
    assert.equal(both[0].sent.length + both[1].sent.length, 2);
    assert.equal(third.sent.length, 0);
});

test('a new administrator on shift does not hear about the same task again', async () => {
    const db = makeDb([makeTask(1, -5, { source_type: 'booking' })]);
    assert.equal((await run(db)).sent.length, 1);
    assert.equal((await run(db, { pickOwner: async () => ({ owner: { id: 99 } }) })).sent.length, 0);
});

test('work before an event reaches the administrator at the deadline, other work after 120 working minutes', async () => {
    const db = makeDb([
        makeTask(1, 0, { source_type: 'booking' }), makeTask(2, -119), makeTask(3, -120), makeTask(4, -500)
    ]);
    const { sent } = await run(db);
    assert.deepEqual(sent.map(message => [message.userId, message.metadata.taskReminder.taskId, message.metadata.taskReminder.kind]),
        [[21, 1, 'duty_deadline'], [21, 3, 'duty_120']]);
});

test('closed hours do not count as overdue working time', () => {
    const at = value => addWorkingMinutes(value, 120, HOURS).toISOString();
    assert.equal(at('2026-12-22T12:00:00Z'), '2026-12-22T14:00:00.000Z');
    assert.equal(at('2026-12-22T17:00:00Z'), '2026-12-23T11:00:00.000Z', '19:00 Tuesday ends at 13:00 Wednesday');
    assert.equal(at('2026-12-25T17:00:00Z'), '2026-12-26T09:00:00.000Z', 'Saturday opens at 10:00');
    assert.equal(at('2026-12-22T22:00:00Z'), '2026-12-23T12:00:00.000Z', 'a deadline at night starts at the opening');
});

test('a late task of the administrator goes to the manager, and to nobody when no one is on shift', async () => {
    const db = makeDb([
        makeTask(1, 0, { source_type: 'booking', owner_user_id: 21 }),
        makeTask(2, 0, { source_type: 'booking', co_assignee_user_ids: [21] })
    ]);
    assert.deepEqual((await run(db)).sent.map(message => message.userId), [31, 31]);
    const empty = makeDb([makeTask(1, 0, { source_type: 'booking' })]);
    const { stats, sent } = await run(empty, { pickOwner: async () => ({ owner: null }) });
    assert.equal(sent.length, 0);
    assert.equal(stats.noDutyPerson, 1);
    assert.equal(empty.signals.size, 0, 'the signal still waits for a person inside the fresh window');
});

test('a task closed in between is skipped and a failed message is not repeated', async () => {
    const closed = makeDb([makeTask(1, 10, { closed: true })]);
    assert.equal((await run(closed)).stats.skipped, 1);
    const failing = makeDb([makeTask(1, 10)]);
    const crm = async () => { throw new Error('offline'); };
    assert.equal((await run(failing, { deliverers: { crm } })).stats.failed, 1);
    assert.equal((await run(failing)).sent.length, 0);
});

test('personal and private tasks are filtered in both queries and the job is scheduled', async () => {
    const queries = [];
    await runTaskOverdueSignals({ query: async sql => { queries.push(sql); return { rows: [] }; } }, { now: NOW });
    assert.equal(queries.length, 2);
    for (const sql of queries) {
        assert.match(sql, /NOT IN \('private','me_only'\) AND NOT \(\(CASE/);
        assert.match(sql, /t\.outcome IS NULL AND t\.excuse_requested_at IS NULL/);
    }
    assert.match(fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8'), /guardScheduler\('checkTaskOverdueSignals', checkTaskOverdueSignals/);
});
