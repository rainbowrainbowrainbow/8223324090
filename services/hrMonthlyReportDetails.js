'use strict';

const { attendanceFactMinutes, CANCELLED_ARRIVAL_STATUS } = require('./hrAttendance');
const { classifyAttendance, kyivNow, STATES } = require('../js/hr-attendance-rule');

// Report-only counters added for the schedule redesign (R-1..R-4, R-12). They sit next to the
// historical fields and do not change them: days_scheduled, days_absent, days_late,
// total_worked_* and attendance_rate keep their meaning because other readers depend on them.
const RULE_COUNTER_KEYS = [
    'days_scheduled_to_date', 'days_scheduled_ahead', 'days_scheduled_due', 'planned_worked_to_date',
    'not_arrived_count', 'absent_marked_count', 'expected_count', 'excused_count', 'days_day_off',
    'days_unpaid', 'unclosed_count', 'late_schedule_count', 'late_schedule_minutes',
    'late_profession_card_count', 'late_profession_card_minutes'
];
const RULE_DETAIL_KEYS = ['not_arrived', 'unclosed', 'excused', 'expected', 'late_schedule', 'late_profession_card'];

function reportTotals(byStaff) {
    const totals = Object.fromEntries([...RULE_COUNTER_KEYS, 'days_scheduled', 'days_worked', 'days_absent',
        'days_sick', 'days_vacation', 'days_late'].map(key => [key, 0]));
    for (const stats of byStaff.values()) {
        for (const key of Object.keys(totals)) totals[key] += Number(stats[key] || 0);
    }
    totals.attendance_rate_to_date = totals.days_scheduled_due
        ? Math.round(totals.planned_worked_to_date / totals.days_scheduled_due * 100) : null;
    totals.worked_hours_complete = totals.unclosed_count === 0;
    return totals;
}

function dateText(value) {
    if (value instanceof Date) return value.toISOString().slice(0, 10);
    return String(value || '').slice(0, 10);
}

function reportAttendanceByStaff(staffRows = [], shiftRows = [], recordRows = [], options = {}) {
    const clock = kyivNow(options.now);
    const today = clock.date;
    // Both HR tables have UNIQUE(staff_id, date). record_date is the shift's
    // reporting date even when clock_out crosses midnight in Kyiv.
    const byStaff = new Map(staffRows.map(staff => [Number(staff.id), {
        days_scheduled: 0,
        planned_worked_count: 0,
        unplanned_worked_count: 0,
        days_worked: 0,
        days_late: 0,
        late_count: 0,
        total_late_minutes: 0,
        days_early_leave: 0,
        total_early_leave_minutes: 0,
        days_absent: 0,
        days_sick: 0,
        days_vacation: 0,
        total_worked_minutes: 0,
        total_overtime_minutes: 0,
        profession_card_days: 0,
        unscheduled_days: 0,
        ...Object.fromEntries(RULE_COUNTER_KEYS.map(key => [key, 0])),
        attendance_details: {
            scheduled: [], planned_worked: [], unplanned_worked: [],
            worked: [], late: [], early_leave: [], absent: [], overtime: [],
            plan_warning: [],
            ...Object.fromEntries(RULE_DETAIL_KEYS.map(key => [key, []]))
        }
    }]));
    const classified = new Set();
    const countState = (stats, state, detail) => {
        if (!state) return;
        if (state.state === STATES.ABSENT) {
            stats.not_arrived_count++;
            if (state.absent_marked) stats.absent_marked_count++;
            stats.attendance_details.not_arrived.push(detail);
        } else if (state.state === STATES.EXCUSED) {
            stats.excused_count++;
            stats.attendance_details.excused.push(detail);
        } else if (state.state === STATES.EXPECTED) {
            stats.expected_count++;
            stats.attendance_details.expected.push(detail);
        } else if (state.state === STATES.UNCLOSED) {
            stats.unclosed_count++;
            stats.attendance_details.unclosed.push(detail);
        }
    };
    const shiftsByDay = new Map();
    const recordsByDay = new Map();
    for (const record of recordRows) {
        if (record.status === CANCELLED_ARRIVAL_STATUS) continue;
        recordsByDay.set(`${Number(record.staff_id)}:${dateText(record.record_date)}`, record);
    }
    for (const shift of shiftRows) {
        const staffId = Number(shift.staff_id);
        const stats = byStaff.get(staffId);
        if (!stats) continue;
        const date = dateText(shift.shift_date);
        const key = `${staffId}:${date}`;
        shiftsByDay.set(key, shift);
        const record = recordsByDay.get(key);
        stats.days_scheduled++;
        const state = classifyAttendance({
            date, plannedStart: shift.planned_start, plannedEnd: shift.planned_end,
            scheduled: true, record: record || null, now: clock
        });
        const scheduledDetail = {
            staff_id: staffId, date, shift_id: shift.id ?? null,
            planned_start: shift.planned_start ?? null, planned_end: shift.planned_end ?? null,
            profession_key: shift.profession_key || null, shift_type: shift.shift_type || null,
            status: record?.status || 'unmarked',
            clock_in: record?.clock_in || null, clock_out: record?.clock_out || null,
            attendance_state: state?.state || null
        };
        stats.attendance_details.scheduled.push(scheduledDetail);
        if (date > today) {
            stats.days_scheduled_ahead++;
        } else {
            stats.days_scheduled_to_date++;
            if (state && state.state !== STATES.EXPECTED && state.state !== STATES.EXCUSED) stats.days_scheduled_due++;
            if (record?.clock_in) stats.planned_worked_to_date++;
        }
        // Shifts without a record are classified here; days with a record are classified below
        // with the record's detail row.
        if (!record) {
            classified.add(key);
            countState(stats, state, scheduledDetail);
        }
    }
    for (const record of recordsByDay.values()) {
        const staffId = Number(record.staff_id);
        const stats = byStaff.get(staffId);
        if (!stats) continue;
        const date = dateText(record.record_date);
        const shift = shiftsByDay.get(`${staffId}:${date}`);
        const facts = attendanceFactMinutes(record);
        const planSource = shift ? 'hr_shift'
            : (record.planned_start && record.planned_end ? 'profession_card' : 'unscheduled');
        const detail = {
            staff_id: staffId, date, record_id: record.id ?? null,
            shift_id: shift?.id ?? null, planned_start: shift?.planned_start ?? record.planned_start ?? null,
            planned_end: shift?.planned_end ?? record.planned_end ?? null,
            profession_key: shift?.profession_key || record.profession_key || null,
            shift_type: shift?.shift_type || null, plan_source: planSource,
            status: record.status || null, clock_in: record.clock_in || null,
            clock_out: record.clock_out || null,
            late_minutes: facts.lateMinutes, early_leave_minutes: facts.earlyLeaveMinutes,
            overtime_minutes: record.clock_in ? facts.overtimeMinutes : 0,
            worked_minutes: record.clock_in ? Number(record.total_worked_minutes || 0) : 0
        };
        const state = classifyAttendance({
            date,
            plannedStart: shift?.planned_start ?? record.planned_start ?? null,
            plannedEnd: shift?.planned_end ?? record.planned_end ?? null,
            scheduled: Boolean(shift),
            record,
            now: clock
        });
        detail.attendance_state = state?.state || null;
        // An unclosed shift has no departure time: its worked minutes are unknown, not zero.
        detail.worked_minutes_known = !(state?.state === STATES.UNCLOSED);
        const recordKey = `${staffId}:${date}`;
        if (!classified.has(recordKey)) {
            classified.add(recordKey);
            countState(stats, state, detail);
        }
        if (record.clock_in) {
            stats.days_worked++;
            stats.total_worked_minutes += detail.worked_minutes;
            stats.total_overtime_minutes += detail.overtime_minutes;
            stats.attendance_details.worked.push(detail);
            if (shift) {
                stats.planned_worked_count++;
                stats.attendance_details.planned_worked.push(detail);
            } else {
                stats.unplanned_worked_count++;
                stats.attendance_details.unplanned_worked.push(detail);
            }
        }
        if (facts.lateMinutes > 0 && planSource === 'hr_shift') {
            stats.late_schedule_count++;
            stats.late_schedule_minutes += facts.lateMinutes;
            stats.attendance_details.late_schedule.push(detail);
        } else if (facts.lateMinutes > 0 && planSource === 'profession_card') {
            stats.late_profession_card_count++;
            stats.late_profession_card_minutes += facts.lateMinutes;
            stats.attendance_details.late_profession_card.push(detail);
        }
        // Report lateness counts only against the schedule (RED-SCHEDULE-ABSENCE, R-3 A); lateness
        // against the profession card is the separate late_profession_card_* number above.
        // Payroll reads late_minutes on its own and is not affected.
        if (facts.lateMinutes > 0 && planSource === 'hr_shift') {
            stats.days_late++;
            stats.late_count++;
            stats.total_late_minutes += facts.lateMinutes;
            stats.attendance_details.late.push(detail);
        }
        if (facts.earlyLeaveMinutes > 0) {
            stats.days_early_leave++;
            stats.total_early_leave_minutes += facts.earlyLeaveMinutes;
            stats.attendance_details.early_leave.push(detail);
        }
        if (detail.overtime_minutes > 0) stats.attendance_details.overtime.push(detail);
        if (planSource === 'profession_card') stats.profession_card_days++;
        if (planSource === 'unscheduled') stats.unscheduled_days++;
        if (planSource !== 'hr_shift') stats.attendance_details.plan_warning.push(detail);
        if (record.status === 'sick') stats.days_sick++;
        if (record.status === 'vacation') stats.days_vacation++;
        if (state?.state === STATES.EXCUSED && ['day_off', 'dayoff'].includes(record.status)) stats.days_day_off++;
        if (state?.state === STATES.EXCUSED && record.status === 'unpaid') stats.days_unpaid++;
    }
    for (const stats of byStaff.values()) {
        // «Відсутні» = «не вийшов» by the one rule, not only stored absent/no_show rows.
        stats.days_absent = stats.not_arrived_count;
        stats.attendance_details.absent = stats.attendance_details.not_arrived.slice();
        stats.plan_warning_count = stats.profession_card_days + stats.unscheduled_days;
        stats.total_worked_hours = Math.round(stats.total_worked_minutes / 60 * 10) / 10;
        stats.total_overtime_hours = Math.round(stats.total_overtime_minutes / 60 * 10) / 10;
        stats.avg_late_minutes = stats.late_count
            ? Math.round(stats.total_late_minutes / stats.late_count) : 0;
        stats.attendance_rate = stats.days_scheduled
            ? Math.round(stats.planned_worked_count / stats.days_scheduled * 100) : null;
        stats.attendance_rate_to_date = stats.days_scheduled_due
            ? Math.round(stats.planned_worked_to_date / stats.days_scheduled_due * 100) : null;
        stats.worked_hours_complete = stats.unclosed_count === 0;
        for (const details of Object.values(stats.attendance_details)) {
            details.sort((left, right) => left.date.localeCompare(right.date)
                || Number(left.record_id || left.shift_id || 0) - Number(right.record_id || right.shift_id || 0));
        }
    }
    return byStaff;
}

module.exports = { reportAttendanceByStaff, reportTotals, RULE_COUNTER_KEYS, RULE_DETAIL_KEYS };
