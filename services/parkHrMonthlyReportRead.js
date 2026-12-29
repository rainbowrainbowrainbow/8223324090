'use strict';

const { resolveCapability } = require('./accountAccessPolicy');
const { reportAttendanceByStaff, RULE_COUNTER_KEYS, RULE_DETAIL_KEYS } = require('./hrMonthlyReportDetails');
const { HR_REPORT_COMPARISON_METRICS } = require('./hrReportExport');
const { hasCurrentParkScheduleMembership, parkStaffScheduleRoutePath } = require('./parkStaffScheduleAccess');
const { scheduleableStaffWhere } = require('./staffOperationalFilters');
const {
    taskKpiEligibleSql, taskKpiStatusSql, taskKpiCompletedSql, taskKpiCompletionJoinSql,
    taskKpiMissedDeadlineSql, taskKpiParticipantSql, taskKpiCreditInPeriodSql, taskKpiDaySql, taskKpiPeriodSql
} = require('./taskPerformancePolicy');

function isParkHrMonthlyReportRoute(req) {
    return req.method === 'GET' && parkStaffScheduleRoutePath(req) === '/report/monthly';
}

function canReadParkHrMonthlyReport(req) {
    return isParkHrMonthlyReportRoute(req) && hasCurrentParkScheduleMembership(req)
        && resolveCapability(req.user, 'hr.reports.view', { type: 'action' }).allowed;
}

const PARK_REPORT_MAX_DAYS = 93;

function validIsoDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Month (default) or an explicit from/to period (yesterday, week, custom; R-5), at most 93 days.
function parkMonthlyPeriod(query = {}, now = new Date()) {
    if (query.from !== undefined || query.to !== undefined) {
        if (query.month !== undefined || !validIsoDate(query.from) || !validIsoDate(query.to)) return null;
        const days = (Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)) / 86400000;
        if (days < 0 || days >= PARK_REPORT_MAX_DAYS) return null;
        return { dateFrom: query.from, dateTo: query.to };
    }
    const month = query.month === undefined
        ? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
        : String(query.month);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
    const [year, number] = month.split('-').map(Number);
    return { dateFrom: `${month}-01`, dateTo: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10) };
}

function pickMeta(payload) {
    const meta = {};
    if (Object.hasOwn(payload, 'today')) meta.today = payload.today;
    if (Object.hasOwn(payload, 'period_includes_future')) meta.period_includes_future = payload.period_includes_future;
    if (payload.totals && typeof payload.totals === 'object') meta.totals = { ...payload.totals };
    return meta;
}

function pick(value, fields) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(fields.filter(field => Object.hasOwn(value, field)).map(field => [field, value[field]]));
}

const PARK_ATTENDANCE_DETAIL_FIELDS = [
    'date', 'shift_id', 'record_id', 'planned_start', 'planned_end',
    'profession_key', 'shift_type', 'plan_source', 'status', 'clock_in', 'clock_out',
    'late_minutes', 'early_leave_minutes', 'overtime_minutes', 'worked_minutes',
    'attendance_state', 'worked_minutes_known'
];
const PARK_ATTENDANCE_DETAIL_TYPES = [
    'scheduled', 'planned_worked', 'unplanned_worked', 'worked', 'late',
    'early_leave', 'absent', 'overtime', 'plan_warning', ...RULE_DETAIL_KEYS
];
const PARK_TASK_DETAIL_FIELDS = [
    'id', 'title', 'status', 'source_type', 'created_at', 'deadline', 'completed_at'
];

function projectParkReportDetails(value, keys, fields) {
    return Object.fromEntries(keys.map(key => [key,
        Array.isArray(value?.[key]) ? value[key].map(item => pick(item, fields)) : []]));
}

// N-06 comparison carries only aggregate attendance counts and dates.
function projectParkReportComparison(comparison) {
    if (!comparison || typeof comparison !== 'object') return null;
    const numbers = value => Object.fromEntries(HR_REPORT_COMPARISON_METRICS
        .map(key => [key, Number.isFinite(value?.[key]) ? value[key] : null]));
    const side = value => ({ dateFrom: String(value?.dateFrom || ''), dateTo: String(value?.dateTo || ''),
        totals: numbers(value?.totals) });
    return {
        window: comparison.window === 'full_month' ? 'full_month' : 'month_to_date',
        current: side(comparison.current),
        previous: side(comparison.previous),
        change: numbers(comparison.change)
    };
}

function projectParkHrMonthlyReport(payload) {
    if (payload?.success !== true) return payload;
    const fields = [
        'staff_id', 'staff_name', 'role_type', 'days_scheduled', 'days_worked', 'days_late',
        'days_early_leave', 'days_absent', 'days_sick', 'days_vacation',
        'total_worked_hours', 'total_overtime_hours', 'total_overtime_minutes', 'late_count', 'avg_late_minutes',
        'profession_card_days', 'unscheduled_days', 'plan_warning_count',
        'attendance_rate', 'task_completion_rate', 'planned_worked_count',
        'unplanned_worked_count', 'task_data_status',
        ...RULE_COUNTER_KEYS, 'attendance_rate_to_date', 'worked_hours_complete'
    ];
    return {
        success: true,
        dateFrom: payload.dateFrom,
        dateTo: payload.dateTo,
        ...pickMeta(payload),
        data: Array.isArray(payload.data) ? payload.data.map(row => ({
            ...pick(row, fields),
            attendance_details: projectParkReportDetails(row?.attendance_details,
                PARK_ATTENDANCE_DETAIL_TYPES, PARK_ATTENDANCE_DETAIL_FIELDS),
            task_kpi: row?.task_kpi == null ? null : {
                ...pick(row.task_kpi, ['tasks_assigned', 'tasks_done', 'tasks_overdue', 'tasks_actually_completed']),
                ...projectParkReportDetails(row.task_kpi,
                    ['tasks_assigned_details', 'tasks_done_details', 'tasks_overdue_details'], PARK_TASK_DETAIL_FIELDS)
            }
        })) : [],
        comparison: projectParkReportComparison(payload.comparison),
        reportAccess: { readOnly: true, exportAllowed: false, businessContext: 'event_genix' }
    };
}

async function loadParkHrMonthlyReport(pool, { dateFrom, dateTo, now }) {
    const staff = await pool.query(
        `SELECT s.id, s.name, s.role_type FROM staff s WHERE ${scheduleableStaffWhere('s')} ORDER BY s.name`
    );
    const staffIds = staff.rows.map(row => Number(row.id));
    if (staffIds.length === 0) return [];
    const params = [dateFrom, dateTo, staffIds];
    const taskDetailSql = `jsonb_build_object(
        'id', t.id, 'title', t.title, 'status', t.status,
        'source_type', t.source_type,
        'created_at', t.created_at, 'deadline', t.deadline, 'completed_at', t.completed_at)`;
    const credited = taskKpiParticipantSql('ep.user_id');
    const creditEligible = `${credited} AND ${taskKpiEligibleSql()}`;
    const completedInPeriod = `${taskKpiDaySql('t.completed_at')} BETWEEN $1::date AND $2::date`;
    const creditInPeriod = `${creditEligible} AND ${taskKpiCreditInPeriodSql('t', '$1::date', '$2::date')}`;
    const taskOverdueSql = `${creditEligible}
        AND ${taskKpiMissedDeadlineSql('t', `${taskKpiStatusSql('t')} NOT IN ('done', 'completed', 'complete', 'archived', 'cancelled')
        AND t.deadline IS NOT NULL AND t.deadline < NOW()`)}`;
    const [shifts, records, tasks] = await Promise.all([
        pool.query(`SELECT id, staff_id, shift_date::text AS shift_date, planned_start,
                planned_end, profession_key, shift_type FROM hr_shifts
            WHERE shift_date BETWEEN $1::date AND $2::date AND staff_id = ANY($3::int[])`, params),
        pool.query(`SELECT tr.id, tr.staff_id, tr.record_date::text AS record_date,
                tr.clock_in, tr.clock_out, tr.status, tr.late_minutes,
                tr.early_leave_minutes, tr.overtime_minutes, tr.total_worked_minutes,
                tr.planned_start, tr.planned_end,
                CASE WHEN EXISTS (SELECT 1 FROM hr_shifts hs
                    WHERE hs.staff_id = tr.staff_id AND hs.shift_date = tr.record_date) THEN 'hr_shift'
                    WHEN tr.planned_start IS NOT NULL AND tr.planned_end IS NOT NULL THEN 'profession_card'
                    ELSE 'unscheduled' END AS plan_source
            FROM hr_time_records tr
            WHERE tr.record_date BETWEEN $1::date AND $2::date
                AND tr.business_context = 'event_genix' AND tr.staff_id = ANY($3::int[])`, params),
        pool.query(`SELECT ep.staff_id,
                COUNT(t.id) FILTER (WHERE ${creditEligible})::int AS tasks_assigned,
                COUNT(t.id) FILTER (WHERE ${creditInPeriod})::int AS tasks_done,
                COUNT(t.id) FILTER (WHERE ${taskKpiEligibleSql()} AND ${taskKpiCompletedSql()}
                    AND completion.actor_user_id = ep.user_id AND ${completedInPeriod})::int AS tasks_actually_completed,
                COUNT(t.id) FILTER (WHERE ${taskOverdueSql})::int AS tasks_overdue,
                COALESCE(jsonb_agg(${taskDetailSql} ORDER BY t.id)
                    FILTER (WHERE ${creditEligible}), '[]'::jsonb) AS tasks_assigned_details,
                COALESCE(jsonb_agg(${taskDetailSql} ORDER BY t.id)
                    FILTER (WHERE ${creditInPeriod}), '[]'::jsonb) AS tasks_done_details,
                COALESCE(jsonb_agg(${taskDetailSql} ORDER BY t.id)
                    FILTER (WHERE ${taskOverdueSql}), '[]'::jsonb) AS tasks_overdue_details
            FROM tasks t ${taskKpiCompletionJoinSql()}
            JOIN employee_profiles ep ON ep.is_active IS TRUE AND
                (${credited} OR ep.user_id = completion.actor_user_id)
            WHERE t.business_context = 'event_genix' AND ep.staff_id = ANY($3::int[])
                AND ${taskKpiPeriodSql('t', '$1::date', '$2::date')}
            GROUP BY ep.staff_id`, params)
    ]);

    const attendanceMap = reportAttendanceByStaff(staff.rows, shifts.rows, records.rows, { now });
    const taskMap = new Map(tasks.rows.map(row => [Number(row.staff_id), {
        tasks_assigned: Number(row.tasks_assigned) || 0,
        tasks_done: Number(row.tasks_done) || 0,
        tasks_actually_completed: Number(row.tasks_actually_completed) || 0,
        tasks_overdue: Number(row.tasks_overdue) || 0,
        tasks_assigned_details: row.tasks_assigned_details || [],
        tasks_done_details: row.tasks_done_details || [],
        tasks_overdue_details: row.tasks_overdue_details || []
    }]));
    return staff.rows.map(row => {
        const id = Number(row.id);
        const item = attendanceMap.get(id);
        const task = taskMap.get(id) || { tasks_assigned: 0, tasks_done: 0, tasks_actually_completed: 0,
            tasks_overdue: 0, tasks_assigned_details: [], tasks_done_details: [], tasks_overdue_details: [] };
        return {
            staff_id: id, staff_name: row.name, role_type: row.role_type,
            days_scheduled: item.days_scheduled, days_worked: item.days_worked,
            planned_worked_count: item.planned_worked_count,
            unplanned_worked_count: item.unplanned_worked_count,
            attendance_details: item.attendance_details,
            days_late: item.days_late, days_early_leave: item.days_early_leave,
            days_absent: item.days_absent, days_sick: item.days_sick,
            days_vacation: item.days_vacation,
            total_worked_hours: item.total_worked_hours,
            total_overtime_hours: item.total_overtime_hours,
            total_overtime_minutes: item.total_overtime_minutes,
            late_count: item.late_count,
            avg_late_minutes: item.avg_late_minutes,
            profession_card_days: item.profession_card_days,
            unscheduled_days: item.unscheduled_days,
            plan_warning_count: item.plan_warning_count,
            attendance_rate: item.attendance_rate,
            ...Object.fromEntries(RULE_COUNTER_KEYS.map(key => [key, item[key] ?? 0])),
            attendance_rate_to_date: item.attendance_rate_to_date ?? null,
            worked_hours_complete: item.worked_hours_complete !== false,
            task_kpi: task,
            task_data_status: 'ready',
            task_completion_rate: task.tasks_assigned
                ? Math.round(task.tasks_done / task.tasks_assigned * 100) : 0
        };
    });
}

module.exports = { isParkHrMonthlyReportRoute, canReadParkHrMonthlyReport,
    parkMonthlyPeriod, projectParkHrMonthlyReport, loadParkHrMonthlyReport };
