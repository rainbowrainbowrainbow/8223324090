'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reportAttendanceByStaff } = require('../services/hrMonthlyReportDetails');

test('monthly report separates matched and unplanned attendance with traceable details', () => {
    const staff = [{ id: 12 }];
    const shifts = [1, 2, 3].map(day => ({
        id: day, staff_id: 12, shift_date: `2026-09-0${day}`,
        planned_start: '09:00', planned_end: '17:00'
    }));
    const records = [
        { id: 101, staff_id: 12, record_date: '2026-09-01', status: 'present',
            clock_in: '2026-09-01T06:05:00Z', total_worked_minutes: 480,
            late_minutes: 205, early_leave_minutes: 20, overtime_minutes: 45 },
        { id: 102, staff_id: 12, record_date: '2026-09-02', status: 'absent' },
        { id: 104, staff_id: 12, record_date: '2026-09-04', status: 'present',
            clock_in: '2026-09-04T06:00:00Z', total_worked_minutes: 420 },
        { id: 105, staff_id: 12, record_date: '2026-09-05', status: 'present',
            clock_in: '2026-09-05T06:00:00Z', total_worked_minutes: 420,
            planned_start: '09:00', planned_end: '17:00' }
    ];
    const result = reportAttendanceByStaff(staff, shifts, records).get(12);
    assert.equal(result.days_scheduled, 3);
    assert.equal(result.planned_worked_count, 1);
    assert.equal(result.unplanned_worked_count, 2);
    assert.equal(result.days_worked, 3);
    assert.equal(result.attendance_rate, 33);
    // RED-SCHEDULE-ABSENCE: before = 1 (only the stored «absent» row), after = 2 — the past
    // unmarked shift of 09-03 is «не вийшов» by the one rule too.
    assert.equal(result.days_absent, 2);
    assert.equal(result.attendance_details.scheduled[2].status, 'unmarked');
    assert.equal(result.attendance_details.scheduled[2].attendance_state, 'absent');
    assert.deepEqual(result.attendance_details.absent.map(item => item.date), ['2026-09-02', '2026-09-03']);
    assert.equal(result.attendance_details.absent[0].record_id, 102);
    assert.deepEqual(result.attendance_details.unplanned_worked.map(item => item.plan_source),
        ['unscheduled', 'profession_card']);
    assert.equal(result.avg_late_minutes, 205);
    assert.equal(result.attendance_details.late[0].late_minutes, 205);
    assert.equal(result.attendance_details.early_leave.length, 1);
    assert.equal(result.attendance_details.overtime.length, 1);
    assert.equal(result.total_overtime_minutes, 45);
    assert.equal(result.attendance_details.plan_warning.length, 2);
});

test('monthly attendance rate is unavailable without scheduled shifts', () => {
    const stats = reportAttendanceByStaff([{ id: 6 }], [], [{
        staff_id: 6, record_date: '2026-09-01', clock_in: '2026-09-01T06:00:00Z'
    }]).get(6);
    assert.equal(stats.days_worked, 1);
    assert.equal(stats.unplanned_worked_count, 1);
    assert.equal(stats.attendance_rate, null);
    assert.equal(stats.days_absent, 0);
});

test('overnight checkout remains attached to the shift start date', () => {
    const stats = reportAttendanceByStaff(
        [{ id: 9 }],
        [{ id: 10, staff_id: 9, shift_date: '2026-09-10', planned_start: '22:00', planned_end: '06:00' }],
        [{ id: 11, staff_id: 9, record_date: '2026-09-10',
            clock_in: '2026-09-10T19:00:00Z', clock_out: '2026-09-11T03:00:00Z',
            total_worked_minutes: 480, status: 'present' }]
    ).get(9);
    assert.equal(stats.days_scheduled, 1);
    assert.equal(stats.planned_worked_count, 1);
    assert.equal(stats.unplanned_worked_count, 0);
    assert.equal(stats.attendance_details.planned_worked[0].date, '2026-09-10');
    assert.equal(stats.attendance_details.planned_worked[0].clock_out, '2026-09-11T03:00:00Z');
});

// ---------------------------------------------------------------------------
// R-09 / N-08 / N-06: export helpers and previous-month comparison
// ---------------------------------------------------------------------------
const {
    attendancePlanSourceLabel, formatCsvDate, formatCsvDecimal, hrReportComparisonWindows,
    hrReportComparisonTotals, hrReportComparisonChange, hrReportExportFileName, hrReportJournalHeader,
    hrReportTableHeader, hrReportTableCells, loadHrReportComparison, parseHrReportExportQuery,
    pendingReviewCount, serverTimingHeader
} = require('../services/hrReportExport');

test('R-09: CSV headers are Ukrainian and plan sources are human labels', () => {
    for (const header of [hrReportJournalHeader({ includePayroll: true }), hrReportTableHeader({ includePayroll: true })]) {
        assert.doesNotMatch(header.join(';'), /[A-Za-z]/);
    }
    assert.ok(hrReportJournalHeader({ includePayroll: true }).includes('Понаднормово, хв'));
    assert.deepEqual(hrReportJournalHeader({ includePayroll: false }).slice(-2), ['Джерело плану', 'Попередження']);
    assert.equal(hrReportTableHeader({ includePayroll: false }).includes('Орієнтовна сума, грн'), false);
    assert.equal(attendancePlanSourceLabel('hr_shift'), 'Графік');
    assert.equal(attendancePlanSourceLabel('profession_card'), 'Картка професії');
    assert.equal(attendancePlanSourceLabel('unscheduled'), 'Без плану');
    assert.equal(attendancePlanSourceLabel(undefined), 'Без плану');
    assert.equal(formatCsvDate('2026-12-01'), '01.12.2026');
    assert.equal(formatCsvDecimal(7.25), '7,3');
    assert.equal(formatCsvDecimal(8), '8');
});

test('R-09: export file names are transliterated Ukrainian and period-aware', () => {
    assert.equal(hrReportExportFileName({ from: '2026-12-01', to: '2026-12-31' }), 'zvit-personal-2026-12.csv');
    assert.equal(hrReportExportFileName({ from: '2026-02-01', to: '2026-02-28', format: 'table' }),
        'zvit-personal-tablytsia-2026-02.csv');
    assert.equal(hrReportExportFileName({ from: '2026-12-01', to: '2026-12-15' }), 'zvit-personal-2026-12-01_2026-12-15.csv');
});

test('R-09: export query is validated before SQL', () => {
    assert.deepEqual(parseHrReportExportQuery({ from: '2026-12-01', to: '2026-12-31' }),
        { from: '2026-12-01', to: '2026-12-31', format: 'journal' });
    assert.equal(parseHrReportExportQuery({ from: '2026-12-01', to: '2026-12-31', format: 'table' }).format, 'table');
    for (const query of [
        {}, { from: '2026-12-01' }, { from: '2026-02-30', to: '2026-03-01' }, { from: 'x', to: 'y' },
        { from: '2026-12-31', to: '2026-12-01' }, { from: '2025-01-01', to: '2026-12-31' },
        { from: '2026-12-01', to: '2026-12-31', format: 'xlsx' }
    ]) {
        assert.ok(parseHrReportExportQuery(query).error, JSON.stringify(query));
    }
});

test('N-08: table export row matches the on-screen person row', () => {
    const row = {
        staff_name: 'Synthetic Person', role_type: 'animator', days_scheduled: 4, planned_worked_count: 3,
        unplanned_worked_count: 1, late_count: 2, avg_late_minutes: 9, days_early_leave: 1, days_absent: 1,
        days_sick: 0, days_vacation: 2, total_worked_hours: 25.5, total_overtime_minutes: 90,
        plan_warning_count: 1, estimated_salary: 4200, rate_unit: 'hour',
        attendance_details: { worked: [
            { date: '2026-12-01', clock_in: '2026-12-01T08:00:00Z', clock_out: null, status: 'manual_review' },
            { date: '2026-12-02', clock_in: '2026-12-02T08:00:00Z', clock_out: null, status: 'present' },
            { date: '2026-12-10', clock_in: '2026-12-10T08:00:00Z', clock_out: null, status: 'present' },
            { date: '2026-12-03', clock_in: '2026-12-03T08:00:00Z', clock_out: '2026-12-03T16:00:00Z', status: 'present' }
        ] },
        task_data_status: 'ready', task_kpi: { tasks_assigned: 5, tasks_done: 3, tasks_overdue: 1 }
    };
    const options = { includePayroll: true, professionTitles: new Map([['animator', 'Аніматор']]), today: '2026-12-10' };
    const cells = hrReportTableCells(row, options);
    assert.equal(cells.length, hrReportTableHeader({ includePayroll: true }).length);
    assert.deepEqual(cells, ['Synthetic Person', 'Аніматор', 4, 3, 75, 1, 2, 9, 1, 1, 0, 2, '25,5', '1,5', 2, 1, 5, 3, 1, 4200]);
    assert.equal(pendingReviewCount(row, '2026-12-10'), 2);
    const noPayroll = hrReportTableCells({ ...row, task_data_status: 'unavailable' }, { ...options, includePayroll: false });
    assert.equal(noPayroll.length, hrReportTableHeader({ includePayroll: false }).length);
    assert.deepEqual(noPayroll.slice(-3), ['—', '—', '—']);
});

test('N-06: comparison windows are equal length and honest about running months', () => {
    assert.deepEqual(hrReportComparisonWindows({ dateFrom: '2026-12-01', dateTo: '2026-12-31' }, '2026-12-11'), {
        window: 'month_to_date',
        current: { dateFrom: '2026-12-01', dateTo: '2026-12-10' },
        previous: { dateFrom: '2026-11-01', dateTo: '2026-11-10' }
    });
    assert.deepEqual(hrReportComparisonWindows({ dateFrom: '2026-03-01', dateTo: '2026-03-31' }, '2026-03-31'), {
        window: 'month_to_date',
        current: { dateFrom: '2026-03-01', dateTo: '2026-03-30' },
        previous: { dateFrom: '2026-02-01', dateTo: '2026-02-28' }
    });
    assert.deepEqual(hrReportComparisonWindows({ dateFrom: '2026-01-01', dateTo: '2026-01-31' }, '2026-12-11'), {
        window: 'full_month',
        current: { dateFrom: '2026-01-01', dateTo: '2026-01-31' },
        previous: { dateFrom: '2025-12-01', dateTo: '2025-12-31' }
    });
    assert.equal(hrReportComparisonWindows({ dateFrom: '2026-12-01', dateTo: '2026-12-31' }, '2026-12-01'), null);
    assert.equal(hrReportComparisonWindows({ dateFrom: '2027-01-01', dateTo: '2027-01-31' }, '2026-12-11'), null);
    assert.equal(hrReportComparisonWindows({ dateFrom: '2026-12-01', dateTo: '2026-12-15' }, '2026-12-20'), null);
});

test('N-06: comparison totals and change percent', () => {
    const totals = hrReportComparisonTotals([
        { days_scheduled: 3, planned_worked_count: 2, late_count: 1, total_worked_minutes: 600,
            total_overtime_minutes: 30, attendance_details: { worked: [{ date: '2026-12-01', clock_in: 'x' }] } },
        { days_scheduled: 1, planned_worked_count: 1, total_worked_minutes: 300 }
    ], '2026-12-05');
    assert.equal(totals.staff_count, 2);
    assert.equal(totals.days_scheduled, 4);
    assert.equal(totals.planned_worked, 3);
    assert.equal(totals.worked_minutes, 900);
    assert.equal(totals.pending_review, 1);
    const change = hrReportComparisonChange({ late_count: 3, absent: 2, days_scheduled: 4 },
        { late_count: 2, absent: 0, days_scheduled: 8 });
    assert.equal(change.late_count, 50);
    assert.equal(change.absent, null);
    assert.equal(change.days_scheduled, -50);
});

test('N-06: comparison loader runs both windows through the shared monthly rules', async () => {
    const calls = [];
    const db = { async query(sql, params) {
        calls.push(params.slice(0, 2));
        if (/FROM hr_shifts/.test(sql)) return { rows: [{ id: 1, staff_id: 5, shift_date: params[0] }] };
        assert.match(sql, /tr\.business_context = 'event_genix'/);
        return { rows: params[0] === '2026-12-01' ? [{ id: 2, staff_id: 5, record_date: '2026-12-01',
            clock_in: '2026-12-01T08:00:00Z', clock_out: '2026-12-01T16:00:00Z', total_worked_minutes: 480 }] : [] };
    } };
    const comparison = await loadHrReportComparison(db, [{ id: 5 }],
        { dateFrom: '2026-12-01', dateTo: '2026-12-31' }, '2026-12-11');
    assert.equal(calls.length, 4);
    assert.equal(comparison.window, 'month_to_date');
    assert.equal(comparison.current.totals.worked_minutes, 480);
    assert.equal(comparison.previous.totals.worked_minutes, 0);
    assert.equal(comparison.change.worked_minutes, null);
    assert.equal(comparison.change.days_scheduled, 0);
    assert.equal(await loadHrReportComparison(db, [{ id: 5 }], { dateFrom: '2026-12-01', dateTo: '2026-12-15' }, '2026-12-20'), null);
});

test('R-04: Server-Timing header lists named stages only', () => {
    assert.equal(serverTimingHeader([['staff', 12.4], ['tasks', 3000], ['bad name', 1], ['total', NaN]]),
        'staff;dur=12, tasks;dur=3000');
});
