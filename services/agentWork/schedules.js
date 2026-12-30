'use strict';

/**
 * «За розкладом»: an agent begins the same work on chosen days. A schedule only presses «Доручити» for one person: the start goes through
 * the same delegate(), with the rights this person has at that moment, so it can do nothing they could not do themselves.
 * A day begins at most once, whatever happens to the server or to the clock. It waits for nobody: while the previous work is open the day
 * is left out, and the days that passed while nothing worked are not caught up. Spec: docs/specs/agent-work.md
 */
const { kyivWallTimeToUtc } = require('../kyivWallTime');
const { addDays, todayKyivDate } = require('../taskScheduling');
const { createLogger } = require('../../utils/logger');
const params = require('./actions/params');
const { isManager, loadAgent, mayDelegateTo, requirePerson, whyUnavailable } = require('./agents');
const { audit } = require('./audit');
const { OUTCOME_LABELS, SCHEDULE_REASONS, TEXT } = require('./constants');
const { delegate, findOpenBySource } = require('./delegations');
const { refuse } = require('./errors');
const { can, loadPerson } = require('./people');
const { loadSettings, mayUse } = require('./settings');
const { inTransaction } = require('./store');

const log = createLogger('AgentSchedules');
const MAX_PER_PERSON = 20;
const COLUMNS = `schedule.*, schedule.last_day::text AS last_day, schedule.until_day::text AS until_day, agent.name AS agent_name, agent.avatar, agent.status AS agent_status,
    COALESCE(NULLIF(owner.name, ''), owner.username) AS owner_name`;
const TABLES = 'ai_agent_schedules schedule JOIN ai_agents agent ON agent.id = schedule.agent_id LEFT JOIN users owner ON owner.id = schedule.owner_user_id';

// ---------- Days ----------

/** 1 is Monday, 7 is Sunday. */
const weekdayOf = day => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;
const startsAt = (rule, day) => kyivWallTimeToUtc(day, rule.minute_of_day);
/** One of its days, not settled yet and not after the last one. */
const isItsDay = (rule, day) => rule.weekdays.includes(weekdayOf(day)) && !(rule.last_day && day <= rule.last_day) && !(rule.until_day && day > rule.until_day);

/** The next start after this moment, or null when the last day has passed. */
function nextStart(rule, now = new Date()) {
    const today = todayKyivDate(now);
    for (let ahead = 0; ahead <= 7; ahead += 1) {
        const day = addDays(today, ahead);
        if (isItsDay(rule, day) && startsAt(rule, day) > now) return startsAt(rule, day);
    }
    return null;
}

// ---------- What people set up ----------

const isMine = (person, rule) => Number(rule.owner_user_id) === Number(person.id);
const notFound = () => refuse('schedule_not_found', 404, 'Розклад не знайдено.');
const clock = minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

const view = (person, rule) => ({
    id: rule.id, title: rule.title, goal: rule.goal, agent: { id: rule.agent_id, name: rule.agent_name, avatar: rule.avatar, status: rule.agent_status }, owner: rule.owner_user_id ? { id: rule.owner_user_id, name: rule.owner_name } : null,
    mine: isMine(person, rule), weekdays: rule.weekdays, time: clock(rule.minute_of_day), dueDays: rule.due_days, untilDay: rule.until_day, status: rule.status, reason: SCHEDULE_REASONS[rule.status_reason] || null,
    nextAt: rule.next_run_at, version: rule.version, updatedAt: rule.updated_at,
    last: rule.last_outcome ? { day: rule.last_day, label: OUTCOME_LABELS[rule.last_outcome], workId: isMine(person, rule) ? rule.last_delegation_id : null } : null
});

/** Their own, and for a manager every schedule of the business: somebody has to be able to stop it. */
async function readRules(db, person, businessContext, condition = '') {
    const { rows } = await db.query(
        `SELECT ${COLUMNS} FROM ${TABLES} WHERE schedule.business_context = $1 AND schedule.status <> 'removed' AND (schedule.owner_user_id = $2 OR $3) ${condition}
          ORDER BY (schedule.owner_user_id = $2) DESC, schedule.next_run_at NULLS LAST, schedule.id LIMIT 200`, [businessContext, person.id, isManager(person)]);
    return rows;
}

async function listSchedules(db, { user, businessContext }) {
    const { person } = await requirePerson(db, user, businessContext);
    return (await readRules(db, person, businessContext)).map(rule => view(person, rule));
}

/** What the CRM has stopped and nobody has looked at yet. The person it works for looks; when they have no section any more, the managers. */
async function stoppedSchedules(db, person, settings, businessContext) {
    const found = [];
    for (const rule of await readRules(db, person, businessContext, "AND schedule.status = 'paused' AND schedule.status_reason IS NOT NULL")) {
        if (isMine(person, rule) || !mayUse(await loadPerson(db, rule.owner_user_id, businessContext), settings)) found.push(view(person, rule));
    }
    return found;
}

function readRule(input, now) {
    const weekdays = [...new Set((Array.isArray(input.weekdays) ? input.weekdays : []).map(Number))].sort();
    if (!weekdays.length || weekdays.some(day => !Number.isInteger(day) || day < 1 || day > 7)) throw refuse('bad_schedule', 400, 'Виберіть хоча б один день тижня.');
    const time = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(input.time || '');
    if (!time) throw refuse('bad_schedule', 400, 'Вкажіть час, наприклад 09:00.');
    const dueDays = input.dueDays === undefined ? 0 : Number(input.dueDays);
    if (!Number.isInteger(dueDays) || dueDays < 0 || dueDays > 60) throw refuse('bad_schedule', 400, 'Строк задачі: від 0 до 60 днів.');
    const until = params.day(input.untilDay, { name: 'останній день' });
    if (until && until < todayKyivDate(now)) throw refuse('bad_schedule', 400, 'Останній день уже минув.');
    return {
        title: params.text(input.title, TEXT.title, { required: true, name: 'що зробити' }), goal: params.text(input.goal, TEXT.goal, { name: 'подробиці' }),
        weekdays, minute_of_day: Number(time[1]) * 60 + Number(time[2]), due_days: dueDays, until_day: until
    };
}

/** The agent this person may give work to now; the same refusals as in the window «Доручити агенту». */
async function readAgent(client, person, id, businessContext) {
    if (!can(person, 'tasks.create')) throw refuse('forbidden', 403, 'Ви не можете створювати задачі.');
    const agent = await loadAgent(client, id, businessContext, { lock: 'FOR SHARE OF agent' });
    if (!agent || !mayDelegateTo(person, agent)) throw refuse('agent_not_found', 404, 'Агента не знайдено.');
    if (whyUnavailable(agent)) throw refuse('agent_unavailable', 409, `Агент зараз не працює: ${whyUnavailable(agent).toLowerCase()}.`);
    return agent;
}

function firstStart(rule, now) {
    const at = nextStart(rule, now);
    if (!at) throw refuse('bad_schedule', 400, 'До останнього дня немає жодного запуску. Змініть дні або останній день.');
    return at;
}

const note = (client, person, rule, code) => audit(client, {
    businessContext: rule.business_context, kind: 'schedule', decision: 'info', code, agentId: rule.agent_id, initiatorUserId: rule.owner_user_id, actorUserId: person?.id, resourceType: 'schedule', resourceId: rule.id });

async function createSchedule(db, { user, businessContext, input = {}, now = new Date() }) {
    const { person } = await requirePerson(db, user, businessContext);
    const rule = readRule(input, now);
    const saved = await inTransaction(db, async client => {
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`agent-schedules:${businessContext}:${person.id}`]);
        const agent = await readAgent(client, person, input.agentId, businessContext);
        // The same press again after a lost answer. Two equal schedules would only do the same work twice.
        const { rows: [same] } = await client.query(
            `SELECT id FROM ai_agent_schedules WHERE owner_user_id = $1 AND agent_id = $2 AND status = 'active' AND title = $3 AND goal IS NOT DISTINCT FROM $4
                AND weekdays = $5::smallint[] AND minute_of_day = $6 AND due_days = $7 AND until_day IS NOT DISTINCT FROM $8::date`,
            [person.id, agent.id, rule.title, rule.goal, rule.weekdays, rule.minute_of_day, rule.due_days, rule.until_day]);
        if (same) return same;
        // Those that are over are counted too: they can begin again.
        const { rows: [{ count }] } = await client.query("SELECT COUNT(*)::int FROM ai_agent_schedules WHERE owner_user_id = $1 AND business_context = $2 AND status <> 'removed'", [person.id, businessContext]);
        if (count >= MAX_PER_PERSON) throw refuse('too_many_schedules', 409, `У вас уже ${MAX_PER_PERSON} розкладів. Приберіть зайвий.`);
        const { rows: [row] } = await client.query(
            `INSERT INTO ai_agent_schedules (business_context, agent_id, grant_version, owner_user_id, title, goal, weekdays, minute_of_day, due_days, until_day, next_run_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7::smallint[], $8, $9, $10, $11) RETURNING *`,
            [businessContext, agent.id, agent.grant_version, person.id, rule.title, rule.goal, rule.weekdays, rule.minute_of_day, rule.due_days, rule.until_day, firstStart(rule, now)]);
        await note(client, person, row, 'created');
        return row;
    });
    return oneSchedule(db, person, saved.id, businessContext);
}

async function lockRule(client, id, businessContext) {
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number < 1 || number > 2147483647) throw notFound();
    const { rows: [rule] } = await client.query(
        `SELECT ${COLUMNS} FROM ${TABLES} WHERE schedule.id = $1 AND schedule.business_context = $2 AND schedule.status <> 'removed' FOR UPDATE OF schedule`, [number, businessContext]);
    if (!rule) throw notFound();
    return rule;
}

async function oneSchedule(db, person, id, businessContext) {
    const { rows: [rule] } = await db.query(`SELECT ${COLUMNS} FROM ${TABLES} WHERE schedule.id = $1 AND schedule.business_context = $2`, [id, businessContext]);
    return view(person, rule);
}

/** Only the person it starts for may change it. A manager who could would give orders with the rights of somebody else. */
async function updateSchedule(db, { user, businessContext, id, input = {}, now = new Date() }) {
    const { person } = await requirePerson(db, user, businessContext);
    await inTransaction(db, async client => {
        const before = await lockRule(client, id, businessContext);
        if (!isMine(person, before)) throw notFound();
        if (Number(input.version) !== before.version) throw refuse('stale', 409, 'Розклад уже змінився. Відкрийте його ще раз.');
        const rule = readRule(input, now);
        const agent = await readAgent(client, person, input.agentId, businessContext);
        // What a person has stopped stays stopped. What the CRM has stopped goes on: they have just looked at everything again.
        const stays = before.status === 'paused' && !before.status_reason;
        await client.query(
            `UPDATE ai_agent_schedules SET agent_id = $2, grant_version = $3, title = $4, goal = $5, weekdays = $6::smallint[], minute_of_day = $7, due_days = $8, until_day = $9,
                    status = $10, status_reason = NULL, next_run_at = $11, version = version + 1, updated_at = NOW() WHERE id = $1`,
            [before.id, agent.id, agent.grant_version, rule.title, rule.goal, rule.weekdays, rule.minute_of_day, rule.due_days, rule.until_day, stays ? 'paused' : 'active',
                stays ? null : firstStart({ ...rule, last_day: before.last_day }, now)]);
        await note(client, person, { ...before, agent_id: agent.id }, 'changed');
    });
    return oneSchedule(db, person, id, businessContext);
}

/** A manager may stop or remove any schedule; only its own person starts it again, because it works with their rights. */
async function setScheduleStatus(db, { user, businessContext, id, status, now = new Date() }) {
    if (!['active', 'paused', 'removed'].includes(status)) throw refuse('bad_schedule', 400, 'Невідомий стан розкладу.');
    const { person } = await requirePerson(db, user, businessContext);
    await inTransaction(db, async client => {
        const rule = await lockRule(client, id, businessContext);
        if (!isMine(person, rule) && !(isManager(person) && status !== 'active')) throw notFound();
        if (rule.status === status) return;
        const agent = status === 'active' ? await readAgent(client, person, rule.agent_id, businessContext) : null;
        await client.query('UPDATE ai_agent_schedules SET status = $2, status_reason = NULL, next_run_at = $3, grant_version = COALESCE($4, grant_version), version = version + 1, updated_at = NOW() WHERE id = $1',
            [rule.id, status, agent && firstStart(rule, now), agent && agent.grant_version]);
        await note(client, person, rule, status === 'active' ? 'resumed' : status);
    });
    return status === 'removed' ? null : oneSchedule(db, person, id, businessContext);
}

// ---------- The start ----------

/** Why this day cannot begin. `stop`: it will not get better by itself, a person has to look. */
async function obstacleOf(db, rule) {
    const person = await loadPerson(db, rule.owner_user_id, rule.business_context);
    if (!mayUse(person, await loadSettings(db, rule.business_context))) return { stop: 'person_no_section' };
    if (!can(person, 'tasks.create')) return { stop: 'person_no_right' };
    const agent = await loadAgent(db, rule.agent_id, rule.business_context);
    if (!agent || agent.status === 'revoked') return { stop: 'agent_revoked' };
    if (!mayDelegateTo(person, agent)) return { stop: 'agent_closed' };
    if (agent.grant_version !== rule.grant_version) return { stop: 'grant_changed' };
    return whyUnavailable(agent) ? { skip: 'agent_unavailable' } : null;
}

// A rule changed by a person in the meantime is left alone: it has its own next start.
const SAME = "schedule.id = $1 AND schedule.version = $2 AND date_trunc('milliseconds', schedule.next_run_at) = $3 AND schedule.status = 'active'";

/**
 * Asked under the locks of the transaction that gives the work. Between the list of the minute and the start of this one a person may have
 * stopped, removed or changed it, or the agent may have lost a right: then nothing begins, and the next minute reads what is true.
 */
const stillDue = rule => async client => {
    const { rowCount } = await client.query(
        `SELECT 1 FROM ai_agent_schedules schedule JOIN ai_agents agent ON agent.id = schedule.agent_id AND agent.grant_version = schedule.grant_version
          WHERE ${SAME} FOR SHARE`, [rule.id, rule.version, rule.next_run_at]);
    if (!rowCount) throw refuse('schedule_changed', 409, 'Розклад щойно змінили.');
};

async function settle(db, rule, now, { outcome, day, workId = null }) {
    const next = nextStart({ ...rule, last_day: day }, now);
    await db.query(
        `UPDATE ai_agent_schedules schedule SET last_outcome = $4, last_day = $5::date, last_delegation_id = COALESCE($6, last_delegation_id), next_run_at = $7,
                status = CASE WHEN $7::timestamptz IS NULL THEN 'finished' ELSE status END, updated_at = NOW() WHERE ${SAME}`,
        [rule.id, rule.version, rule.next_run_at, outcome, day, workId, next]);
    return outcome;
}

async function stopRule(db, rule, reason) {
    await inTransaction(db, async client => {
        const { rowCount } = await client.query(
            `UPDATE ai_agent_schedules schedule SET status = 'paused', status_reason = $4, next_run_at = NULL, version = version + 1, updated_at = NOW() WHERE ${SAME}`, [rule.id, rule.version, rule.next_run_at, reason]);
        if (rowCount) await note(client, null, rule, reason);
    });
    return reason;
}

/** One schedule whose time has come. Every step may be repeated after a crash: the day is in the key of the request. */
async function begin(db, rule, now) {
    const today = todayKyivDate(now);
    // Today may still begin, only later. The days before it are over.
    if (!isItsDay(rule, today) || startsAt(rule, today) > now) return settle(db, rule, now, { outcome: 'missed', day: todayKyivDate(rule.next_run_at) });
    const obstacle = await obstacleOf(db, rule);
    if (obstacle?.stop) return stopRule(db, rule, obstacle.stop);
    if (obstacle) return settle(db, rule, now, { outcome: obstacle.skip, day: today });
    const source = { kind: 'schedule', id: String(rule.id) };
    const idempotencyKey = `schedule:${rule.id}:${today}`;
    const open = await findOpenBySource(db, rule.business_context, source);
    if (open && open.idempotency_key !== idempotencyKey) return settle(db, rule, now, { outcome: 'still_open', day: today });
    let answer;
    try {
        answer = await delegate(db, {
            user: { id: rule.owner_user_id }, businessContext: rule.business_context, agentId: rule.agent_id, source, bySchedule: stillDue(rule), goal: rule.goal || undefined, idempotencyKey,
            task: { title: rule.title, date: addDays(today, rule.due_days) }
        });
    } catch (error) {
        // Switched off, stopped or changed this very second: nothing is settled, the day may still begin.
        if (['agents_halted', 'agent_work_disabled', 'schedule_changed'].includes(error.code)) return error.code;
        if (!(Number(error.statusCode) >= 400 && Number(error.statusCode) < 500)) throw error;
        log.warn(`Schedule ${rule.id} was refused: ${error.code}`);
        return settle(db, rule, now, { outcome: 'refused', day: today });
    }
    return settle(db, rule, now, { outcome: 'started', day: today, workId: answer.delegation.id });
}

/** Asked every minute by the job of agents. While agents are off or stopped nothing begins and nothing is settled. */
async function startDue(db, { now = new Date() } = {}) {
    const { rows } = await db.query(
        `SELECT ${COLUMNS} FROM ${TABLES} JOIN ai_agent_settings settings ON settings.business_context = schedule.business_context
          WHERE schedule.status = 'active' AND schedule.next_run_at <= $1 AND settings.mode <> 'off' AND NOT settings.halted ORDER BY schedule.next_run_at, schedule.id LIMIT 100`, [now]);
    const outcomes = [];
    for (const rule of rows) {
        // One broken schedule does not hold the others; it is asked again in a minute.
        try { outcomes.push([rule.id, await begin(db, rule, now)]); } catch (error) { log.error(`Schedule ${rule.id} has not begun: ${error.message}`); }
    }
    return outcomes;
}

module.exports = { createSchedule, listSchedules, nextStart, setScheduleStatus, startDue, stoppedSchedules, updateSchedule };
