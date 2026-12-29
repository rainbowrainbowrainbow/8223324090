'use strict';

/**
 * Signals about deadlines: the assignee 60/30/10 minutes before, the administrator on shift after.
 *
 * Stateless pull job, once a minute, built like services/taskKpiReminder.js: the trigger is always
 * derived from the deadline stored now, so a moved event moves its signals and a closed task stops
 * them. A row in task_overdue_signals is claimed before anything is sent, so a retry, a restart or
 * two server instances signal at most once. One channel only (CRM chat): the same event is never
 * repeated elsewhere.
 *
 * A task made for a booking reaches the administrator at its deadline, any other task after
 * 120 overdue working minutes. A task of the administrator on duty goes to a manager instead.
 */
const config = require('../config/taskOverdueSignals');
const shiftConfig = require('../config/shiftTaskOwners');
const { taskIsPersonalSql } = require('./taskModeSql');
const { addDays, kyivWallTimeToUtc, todayKyivDate } = require('./taskScheduling');
const { bookingDateIsWeekend, timeToMinutes } = require('./booking');
const { defaultDeliverers, reminderUrl } = require('./taskKpiReminder');

const MINUTE = 60 * 1000;
const CHANNEL = 'crm';
const MAX_TASKS_PER_TICK = 500;
// Long enough for 120 working minutes to run over a closed night.
const DUTY_LOOKBACK_HOURS = 48;
const DUTY_KINDS = Object.freeze({ deadline: 'duty_deadline', working: 'duty_120' });

const OPEN_SQL = `COALESCE(t.status, 'todo') NOT IN ('done','completed','archived','cancelled')
            AND t.archived_at IS NULL AND t.outcome IS NULL AND t.excuse_requested_at IS NULL`;
const WORK_TASK_SQL = `COALESCE(t.visibility, 'team') NOT IN ('private','me_only') AND NOT ${taskIsPersonalSql('t')}`;

function formatKyiv(value) {
    return new Intl.DateTimeFormat('uk-UA', {
        timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hour12: false
    }).format(new Date(value));
}

/** The smallest mark the deadline has already crossed: 45 minutes left means the 60-minute signal. */
function ownerLead(deadline, now, leads = config.OWNER_LEAD_MINUTES) {
    const left = (new Date(deadline).getTime() - now.getTime()) / MINUTE;
    return left > 0 ? [...leads].sort((a, b) => a - b).find(lead => left <= lead) || null : null;
}

/** The moment when `minutes` of company working time have passed since `from`. */
function addWorkingMinutes(from, minutes, hours) {
    let left = minutes * MINUTE;
    let date = todayKyivDate(new Date(from));
    for (let day = 0; day < 14; day += 1, date = addDays(date, 1)) {
        const { start, end } = bookingDateIsWeekend(date) ? hours.weekend : hours.weekday;
        const opens = Math.max(new Date(from).getTime(), new Date(kyivWallTimeToUtc(date, timeToMinutes(start))).getTime());
        const available = new Date(kyivWallTimeToUtc(date, timeToMinutes(end))).getTime() - opens;
        if (available <= 0) continue;
        if (left <= available) return new Date(opens + left);
        left -= available;
    }
    return null;
}

// Task Center stores these timestamps as UTC without a zone. Decode them
// before comparing with a clock instant or returning a deadline to node-postgres.
const SIGNAL_TASKS_SQL = `(
    SELECT id, title, deadline AT TIME ZONE 'UTC' AS deadline,
           created_at AT TIME ZONE 'UTC' AS created_at, business_context, owner_user_id,
           task_kind, checklist_template_key, control_policy, source_type, assigned_to,
           status, archived_at, outcome, excuse_requested_at, visibility, task_mode, category
      FROM tasks
)`;

async function findOwnerTasks(db, now) {
    const { rows } = await db.query(
        `SELECT t.id, t.title, t.deadline, t.created_at, t.business_context, t.owner_user_id,
                (t.task_kind = 'checklist' OR t.checklist_template_key IS NOT NULL
                 OR COALESCE(t.control_policy->>'kpi_reminder', '') = 'true') AS has_hour_reminder
           FROM ${SIGNAL_TASKS_SQL} t
           JOIN users ou ON ou.id = t.owner_user_id
          WHERE ${OPEN_SQL} AND ${WORK_TASK_SQL}
            AND t.deadline > $1::timestamptz
            AND t.deadline <= $1::timestamptz + ($2 || ' minutes')::interval
          ORDER BY t.deadline ASC
          LIMIT ${MAX_TASKS_PER_TICK}`,
        [now, String(Math.max(...config.OWNER_LEAD_MINUTES))]
    );
    return rows;
}

async function findOverdueTasks(db, now) {
    const { rows } = await db.query(
        `SELECT t.id, t.title, t.deadline, t.business_context, t.owner_user_id, t.source_type,
                COALESCE(NULLIF(ou.name, ''), ou.username, t.assigned_to) AS owner_name,
                ARRAY(SELECT ca.user_id FROM task_co_assignees ca WHERE ca.task_id = t.id) AS co_assignee_user_ids
           FROM ${SIGNAL_TASKS_SQL} t
           LEFT JOIN users ou ON ou.id = t.owner_user_id
          WHERE ${OPEN_SQL} AND ${WORK_TASK_SQL}
            AND t.deadline <= $1::timestamptz
            AND t.deadline > $1::timestamptz - ($2 || ' hours')::interval
            AND NOT EXISTS (SELECT 1 FROM task_overdue_signals s
                             WHERE s.task_id = t.id AND s.due_at = t.deadline AND s.kind IN ('duty_deadline', 'duty_120'))
          ORDER BY t.deadline DESC
          LIMIT ${MAX_TASKS_PER_TICK}`,
        [now, String(DUTY_LOOKBACK_HOURS)]
    );
    return rows;
}

async function claimSignal(db, task, recipientUserId, kind) {
    const { rows } = await db.query(
        `INSERT INTO task_overdue_signals (task_id, due_at, recipient_user_id, kind, channel, business_context)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT DO NOTHING
         RETURNING task_id`,
        [task.id, task.deadline, recipientUserId, kind, CHANNEL, task.business_context || null]
    );
    return rows.length === 1;
}

async function finishClaim(db, task, recipientUserId, kind, status, messageId = null) {
    await db.query(
        `UPDATE task_overdue_signals
            SET status = $6, message_id = $7, sent_at = CASE WHEN $6 = 'sent' THEN now() ELSE sent_at END
          WHERE task_id = $1 AND due_at = $2 AND recipient_user_id = $3 AND kind = $4 AND channel = $5`,
        [task.id, task.deadline, recipientUserId, kind, CHANNEL, status, messageId]
    );
}

async function taskStillDue(db, task) {
    const { rows } = await db.query(
        `SELECT 1 FROM tasks t WHERE t.id = $1 AND ${OPEN_SQL} AND t.deadline = ($2::timestamptz AT TIME ZONE 'UTC')`,
        [task.id, task.deadline]
    );
    return rows.length === 1;
}

/** The administrator on shift, or a manager when that administrator is the one who is late. */
async function dutyPerson(db, task, now, pick) {
    const involved = new Set([task.owner_user_id, ...(task.co_assignee_user_ids || [])].map(Number));
    for (const professions of [shiftConfig.DUTY_PROFESSIONS, ['manager']]) {
        const { owner } = await pick(db, {
            businessContext: task.business_context || 'event_genix', professions, at: now.getTime(), now
        });
        if (owner && !involved.has(Number(owner.id))) return owner;
    }
    return null;
}

async function signal(db, task, { userId, kind, text }, { mode, deliverers, log, stats }) {
    if (!(await claimSignal(db, task, userId, kind))) return;
    try {
        if (!(await taskStillDue(db, task))) {
            await finishClaim(db, task, userId, kind, 'skipped');
            stats.skipped += 1;
            return;
        }
        if (mode !== 'send') {
            await finishClaim(db, task, userId, kind, 'logged');
            stats.logged += 1;
            return;
        }
        const messageId = await deliverers.crm({
            userId, text,
            metadata: { taskReminder: {
                taskId: task.id, department: null, title: task.title,
                dueAt: new Date(task.deadline).toISOString(), kind, url: reminderUrl(task.id, task.business_context)
            } }
        });
        await finishClaim(db, task, userId, kind, 'sent', messageId);
        stats.sent += 1;
    } catch (error) {
        // The claim stays: a failed signal is not retried, so nobody gets it twice.
        stats.failed += 1;
        if (log) log.warn('Task overdue signal failed', { taskId: task.id, kind, error: error.message });
        try { await finishClaim(db, task, userId, kind, 'failed'); } catch (_) { /* ignore */ }
    }
}

/** One scheduler tick. `deps` is for tests: { now, mode, deliverers, log, pickOwner, workingHours }. */
async function runTaskOverdueSignals(db, deps = {}) {
    const mode = deps.mode || config.MODE;
    const stats = { mode, checked: 0, logged: 0, sent: 0, skipped: 0, failed: 0, noDutyPerson: 0 };
    if (!['log', 'send'].includes(mode)) return stats;
    const now = deps.now ? new Date(deps.now) : new Date();
    const context = { mode, log: deps.log || null, stats, deliverers: { ...defaultDeliverers(), ...(deps.deliverers || {}) } };

    for (const task of await findOwnerTasks(db, now)) {
        stats.checked += 1;
        const lead = ownerLead(task.deadline, now);
        // Checklists already get their own reminder an hour before (services/taskKpiReminder.js).
        if (!lead || (lead === 60 && task.has_hour_reminder)) continue;
        // A task created five minutes before its deadline does not need «10 minutes left».
        if (task.created_at && new Date(task.created_at).getTime() > new Date(task.deadline).getTime() - lead * MINUTE) continue;
        await signal(db, task, {
            userId: task.owner_user_id, kind: `owner_${lead}`,
            text: `Строк о ${formatKyiv(task.deadline)}: «${task.title}»`
        }, context);
    }

    const overdue = await findOverdueTasks(db, now);
    if (!overdue.length) return stats;
    const hours = deps.workingHours || await require('./companyWorkingHours').loadCompanyWorkingHours(db);
    const pick = deps.pickOwner || require('./shiftTaskOwner').pickShiftTaskOwner;
    for (const task of overdue) {
        stats.checked += 1;
        const beforeEvent = task.source_type === 'booking';
        const signalAt = beforeEvent ? new Date(task.deadline)
            : addWorkingMinutes(task.deadline, config.DUTY_WORKING_MINUTES, hours);
        const late = signalAt ? now.getTime() - signalAt.getTime() : -1;
        if (late < 0 || late > config.DUTY_FRESH_MINUTES * MINUTE) continue;
        const duty = await dutyPerson(db, task, now, pick);
        if (!duty) { stats.noDutyPerson += 1; continue; }
        await signal(db, task, {
            userId: duty.id, kind: beforeEvent ? DUTY_KINDS.deadline : DUTY_KINDS.working,
            text: `Прострочено з ${formatKyiv(task.deadline)}: «${task.title}»${task.owner_name ? ` · ${task.owner_name}` : ' · без виконавця'}`
        }, context);
    }
    return stats;
}

/** Scheduler entry point (server.js, every 60 s). */
async function checkTaskOverdueSignals() {
    const { pool } = require('../db');
    const log = require('../utils/logger').createLogger('task-overdue-signals');
    return runTaskOverdueSignals(pool, { log });
}

module.exports = { addWorkingMinutes, checkTaskOverdueSignals, ownerLead, runTaskOverdueSignals };
