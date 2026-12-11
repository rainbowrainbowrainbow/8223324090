'use strict';

// HR Pulse «Звіти»: CSV export helpers and the previous-month comparison
// summary for GET /api/hr/report/monthly. Pure helpers plus one light loader
// that reuses the monthly attendance rules from hrMonthlyReportDetails.

const { reportAttendanceByStaff } = require('./hrMonthlyReportDetails');

const HR_REPORT_EXPORT_FORMATS = Object.freeze(['journal', 'table']);
const HR_REPORT_EXPORT_MAX_DAYS = 366;

const HR_PLAN_SOURCE_LABELS = Object.freeze({
    hr_shift: 'Графік',
    profession_card: 'Картка професії',
    unscheduled: 'Без плану'
});

const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function isIsoDate(value) {
    if (!ISO_DATE.test(String(value || ''))) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function daysBetween(from, to) {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

function lastDayOfMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function shiftIsoDate(value, days) {
    const date = new Date(`${value}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

// Returns { from, to, format } or { error } with a Ukrainian message.
function parseHrReportExportQuery(query = {}) {
    const from = String(query.from || '');
    const to = String(query.to || '');
    const format = query.format === undefined || query.format === '' ? 'journal' : String(query.format);
    if (!from || !to) return { error: 'Потрібні from та to' };
    if (!isIsoDate(from) || !isIsoDate(to)) return { error: 'Дати мають бути у форматі РРРР-ММ-ДД' };
    if (from > to) return { error: 'Початок періоду пізніше за кінець' };
    if (daysBetween(from, to) >= HR_REPORT_EXPORT_MAX_DAYS) return { error: 'Період експорту — не довше року' };
    if (!HR_REPORT_EXPORT_FORMATS.includes(format)) return { error: 'Невідомий формат експорту' };
    return { from, to, format };
}

function isFullMonth(from, to) {
    if (from.slice(0, 7) !== to.slice(0, 7) || from.slice(8) !== '01') return false;
    const [year, month] = from.split('-').map(Number);
    return Number(to.slice(8)) === lastDayOfMonth(year, month);
}

// Transliterated Ukrainian name, ASCII-safe for every browser and Excel.
function hrReportExportFileName({ from, to, format = 'journal' } = {}) {
    const prefix = format === 'table' ? 'zvit-personal-tablytsia' : 'zvit-personal';
    const period = isFullMonth(from, to) ? from.slice(0, 7) : `${from}_${to}`;
    return `${prefix}-${period}.csv`;
}

function attendancePlanSourceLabel(planSource) {
    return HR_PLAN_SOURCE_LABELS[planSource] || HR_PLAN_SOURCE_LABELS.unscheduled;
}

function formatCsvDate(value) {
    const text = value instanceof Date ? value.toISOString().slice(0, 10) : String(value || '').slice(0, 10);
    return isIsoDate(text) ? `${text.slice(8, 10)}.${text.slice(5, 7)}.${text.slice(0, 4)}` : text;
}

// Excel with the Ukrainian locale reads «7,5», not «7.5».
function formatCsvDecimal(value, digits = 1) {
    const number = Number(value);
    if (!Number.isFinite(number)) return '0';
    const factor = 10 ** digits;
    return String(Math.round(number * factor) / factor).replace('.', ',');
}

const HR_REPORT_JOURNAL_HEADER = Object.freeze([
    'Працівник',
    'Дата',
    'Плановий прихід',
    'Плановий вихід',
    'Фактичний прихід',
    'Фактичний вихід',
    'Відпрацьовано, хв',
    'Запізнення',
    'Запізнення, хв',
    'Ранній вихід',
    'Ранній вихід, хв',
    'Понаднормово',
    'Понаднормово, хв',
    'Джерело плану',
    'Попередження',
    'Ставка',
    'Сума, грн'
]);

function hrReportJournalHeader({ includePayroll = false } = {}) {
    return includePayroll ? [...HR_REPORT_JOURNAL_HEADER] : HR_REPORT_JOURNAL_HEADER.slice(0, -2);
}

function isPendingReviewDetail(detail = {}, today = '') {
    if (detail.status === 'manual_review') return true;
    return Boolean(detail.clock_in) && !detail.clock_out && Boolean(today) && String(detail.date || '') < today;
}

function pendingReviewCount(row = {}, today = '') {
    const worked = Array.isArray(row.attendance_details?.worked) ? row.attendance_details.worked : [];
    return worked.filter(detail => isPendingReviewDetail(detail, today)).length;
}

function hrReportTableHeader({ includePayroll = false } = {}) {
    const header = [
        'Працівник',
        'Професія',
        'Змін за графіком',
        'Відмічено за графіком',
        'Відмічено за графіком, %',
        'Відмічено поза графіком',
        'Запізнень',
        'Середнє запізнення, хв',
        'Ранніх виходів',
        'Відсутностей',
        'Днів лікарняного',
        'Днів відпустки',
        'Відпрацьовано, год',
        'Понаднормово, год',
        'Чекають звірки',
        'Днів без графіка',
        'Задач призначено',
        'Задач виконано',
        'Задач прострочено'
    ];
    if (includePayroll) header.push('Орієнтовна сума, грн');
    return header;
}

function hrReportTableCells(row = {}, { includePayroll = false, professionTitles = new Map(), today = '' } = {}) {
    const number = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
    const scheduled = number(row.days_scheduled);
    const plannedWorked = number(row.planned_worked_count);
    const tasks = row.task_data_status === 'unavailable' || row.task_kpi == null ? null : row.task_kpi;
    const overtimeMinutes = row.total_overtime_minutes ?? number(row.total_overtime_hours) * 60;
    const cells = [
        row.staff_name || '',
        professionTitles.get(row.role_type) || row.role_type || '',
        scheduled,
        plannedWorked,
        scheduled ? Math.round(plannedWorked / scheduled * 100) : '—',
        number(row.unplanned_worked_count),
        number(row.late_count),
        number(row.avg_late_minutes),
        number(row.days_early_leave),
        number(row.days_absent),
        number(row.days_sick),
        number(row.days_vacation),
        formatCsvDecimal(row.total_worked_hours),
        formatCsvDecimal(number(overtimeMinutes) / 60),
        pendingReviewCount(row, today),
        number(row.plan_warning_count),
        tasks ? number(tasks.tasks_assigned) : '—',
        tasks ? number(tasks.tasks_done) : '—',
        tasks ? number(tasks.tasks_overdue) : '—'
    ];
    if (includePayroll) cells.push(row.rate_unit === 'month' && !row.estimated_salary ? '' : number(row.estimated_salary));
    return cells;
}

// ---------------------------------------------------------------------------
// N-06: previous-month comparison
// ---------------------------------------------------------------------------

const HR_REPORT_COMPARISON_METRICS = Object.freeze([
    'staff_count', 'days_scheduled', 'planned_worked', 'unplanned_worked', 'late_count',
    'early_leave', 'absent', 'overtime_minutes', 'worked_minutes', 'pending_review'
]);

// Equal-length windows: a running month is compared up to yesterday with the
// same days of the previous month; a finished month with the whole previous one.
function hrReportComparisonWindows({ dateFrom, dateTo } = {}, today) {
    if (!isIsoDate(dateFrom) || !isIsoDate(dateTo) || !isIsoDate(today) || !isFullMonth(dateFrom, dateTo)) return null;
    if (dateFrom >= today) return null;
    const [year, month] = dateFrom.split('-').map(Number);
    const previousYear = month === 1 ? year - 1 : year;
    const previousMonth = month === 1 ? 12 : month - 1;
    const previousFrom = `${previousYear}-${String(previousMonth).padStart(2, '0')}-01`;
    const previousLastDay = lastDayOfMonth(previousYear, previousMonth);
    if (dateTo < today) {
        return {
            window: 'full_month',
            current: { dateFrom, dateTo },
            previous: { dateFrom: previousFrom, dateTo: `${previousFrom.slice(0, 8)}${String(previousLastDay).padStart(2, '0')}` }
        };
    }
    const currentTo = shiftIsoDate(today, -1);
    const day = Math.min(Number(currentTo.slice(8)), previousLastDay);
    return {
        window: 'month_to_date',
        current: { dateFrom, dateTo: currentTo },
        previous: { dateFrom: previousFrom, dateTo: `${previousFrom.slice(0, 8)}${String(day).padStart(2, '0')}` }
    };
}

function hrReportComparisonTotals(statsRows = [], today = '') {
    const rows = Array.isArray(statsRows) ? statsRows : [];
    const sum = read => rows.reduce((total, row) => total + (Number(read(row)) || 0), 0);
    return {
        staff_count: rows.length,
        days_scheduled: sum(row => row.days_scheduled),
        planned_worked: sum(row => row.planned_worked_count),
        unplanned_worked: sum(row => row.unplanned_worked_count),
        late_count: sum(row => row.late_count),
        early_leave: sum(row => row.days_early_leave),
        absent: sum(row => row.days_absent),
        overtime_minutes: sum(row => row.total_overtime_minutes),
        worked_minutes: sum(row => row.total_worked_minutes),
        pending_review: sum(row => pendingReviewCount(row, today))
    };
}

function hrReportComparisonChange(current = {}, previous = {}) {
    return Object.fromEntries(HR_REPORT_COMPARISON_METRICS.map(key => {
        const before = Number(previous[key]) || 0;
        const after = Number(current[key]) || 0;
        return [key, before > 0 ? Math.round((after - before) / before * 100) : null];
    }));
}

async function loadAttendanceStatsRows(db, staffRows, { dateFrom, dateTo }) {
    const staffIds = staffRows.map(row => Number(row.id));
    if (!staffIds.length) return [];
    const params = [dateFrom, dateTo, staffIds];
    const [shifts, records] = await Promise.all([
        db.query(`SELECT id, staff_id, shift_date::text AS shift_date, planned_start, planned_end,
                profession_key, shift_type
            FROM hr_shifts
            WHERE shift_date BETWEEN $1::date AND $2::date AND staff_id = ANY($3::int[])`, params),
        db.query(`SELECT tr.id, tr.staff_id, tr.record_date::text AS record_date, tr.clock_in, tr.clock_out,
                tr.planned_start, tr.planned_end, tr.status, tr.late_minutes, tr.early_leave_minutes,
                tr.overtime_minutes, tr.total_worked_minutes
            FROM hr_time_records tr
            WHERE tr.record_date BETWEEN $1::date AND $2::date
                AND tr.business_context = 'event_genix' AND tr.staff_id = ANY($3::int[])`, params)
    ]);
    return [...reportAttendanceByStaff(staffRows, shifts.rows, records.rows).values()];
}

// staffRows: [{ id, ... }] — the same scheduleable staff set as the report.
// Returns null when there is nothing honest to compare (custom range, future month).
async function loadHrReportComparison(db, staffRows, period, today) {
    const windows = hrReportComparisonWindows(period, today);
    if (!windows) return null;
    const rows = Array.isArray(staffRows) ? staffRows : [];
    const [currentRows, previousRows] = await Promise.all([
        loadAttendanceStatsRows(db, rows, windows.current),
        loadAttendanceStatsRows(db, rows, windows.previous)
    ]);
    const currentTotals = hrReportComparisonTotals(currentRows, today);
    const previousTotals = hrReportComparisonTotals(previousRows, today);
    return {
        window: windows.window,
        current: { ...windows.current, totals: currentTotals },
        previous: { ...windows.previous, totals: previousTotals },
        change: hrReportComparisonChange(currentTotals, previousTotals)
    };
}

function serverTimingHeader(entries = []) {
    return entries
        .filter(([name, ms]) => /^[a-z][a-z0-9_-]*$/i.test(name) && Number.isFinite(ms))
        .map(([name, ms]) => `${name};dur=${Math.max(0, Math.round(ms))}`)
        .join(', ');
}

module.exports = {
    HR_PLAN_SOURCE_LABELS,
    HR_REPORT_COMPARISON_METRICS,
    attendancePlanSourceLabel,
    formatCsvDate,
    formatCsvDecimal,
    hrReportComparisonChange,
    hrReportComparisonTotals,
    hrReportComparisonWindows,
    hrReportExportFileName,
    hrReportJournalHeader,
    hrReportTableCells,
    hrReportTableHeader,
    isPendingReviewDetail,
    loadHrReportComparison,
    parseHrReportExportQuery,
    pendingReviewCount,
    serverTimingHeader
};
