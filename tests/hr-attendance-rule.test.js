'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const rule = require('../js/hr-attendance-rule');
const { visibleBreakIntervals, cancelArrivalBlockedReason, CANCEL_ARRIVAL_BLOCKED_TEXT } = require('../services/hrAttendanceBreaks');
const { summarizeUnclosedRows, normalizeUnclosedDays } = require('../services/hrAttendanceUnclosed');
const { reportAttendanceByStaff, reportTotals } = require('../services/hrMonthlyReportDetails');
const { summarizeHrTodayItems } = require('../services/hrAttendance');
const { parkMonthlyPeriod, projectParkHrMonthlyReport } = require('../services/parkHrMonthlyReportRead');
const { projectParkStaffSchedulePayload } = require('../services/parkStaffScheduleProjection');

const at = (date, minutes) => ({ date, minutes });
const hm = (h, m) => (h * 60) + m;

test('kyivNow uses Europe/Kyiv, not the host clock (summer and winter offsets, midnight)', () => {
    assert.deepEqual(rule.kyivNow('2026-12-10T21:59:00Z'), { date: '2026-12-10', minutes: hm(23, 59) });
    assert.deepEqual(rule.kyivNow('2026-12-10T22:00:00Z'), { date: '2026-12-11', minutes: 0 });
    assert.deepEqual(rule.kyivNow('2026-07-10T20:59:00Z'), { date: '2026-07-10', minutes: hm(23, 59) });
    assert.deepEqual(rule.kyivNow('2026-07-10T21:00:00Z'), { date: '2026-07-11', minutes: 0 });
});

test('«не вийшов» starts strictly after planned start + 5 minutes', () => {
    const base = { date: '2026-12-11', plannedStart: '15:30', plannedEnd: '20:00', scheduled: true, record: null };
    assert.equal(rule.classifyAttendance({ ...base, now: at('2026-12-11', hm(14, 45)) }).state, 'expected');
    assert.equal(rule.classifyAttendance({ ...base, now: at('2026-12-11', hm(15, 35)) }).state, 'expected');
    const due = rule.classifyAttendance({ ...base, now: at('2026-12-11', hm(15, 36)) });
    assert.equal(due.state, 'absent');
    assert.equal(due.label, 'Не вийшов');
    assert.equal(due.absent_marked, false);
    assert.equal(due.due_at_minutes, hm(15, 35));
    assert.equal(due.minutes_since_start, 6);
    assert.equal(rule.classifyAttendance({ ...base, now: at('2026-12-10', hm(23, 0)) }).state, 'planned');
    assert.equal(rule.classifyAttendance({ ...base, now: at('2026-12-12', 0) }).state, 'absent');
});

test('rule accepts real instants and decides in Kyiv time', () => {
    const base = { date: '2026-12-11', plannedStart: '10:00', scheduled: true };
    // 08:05Z = 10:05 Kyiv (UTC+2) → still expected; 08:06Z → absent.
    assert.equal(rule.classifyAttendance({ ...base, now: '2026-12-11T08:05:00Z' }).state, 'expected');
    assert.equal(rule.classifyAttendance({ ...base, now: '2026-12-11T08:06:00Z' }).state, 'absent');
});

test('night shift crosses Kyiv midnight without false absence or false close', () => {
    const shift = { date: '2026-12-11', plannedStart: '22:00', plannedEnd: '06:00', scheduled: true };
    assert.equal(rule.classifyAttendance({ ...shift, now: at('2026-12-11', hm(22, 5)) }).state, 'expected');
    assert.equal(rule.classifyAttendance({ ...shift, now: at('2026-12-11', hm(22, 6)) }).state, 'absent');
    const open = { ...shift, record: { status: 'present', clock_in: '2026-12-11T20:00:00Z', clock_out: null } };
    assert.equal(rule.classifyAttendance({ ...open, now: at('2026-12-12', hm(5, 59)) }).state, 'on_shift');
    assert.equal(rule.classifyAttendance({ ...open, now: at('2026-12-12', hm(6, 0)) }).state, 'on_shift');
    assert.equal(rule.classifyAttendance({ ...open, now: at('2026-12-12', hm(6, 1)) }).state, 'unclosed');
    const late = { date: '2026-12-11', plannedStart: '23:58', scheduled: true };
    assert.equal(rule.classifyAttendance({ ...late, now: at('2026-12-12', hm(0, 2)) }).state, 'expected');
    assert.equal(rule.classifyAttendance({ ...late, now: at('2026-12-12', hm(0, 4)) }).state, 'absent');
});

test('excused statuses win over the rule; explicit absent/no_show is a marked absence', () => {
    const base = { date: '2026-12-01', plannedStart: '10:00', scheduled: true, now: at('2026-12-11', 600) };
    for (const status of ['sick', 'vacation', 'day_off', 'dayoff', 'excused', 'unpaid']) {
        assert.equal(rule.classifyAttendance({ ...base, record: { status } }).state, 'excused', status);
    }
    assert.equal(rule.classifyAttendance({ ...base, scheduleStatus: 'vacation' }).state, 'excused');
    for (const status of ['absent', 'no_show']) {
        const result = rule.classifyAttendance({ ...base, record: { status } });
        assert.equal(result.state, 'absent');
        assert.equal(result.absent_marked, true);
    }
    // A cancelled arrival is as if there were no record.
    assert.equal(rule.classifyAttendance({ ...base, record: { status: 'arrival_cancelled' } }).state, 'absent');
    // No shift, no record → nothing to classify; an explicit mark without a shift still counts.
    assert.equal(rule.classifyAttendance({ date: '2026-12-01', scheduled: false, now: base.now }), null);
    assert.equal(rule.classifyAttendance({ date: '2026-12-01', scheduled: false, record: { status: 'no_show' }, now: base.now }).state, 'absent');
});

test('arrived shifts: on shift, left, unclosed after plan end or on a past day', () => {
    const base = { date: '2026-12-11', plannedStart: '10:00', plannedEnd: '18:00', scheduled: true };
    const open = { status: 'present', clock_in: '2026-12-11T08:00:00Z', clock_out: null };
    assert.equal(rule.classifyAttendance({ ...base, record: open, now: at('2026-12-11', hm(18, 0)) }).state, 'on_shift');
    assert.equal(rule.classifyAttendance({ ...base, record: open, now: at('2026-12-11', hm(18, 1)) }).state, 'unclosed');
    assert.equal(rule.classifyAttendance({ ...base, record: { ...open, auto_closed: true, status: 'manual_review' },
        now: at('2026-12-12', 60) }).state, 'unclosed');
    assert.equal(rule.classifyAttendance({ ...base, record: { ...open, clock_out: '2026-12-11T16:00:00Z' },
        now: at('2026-12-11', hm(19, 0)) }).state, 'left');
    assert.equal(rule.classifyAttendance({ date: '2026-12-10', scheduled: false,
        record: { checkin_at: '2026-12-10T08:00:00Z' }, now: at('2026-12-11', 60) }).state, 'unclosed');
});

test('countStates and describeRule give one vocabulary to every screen', () => {
    const now = at('2026-12-11', hm(12, 0));
    const results = [
        rule.classifyAttendance({ date: '2026-12-11', plannedStart: '11:00', scheduled: true, now }),
        rule.classifyAttendance({ date: '2026-12-11', plannedStart: '15:30', scheduled: true, now }),
        rule.classifyAttendance({ date: '2026-12-11', plannedStart: '09:00', scheduled: true, record: { status: 'no_show' }, now }),
        rule.classifyAttendance({ date: '2026-12-11', plannedStart: '09:00', scheduled: true, record: { status: 'sick' }, now })
    ];
    assert.deepEqual(rule.countStates(results), {
        planned: 0, expected: 1, absent: 2, absent_marked: 1, excused: 1, on_shift: 0, unclosed: 0, left: 0,
        after_shift: 0
    });
    const description = rule.describeRule('2026-12-11T10:00:00Z');
    assert.equal(description.no_show_grace_minutes, 5);
    assert.equal(description.time_zone, 'Europe/Kyiv');
    assert.equal(description.kyiv_today, '2026-12-11');
    assert.equal(description.kyiv_now_minutes, hm(12, 0));
});

test('HR Today summary keeps old counters and adds rule counters when items are classified', () => {
    const now = at('2026-12-11', hm(14, 45));
    const items = [
        { record: null, shift: { planned_start: '15:30' } },
        { record: null, shift: { planned_start: '10:00' } },
        { record: { status: 'day_off' }, shift: { planned_start: '10:00' } },
        { record: { status: 'present', clock_in: '2026-12-11T08:00:00Z' }, shift: { planned_start: '10:00', planned_end: '20:00' } }
    ].map(item => {
        const attendance = rule.classifyAttendance({ date: '2026-12-11', plannedStart: item.shift.planned_start,
            plannedEnd: item.shift.planned_end, scheduled: true, record: item.record, now });
        return { ...item, attendance_state: attendance?.state || null, attendance };
    });
    const summary = summarizeHrTodayItems(items);
    assert.equal(summary.total_staff, 4);
    assert.equal(summary.present, 1);
    assert.equal(summary.expected, 1);
    assert.equal(summary.not_arrived, 1);
    assert.equal(summary.absent, 1, '15:30 shift at 14:45 is «очікується», not absent');
    assert.equal(summary.excused, 1);
    assert.equal(summary.day_off, 1);
    assert.equal(summary.on_shift, 1);
    // Unclassified items keep the production shape exactly.
    assert.deepEqual(Object.keys(summarizeHrTodayItems([{ record: null, shift: {} }])).sort(),
        ['absent', 'expected', 'late', 'on_vacation', 'present', 'scheduled', 'sick', 'total_staff']);
});

test('0-minute breaks are hidden from the UI and cancel reason explains the unchanged rule', () => {
    const breaks = [
        { startedAt: '2026-12-11T16:50:00.000Z', endedAt: '2026-12-11T16:50:20.000Z' },
        { startedAt: '2026-12-11T17:00:00.000Z', endedAt: '2026-12-11T17:15:00.000Z' },
        { startedAt: '2026-12-11T18:00:00.000Z', endedAt: null }
    ];
    const visible = visibleBreakIntervals(breaks);
    assert.equal(visible.hidden, 1);
    assert.deepEqual(visible.intervals, breaks.slice(1));
    const open = { clock_in: '2026-12-11T08:00:00Z', clock_out: null };
    assert.equal(cancelArrivalBlockedReason({ ...open, break_intervals: breaks }, { canCancel: false }), 'has_break');
    assert.equal(cancelArrivalBlockedReason({ ...open, break_intervals: [breaks[0]] }, { canCancel: false }), 'has_break',
        'a hidden 0-minute break still blocks cancel: the rule is unchanged');
    assert.equal(cancelArrivalBlockedReason({ ...open, clock_out: '2026-12-11T09:00:00Z' }, { canCancel: false }), 'closed');
    assert.equal(cancelArrivalBlockedReason({ ...open, auto_closed: true }, { canCancel: false }), 'auto_closed');
    assert.equal(cancelArrivalBlockedReason(open, { canCancel: false }), 'not_manual');
    assert.equal(cancelArrivalBlockedReason(open, { canCancel: true }), null);
    assert.equal(cancelArrivalBlockedReason({ clock_in: null }, { canCancel: false }), null);
    assert.match(CANCEL_ARRIVAL_BLOCKED_TEXT.has_break, /є перерва — виправте час/);
});

test('unclosed shifts list: past days and today after plan end only', () => {
    const rows = [
        { id: 1, staff_id: 5, staff_name: 'Б', record_date: '2026-12-10', clock_in: 'x', clock_out: null, shift_start: '10:00', shift_end: '18:00', auto_closed: true },
        { id: 2, staff_id: 6, staff_name: 'А', record_date: '2026-12-11', clock_in: 'x', clock_out: null, shift_start: '09:00', shift_end: '12:00' },
        { id: 3, staff_id: 7, staff_name: 'В', record_date: '2026-12-11', clock_in: 'x', clock_out: null, shift_start: '11:00', shift_end: '20:00' },
        { id: 4, staff_id: 8, staff_name: 'Г', record_date: '2026-12-11', clock_in: 'x', clock_out: null, shift_start: '22:00', shift_end: '06:00' },
        { id: 5, staff_id: 9, staff_name: 'Ґ', record_date: '2026-12-05', clock_in: 'x', clock_out: null, planned_start: null, planned_end: null }
    ];
    const result = summarizeUnclosedRows(rows, at('2026-12-11', hm(13, 0)));
    assert.equal(result.count, 3);
    assert.equal(result.today_count, 1);
    assert.equal(result.past_count, 2);
    assert.deepEqual(result.previous, { date: '2026-12-10', count: 1 });
    assert.deepEqual(result.rows.map(row => row.record_id), [5, 1, 2]);
    assert.equal(result.rows[1].auto_closed, true);
    assert.equal(normalizeUnclosedDays(undefined), 14);
    assert.equal(normalizeUnclosedDays('62'), 62);
    assert.equal(normalizeUnclosedDays('63'), null);
    assert.equal(normalizeUnclosedDays('0'), null);
});

test('monthly report: to-date denominator, rule absences, unknown hours, lateness by plan source, excused', () => {
    const staff = [{ id: 1 }, { id: 2 }];
    const shifts = [
        { id: 11, staff_id: 1, shift_date: '2026-12-01', planned_start: '10:00', planned_end: '18:00' }, // no record → absent
        { id: 12, staff_id: 1, shift_date: '2026-12-02', planned_start: '10:00', planned_end: '18:00' }, // late 20, closed
        { id: 13, staff_id: 1, shift_date: '2026-12-03', planned_start: '10:00', planned_end: '18:00' }, // unclosed
        { id: 14, staff_id: 1, shift_date: '2026-12-04', planned_start: '10:00', planned_end: '18:00' }, // sick
        { id: 15, staff_id: 1, shift_date: '2026-12-11', planned_start: '15:30', planned_end: '20:00' }, // today, expected
        { id: 16, staff_id: 1, shift_date: '2026-12-20', planned_start: '10:00', planned_end: '18:00' }, // ahead
        { id: 21, staff_id: 2, shift_date: '2026-12-05', planned_start: '10:00', planned_end: '18:00' } // marked no_show
    ];
    const records = [
        { id: 101, staff_id: 1, record_date: '2026-12-02', status: 'late', clock_in: '2026-12-02T08:20:00Z',
            clock_out: '2026-12-02T16:00:00Z', late_minutes: 20, total_worked_minutes: 460, planned_start: '10:00', planned_end: '18:00' },
        { id: 102, staff_id: 1, record_date: '2026-12-03', status: 'manual_review', clock_in: '2026-12-03T08:00:00Z',
            clock_out: null, total_worked_minutes: 0, planned_start: '10:00', planned_end: '18:00' },
        { id: 103, staff_id: 1, record_date: '2026-12-04', status: 'sick' },
        // Lateness against the profession card on a day without a schedule shift.
        { id: 104, staff_id: 1, record_date: '2026-12-06', status: 'late', clock_in: '2026-12-06T13:35:00Z',
            clock_out: '2026-12-06T18:00:00Z', late_minutes: 275, total_worked_minutes: 265, planned_start: '11:00', planned_end: '20:00' },
        { id: 105, staff_id: 1, record_date: '2026-12-07', status: 'day_off' },
        { id: 201, staff_id: 2, record_date: '2026-12-05', status: 'no_show' }
    ];
    const map = reportAttendanceByStaff(staff, shifts, records, { now: at('2026-12-11', hm(14, 45)) });
    const first = map.get(1);
    // RED-SCHEDULE-ABSENCE: days_absent and days_late follow the one rule / the schedule.
    assert.equal(first.days_scheduled, 6);
    assert.equal(first.days_absent, 1, 'one rule: overdue shift without arrival');
    assert.equal(first.days_late, 1, 'report lateness only against the schedule');
    assert.equal(first.days_sick, 1);
    // New report data.
    assert.equal(first.days_scheduled_to_date, 5);
    assert.equal(first.days_scheduled_ahead, 1);
    assert.equal(first.days_scheduled_due, 3, 'sick and today-not-yet-due are not in the denominator');
    assert.equal(first.planned_worked_to_date, 2);
    assert.equal(first.attendance_rate_to_date, 67);
    assert.equal(first.not_arrived_count, 1);
    assert.equal(first.absent_marked_count, 0);
    assert.equal(first.expected_count, 1);
    assert.equal(first.excused_count, 2);
    assert.equal(first.days_day_off, 1);
    assert.equal(first.unclosed_count, 1);
    assert.equal(first.worked_hours_complete, false);
    assert.equal(first.late_schedule_count, 1);
    assert.equal(first.late_schedule_minutes, 20);
    assert.equal(first.late_profession_card_count, 1);
    assert.equal(first.late_profession_card_minutes, 275);
    const unclosedDetail = first.attendance_details.unclosed[0];
    assert.equal(unclosedDetail.record_id, 102);
    assert.equal(unclosedDetail.worked_minutes_known, false);
    assert.equal(first.attendance_details.not_arrived[0].date, '2026-12-01');
    assert.equal(first.attendance_details.scheduled.find(row => row.date === '2026-12-20').attendance_state, 'planned');

    const second = map.get(2);
    assert.equal(second.days_absent, 1);
    assert.equal(second.not_arrived_count, 1);
    assert.equal(second.absent_marked_count, 1);
    assert.equal(second.worked_hours_complete, true);

    const totals = reportTotals(map);
    assert.equal(totals.not_arrived_count, 2);
    assert.equal(totals.unclosed_count, 1);
    assert.equal(totals.worked_hours_complete, false);
    assert.equal(totals.days_scheduled_to_date, 6);
});

test('park report accepts yesterday/week/custom periods up to 93 days and projects new fields', () => {
    assert.deepEqual(parkMonthlyPeriod({ from: '2026-12-10', to: '2026-12-10' }), { dateFrom: '2026-12-10', dateTo: '2026-12-10' });
    assert.deepEqual(parkMonthlyPeriod({ from: '2026-12-04', to: '2026-12-10' }), { dateFrom: '2026-12-04', dateTo: '2026-12-10' });
    assert.equal(parkMonthlyPeriod({ from: '2026-12-10', to: '2026-12-09' }), null);
    assert.equal(parkMonthlyPeriod({ from: '2026-09-01', to: '2026-12-10' }), null);
    assert.equal(parkMonthlyPeriod({ from: '2026-12-10' }), null);
    assert.equal(parkMonthlyPeriod({ from: '2026-02-30', to: '2026-03-01' }), null);
    assert.equal(parkMonthlyPeriod({ month: '2026-12', from: '2026-12-01', to: '2026-12-02' }), null);
    assert.deepEqual(parkMonthlyPeriod({ month: '2026-12' }), { dateFrom: '2026-12-01', dateTo: '2026-12-31' });

    const projected = projectParkHrMonthlyReport({ success: true, dateFrom: '2026-12-01', dateTo: '2026-12-31',
        today: '2026-12-11', period_includes_future: true, totals: { not_arrived_count: 3 },
        data: [{ staff_id: 1, not_arrived_count: 3, unclosed_count: 1, worked_hours_complete: false,
            hourly_rate: 'PRIVATE', attendance_details: { unclosed: [{ date: '2026-12-03', worked_minutes_known: false, private: 'X' }] } }] });
    assert.equal(projected.today, '2026-12-11');
    assert.equal(projected.totals.not_arrived_count, 3);
    assert.equal(projected.data[0].not_arrived_count, 3);
    assert.equal(projected.data[0].worked_hours_complete, false);
    assert.deepEqual(projected.data[0].attendance_details.unclosed, [{ date: '2026-12-03', worked_minutes_known: false }]);
    assert.equal(JSON.stringify(projected).includes('PRIVATE'), false);
});

test('park projections keep rule fields for «Сьогодні» and the grid', () => {
    const today = projectParkStaffSchedulePayload('hr', '/today', {
        success: true, date: '2026-12-11', data: [{ staff_id: 1, attendance_state: 'expected',
            attendance: { state: 'expected', label: 'Очікується', absent_marked: false, due_at_minutes: 935, minutes_since_start: -45, x: 1 },
            shift: null, record: { id: 5, can_cancel_arrival: false, cancel_arrival_blocked_reason: 'has_break',
                cancel_arrival_blocked_text: 't', hidden_zero_breaks: 1, break_intervals: [] } }],
        summary: { total_staff: 1, expected: 1, not_arrived: 0, payroll: 'PRIVATE' },
        attendance_rule: rule.describeRule('2026-12-11T10:00:00Z'),
        unclosed: { count: 1, today: { count: 0 }, previous: { date: '2026-12-10', count: 1 },
            rows: [{ record_id: 9, staff_id: 1, staff_name: 'А', date: '2026-12-10', secret: 'PRIVATE' }] }
    });
    assert.equal(today.data[0].attendance_state, 'expected');
    assert.equal(today.data[0].attendance.x, undefined);
    assert.equal(today.data[0].record.cancel_arrival_blocked_reason, 'has_break');
    assert.equal(today.data[0].record.hidden_zero_breaks, 1);
    assert.equal(today.summary.expected, 1);
    assert.equal(today.attendance_rule.no_show_grace_minutes, 5);
    assert.equal(today.unclosed.rows[0].record_id, 9);
    assert.equal(JSON.stringify(today).includes('PRIVATE'), false);

    const grid = projectParkStaffSchedulePayload('staff', '/attendance', {
        success: true, from: '2026-12-08', to: '2026-12-14',
        data: [{ staff_id: 1, date: '2026-12-11', attendance_state: 'on_shift', attendance: { state: 'on_shift' } }],
        attendance_rule: rule.describeRule('2026-12-11T10:00:00Z')
    }, { method: 'GET' });
    assert.equal(grid.data[0].attendance_state, 'on_shift');
    assert.equal(grid.attendance_rule.kyiv_today, '2026-12-11');
});

test('bulk close: validation, allowed window, night-shift exit date and proposed plan exit', () => {
    const { normalizeBulkCloseItems, assertBulkCloseTarget } = require('../services/hrAttendanceBulkClose');
    const { proposedClockOut } = require('../services/hrAttendanceUnclosed');
    const item = { record_id: 7, staff_id: 3, clock_in: '2026-12-10T08:00:00.000Z', record_version: 'v1',
        clock_out_date: '2026-12-10', clock_out_time: '18:00' };
    assert.deepEqual(normalizeBulkCloseItems({ items: [item] }), [{ recordId: 7, staffId: 3,
        clockIn: item.clock_in, recordVersion: 'v1', clockOutDate: '2026-12-10', clockOutTime: '18:00' }]);
    assert.throws(() => normalizeBulkCloseItems({ items: [] }), { code: 'ATTENDANCE_BULK_CLOSE_EMPTY' });
    assert.throws(() => normalizeBulkCloseItems({ items: [{ ...item, clock_out_time: '25:00' }] }), { code: 'ATTENDANCE_BULK_CLOSE_INVALID' });
    assert.throws(() => normalizeBulkCloseItems({ items: [item, item] }), { code: 'ATTENDANCE_BULK_CLOSE_DUPLICATE' });
    assert.throws(() => normalizeBulkCloseItems({ items: Array.from({ length: 51 }, (_, i) => ({ ...item, record_id: i + 1 })) }),
        { code: 'ATTENDANCE_BULK_CLOSE_TOO_MANY' });

    const normalized = normalizeBulkCloseItems({ items: [item] })[0];
    assert.equal(assertBulkCloseTarget({ record_date: '2026-12-10' }, normalized, '2026-12-11'), '2026-12-10');
    assert.equal(assertBulkCloseTarget({ record_date: '2026-12-10' }, { ...normalized, clockOutDate: '2026-12-11' }, '2026-12-11'), '2026-12-10');
    assert.throws(() => assertBulkCloseTarget({ record_date: '2026-12-10' }, { ...normalized, clockOutDate: '2026-12-12' }, '2026-12-12'),
        { code: 'ATTENDANCE_BULK_CLOSE_DATE' });
    assert.throws(() => assertBulkCloseTarget({ record_date: '2026-11-20' }, normalized, '2026-12-11'), { code: 'ATTENDANCE_BULK_CLOSE_OUT_OF_RANGE' });
    assert.throws(() => assertBulkCloseTarget(null, normalized, '2026-12-11'), { code: 'ATTENDANCE_RECORD_NOT_FOUND' });

    assert.deepEqual(proposedClockOut('2026-12-10', '10:00', '18:00'), { date: '2026-12-10', time: '18:00' });
    assert.deepEqual(proposedClockOut('2026-12-10', '22:00:00', '06:00:00'), { date: '2026-12-11', time: '06:00' });
    assert.equal(proposedClockOut('2026-12-10', '10:00', null), null);
});

test('bulk close route saves every row through the normal clock-out with the payroll and day locks', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'hr.js'), 'utf8');
    const start = source.indexOf("router.post('/attendance/close-by-plan'");
    const block = source.slice(start, source.indexOf('\n});', start));
    const order = [/normalizeBulkCloseItems\(req\.body\)/, /await client\.query\('BEGIN'\)/, /assertBulkCloseTarget\(/,
        /lockPayrollPeriodMutation\(month, client\)/, /assertPayrollPeriodOpen\(month, client\)/,
        /lockAttendanceWriteTarget\(client/, /assertAttendanceStaffScope\(client, req/,
        /recordAttendanceClockOut\(client/, /settlementMode: 'actual_time'/, /auditLog\('attendance_bulk_close'/,
        /await client\.query\('COMMIT'\)/, /client\.query\('ROLLBACK'\)/];
    let cursor = 0;
    for (const pattern of order) {
        const match = pattern.exec(block.slice(cursor));
        assert.ok(match, `missing or out of order: ${pattern}`);
        cursor += match.index + match[0].length;
    }
    assert.doesNotMatch(block, /UPDATE hr_time_records/);
});
