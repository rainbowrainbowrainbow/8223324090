'use strict';

/**
 * How a task ended when the work was not done: «Не виконано», «Є причина», «Створено помилково».
 *
 * - missed: the task is closed but stays in the indicators exactly like an open overdue task.
 * - excused: the reason was accepted; the task leaves the indicators. An open task stays open,
 *   because the work itself may still be needed.
 * - created_by_mistake: the task should never have existed; it is closed and leaves the indicators.
 *
 * Nothing here runs by itself: every outcome is a person's click.
 */
const { withTaskExecutionTransaction, getVisibleTask, normalizeTaskRow } = require('./taskExecution');
const {
    canChangeTaskStatus, canUseTaskRouteCapability, isTaskCoAssignee, normalizeUserId, ownsTask
} = require('./taskPolicy');
const { isPrivateOrPersonal, isTerminalOrArchived } = require('./taskAutomationPolicy');
const { resolveCapability } = require('./accountAccessPolicy');
const { logTaskActionEvent } = require('./taskActionHistory');
const { TASK_ACTION_TYPES } = require('./taskActionConstants');
const { pickShiftTaskOwner } = require('./shiftTaskOwner');
const shiftConfig = require('../config/shiftTaskOwners');
const log = require('../utils/logger').createLogger('task-outcome');

const REASON_MAX = 1000;
const EXCUSE_DECISIONS = Object.freeze(['excused', 'created_by_mistake', 'rejected']);
const OUTCOME_LABELS = Object.freeze({
    excused: 'Причину прийнято', created_by_mistake: 'Створено помилково', rejected: 'Причину не прийнято'
});

function fail(statusCode, code, message) {
    return Object.assign(new Error(message), { statusCode, code });
}

function cleanReason(value, { required = false } = {}) {
    const reason = String(value || '').trim().slice(0, REASON_MAX);
    if (required && !reason) throw fail(400, 'TASK_OUTCOME_REASON_REQUIRED', 'Опишіть причину');
    return reason || null;
}

/** The person answers for this task, so they may explain it and may not judge it. */
function answersForTask(actor, task) {
    return ownsTask(actor, task) || isTaskCoAssignee(actor, task);
}

function isMissed(task) {
    return task.outcome === 'missed' && Boolean(task.archived_at);
}

function canRequestExcuse(actor, task) {
    return answersForTask(actor, task) && !isPrivateOrPersonal(task) && Boolean(task.deadline)
        && !task.excuse_requested_at && !['excused', 'created_by_mistake'].includes(task.outcome)
        && (isMissed(task) || !isTerminalOrArchived(task));
}

function canMarkMissed(actor, task) {
    return canChangeTaskStatus(actor, task) && !isPrivateOrPersonal(task) && Boolean(task.deadline)
        && !isTerminalOrArchived(task);
}

/** Deciding needs the review right and somebody other than the people who answer for the task. */
function canJudgeTask(actor, task) {
    return canUseTaskRouteCapability(actor, 'review') && !answersForTask(actor, task) && !isPrivateOrPersonal(task);
}

function canDecideExcuse(actor, task) {
    return canJudgeTask(actor, task) && Boolean(task.excuse_requested_at) && !task.excuse_decided_at
        && (isMissed(task) || !isTerminalOrArchived(task));
}

function canMarkMistake(actor, task) {
    return canJudgeTask(actor, task) && (isMissed(task) || !isTerminalOrArchived(task));
}

function hasAction(user, key) {
    return resolveCapability(user, key, { type: 'action' }).allowed;
}

async function ownerIsReviewer(query, task) {
    if (!task.owner_user_id) return false;
    const { rows: [owner] } = await query.query('SELECT role, extra_roles FROM users WHERE id = $1', [task.owner_user_id]);
    return Boolean(owner) && hasAction(owner, 'tasks.review');
}

/** A task of an administrator is judged by a manager, not by another administrator. */
async function assertMayJudge(query, actor, task) {
    if (!canJudgeTask(actor, task)) {
        throw fail(403, 'TASK_OUTCOME_FORBIDDEN', answersForTask(actor, task)
            ? 'Рішення щодо своєї задачі ухвалює інша людина' : 'Недостатньо прав для цього рішення');
    }
    if (await ownerIsReviewer(query, task)
        && !hasAction(actor, 'tasks.scope.team') && !hasAction(actor, 'tasks.scope.business')) {
        throw fail(403, 'TASK_OUTCOME_MANAGER_REQUIRED', 'Щодо задачі адміністратора вирішує менеджер');
    }
}

/** One guarded write for every outcome. `close` moves an open task to the archive. */
async function writeOutcome(query, task, changes, { close = false } = {}) {
    const fields = { ...changes };
    const closing = close && !isTerminalOrArchived(task);
    if (closing) {
        Object.assign(fields, { status: 'archived', workflow_state: 'archived', archive_reason: `task_${changes.outcome}` });
        if (changes.outcome === 'missed') fields.schedule_status = 'missed';
    }
    const values = [task.id, task.version || 1];
    const setters = Object.entries(fields).map(([column, value]) => {
        values.push(value);
        return `${column} = $${values.length}`;
    });
    if (closing) setters.push('archived_at = NOW()');
    if (closing && changes.outcome === 'missed') setters.push('missed_at = NOW()');
    if (changes.outcome) setters.push('outcome_at = NOW()');
    if (changes.excuse_requested_by_user_id) setters.push('excuse_requested_at = NOW()');
    if (changes.excuse_decision) setters.push('excuse_decided_at = NOW()');
    const { rows } = await query.query(
        `UPDATE tasks SET ${setters.join(', ')}, updated_at = NOW(), version = COALESCE(version, 1) + 1
         WHERE id = $1 AND COALESCE(version, 1) = $2
         RETURNING *`, values
    );
    if (!rows.length) throw fail(409, 'TASK_STALE_WRITE', 'Задачу вже оновлено. Відкрийте її повторно.');
    if (closing) {
        await query.query(
            `UPDATE my_day_time_entries
             SET ended_at = GREATEST(clock_timestamp(), started_at + INTERVAL '1 millisecond'), updated_at = NOW()
             WHERE task_id = $1 AND ended_at IS NULL`, [task.id]
        );
    }
    return rows[0];
}

function snapshot(task) {
    return { status: task.status || 'todo', outcome: task.outcome || null, excuseDecision: task.excuse_decision || null };
}

async function record(query, { before, after, actionType, actor, options, meta }) {
    const historyEvent = await logTaskActionEvent({
        taskId: after.id, actionType, actor, sourceSurface: options.sourceSurface,
        oldValue: snapshot(before), newValue: snapshot(after), meta
    }, { pool: query });
    return { task: normalizeTaskRow(after), historyEvent };
}

/** «Не виконано» by the people who work on the task, «Створено помилково» by whoever may judge it. */
async function setTaskOutcome(taskId, { outcome, reason } = {}, actor, options = {}) {
    if (!['missed', 'created_by_mistake'].includes(outcome)) {
        throw fail(400, 'INVALID_TASK_OUTCOME', 'Оберіть результат задачі');
    }
    const text = cleanReason(reason);
    return withTaskExecutionTransaction(options, async query => {
        const task = await getVisibleTask(taskId, actor, { pool: query, businessScope: options.businessScope });
        if (outcome === 'missed') {
            if (!canChangeTaskStatus(actor, task)) throw fail(403, 'TASK_OUTCOME_FORBIDDEN', 'Недостатньо прав для цієї задачі');
            if (!canMarkMissed(actor, task)) {
                throw fail(409, 'TASK_OUTCOME_NOT_AVAILABLE', 'Позначити «Не виконано» можна лише відкриту робочу задачу зі строком');
            }
        } else {
            await assertMayJudge(query, actor, task);
            if (!canMarkMistake(actor, task)) throw fail(409, 'TASK_OUTCOME_NOT_AVAILABLE', 'Задачу вже закрито');
        }
        const changes = { outcome, outcome_by_user_id: normalizeUserId(actor), outcome_reason: text };
        // An accepted reason stays accepted: closing the work later must not bring the blame back.
        const accepted = outcome === 'missed' && task.outcome === 'excused';
        if (accepted) Object.assign(changes, { outcome: 'excused', outcome_reason: task.outcome_reason });
        const after = await writeOutcome(query, task, changes, { close: true });
        return record(query, {
            before: task, after, actionType: TASK_ACTION_TYPES.OUTCOME_SET, actor, options, meta: { reason: text }
        });
    });
}

/** «Є причина»: the employee explains, the person on duty decides. */
async function requestTaskExcuse(taskId, { reason } = {}, actor, options = {}) {
    const text = cleanReason(reason, { required: true });
    const result = await withTaskExecutionTransaction(options, async query => {
        const task = await getVisibleTask(taskId, actor, { pool: query, businessScope: options.businessScope });
        if (!answersForTask(actor, task)) {
            throw fail(403, 'TASK_EXCUSE_FORBIDDEN', 'Пояснити причину може лише виконавець задачі');
        }
        if (!canRequestExcuse(actor, task)) {
            throw fail(409, 'TASK_EXCUSE_NOT_AVAILABLE', task.excuse_requested_at
                ? 'Причину вже надіслано' : 'Для цієї задачі пояснення не потрібне');
        }
        const after = await writeOutcome(query, task, {
            excuse_reason: text, excuse_requested_by_user_id: normalizeUserId(actor)
        });
        const { owner: decider } = await pickShiftTaskOwner(query, {
            businessContext: task.business_context || 'event_genix',
            professions: await ownerIsReviewer(query, task) ? ['manager'] : shiftConfig.DUTY_PROFESSIONS,
            at: Date.now(), transaction: true
        });
        const blocked = !decider || answersForTask({ id: decider.id }, task);
        if (!blocked) {
            // Administrators only see their own tasks; watching lets this one open the request.
            await query.query(
                `INSERT INTO task_observers (task_id, user_id, access_level, added_by) VALUES ($1, $2, 'watch', $3)
                 ON CONFLICT (task_id, user_id) DO NOTHING`, [task.id, decider.id, normalizeUserId(actor)]
            );
        }
        return {
            ...await record(query, {
                before: task, after, actionType: TASK_ACTION_TYPES.EXCUSE_REQUESTED, actor, options,
                meta: { reason: text, deciderUserId: blocked ? null : decider.id }
            }),
            deciderUserId: blocked ? null : decider.id
        };
    });
    await notify(options, result.deciderUserId, result.task, `Є причина щодо задачі «${result.task.title}»: ${text}`);
    return result;
}

async function decideTaskExcuse(taskId, { decision, reason } = {}, actor, options = {}) {
    if (!EXCUSE_DECISIONS.includes(decision)) throw fail(400, 'INVALID_EXCUSE_DECISION', 'Оберіть рішення');
    const text = cleanReason(reason);
    const result = await withTaskExecutionTransaction(options, async query => {
        const task = await getVisibleTask(taskId, actor, { pool: query, businessScope: options.businessScope });
        await assertMayJudge(query, actor, task);
        if (!canDecideExcuse(actor, task)) {
            throw fail(409, 'TASK_EXCUSE_NOT_PENDING', 'Ця задача не чекає рішення щодо причини');
        }
        const actorId = normalizeUserId(actor);
        const changes = { excuse_decision: decision, excuse_decided_by_user_id: actorId };
        if (decision !== 'rejected') {
            Object.assign(changes, { outcome: decision, outcome_by_user_id: actorId, outcome_reason: text || task.excuse_reason });
        }
        const after = await writeOutcome(query, task, changes, { close: decision === 'created_by_mistake' });
        return record(query, {
            before: task, after, actionType: TASK_ACTION_TYPES.EXCUSE_DECIDED, actor, options, meta: { decision, reason: text }
        });
    });
    await notify(options, result.task.excuse_requested_by_user_id, result.task,
        `${OUTCOME_LABELS[decision]}: «${result.task.title}»${text ? `. ${text}` : ''}`);
    return result;
}

/** The decision is already saved, so a failed notice is logged and never undoes it. */
async function notify(options, userId, task, text) {
    if (!userId) return;
    try {
        const { defaultDeliverers, reminderUrl } = require('./taskKpiReminder');
        const deliver = options.deliver || defaultDeliverers().crm;
        await deliver({
            userId, text,
            metadata: { taskReminder: {
                taskId: task.id, department: null, title: task.title,
                dueAt: task.deadline ? new Date(task.deadline).toISOString() : null,
                kind: 'outcome', url: reminderUrl(task.id, task.business_context)
            } }
        });
    } catch (error) {
        log.warn(`Task outcome notice failed for task ${task.id}: ${error.message}`);
    }
}

module.exports = {
    canDecideExcuse, canMarkMissed, canMarkMistake, canRequestExcuse,
    decideTaskExcuse, requestTaskExcuse, setTaskOutcome
};
