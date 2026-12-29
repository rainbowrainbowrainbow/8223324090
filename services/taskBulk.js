'use strict';

// Bulk task actions for POST /api/tasks/bulk.
// Policy (owner decision 2026-12-16): a request with more than one distinct id is allowed
// with the registry action tasks.bulk (creator, admin, manager). Everyone else
// works on one task at a time. Bulk actors get a per-task result list, not all-or-nothing.

const { CLOSED_TASK_HANDOVER, isTerminalOrArchived, taskOutcomeOwnerChangeSql } = require('./taskAutomationPolicy');
const { canBulkManageTasks } = require('./taskPolicy');

const MANAGER_ONLY_CODE = 'TASK_BULK_MANAGER_ONLY';
const MANAGER_ONLY_MESSAGE = 'Масові дії із задачами доступні лише ролям «Творець», «Адміністратор» і «Менеджер». Виконуйте задачі по одній.';
const BANQUET_DEPOSIT_CODE = 'TASK_BANQUET_DEPOSIT_REQUIRED';
const FINISHED = ['done', 'cancelled', 'archived'];

const MESSAGES = {
    TASK_BULK_TARGET_NOT_FOUND: 'Задачу не знайдено або вона недоступна',
    TASK_NOT_VISIBLE: 'Задачу не знайдено або вона недоступна',
    TASK_BULK_MUTATION_FORBIDDEN: 'Немає прав змінювати цю задачу',
    TASK_ACTION_FORBIDDEN: 'Немає прав змінювати цю задачу',
    TASK_BULK_REASSIGN_FORBIDDEN: 'Немає прав перепризначати цю задачу',
    TASK_NOT_ACTIVE: 'Задача вже не активна',
    TASK_NOT_ARCHIVED: 'Задача не в архіві',
    TASK_CHECKLIST_INCOMPLETE: 'Не заповнено обов’язковий чекліст задачі',
    [CLOSED_TASK_HANDOVER.code]: CLOSED_TASK_HANDOVER.message,
    [BANQUET_DEPOSIT_CODE]: 'Завдаток банкету закривається лише через підтвердження оплати в самій задачі'
};

function parseJson(value) {
    if (value && typeof value === 'object') return value;
    if (typeof value !== 'string') return {};
    try { return JSON.parse(value) || {}; } catch { return {}; }
}

// Server twin of TaskUiShared.taskBanquetDepositRef: such tasks close only through the deposit flow.
function isBanquetDepositTask(task = {}) {
    const meta = parseJson(task.control_meta ?? task.controlMeta);
    const lower = value => String(value || '').toLowerCase();
    return lower(task.source_type ?? task.sourceType) === 'banquet_deposit'
        || lower(task.source_entity_type ?? task.sourceEntityType) === 'banquet_deposit'
        || meta.depositId != null || meta.deposit_id != null;
}

function failure(id, code, error, status) {
    return { id, ok: false, code, error: error || MESSAGES[code] || 'Не вдалося виконати дію', status: status || 409 };
}

function failureFromError(id, err) {
    const code = err?.code || 'TASK_ACTION_FAILED';
    const status = err?.statusCode || 500;
    const known = MESSAGES[code];
    return failure(id, code, known || err?.message, status);
}

function summarize(results, requested) {
    const failed = results.filter(item => !item.ok);
    const first = failed[0];
    return failed.length
        ? `Виконано ${requested - failed.length} з ${requested}. ${first.error}`
        : '';
}

function publicResults(results) {
    return results.map(({ status, ...rest }) => rest);
}

function finish(results, affected, extra = {}) {
    const requested = results.length;
    const succeeded = results.filter(item => item.ok).length;
    if (succeeded > 0) {
        return {
            status: 200,
            body: { success: true, affected, requested, results: publicResults(results), ...extra }
        };
    }
    const first = results[0];
    return {
        status: first?.status || 409,
        body: {
            success: false,
            affected: 0,
            requested,
            error: requested > 1 ? summarize(results, requested) : first?.error,
            code: first?.code,
            results: publicResults(results)
        }
    };
}

async function runBulkTaskAction(input, deps) {
    const { user, scope, body = {} } = input;
    const { ids, action, assignTo, priority } = body;
    if (!Array.isArray(ids) || ids.length === 0) return { status: 400, body: { error: 'ids required' } };
    if (!action) return { status: 400, body: { error: 'action required' } };
    const intIds = ids.map(id => parseInt(id, 10)).filter(id => Number.isInteger(id) && id > 0);
    if (intIds.length === 0) return { status: 400, body: { error: 'No valid ids' } };
    const requestedIds = [...new Set(intIds)];
    if (!['archive', 'restore', 'done', 'assign', 'priority'].includes(action)
        || (action === 'assign' && !assignTo) || (action === 'priority' && !priority)) {
        return { status: 400, body: { error: `Unknown action: ${action}` } };
    }
    if (action === 'priority' && !deps.VALID_PRIORITIES.includes(priority)) {
        return { status: 400, body: { error: 'Invalid priority' } };
    }
    if (requestedIds.length > 1 && !canBulkManageTasks(user)) {
        return { status: 403, body: { success: false, error: MANAGER_ONLY_MESSAGE, code: MANAGER_ONLY_CODE } };
    }
    return action === 'done'
        ? runBulkDone(requestedIds, user, scope, deps)
        : runBulkMutation(requestedIds, action, { assignTo, priority }, user, scope, deps);
}

function scopedSelect(ids, user, scope, deps, lock) {
    const params = [ids];
    const visibility = deps.buildTaskVisibilityScope(user, params, 't');
    const business = deps.appendTaskBusinessScopeSql(params, scope, 't');
    return {
        params,
        visibility,
        business,
        sql: `SELECT t.* FROM tasks t WHERE t.id = ANY($1::int[]) ${visibility} ${business}
              ORDER BY t.id${lock ? ' FOR UPDATE OF t' : ''}`
    };
}

// done: every task goes through completeTask (own transaction, version check, timer stop,
// schedule_status, escalation reset, history event), so one bad task cannot poison the rest.
async function runBulkDone(requestedIds, user, scope, deps) {
    const select = scopedSelect(requestedIds, user, scope, deps, false);
    const rows = (await deps.pool.query(select.sql, select.params)).rows;
    const byId = new Map(rows.map(task => [Number(task.id), task]));
    const results = [];
    const completed = [];
    for (const id of requestedIds) {
        const task = byId.get(id);
        if (!task) { results.push(failure(id, 'TASK_BULK_TARGET_NOT_FOUND', null, 404)); continue; }
        if (task.status === 'done') { results.push({ id, ok: true, noop: true }); continue; }
        if (FINISHED.includes(task.status)) { results.push(failure(id, 'TASK_NOT_ACTIVE')); continue; }
        if (isBanquetDepositTask(task)) { results.push(failure(id, BANQUET_DEPOSIT_CODE, null, 409)); continue; }
        try {
            const result = await deps.completeTask(id, user, {
                sourceSurface: 'task_page',
                route: 'tasks_bulk_done',
                historyMeta: { bulk: requestedIds.length > 1 },
                businessScope: scope
            });
            results.push({ id, ok: true, status: result.task?.status || 'done', version: result.task?.version });
            if (!result.idempotent) completed.push(result.task);
        } catch (err) {
            results.push(failureFromError(id, err));
        }
    }
    const response = finish(results, completed.length);
    if (deps.afterCompleted && completed.length) {
        try { deps.afterCompleted(completed); } catch { /* fire-and-forget side effects */ }
    }
    return response;
}

function updateSql(action, ctx) {
    const { priority, ownerParams } = ctx;
    const where = 't.id = ANY($1::int[]) ${scope}';
    if (action === 'archive') {
        return { sql: `UPDATE tasks t
             SET status = 'archived', workflow_state = 'archived',
                 archived_at = COALESCE(t.archived_at, NOW()),
                 archive_reason = COALESCE(t.archive_reason, 'manual_bulk'),
                 updated_at = NOW()
             WHERE ${where} AND COALESCE(t.status, 'todo') NOT IN ('archived','cancelled')
             RETURNING t.*`, extra: [] };
    }
    if (action === 'restore') {
        return { sql: `UPDATE tasks t
             SET status = 'todo', workflow_state = 'todo', archived_at = NULL, archive_reason = NULL,
                 duplicate_of_task_id = NULL, completed_at = NULL,
                 outcome = NULL, excuse_requested_at = NULL, excuse_decision = NULL, excuse_decided_at = NULL,
                 updated_at = NOW()
             WHERE ${where} AND COALESCE(t.status, 'todo') = 'archived'
               AND t.archive_reason IS DISTINCT FROM 'booking_rule_merged'
             RETURNING t.*`, extra: [] };
    }
    if (action === 'assign') {
        return { sql: `UPDATE tasks t SET owner_user_id = $@1, assigned_to = $@2,
                 ${taskOutcomeOwnerChangeSql('$@1')}, updated_at = NOW()
             WHERE ${where} AND t.status IS DISTINCT FROM 'cancelled'
               AND (t.owner_user_id IS DISTINCT FROM $@1
                    OR COALESCE(t.assigned_to, '') IS DISTINCT FROM COALESCE($@2, ''))
             RETURNING t.*`, extra: ownerParams };
    }
    if (priority === 'urgent') {
        const minutes = ctx.urgentEscalationMinutes;
        const cooldown = ctx.urgentCooldownMinutes;
        return { sql: `UPDATE tasks t
             SET priority = $@1,
                 escalate_after = COALESCE(t.escalate_after, NOW() + INTERVAL '${minutes} minutes'),
                 next_notification_at = COALESCE(t.next_notification_at, NOW() + INTERVAL '${minutes} minutes'),
                 control_meta = COALESCE(t.control_meta, '{}'::jsonb) || jsonb_build_object(
                    'urgentPriority', jsonb_build_object(
                        'enabled', true, 'escalation', 'no_movement', 'commitment', 'time_required',
                        'escalationMinutes', ${minutes}, 'cooldownMinutes', ${cooldown})),
                 updated_at = NOW()
             WHERE ${where}
             RETURNING t.*`, extra: [priority] };
    }
    return { sql: `UPDATE tasks t SET priority = $@1, updated_at = NOW() WHERE ${where} RETURNING t.*`, extra: [priority] };
}

function classify(action, task, user, deps, assignTo) {
    const id = Number(task.id);
    if (!deps.canMutateTask(user, task)) return failure(id, 'TASK_BULK_MUTATION_FORBIDDEN', null, 403);
    if (action === 'assign' && !deps.canReassignTask(user, task)) return failure(id, 'TASK_BULK_REASSIGN_FORBIDDEN', null, 403);
    const status = task.status || 'todo';
    if (action === 'archive') {
        if (status === 'archived') return { id, ok: true, noop: true };
        if (status === 'cancelled') return failure(id, 'TASK_NOT_ACTIVE');
    }
    if (action === 'restore') {
        if (status !== 'archived') return failure(id, 'TASK_NOT_ARCHIVED');
        if (task.archive_reason === 'booking_rule_merged') return failure(id, 'TASK_NOT_ARCHIVED', 'Цю задачу не можна відновити: її об’єднано правилом бронювання');
    }
    if (action === 'assign') {
        if (status === 'cancelled') return failure(id, 'TASK_NOT_ACTIVE');
        if (isTerminalOrArchived(task) && Number(task.owner_user_id || 0) !== Number(assignTo)) return failure(id, CLOSED_TASK_HANDOVER.code);
    }
    return null;
}

async function runBulkMutation(requestedIds, action, extra, user, scope, deps) {
    let client = await deps.pool.connect();
    const sideEffects = [];
    try {
        await client.query('BEGIN');
        const select = scopedSelect(requestedIds, user, scope, deps, true);
        const rows = (await client.query(select.sql, select.params)).rows;
        const byId = new Map(rows.map(task => [Number(task.id), task]));
        const verdicts = new Map();
        const eligible = [];
        for (const id of requestedIds) {
            const task = byId.get(id);
            const verdict = task ? classify(action, task, user, deps, extra.assignTo) : failure(id, 'TASK_BULK_TARGET_NOT_FOUND', null, 404);
            if (verdict) verdicts.set(id, verdict); else eligible.push(id);
        }
        let typedOwner = null;
        if (action === 'assign' && eligible.length) {
            try {
                typedOwner = await deps.resolveTypedTaskOwner({ ownerUserId: extra.assignTo }, user, client);
            } catch (ownerErr) {
                await client.query('ROLLBACK');
                client.release();
                client = null;
                return {
                    status: ownerErr.statusCode || 400,
                    body: { success: false, error: ownerErr.message || 'Task owner is not assignable', code: ownerErr.code || 'TASK_OWNER_NOT_ASSIGNABLE' }
                };
            }
        }
        let updated = [];
        if (eligible.length) {
            const params = [eligible];
            const visibility = deps.buildTaskVisibilityScope(user, params, 't');
            const business = deps.appendTaskBusinessScopeSql(params, scope, 't');
            const built = updateSql(action, {
                priority: extra.priority,
                ownerParams: typedOwner ? [typedOwner.ownerUserId, typedOwner.assignedToSnapshot] : [],
                urgentEscalationMinutes: deps.URGENT_PRIORITY_ESCALATION_MINUTES,
                urgentCooldownMinutes: deps.URGENT_PRIORITY_NOTIFICATION_COOLDOWN_MINUTES
            });
            const base = params.length;
            const sql = built.sql
                .replace('${scope}', () => `${visibility} ${business}`)
                .replace(/\$@(\d+)/g, (_, n) => `$${base + Number(n)}`);
            updated = (await client.query(sql, [...params, ...built.extra])).rows;
        }
        const updatedIds = new Set(updated.map(task => Number(task.id)));
        const beforeById = new Map(rows.map(task => [task.id, task]));
        const events = updated.map(task => deps.bulkTaskHistoryEvent(action, beforeById.get(task.id), task)).filter(Boolean);
        await deps.logBulkTaskActionEvents(events, user, client, requestedIds.length > 1);
        await client.query('COMMIT');
        client.release();
        client = null;
        const results = requestedIds.map(id => {
            if (verdicts.has(id)) return verdicts.get(id);
            // Eligible but the UPDATE guard skipped it (already in target state, or changed meanwhile).
            return updatedIds.has(id) ? { id, ok: true } : { id, ok: true, noop: true };
        });
        if (action === 'assign') sideEffects.push(...updated);
        const response = finish(results, updated.length);
        if (deps.afterAssigned && sideEffects.length) {
            try { deps.afterAssigned(sideEffects); } catch { /* fire-and-forget side effects */ }
        }
        return response;
    } catch (err) {
        if (client) {
            try { await client.query('ROLLBACK'); client.release(); } catch (rollbackErr) { client.release(rollbackErr); }
            client = null;
        }
        throw err;
    } finally {
        if (client) client.release();
    }
}

module.exports = {
    MANAGER_ONLY_CODE,
    BANQUET_DEPOSIT_CODE,
    isBanquetDepositTask,
    runBulkTaskAction
};
