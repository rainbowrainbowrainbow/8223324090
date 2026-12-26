'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const shiftConfig = require('../config/shiftTaskOwners');
const taskExecution = require('../services/taskExecution');
const { pickShiftTaskOwner, shiftOwnerFields, workdayMoments } = require('../services/shiftTaskOwner');

const at = value => Date.parse(`${value}:00+02:00`);
const now = at('2099-12-05T12:30');

/** Answers the lookups by profession; an Error stands for a failed query. */
function fakeQuery(onShift = {}, { present = [], counts = [] } = {}) {
    const calls = [];
    return {
        calls,
        async query(sql, params = []) {
            calls.push(sql.trim());
            if (/FROM businesses/.test(sql)) return { rows: [] };
            if (/FROM staff_schedule/.test(sql)) {
                const ids = onShift[params[2]] || [];
                if (ids instanceof Error) throw ids;
                return { rows: ids.map(id => ({ id })) };
            }
            if (/FROM hr_time_records/.test(sql)) return { rows: present.map(id => ({ id })) };
            if (/FROM tasks/.test(sql)) return { rows: counts };
            return { rows: [] };
        }
    };
}

function withOwners(t) {
    t.mock.method(taskExecution, 'getAssignableTaskOwners', async ids => ids.map(id => ({ id, name: `Person ${id}`, username: `p${id}`, label: `Person ${id}` })));
}
const pick = (query, options = {}) => pickShiftTaskOwner(query, { professions: ['waiter', 'admin'], at: now, now, ...options });

test('professions are tried in order and an empty shift is reported', async t => {
    withOwners(t);
    assert.equal((await pick(fakeQuery({ waiter: [7], admin: [9] }))).owner.id, 7);
    const fallback = await pick(fakeQuery({ admin: [9] }));
    assert.deepEqual([fallback.owner.id, fallback.professionKey], [9, 'admin']);
    assert.deepEqual(await pick(fakeQuery()), { owner: null, reason: 'nobody_on_shift', professionKey: null });
});

test('several people on shift: named, then current, then clocked in, then least busy', async t => {
    withOwners(t);
    const shift = { waiter: [7, 8] };
    assert.equal((await pick(fakeQuery(shift), { namedPerson: ' person 8 ' })).owner.id, 8);
    assert.equal((await pick(fakeQuery(shift), { preferredOwnerId: 8 })).owner.id, 8);
    assert.equal((await pick(fakeQuery(shift, { present: [8] }))).owner.id, 8);
    assert.equal((await pick(fakeQuery(shift, { counts: [{ id: 7, count: 2 }] }))).owner.id, 8);
    assert.equal((await pick(fakeQuery(shift))).owner.id, 7);
});

test('a failed lookup rolls back to its savepoint and leaves the task without a person', async t => {
    withOwners(t);
    const query = fakeQuery({ waiter: new Error('fixture failure') });
    const result = await pick(query, { transaction: true });
    assert.deepEqual([result.owner, result.reason], [null, 'lookup_failed']);
    assert.equal(query.calls[0], 'SAVEPOINT shift_task_owner');
    assert.equal(query.calls.at(-1), 'ROLLBACK TO SAVEPOINT shift_task_owner');
    assert.deepEqual(shiftOwnerFields(result.owner), {});
});

test('the rollback switch stops the lookup before any query', async () => {
    const query = fakeQuery({ waiter: [7] });
    shiftConfig.SHIFT_TASK_OWNERS_ENABLED = false;
    try {
        assert.equal((await pick(query)).reason, 'disabled');
        assert.equal(query.calls.length, 0);
    } finally {
        shiftConfig.SHIFT_TASK_OWNERS_ENABLED = true;
    }
});

test('day-long work looks at now and then at the next working hours', () => {
    const today = workdayMoments('2099-12-05', now);
    assert.equal(today[0], now);
    assert.equal(today[1], at('2099-12-05T15:00'));
    assert.equal(workdayMoments('2099-12-08', now)[0], at('2099-12-08T10:00'));
    assert.equal(workdayMoments(null, now)[0], now);
});

test('the server runs the booking sync and no automatic task names a fixed account', () => {
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.match(read('server.js'), /checkBookingPreparationTasks/);
    assert.doesNotMatch(read('routes/graduation.js'), /assigned_to: 'sergiy'/);
});
