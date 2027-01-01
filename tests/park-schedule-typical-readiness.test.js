'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PARK_SCHEDULE_DEADLINE_SOURCE, MANUAL_SCHEDULE_TASK_SOURCE } = require('../services/taskAutomationPolicy');
const { loadParkScheduleTaskProgress, assertParkScheduleTaskComplete, loadStaffWithOpenDays } = require('../services/parkScheduleTaskProgress');

const { loadScheduleOvernightEnds, OVERNIGHT_CONDITION_SQL } = require('../services/staffScheduleOvernight');

const task = { business_context: 'event_genix', source_module: PARK_SCHEDULE_DEADLINE_SOURCE, source_id: '2027-01-01:admin' };
const weekday = { staff_id: 104, profession_key: 'barista', day_type: 'weekday', start_time: '12:00', end_time: '20:00' };
const weekend = { ...weekday, day_type: 'weekend', start_time: '10:15' };
const date = n => '2027-01-' + String(n).padStart(2, '0');
const gap = n => ({ day: date(n), total: 1, filled: 0, typical_candidates: [104] });

// Simulate only SELECT results. SQL guard checks are contracts, not PostgreSQL execution.
function fixture(days, preferences = [weekday], assigned = null, extra = {}) {
    const card = { id: 104, role_type: 'barista', secondary_professions: [], ...extra };
    const calls = [];
    return { calls, async query(sql, args) {
        calls.push(sql);
        assert.match(sql, /^SELECT /);
        if (sql.includes('FROM park_schedule_task_rule WHERE')) return { rows: [] };
        if (sql.includes('s.secondary_professions FROM staff')) return { rows: [card] };
        if (sql.includes('AS typical_candidates')) {
            assert.deepEqual(args, [date(1), date(15), [104]]);
            assert.match(sql, /ss\.id IS NULL AND hs\.id IS NULL/);
            assert.match(sql, /d\.day::date >= .*Europe\/Kyiv/);
            assert.match(sql, /NOT EXISTS[\s\S]*prev\.status IN \('working', 'remote'\)/);
            assert.ok(sql.includes(OVERNIGHT_CONDITION_SQL));
            assert.match(sql, /seg\.end_day_offset = 1/);
            assert.match(sql, /<> '00:00'/);
            assert.match(sql, /'dayoff', 'day_off', 'vacation', 'sick'/);
            return { rows: days };
        }
        if (sql.includes('FROM hr_shifts hs')) return { rows: [] };
        if (sql.includes('AS assigned_primary_profession_key') && args[0] === 104) {
            return { rows: [{ ...card, is_active: true, assigned_primary_profession_key: assigned }] };
        }
        if (sql.includes('AS assigned_primary_profession_key')) {
            assert.deepEqual(args, [[104]]);
            return { rows: [{ ...card, assigned_primary_profession_key: assigned }] };
        }
        if (sql.includes('FROM staff_shift_preferences')) {
            if (args[0] === 104) return { rows: preferences.filter(p => p.profession_key === args[1] && p.day_type === args[2]) };
            assert.match(sql, /is_active IS DISTINCT FROM false/);
            assert.deepEqual(args, [[104]]);
            return { rows: preferences };
        }
        throw new Error('Unexpected query ' + sql);
    } };
}

test('11 visible weekday plans count once and only the 4 empty weekend days block the deadline', async () => {
    const db = fixture(Array.from({ length: 15 }, (_, i) => gap(i + 1)));
    const result = await loadParkScheduleTaskProgress(db, task);
    assert.equal(result.total, 15);
    assert.equal(result.filled, 11);
    assert.equal(result.complete, false);
    assert.deepEqual(result.missingDays, [2, 3, 9, 10].map(n => ({ date: date(n), missing: 1 })));
    await assert.rejects(assertParkScheduleTaskComplete(db, task), error => {
        assert.equal(error.statusCode, 409);
        assert.equal(error.code, 'TASK_SCHEDULE_INCOMPLETE');
        assert.deepEqual(error.meta.scheduleProgress, result);
        return true;
    });
    assert.ok(db.calls.some(sql => sql.includes('FOR SHARE OF s')));
});

test('automatic and manual schedule tasks can close with typical times and explicit days together', async () => {
    const days = [gap(1), gap(2), { day: date(3), total: 1, filled: 1, typical_candidates: null }];
    for (const source_module of [PARK_SCHEDULE_DEADLINE_SOURCE, MANUAL_SCHEDULE_TASK_SOURCE]) {
        const db = fixture(days, [weekday, weekend]);
        const target = { ...task, source_module };
        const result = await loadParkScheduleTaskProgress(db, target);
        assert.equal(result.filled, 3);
        assert.equal(result.complete, true);
        assert.deepEqual(result.missingDays, []);
        await assertParkScheduleTaskComplete(db, target);
        await assert.rejects(assertParkScheduleTaskComplete(fixture(days), target), { code: 'TASK_SCHEDULE_INCOMPLETE' });
    }
});

test('absent, malformed, equal, non-primary or invisible plans leave the date open', async () => {
    for (const preferences of [[], [weekend], [{ ...weekday, end_time: '' }], [{ ...weekday, start_time: '25:00' }],
        [{ ...weekday, end_time: '12:00' }], [{ ...weekday, profession_key: 'cook' }]]) {
        assert.equal((await loadParkScheduleTaskProgress(fixture([gap(1)], preferences), task)).filled, 0);
    }
    const stale = fixture([gap(1)], [{ ...weekday, profession_key: 'cook' }], 'cook');
    assert.equal((await loadParkScheduleTaskProgress(stale, task)).filled, 0);
});

test('excluded days never fall back to preferences and unrelated tasks make no reads', async () => {
    const db = fixture([{ ...gap(1), typical_candidates: null }, { ...gap(2), filled: 1, typical_candidates: null }]);
    assert.equal(await loadParkScheduleTaskProgress(db, { ...task, source_module: 'other' }), null);
    assert.equal(db.calls.length, 0);
    const result = await loadParkScheduleTaskProgress(db, task);
    assert.equal(result.filled, 1);
    assert.deepEqual(result.missingDays, [{ date: date(1), missing: 1 }]);
    assert.ok(!db.calls.some(sql => sql.includes('staff_shift_preferences')));
});

test('the separate schedule wishes scope still checks explicit plans', async () => {
    const db = { async query(sql) {
        assert.match(sql, /^SELECT s\.id FROM generate_series/);
        assert.doesNotMatch(sql, /typical_candidates|staff_shift_preferences/);
        return { rows: [{ id: 104 }] };
    } };
    assert.deepEqual(await loadStaffWithOpenDays(db, { from: date(1), through: date(15) }, [104]), [104]);
});

test('attendance, the projected grid and readiness agree on the active primary profession inside a shared group', async () => {
    const { resolveAttendancePlan, HR_ATTENDANCE_PLAN_SOURCES } = require('../services/hrAttendance');
    const { loadPrimaryStaffShiftPreferencesBulk } = require('../services/professions');
    const { projectParkStaffSchedulePayload } = require('../services/parkStaffScheduleProjection');
    const days = Array.from({ length: 15 }, (_, i) => i ? { ...gap(i+1), filled: 1, typical_candidates: null } : gap(1));
    for (const role of ['barista', 'waiter']) {
        const card = { role_type: role, secondary_professions: [role === 'waiter' ? 'barista' : 'waiter'] };
        const db = fixture(days, [weekday, { ...weekday, profession_key: 'waiter', start_time: '11:00', end_time: '17:30' }],
            'waiter', card);
        const attendance = await resolveAttendancePlan(db, 104, date(1));
        assert.equal(attendance.source, HR_ATTENDANCE_PLAN_SOURCES.PROFESSION_CARD);
        assert.deepEqual([attendance.professionKey, attendance.plannedStart, attendance.plannedEnd], ['waiter','11:00','17:30']);
        const typicalPlans = await loadPrimaryStaffShiftPreferencesBulk(db, [104]);
        const projected = projectParkStaffSchedulePayload('staff', '/schedule', { success: true, data: [], typicalPlans });
        assert.deepEqual(projected.typicalPlans[104], { professionKey: 'waiter', weekday: { startTime: '11:00', endTime: '17:30' } });
        assert.equal((await loadParkScheduleTaskProgress(db, task)).filled, 15);
        await assertParkScheduleTaskComplete(db, task);
        const absent = fixture(days, [weekday], 'waiter', card);
        assert.equal((await loadParkScheduleTaskProgress(absent, task)).filled, 14);
        await assert.rejects(assertParkScheduleTaskComplete(absent, task), { code: 'TASK_SCHEDULE_INCOMPLETE', statusCode: 409 });
    }
});

test('the appointment can also be the second secondary profession of another group, but not a stale profession', async () => {
    const card = { role_type: 'animator', secondary_professions: ['barista','waiter'] };
    for (const profession of ['waiter','barista','cook']) {
        const db = fixture([gap(1)], [{ ...weekday, profession_key: profession }], profession, card);
        assert.equal((await loadParkScheduleTaskProgress(db, task)).filled, profession === 'cook' ? 0 : 1);
    }
});

test('Park projection accepts only scoped IDs and canonical end times on a schedule read', () => {
    const { projectParkStaffSchedulePayload: project } = require('../services/parkStaffScheduleProjection');
    const typicalPlans = Object.fromEntries([104, 105, 106, 107, 108, 109].map(id =>
        [id, { professionKey: 'waiter', weekday: { startTime: '11:00', endTime: '17:30' } }]));
    const payload = { success: true, data: [{ staff_id: 103 }], typicalPlans,
        overnightEnds: { 103: '05:59', 104: '06:00', 105: { end: '07:30', note: 'PRIVATE' },
            106: '00:00', 107: '28:05', 108: '11:60', 109: ['06:00'], 999: '05:00', extra: 'PRIVATE' } };
    const original = structuredClone(payload);
    const result = project('staff', '/schedule', payload);
    assert.deepEqual(result.overnightEnds, { 103:'05:59', 104:'06:00' });
    assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
    assert.deepEqual(payload, original);
    assert.equal(project('staff', '/', payload).overnightEnds, undefined);
    assert.equal(project('staff', '/schedule', { ...payload, data: null }, { method: 'PUT' }).overnightEnds, undefined);
    assert.equal(project('staff', '/schedule', { success: true, data: [] }).overnightEnds, undefined);
    for (const invalid of [null, [], '06:00', 124, {999: '06:30'}]) {
        assert.deepEqual(project('staff', '/schedule', { ...payload, overnightEnds: invalid }).overnightEnds, {});
    }
});

test('a prior overnight excluded by the day query leaves the first day open, a midnight end does not', async () => {
    const days = Array.from({ length: 15 }, (_, i) => gap(i+1));
    const night = fixture([{ ...days[0], typical_candidates: null }, ...days.slice(1)], [weekday, weekend]);
    const progress = await loadParkScheduleTaskProgress(night, task);
    assert.equal(progress.filled, 14);
    assert.deepEqual(progress.missingDays, [{ date: date(1), missing: 1 }]);
    await assert.rejects(assertParkScheduleTaskComplete(night, task), { code: 'TASK_SCHEDULE_INCOMPLETE', statusCode: 409 });
    const midnight = fixture(days, [weekday, weekend]);
    await assertParkScheduleTaskComplete(midnight, task);
});

test('GET /staff/schedule opts into carry ends only, keeps the requested range and fails closed on a read error', async () => {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const source = fs.readFileSync(require.resolve('../routes/staff'), 'utf8');
    const get = source.slice(source.indexOf("router.get('/schedule',"), source.indexOf('// POST /api/staff/schedule/export-xlsx'));
    let handler, calls = 0, fail = false;
    const pool = { async query(sql, args) {
        assert.match(sql, /^SELECT /);
        if (sql.includes('AS carry_end')) {
            calls++;
            assert.deepEqual(Array.from(args), [date(1)]);
            assert.ok(sql.includes(OVERNIGHT_CONDITION_SQL));
            assert.match(sql, /prev\.date = \(\$1::date - 1\)::text/);
            assert.match(sql, /show_in_schedule/);
            assert.match(sql, /hr_pool_status/);
            if (fail) throw new Error('fixture unavailable');
            return { rows: [{ staff_id: 104, carry_end: '06:00', note: 'must not be returned' }] };
        }
        if (args) assert.deepEqual(Array.from(args).slice(0,2), [date(1), date(15)]);
        return { rows: [] };
    } };
    const requireStaffScheduleRead = () => {};
    vm.runInNewContext(get, {
        router: { get(path, guard, fn) {
            assert.equal(path, '/schedule');
            assert.equal(guard, requireStaffScheduleRead);
            handler = fn;
        } },
        pool, requireStaffScheduleRead, loadScheduleOvernightEnds, DEFAULT_BUSINESS_CONTEXT: task.business_context,
        activeScheduleStaffWhere: () => 'TRUE', SCHEDULE_VIEW: {}, loadStaffDisplayGroupContext: () => ({}),
        attachScheduleDayPlans: rows => rows, decorateStaffRowsWithDisplayGroups: rows => rows,
        loadPrimaryStaffShiftPreferencesBulk: () => ({}), loadActiveShiftTemplatesByProfession: () => ({}),
        listStaffDisplayGroups: () => [], listStaffScheduleCategoryContract: () => ({}), log: { error() {}, warn() {} }
    });
    const read = async include_overnight => {
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.body = data; } };
        await handler({ query: { from: date(1), to: date(15), include_overnight } }, res);
        return res;
    };
    const normal = await read(undefined);
    assert.equal(normal.statusCode, 200);
    assert.equal(normal.body.overnightEnds, undefined);
    assert.equal(calls, 0);
    const withNight = await read('true');
    assert.equal(withNight.statusCode, 200);
    assert.deepEqual(withNight.body.overnightEnds, { 104: '06:00' });
    assert.deepEqual(withNight.body.data, []);
    assert.deepEqual(withNight.body.shiftSubstitutions, []);
    assert.equal(calls, 1);
    fail = true;
    assert.equal((await read('true')).statusCode, 500);
});
