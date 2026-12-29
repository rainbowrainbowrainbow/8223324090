'use strict';

const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { PARK_SCHEDULE_DEADLINE_SOURCE, MANUAL_SCHEDULE_TASK_SOURCE } = require('./taskAutomationPolicy');
const { parkScheduleResponsibility, isStaffInParkScheduleResponsibility } = require('./parkScheduleResponsibilities');
const { scheduleableStaffWhere } = require('./staffOperationalFilters');
const { loadParkScheduleRule, ownerScopes } = require('./parkScheduleRule');

const EMPTY_SCOPE = Object.freeze({ professions: [], receptionPosition: null, label: '', optionalLabels: [] });

// The stored rule decides what blocks the task; disabled and optional groups never do.
async function parkScheduleTaskScope(db, profession, responsibility) {
    const rule = await loadParkScheduleRule(db, DEFAULT_BUSINESS_CONTEXT);
    if (!rule?.groups.length) return { ...responsibility, optionalLabels: [] };
    const scope = ownerScopes(rule).get(profession);
    return scope ? { professions: scope.professions, receptionPosition: scope.receptionPosition,
        label: scope.label, optionalLabels: scope.optionalLabels } : { ...EMPTY_SCOPE, label: responsibility.label };
}

function scheduleTaskPeriod(from) {
    if (typeof from !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-(01|16)$/.test(from)) return null;
    const next = new Date(from + 'T00:00:00Z');
    if (Number(from.slice(0, 4)) < 2000 || Number(from.slice(0, 4)) > 9998) return null;
    next.setUTCMonth(next.getUTCMonth() + 1, 0);
    return { from, through: from.endsWith('-01') ? from.slice(0, 8) + '15' : next.toISOString().slice(0, 10) };
}

function isParkScheduleTask(task) {
    return task.business_context === DEFAULT_BUSINESS_CONTEXT
        && [PARK_SCHEDULE_DEADLINE_SOURCE, MANUAL_SCHEDULE_TASK_SOURCE].includes(task.source_module);
}

// A day of a person is set when they are off, or have a planned shift with hours. $1 and $2 are the period, $3 the people.
const DAY_FILLED_SQL = "(ss.status IN ('dayoff', 'day_off', 'vacation', 'sick')"
    + " OR (hs.id IS NOT NULL AND hs.planned_start <> hs.planned_end)"
    + " OR (ss.status IN ('working', 'remote') AND NULLIF(TRIM(ss.shift_start), '') IS NOT NULL"
    + " AND NULLIF(TRIM(ss.shift_end), '') IS NOT NULL AND ss.shift_start <> ss.shift_end))";
const PERSON_DAYS_SQL = " FROM generate_series($1::date, $2::date, interval '1 day') d(day)"
    + " CROSS JOIN staff s"
    + " LEFT JOIN staff_schedule ss ON ss.staff_id = s.id AND ss.date = d.day::date::text"
    + " LEFT JOIN hr_shifts hs ON hs.staff_id = s.id AND hs.shift_date = d.day::date"
    + " WHERE s.id = ANY($3::int[]) AND " + scheduleableStaffWhere('s', { dateExpression: 'd.day' })
    + " AND (s.hire_date IS NULL OR s.hire_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'"
    + " OR s.hire_date <= d.day::date::text)";

// Schedule edits lock the affected staff cards before changing their day plans.
async function loadScheduleStaff(db, from, responsibility, { lock = false } = {}) {
    const { rows } = await db.query(
        "SELECT s.id, s.role_type, s.position, s.secondary_professions FROM staff s WHERE "
        + scheduleableStaffWhere('s', { dateExpression: '$1' })
        + " AND (s.role_type = ANY($2::text[]) OR COALESCE(s.secondary_professions, '[]'::jsonb) ?| $2::text[]"
        + " OR (s.role_type = 'reception' AND $3::boolean)) ORDER BY s.id" + (lock ? ' FOR SHARE OF s' : ''),
        [from, responsibility.professions, Boolean(responsibility.receptionPosition)]
    );
    return rows.filter(staff => isStaffInParkScheduleResponsibility(staff, responsibility)).map(staff => staff.id);
}

/** People of the list who still have at least one day without a plan in the period. */
async function loadStaffWithOpenDays(db, period, ids) {
    const { rows } = await db.query('SELECT s.id' + PERSON_DAYS_SQL + ' AND ' + DAY_FILLED_SQL + ' IS NOT TRUE GROUP BY s.id ORDER BY s.id',
        [period.from, period.through, ids]);
    return rows.map(row => row.id);
}

/** { period, profession } of a schedule task: whose schedule for which days; null when it cannot be told. */
async function loadScheduleTaskTarget(db, task) {
    const [from, card] = String(task.source_id).split(':');
    const period = scheduleTaskPeriod(from);
    const legacyCard = /^[1-9]\d{0,9}$/.test(card || '');
    if (!period || (!legacyCard && !parkScheduleResponsibility(card))) return null;
    let profession = task.control_meta?.parkScheduleProfession;
    if (!legacyCard) profession = card;
    if (!profession) {
        const result = await db.query('SELECT role_type FROM staff WHERE id::text = $1', [card]);
        profession = result.rows[0]?.role_type;
    }
    return { period, profession };
}

async function loadParkScheduleTaskProgress(db, task, { lock = false } = {}) {
    if (!isParkScheduleTask(task)) return null;
    const target = await loadScheduleTaskTarget(db, task);
    if (!target) return { unavailable: true, complete: false };
    const { period, profession } = target;
    const owner = parkScheduleResponsibility(profession);
    if (!owner) return { ...period, unavailable: true, complete: false };
    const responsibility = await parkScheduleTaskScope(db, profession, owner);
    const ids = await loadScheduleStaff(db, period.from, responsibility, { lock });
    const { rows } = await db.query(
        "SELECT d.day::date::text AS day, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE " + DAY_FILLED_SQL + ")::int AS filled"
        + PERSON_DAYS_SQL + " GROUP BY d.day ORDER BY d.day",
        [period.from, period.through, ids]
    );
    const total = rows.reduce((sum, day) => sum + day.total, 0);
    const filled = rows.reduce((sum, day) => sum + day.filled, 0);
    return { ...period, label: responsibility.label, optionalLabels: responsibility.optionalLabels, total, filled, complete: total === filled,
        missingDays: rows.filter(day => day.total > day.filled).map(day => ({ date: day.day, missing: day.total - day.filled })) };
}

async function assertParkScheduleTaskComplete(db, task) {
    const progress = await loadParkScheduleTaskProgress(db, task, { lock: true });
    if (progress && !progress.complete) {
        const message = progress.unavailable
            ? 'Не вдалося визначити період або напрям графіка.'
            : 'Заповніть графік. Залишилося днів працівників: ' + (progress.total - progress.filled) + '.';
        throw Object.assign(new Error(message), { statusCode: 409, code: 'TASK_SCHEDULE_INCOMPLETE', meta: { scheduleProgress: progress } });
    }
}

module.exports = { MANUAL_SCHEDULE_TASK_SOURCE, scheduleTaskPeriod, isParkScheduleTask, loadScheduleStaff, loadStaffWithOpenDays, loadScheduleTaskTarget,
    loadParkScheduleTaskProgress, assertParkScheduleTaskComplete };
