'use strict';

// Г26: a clock-in at or after the planned end is not lateness. It becomes
// "marked after the shift" (after_shift) and a manager confirms it (after_shift_ok).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
    calculateAttendanceClockIn,
    calculateHrClockOutPayroll,
    attendanceFactMinutes,
    isAfterShiftAttendanceStatus,
    HR_ATTENDANCE_AFTER_SHIFT_STATUS,
    HR_ATTENDANCE_AFTER_SHIFT_CONFIRMED_STATUS
} = require('../services/hrAttendance');
const rule = require('../js/hr-attendance-rule');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const plan = { source: 'profession_card', plannedStart: '12:00', plannedEnd: '20:00' };

test('status constants name the pending and confirmed after-shift marks', () => {
    assert.equal(HR_ATTENDANCE_AFTER_SHIFT_STATUS, 'after_shift');
    assert.equal(HR_ATTENDANCE_AFTER_SHIFT_CONFIRMED_STATUS, 'after_shift_ok');
    assert.equal(isAfterShiftAttendanceStatus('after_shift'), true);
    assert.equal(isAfterShiftAttendanceStatus('after_shift_ok'), true);
    assert.equal(isAfterShiftAttendanceStatus('late'), false);
});

test('a clock-in at or after the planned end is after_shift with zero lateness', () => {
    // 20:00 and 21:30 Europe/Kyiv (UTC+3 in July).
    for (const clockIn of ['2026-07-17T17:00:00.000Z', '2026-07-17T18:30:00.000Z']) {
        const result = calculateAttendanceClockIn(plan, clockIn, '2026-07-17');
        assert.equal(result.status, 'after_shift', clockIn);
        assert.equal(result.lateMinutes, 0, clockIn);
    }
});

test('a clock-in one minute before the planned end is still lateness', () => {
    const result = calculateAttendanceClockIn(plan, '2026-07-17T16:59:00.000Z', '2026-07-17');
    assert.equal(result.status, 'late');
    assert.equal(result.lateMinutes, 479);
});

test('clock-out after an after-shift arrival books no lateness, early leave or overtime', () => {
    const payroll = calculateHrClockOutPayroll({
        clock_in: '2026-07-17T17:30:00.000Z',
        planned_start: '12:00',
        planned_end: '20:00',
        late_minutes: 0,
        status: 'after_shift'
    }, {
        clockOut: '2026-07-17T19:00:00.000Z',
        recordDate: '2026-07-17',
        settlementMode: 'actual_time'
    });
    assert.equal(payroll.status, 'after_shift');
    assert.equal(payroll.lateMinutes, 0);
    assert.equal(payroll.earlyLeaveMinutes, 0);
    assert.equal(payroll.overtimeMinutes, 0);
});

test('a confirmed after-shift mark stays confirmed when the record is recalculated', () => {
    const payroll = calculateHrClockOutPayroll({
        clock_in: '2026-07-17T17:30:00.000Z',
        planned_start: '12:00',
        planned_end: '20:00',
        late_minutes: 0,
        status: 'after_shift_ok'
    }, {
        clockOut: '2026-07-17T19:00:00.000Z',
        recordDate: '2026-07-17',
        settlementMode: 'actual_time'
    });
    assert.equal(payroll.status, 'after_shift_ok');
});

test('fact minutes ignore stale late_minutes on after-shift rows', () => {
    assert.equal(attendanceFactMinutes({ status: 'after_shift', late_minutes: 600 }).lateMinutes, 0);
    assert.equal(attendanceFactMinutes({ status: 'after_shift_ok', late_minutes: 600 }).lateMinutes, 0);
    assert.equal(attendanceFactMinutes({ status: 'late', late_minutes: 30 }).lateMinutes, 30);
});

test('the shared attendance rule shows a pending after-shift mark as its own state', () => {
    const pending = rule.classifyAttendance({
        date: '2026-07-17',
        now: '2026-07-17T18:00:00.000Z',
        plannedStart: '12:00',
        plannedEnd: '20:00',
        record: { status: 'after_shift', clock_in: '2026-07-17T17:30:00.000Z' }
    });
    assert.equal(pending.state, 'after_shift');
    assert.equal(pending.label, 'Відмічено після зміни');

    const confirmed = rule.classifyAttendance({
        date: '2026-07-17',
        now: '2026-07-17T20:00:00.000Z',
        plannedStart: '12:00',
        plannedEnd: '20:00',
        record: { status: 'after_shift_ok', clock_in: '2026-07-17T17:30:00.000Z', clock_out: '2026-07-17T19:00:00.000Z' }
    });
    assert.equal(confirmed.state, 'left');
    assert.deepEqual(rule.AFTER_SHIFT_PENDING_STATUSES, ['after_shift']);
});

test('KPI and payroll readers treat after-shift marks as worked, never as lateness', () => {
    const hr = read('routes/hr.js');
    const lateCount = hr.match(/COUNT\(\*\) FILTER \(WHERE COALESCE\(tr\.late_minutes, 0\) > 5[\s\S]*?AS late_count/);
    assert.ok(lateCount, 'late_count aggregate');
    assert.match(lateCount[0], /NOT IN \('after_shift', 'after_shift_ok'\)/);
    assert.match(hr, /AS total_late_minutes/);
    assert.match(hr, /after_shift_pending_count/);
    assert.match(read('services/payroll.js'), /WORKED_ATTENDANCE_STATUSES[^\n]*'after_shift'[^\n]*'after_shift_ok'/);
    // Payroll still pays by time; it never reads lateness.
    assert.doesNotMatch(read('services/payroll.js'), /late_minutes/);
});

test('only an HR manager can confirm, under the month and staff locks, with an audit entry', () => {
    const hr = read('routes/hr.js');
    const start = hr.indexOf("router.post('/records/:id/confirm-after-shift'");
    assert.ok(start > 0, 'confirm route exists');
    const route = hr.slice(start, hr.indexOf('router.', start + 10));
    assert.match(route, /requireHrManage/);
    assert.ok(route.indexOf('lockHrAbsenceMonth') < route.indexOf('lockAttendanceWriteTarget'));
    assert.ok(route.indexOf('lockAttendanceWriteTarget') < route.indexOf('FOR UPDATE'));
    assert.match(route, /ATTENDANCE_NOT_AFTER_SHIFT/);
    assert.match(route, /attendance_after_shift_confirmed/);
});

test('HR today shows the mark and a confirm button only for a pending row', () => {
    const page = read('js/hr-page.js');
    assert.match(page, /function todayCanConfirmAfterShift\(item, ctx\)/);
    assert.match(page, /ctx\.canManageAttendance/);
    assert.match(page, /confirmTodayAfterShift\(\$\{staffId\}/);
    assert.match(page, /'відмічено після зміни'/);
});
