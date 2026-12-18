'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { settingsCache } = require('../services/cache');
const {
    SCHEDULE_DAY_LOCKED,
    SCHEDULE_PERIOD_LOCKED,
    checkScheduleDayWritable,
    assertScheduleDayWritable,
    loadScheduleDayLockState,
    saveScheduleDayLockSettings
} = require('../services/scheduleDayLock');
const { saveHrShiftDayPlan } = require('../services/hrShiftSegments');
const { mutateStaffScheduleEntry } = require('../services/staffScheduleMutations');

const ROOT = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

function fakeDb({ today = '2026-12-17', settings = null, lockedMonths = [] } = {}) {
    const queries = [];
    return {
        queries,
        async query(sql, params = []) {
            const text = String(sql);
            queries.push({ text, params });
            if (/pg_advisory_xact_lock/.test(text)) return { rows: [{}] };
            if (/FROM payroll_period_locks/.test(text)) {
                return lockedMonths.includes(params[0])
                    ? { rows: [{ period_month: params[0], is_locked: true }] }
                    : { rows: [] };
            }
            if (/FROM settings WHERE key/.test(text)) {
                return { rows: settings === null ? [] : [{ value: JSON.stringify(settings) }] };
            }
            if (/INSERT INTO settings/.test(text)) return { rows: [] };
            if (/AT TIME ZONE 'Europe\/Kyiv'\)::date\)::text AS today/.test(text)) return { rows: [{ today }] };
            throw new Error(`unexpected query: ${text.slice(0, 80)}`);
        }
    };
}

test.beforeEach(() => settingsCache.invalidate('schedule_day_lock'));

test('a write into a day before the server date is refused with 409 by default', async () => {
    const db = fakeDb();
    const refusal = await checkScheduleDayWritable(db, { date: '2026-12-16' });
    assert.equal(refusal.status, 409);
    assert.equal(refusal.code, SCHEDULE_DAY_LOCKED);
    assert.match(refusal.error, /День минув/);
    assert.deepEqual(refusal.details, { today: '2026-12-17', dates: ['2026-12-16'] });
    assert.ok(db.queries.some(query => /pg_advisory_xact_lock/.test(query.text)), 'the payroll month is locked first');
});

test('today and future days stay writable', async () => {
    const db = fakeDb();
    assert.equal(await checkScheduleDayWritable(db, { dates: ['2026-12-17', '2027-01-04'] }), null);
});

test('a closed payroll period refuses with 423 even when the toggle is off', async () => {
    const db = fakeDb({ settings: { enabled: false }, lockedMonths: ['2026-12'] });
    const refusal = await checkScheduleDayWritable(db, { date: '2026-12-20' });
    assert.equal(refusal.status, 423);
    assert.equal(refusal.code, SCHEDULE_PERIOD_LOCKED);
});

test('turning «Закривати минулі дні» off lets past open-period days through', async () => {
    const db = fakeDb({ settings: { enabled: false } });
    assert.equal(await checkScheduleDayWritable(db, { date: '2026-11-03' }), null);
});

test('lockPayroll false skips only the advisory lock, not the period check', async () => {
    const db = fakeDb({ lockedMonths: ['2026-12'] });
    const refusal = await checkScheduleDayWritable(db, { date: '2026-12-20', lockPayroll: false });
    assert.equal(refusal.code, SCHEDULE_PERIOD_LOCKED);
    assert.equal(db.queries.some(query => /pg_advisory_xact_lock/.test(query.text)), false);
});

test('assert form throws an HrShiftPlanError with the refusal status', async () => {
    await assert.rejects(
        assertScheduleDayWritable(fakeDb(), { date: '2026-12-01' }),
        err => err.name === 'HrShiftPlanError' && err.code === SCHEDULE_DAY_LOCKED && err.status === 409
    );
});

test('settings save stores typed JSON and the state reports server today', async () => {
    const db = fakeDb({ settings: { enabled: false } });
    const saved = await saveScheduleDayLockSettings(db, { enabled: false, extra: 'ignored' }, 'tester');
    assert.equal(saved.enabled, false);
    assert.equal(saved.updatedBy, 'tester');
    const insert = db.queries.find(query => /INSERT INTO settings/.test(query.text));
    assert.equal(insert.params[0], 'schedule_day_lock');
    assert.equal(JSON.parse(insert.params[1]).extra, undefined);
    assert.deepEqual(await loadScheduleDayLockState(db), { enabled: false, today: '2026-12-17', grants: [] });
});

test('saveHrShiftDayPlan refuses a past day before it touches the shift row', async () => {
    const db = fakeDb();
    const guarded = {
        queries: db.queries,
        async query(sql, params) {
            if (/FROM hr_shifts/.test(String(sql))) return { rows: [] };
            return db.query(sql, params);
        }
    };
    await assert.rejects(
        saveHrShiftDayPlan(guarded, { staffId: 7, shiftDate: '2026-12-10', payload: { status: 'working' } }, {}),
        err => err.code === SCHEDULE_DAY_LOCKED
    );
    assert.equal(db.queries.some(query => /FOR UPDATE/.test(query.text) && /hr_shifts/.test(query.text)), false);
});

test('mutateStaffScheduleEntry returns the refusal as a mutation result', async () => {
    const result = await mutateStaffScheduleEntry(fakeDb(), {
        staffId: 7, date: '2026-12-10', status: 'working', shiftStart: '10:00', shiftEnd: '18:00'
    }, { staffValidation: { ok: true, staff: { id: 7 } } });
    assert.equal(result.ok, false);
    assert.equal(result.status, 409);
    assert.equal(result.code, SCHEDULE_DAY_LOCKED);
});

test('every schedule writer goes through the shared guard', () => {
    const segments = read('services', 'hrShiftSegments.js');
    assert.match(segments, /require\('\.\/scheduleDayLock'\)/);
    const mutations = read('services', 'staffScheduleMutations.js');
    assert.match(mutations, /refuseLockedScheduleDay\(client, date, options\.actor\)/);
    assert.match(mutations, /checkScheduleDayWritable\(client, \{\s*date, user: options\.actor\?\.user \|\| null, lockPayroll: false/);
    const hr = read('routes', 'hr.js');
    assert.equal((hr.match(/assertScheduleDayWritable\(client/g) || []).length, 5, 'update, delete, replace, bulk, copy-week');
    assert.equal((hr.match(/dayLockUser: req\.user/g) || []).length, 4, 'create, update, bulk, copy-week');
    // The payroll month lock comes before any hr_shifts row lock, the order staffScheduleMutations uses;
    // the inverse order deadlocked concurrent HR and staff schedule writers.
    const route = (marker, end) => hr.slice(hr.indexOf(marker), hr.indexOf(end, hr.indexOf(marker)));
    for (const [name, body] of [
        ['update', route("router.put('/shifts/:id'", 'mirrorHrDayPlanToStaffSchedule')],
        ['delete', route("router.delete('/shifts/:id'", 'DELETE FROM')],
        ['replace', route("router.post('/shifts/:id/replace'", 'validateShiftWriteStaff(client, replacementStaffId')]
    ]) {
        const guard = body.indexOf('assertScheduleDayWritable(client');
        const rowLock = Math.max(body.indexOf('{ forUpdate: true }'), body.indexOf('FOR UPDATE'));
        assert.ok(guard !== -1 && rowLock !== -1 && guard < rowLock, `${name}: payroll month before the shift row`);
    }
    const staff = read('routes', 'staff.js');
    assert.equal((staff.match(/await rejectLockedScheduleDay\(res, client, req, date,/g) || []).length, 2, 'replace and replacement-clear');
    // Shared order: staff row, payroll month, shift row. The staff writer took the payroll month before the
    // staff row and deadlocked against DELETE /hr/shifts/:id, which locks the staff row first.
    const mutate = mutations.slice(mutations.indexOf('async function mutateStaffScheduleEntry('),
        mutations.indexOf('syncHrShiftFromScheduleEntry(client, normalizedEntry'));
    assert.ok(mutate.indexOf('validateScheduleWriteStaff(client') < mutate.indexOf('refuseLockedScheduleDay(client'),
        'mutateStaffScheduleEntry: staff row before the payroll month');
    const del = route("router.delete('/shifts/:id'", 'DELETE FROM');
    assert.ok(del.indexOf('lockScheduleStaffRows(client') < del.indexOf('assertScheduleDayWritable(client'),
        'delete: staff row before the payroll month');
});

test('the «Закривати минулі дні» switch is changed only through manage_settings and is audited', () => {
    const settings = read('routes', 'settings.js');
    assert.match(settings, /router\.get\('\/settings\/schedule-day-lock'/);
    assert.match(settings, /router\.put\('\/settings\/schedule-day-lock', requireSettingsManagement, /);
    assert.match(settings, /logAdminAction\('schedule_day_lock_update'/);
    assert.ok(
        settings.indexOf("'/settings/schedule-day-lock'") < settings.indexOf("router.get('/settings/:key'"),
        'the named route answers before the generic key reader'
    );
    const html = read('index.html');
    assert.match(html, /id="settingsScheduleDayLockEnabled"/);
    assert.match(read('js', 'settings.js'), /\/settings\/schedule-day-lock/);
});

test('attendance writers and the nightly auto-close stay outside the schedule guard', () => {
    for (const file of ['services/hr.js', 'services/hrAttendance.js', 'services/attendanceWriteLock.js']) {
        assert.doesNotMatch(read(...file.split('/')), /scheduleDayLock|assertScheduleDayWritable|checkScheduleDayWritable/, file);
    }
    assert.doesNotMatch(read('services', 'hr.js'), /saveHrShiftDayPlan|mutateStaffScheduleEntry/);
});

test('scheduleAccess carries the lock state only for a successful answer; a failed read falls back to locked', async () => {
    const { buildScheduleAccess, scheduleAccessResponse } = require('../services/staffScheduleScope');
    const user = { id: 1, role: 'director' };
    const scope = { scope: 'business' };
    assert.equal('dayLock' in buildScheduleAccess(user, scope), false, 'the two-argument form is unchanged');
    const lock = { enabled: false, today: '2026-12-17', grants: [] };
    assert.deepEqual(buildScheduleAccess(user, scope, lock).dayLock, lock);

    const send = (db, payload) => new Promise(resolve => {
        const req = { user, staffScheduleScope: scope };
        const res = { json: body => { resolve(body); return res; } };
        scheduleAccessResponse(req, res, db);
        res.json(payload);
    });
    let queries = 0;
    const refused = await send({ query: async () => { queries += 1; return { rows: [] }; } }, { success: false });
    assert.equal(refused.scheduleAccess, undefined);
    assert.equal(queries, 0, 'a refused read makes no lock query');
    settingsCache.invalidate?.('schedule_day_lock');
    const failing = await send({ query: async () => { throw new Error('db down'); } }, { success: true, data: [] });
    assert.equal(failing.scheduleAccess.dayLock.enabled, true);
    assert.match(failing.scheduleAccess.dayLock.today, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(failing.scheduleAccess.dayLock.grants, []);
});

test('the schedule page reads the server lock state, not only the browser clock', () => {
    const page = read('js', 'staff-page.js');
    const start = page.indexOf('function scheduleDayLockedForClient(');
    const source = page.slice(start, page.indexOf('\n}', start) + 2);
    const vm = require('node:vm');
    const locked = (dayLock, date) => vm.runInNewContext(`${source}\nscheduleDayLockedForClient(${JSON.stringify(date)})`, {
        StaffState: { scheduleAccess: { dayLock } }, todayStr: () => '2030-01-01', Date
    });
    const lock = { enabled: true, today: '2026-12-17', grants: [] };
    assert.equal(locked(lock, '2026-12-16'), true);
    assert.equal(locked(lock, '2026-12-17'), false, 'the server today wins over the browser clock');
    assert.equal(locked({ ...lock, enabled: false }, '2026-12-16'), false);
    assert.equal(locked({ ...lock, grants: [{ dateFrom: '2026-12-10', dateTo: '2026-12-16', expiresAt: '2999-01-01T00:00:00Z' }] }, '2026-12-16'), false);
    assert.equal(locked({ ...lock, grants: [{ dateFrom: '2026-12-10', dateTo: '2026-12-16', expiresAt: '2000-01-01T00:00:00Z' }] }, '2026-12-16'), true);
    assert.match(page, /const canEdit = scheduleDayPlanCanEdit\(staffId, date\);/);
    assert.match(page, /if \(scheduleDayLockedForClient\(date\)\) return '🔒 минулий день закрито';/);
    assert.match(page, /data-schedule-unlock-request>Відкрити період</);
    assert.match(page, /staffApiFetch\('\/api\/schedule-unlock\/requests'/);
});