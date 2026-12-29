'use strict';

/**
 * Wishes for the next schedule: which days do not suit a person. Spec: docs/specs/schedule-wishes.md
 *
 * People are asked in their personal «CRM» conversation (services/chatCards/personalWishes.js), one day before the task
 * «Виставити графік» is created. The answers are read only by those who may write the schedule of that very person.
 * Nothing here writes a schedule: the decision stays with the manager.
 */
const { DEFAULT_BUSINESS_CONTEXT } = require('./businessContext');
const { addCalendarDays, kyivClock } = require('./dashboardPeople');
const { loadParkScheduleRule } = require('./parkScheduleRule');
const { parkScheduleDeadlineWindows } = require('./parkScheduleDeadlineTasks');
const { isParkScheduleTask, loadScheduleStaff, loadScheduleTaskTarget, loadStaffWithOpenDays } = require('./parkScheduleTaskProgress');
const { canReadStaffSchedule } = require('./parkStaffScheduleAccess');
const { canAccessParkStaffAccounts } = require('./legacyBusinessSurface');
const { loadStaffScheduleScope, resolveScheduleScopeRight } = require('./staffScheduleScope');

// The question comes in the daytime; a morning when the server was down is made up for on the day of the task.
const ASK_FROM_MINUTES = 10 * 60;
const ASK_UNTIL_MINUTES = 21 * 60;
// A schedule page shows a month or so at a time.
const MAX_PERIODS = 6;

const MONTHS = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
/** «1–15 січня»: a period never leaves its month. */
const periodLabel = ({ from, through }) => `${Number(from.slice(8))}–${Number(through.slice(8))} ${MONTHS[Number(from.slice(5, 7)) - 1]}`;

function periodDays({ from, through }) {
    const days = [];
    for (let day = from; day <= through; day = addCalendarDays(day, 1)) days.push(day);
    return days;
}

/** Periods to ask about at this moment. The days come from the rule of the task, so a changed rule moves the question too. */
function periodsToAsk(rule, now = new Date()) {
    const { today, nowMinutes } = kyivClock(now);
    if (nowMinutes < ASK_FROM_MINUTES || nowMinutes >= ASK_UNTIL_MINUTES) return [];
    return [addCalendarDays(today, 1), today].flatMap(date => parkScheduleDeadlineWindows(date, rule).filter(window => {
        const half = window.from.endsWith('-01') ? rule.firstHalf : rule.secondHalf;
        return Number(date.slice(8)) === half.createDay && window.from > today;
    })).map(({ from, through }) => ({ from, through }));
}

const groupScope = groups => ({
    professions: [...new Set(groups.flatMap(group => group.professions))],
    receptionPosition: groups.find(group => group.receptionPosition)?.receptionPosition || null
});
const loadGroupStaff = (db, period, groups) => (groups.length ? loadScheduleStaff(db, period.from, groupScope(groups)) : []);
const enabledGroups = rule => (rule?.groups || []).filter(group => group.enabled);

/** People of the groups of the task whose schedule for the period is not ready yet. */
async function loadStaffToAsk(db, rule, period) {
    return loadStaffWithOpenDays(db, period, await loadGroupStaff(db, period, enabledGroups(rule)));
}

async function rememberQuestion(db, period, staffIds) {
    await db.query(`INSERT INTO schedule_day_wishes (business_context, staff_id, period_start, period_end)
        SELECT $1, person, $2, $3 FROM unnest($4::int[]) person ON CONFLICT DO NOTHING`,
    [DEFAULT_BUSINESS_CONTEXT, period.from, period.through, staffIds]);
}

/** The question to one person as it is now: open, set (the manager has filled every day) or past. Null: never asked. */
async function loadOwnWish(db, staffId, from) {
    const { rows: [row] } = await db.query(
        `SELECT period_start::text AS "from", period_end::text AS through, days::text[] AS days FROM schedule_day_wishes
          WHERE business_context = $1 AND staff_id = $2 AND period_start = $3`, [DEFAULT_BUSINESS_CONTEXT, staffId, from]);
    if (!row) return null;
    const period = { from: row.from, through: row.through };
    const state = row.from <= kyivClock().today ? 'past' : (await loadStaffWithOpenDays(db, period, [staffId])).length ? 'open' : 'set';
    return { state, ...period, label: periodLabel(period), days: row.days };
}

/** Sorted days of the period without repeats, or null when the answer is not one. */
function normalizeDays(period, days) {
    const allowed = new Set(periodDays(period));
    if (!Array.isArray(days) || days.length > allowed.size || days.some(day => !allowed.has(day))) return null;
    return [...new Set(days)].sort();
}

/** The same answer sent twice keeps its time, so a second press does not make it late. */
async function saveOwnWish(db, staffId, from, days) {
    await db.query(
        `UPDATE schedule_day_wishes SET days = $4::date[], answered_at = CASE WHEN days = $4::date[] THEN answered_at ELSE NOW() END
          WHERE business_context = $1 AND staff_id = $2 AND period_start = $3`, [DEFAULT_BUSINESS_CONTEXT, staffId, from, days]);
}

/** Whose wishes this request may read: null is everybody, [] is nobody. The same people whose schedule it may write. */
async function readableStaffIds(db, req) {
    if (resolveScheduleScopeRight(req.user) === 'read' || !canReadStaffSchedule(req.user) || !canAccessParkStaffAccounts(req)) return [];
    const scope = await loadStaffScheduleScope(db, req.user);
    return scope.scope === 'business' ? null : scope.editableStaffIds;
}

/** One period for the manager: everybody who was asked, and the people of the same groups the question could not reach. */
async function describePeriod(db, period, groups, readable, { onlyGroups = false } = {}) {
    const inGroups = await loadGroupStaff(db, period, groups);
    const { rows } = await db.query(
        `SELECT s.id AS "staffId", COALESCE(NULLIF(TRIM(s.display_name), ''), s.name) AS name, wish.id IS NOT NULL AS asked, wish.days::text[] AS days,
                COALESCE((wish.answered_at AT TIME ZONE 'Europe/Kyiv')::date > (wish.asked_at AT TIME ZONE 'Europe/Kyiv')::date, false) AS late
           FROM staff s LEFT JOIN schedule_day_wishes wish ON wish.staff_id = s.id AND wish.business_context = $1 AND wish.period_start = $2
          WHERE s.is_active IS TRUE AND (s.id = ANY($3::int[]) OR (NOT $4::boolean AND wish.id IS NOT NULL))
            AND ($5::int[] IS NULL OR s.id = ANY($5::int[]))
          ORDER BY name, s.id`, [DEFAULT_BUSINESS_CONTEXT, period.from, inGroups, onlyGroups, readable]);
    const unreached = new Set(await loadStaffWithOpenDays(db, period, rows.filter(row => !row.asked).map(row => row.staffId)));
    const people = rows.filter(row => row.asked || unreached.has(row.staffId));
    return people.length ? { ...period, label: periodLabel(period), people } : null;
}

async function loadAskedPeriods(db, from, to) {
    return (await db.query(
        `SELECT DISTINCT period_start::text AS "from", period_end::text AS through FROM schedule_day_wishes
          WHERE business_context = $1 AND period_start <= $3::date AND period_end >= $2::date ORDER BY 1 LIMIT ${MAX_PERIODS}`,
        [DEFAULT_BUSINESS_CONTEXT, from, to])).rows;
}

/** Wishes for the days on the schedule page. A period nobody was asked about is absent. */
async function loadWishes(db, req, { from, to }) {
    const readable = await readableStaffIds(db, req);
    if (readable && !readable.length) return [];
    const periods = await loadAskedPeriods(db, from, to);
    if (!periods.length) return [];
    const groups = enabledGroups(await loadParkScheduleRule(db, DEFAULT_BUSINESS_CONTEXT));
    const described = [];
    for (const period of periods) described.push(await describePeriod(db, period, groups, readable));
    return described.filter(Boolean);
}

/** The same for one task «Виставити графік»: only the groups of its owner. Null when there is nothing to show this person. */
async function loadTaskWishes(db, req, task) {
    if (!isParkScheduleTask(task)) return null;
    const readable = await readableStaffIds(db, req);
    if (readable && !readable.length) return null;
    const target = await loadScheduleTaskTarget(db, task);
    if (!target) return null;
    const [period] = await loadAskedPeriods(db, target.period.from, target.period.from);
    if (!period) return null;
    const groups = enabledGroups(await loadParkScheduleRule(db, DEFAULT_BUSINESS_CONTEXT)).filter(group => group.ownerProfession === target.profession);
    return describePeriod(db, period, groups, readable, { onlyGroups: true });
}

module.exports = { loadOwnWish, loadStaffToAsk, loadTaskWishes, loadWishes, normalizeDays, periodLabel, periodsToAsk, rememberQuestion, saveOwnWish };
