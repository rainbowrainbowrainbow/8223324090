const { pool } = require('../db');
const { isBookingTaskOutcomeReviewable } = require('./taskDetailContract');
const {
    buildTaskTeamScopeFlag,
    buildTaskVisibilityScope,
    canCancelTask,
    canChangeTaskStatus,
    canUseTaskRouteCapability,
    canMutateTask,
    canReassignTask,
    canRescheduleTask,
    isPrivateTaskVisibility,
    privateTaskHandoffNeedsConfirmation,
    normalizeUserId,
    taskOwnerState,
    userDisplayName
} = require('./taskPolicy');
const { getPermissions } = require('../config/roles');
const {
    DEFAULT_TASK_SOURCE_SURFACE,
    TASK_ACTION_TYPES,
    logTaskActionEvent
} = require('./taskActionHistory');
const { appendTaskBusinessScopeSql } = require('./taskBusinessScope');
const { buildTaskAuthorMatch } = require('./taskPersonalScope');
const { assertTaskOpenForHandover, isTerminalOrArchived, taskActiveWorkSql, taskOutcomeOwnerChangeSql } = require('./taskAutomationPolicy');
const { assertParkScheduleTaskComplete } = require('./parkScheduleTaskProgress');
const { businessUserAccessSql } = require('./businessUserAccess');
const { DEPARTMENT_LABELS, staffPositionSql } = require('./staffPosition');
const { rescheduleTask: canonicalRescheduleTask } = require('./taskReschedule');
const { postponementAttentionLevel } = require('./taskPostponementPolicy');
const { stopActiveTimerForUser } = require('./myDayTimeTracking');
const { isMyDayTaskOperationApplied, assertMyDayTaskOperationVersion } = require('./myDayTaskOperation');

const ASSIGNABLE_TASK_ROLES = [
    'creator', 'director', 'vice_director', 'senior_manager', 'manager',
    'accountant', 'art_director', 'marketer', 'it_specialist', 'hr', 'admin',
    'security', 'senior_instructor', 'instructor', 'head_chef', 'cook',
    'head_pastry', 'pastry_chef', 'animator', 'reception', 'barista',
    'wardrobe', 'cleaning', 'maintenance', 'dishwasher', 'waiter'
];

function parsePositiveInt(value) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function parseJsonObject(value) {
    if (!value) return {};
    if (typeof value === 'object' && !Array.isArray(value)) return value;
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function taskControlMeta(task = {}) {
    return parseJsonObject(task.control_meta || task.controlMeta || {});
}

function taskCompletionReportId(task = {}) {
    const meta = taskControlMeta(task);
    return parsePositiveInt(
        meta.reportId
        || meta.report_id
        || meta.taskReportId
        || meta.task_report_id
        || meta.completionReportId
        || meta.completion_report_id
        || task.reportId
        || task.report_id
    );
}

async function ensureReportExists(query, reportId, businessContext = null) {
    const id = parsePositiveInt(reportId);
    if (!id) return null;
    const params = [id];
    let businessCondition = '';
    if (businessContext) {
        params.push(String(businessContext));
        businessCondition = ` AND COALESCE(business_context, 'event_genix') = $${params.length}`;
    }
    const result = await query.query(`SELECT id FROM reports WHERE id = $1${businessCondition} LIMIT 1`, params);
    if (!result.rows.length) {
        const err = new Error('Звіт не знайдено або його ще не збережено.');
        err.statusCode = 400;
        err.code = 'TASK_REPORT_NOT_FOUND';
        throw err;
    }
    return id;
}

function normalizeTaskRow(row = {}) {
    return {
        ...row,
        ownerUserId: row.owner_user_id || null,
        ownerLabel: taskPersonLabel({ id: row.owner_user_id, name: row.owner_name, username: row.owner_username,
            label: row.owner_label || row.assigned_to || row.owner }),
        ownerState: taskOwnerState(row),
        postponementCount: Math.max(0, Number(row.postponement_count ?? row.postponementCount ?? 0) || 0),
        attentionLevel: postponementAttentionLevel(row.postponement_count ?? row.postponementCount),
        originalDueAt: row.original_due_at || row.originalDueAt || null,
        lastPostponedAt: row.last_postponed_at || row.lastPostponedAt || null
    };
}

function taskValue(task = {}) {
    return {
        status: task.status || null,
        ownerUserId: task.owner_user_id || task.ownerUserId || null,
        assignedTo: task.assigned_to || task.assignedTo || null,
        owner: task.owner || null,
        deadline: task.deadline || null,
        date: task.date || null
    };
}

function sourceSurface(value) {
    const raw = String(value || '').trim();
    if ([
        'task_page',
        'task_page_overdue_badge',
        'task_detail',
        'profile_my_cabinet',
        'profile_my_cabinet_overdue_badge',
        'profile_my_cabinet_overdue_to_today_button',
        'profile_my_cabinet_overdue_to_today_drop',
        'profile_my_cabinet_move_to_today_button',
        'profile_my_cabinet_move_to_today_drop',
        'hermes',
        'chat_request',
        DEFAULT_TASK_SOURCE_SURFACE
    ].includes(raw)) return raw;
    return DEFAULT_TASK_SOURCE_SURFACE;
}

async function withTaskExecutionTransaction(options, work) {
    const query = options.pool || pool;
    if (options.pool || typeof query.connect !== 'function') {
        return work(query);
    }

    const client = await query.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        try {
            await client.query('ROLLBACK');
        } catch {}
        throw err;
    } finally {
        client.release();
    }
}

function resolveDeadline(body = {}) {
    const direct = body.deadline || body.dueAt || body.due_at;
    if (direct) return direct;

    const rawMinutes = body.snoozeMinutes ?? body.snooze_minutes;
    const rawHours = body.snoozeHours ?? body.snooze_hours;
    const minutes = rawMinutes !== undefined
        ? Number(rawMinutes)
        : (rawHours !== undefined ? Number(rawHours) * 60 : null);

    if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 60 * 24 * 60) {
        const err = new Error('Valid deadline or snoozeMinutes/snoozeHours is required');
        err.statusCode = 400;
        err.code = 'INVALID_TASK_RESCHEDULE';
        throw err;
    }

    return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

function forbidden(message, code = 'TASK_ACTION_FORBIDDEN') {
    const err = new Error(message);
    err.statusCode = 403;
    err.code = code;
    return err;
}

function ownerCandidateScopeSql(actor, params, options = {}) {
    if (options.telegramCrmPeerAssignment === true) {
        const actorId = normalizeUserId(actor);
        if (!actorId || !canUseTaskRouteCapability(actor, 'create')) return 'AND 1 = 0';
        params.push(actorId);
        return `AND EXISTS (
            SELECT 1 FROM telegram_crm_bindings sender
            JOIN users sender_user ON sender_user.id=sender.user_id
            JOIN telegram_crm_bindings recipient ON recipient.user_id=users.id
            JOIN telegram_crm_settings settings ON settings.singleton AND settings.mode IN ('read','write')
            WHERE sender.user_id=$${params.length}
              AND sender.pilot_enabled AND sender.verified_at IS NOT NULL
              AND sender_user.is_active IS DISTINCT FROM FALSE
              AND recipient.pilot_enabled
              ${options.telegramCrmRequireVerifiedPeer === true ? 'AND recipient.verified_at IS NOT NULL' : ''}
        )`;
    }
    const perms = getPermissions(actor);
    if (perms.canAssignAnyone === true || perms.taskVisibility === 'all') return '';
    const actorId = normalizeUserId(actor);
    if (!actorId) return 'AND 1 = 0';
    params.push(actorId);
    const actorRef = `$${params.length}`;
    if (perms.taskVisibility === 'department') {
        const team = require('./taskPolicy').buildTaskTeamMemberQuery(actor, params, actorRef);
        return `AND (users.id = ${actorRef} OR users.id IN (${team}))`;
    }
    return `AND users.id = ${actorRef}`;
}

function taskPersonLabel(person) {
    return [person.name, person.username, person.label].map(value => String(value ?? '').trim()).find(Boolean)
        || (person.id ? `Користувач №${person.id}` : null);
}

async function listTaskOwnerCandidates(options = {}) {
    const query = options.pool || pool;
    const params = [ASSIGNABLE_TASK_ROLES];
    const scope = ownerCandidateScopeSql(options.actor, params, options);
    const business = businessUserAccessSql(options.actor, params, 'users', options.businessScope || options.businessContext);
    let pagination = '';
    let order = "COALESCE(NULLIF(name, ''), username), id";
    let search = '';
    if (options.searchStaff) params.push(JSON.stringify(DEPARTMENT_LABELS));
    const staffJoin = options.searchStaff ? `LEFT JOIN LATERAL (
        SELECT s.position, s.department,
               ${staffPositionSql('s')} AS position_label,
               COALESCE($${params.length}::jsonb ->> lower(btrim(s.department)), NULLIF(btrim(s.department), '')) AS department_label
        FROM employee_profiles ep JOIN staff s ON s.id = ep.staff_id
        WHERE ep.user_id = users.id AND ep.is_active IS TRUE AND s.is_active IS DISTINCT FROM FALSE
        ORDER BY ep.id DESC LIMIT 1
    ) staff_profile ON true` : '';
    const staffFields = options.searchStaff ? ', staff_profile.position, staff_profile.department, staff_profile.position_label, staff_profile.department_label' : '';
    if (options.search !== undefined) {
        params.push(String(options.search).slice(0, 100));
        const term = '$' + params.length;
        const selfId = String(options.search).toLocaleLowerCase('uk') === 'я' && normalizeUserId(options.actor);
        if (selfId) params.push(selfId);
        search = `AND (
            (strpos(lower(concat_ws(' ', users.name, users.username)), lower(${term})) > 0 OR users.id::text = ${term})
            ${selfId ? `OR users.id = $${params.length}` : ''}
            ${options.searchStaff ? `OR strpos(lower(concat_ws(' ', staff_profile.position, staff_profile.department,
                staff_profile.position_label, staff_profile.department_label)), lower(${term})) > 0` : ''}
        )`;
    }
    if (options.afterUserId !== undefined) {
        if (!Number.isSafeInteger(options.afterUserId) || options.afterUserId < 0) {
            throw new TypeError('Invalid task owner cursor');
        }
        params.push(options.afterUserId);
        pagination = `AND users.id > $${params.length}`;
        order = 'users.id';
    }
    const result = await query.query(
        `SELECT id, username, name, ${business.roleSql} AS role ${staffFields}
         FROM users
         ${staffJoin}
         WHERE COALESCE(is_active, true) = true
           AND ${business.roleSql} = ANY($1::text[])
           ${scope}
           ${business.condition}
           ${search}
           ${pagination}
         ORDER BY ${order}
         LIMIT ${options.afterUserId === undefined ? 200 : 201}`,
        params
    );
    return result.rows.map(row => ({
        id: row.id,
        username: row.username,
        name: row.name || null,
        role: row.role || null,
        ...(options.searchStaff ? { position: row.position || null, department: row.department || null,
            positionLabel: row.position_label || null, departmentLabel: row.department_label || null } : {}),
        label: taskPersonLabel(row)
    }));
}

async function getAssignableTaskOwner(ownerUserId, options = {}) {
    const id = parsePositiveInt(ownerUserId);
    if (!id) {
        const err = new Error('ownerUserId must be a valid user id');
        err.statusCode = 400;
        err.code = 'INVALID_TASK_OWNER';
        throw err;
    }
    const [owner] = await getAssignableTaskOwners([id], options);
    if (!owner) {
        throw Object.assign(new Error('Task owner is not active or assignable'),
            { statusCode: 400, code: 'TASK_OWNER_NOT_ASSIGNABLE' });
    }
    return owner;
}

async function getAssignableTaskOwners(ids, options = {}) {
    if (!ids.length) return [];
    const query = options.pool || pool;
    const single = ids.length === 1;
    const params = [single ? ids[0] : ids, ASSIGNABLE_TASK_ROLES];
    const scope = ownerCandidateScopeSql(options.actor, params, options);
    const business = businessUserAccessSql(options.actor, params, 'users', options.businessScope || options.businessContext);
    const result = await query.query(
        `SELECT id, username, name, ${business.roleSql} AS role
         FROM users
         WHERE users.id = ${single ? '$1' : 'ANY($1::int[])'}
           AND COALESCE(is_active, true) = true
           AND ${business.roleSql} = ANY($2::text[])
           ${scope}
           ${business.condition}`,
        params
    );
    return result.rows.map(row => ({
        id: row.id,
        username: row.username,
        name: row.name || null,
        role: row.role || null,
        label: taskPersonLabel(row)
    }));
}

async function getVisibleTask(taskId, user, options = {}) {
    const id = parsePositiveInt(taskId);
    if (!id) {
        const err = new Error('Valid taskId is required');
        err.statusCode = 400;
        err.code = 'INVALID_TASK_ID';
        throw err;
    }
    const params = [id];
    const visibility = buildTaskVisibilityScope(user, params, 't');
    const businessScope = options.businessScope || options.businessContext || null;
    const businessCondition = businessScope ? appendTaskBusinessScopeSql(params, businessScope, 't') : '';
    // access-fix:S4 AC-16: team-scope object checks need per-row team evidence.
    const teamScope = buildTaskTeamScopeFlag(user, params, 't');
    const query = options.pool || pool;
    const result = await query.query(
        `SELECT t.*, u.name AS owner_name, u.username AS owner_username, u.role AS owner_role,
                ARRAY(SELECT ca.user_id FROM task_co_assignees ca WHERE ca.task_id = t.id) AS co_assignee_user_ids,
                ${teamScope} AS viewer_team_scope
         FROM tasks t
         LEFT JOIN users u ON u.id = t.owner_user_id
         WHERE t.id = $1
           ${visibility}
           ${businessCondition}
         LIMIT 1`,
        params
    );
    if (!result.rows.length) {
        const err = new Error('Task not found or not visible');
        err.statusCode = 404;
        err.code = 'TASK_NOT_VISIBLE';
        throw err;
    }
    return normalizeTaskRow(result.rows[0]);
}

async function completeTask(taskId, actor, options = {}) {
    return withTaskExecutionTransaction(options, async query => {
        const task = await getVisibleTask(taskId, actor, { pool: query, businessScope: options.businessScope || options.businessContext });
        if (!canChangeTaskStatus(actor, task)) {
            throw forbidden('You cannot complete this task');
        }
        const operation = options.myDayOperation;
        if (isMyDayTaskOperationApplied(task, operation)) return { task, historyEvent: null, idempotent: true };
        assertMyDayTaskOperationVersion(task, operation);
        if (!['done', 'cancelled', 'archived'].includes(task.status)) await assertParkScheduleTaskComplete(query, task);
        const incomingReportId = parsePositiveInt(options.reportId || options.report_id);
        const existingReportId = taskCompletionReportId(task);
        const reportId = incomingReportId ? await ensureReportExists(query, incomingReportId, task.business_context) : null;
        const result = await query.query(
            `UPDATE tasks
             SET status = 'done',
                  workflow_state = 'done',
                  schedule_status = CASE WHEN scheduled_start_at IS NOT NULL THEN 'completed' ELSE schedule_status END,
                  completed_at = NOW() AT TIME ZONE 'UTC',
                 updated_at = NOW(),
                 escalation_level = 0,
                 control_meta = CASE
                    WHEN $3::int IS NULL THEN COALESCE(control_meta, '{}'::jsonb)
                    ELSE COALESCE(control_meta, '{}'::jsonb) || jsonb_build_object(
                        'reportId', $3::int,
                        'reportSubmittedAt', NOW(),
                        'reportSubmittedBy', $4::text
                    )
                 END${operation ? " || jsonb_build_object('myDayOperation', $6::jsonb)" : ''},
             version = COALESCE(version, 1) + 1
         WHERE id = $1
           AND COALESCE(version, 1) = $2
           AND COALESCE(business_context, 'event_genix') = $5
           AND COALESCE(status, 'todo') NOT IN ('done','cancelled','archived')
         RETURNING *, completed_at AT TIME ZONE 'UTC' AS completed_at`,
            [task.id, task.version || 1, reportId || null, userDisplayName(actor), task.business_context || 'event_genix',
                ...(operation ? [JSON.stringify(operation)] : [])]
        );
        if (!result.rows.length) {
            const err = new Error('Task is already closed or cannot be completed');
            err.statusCode = 409;
            err.code = 'TASK_NOT_ACTIVE';
            throw err;
        }
        const updated = normalizeTaskRow(result.rows[0]);
        await stopActiveTimerForUser(query, normalizeUserId(actor), { taskId: task.id });
        const historyEvent = await logTaskActionEvent({
            taskId: task.id,
            actionType: TASK_ACTION_TYPES.COMPLETED,
            actor,
            sourceSurface: sourceSurface(options.sourceSurface),
            oldValue: taskValue(task),
            newValue: taskValue(updated),
            meta: {
                route: options.route || 'work_queue_task_done',
                ownerStateBefore: task.ownerState,
                actorName: userDisplayName(actor),
                reportId: reportId || existingReportId,
                ...(options.historyMeta && typeof options.historyMeta === 'object' ? options.historyMeta : {})
            }
        }, { pool: query });
        return { task: updated, historyEvent };
    });
}

async function cancelTask(taskId, actor, options = {}) {
    const id = parsePositiveInt(taskId);
    if (!id) {
        throw Object.assign(new Error('Потрібен коректний номер задачі'), { code: 'INVALID_TASK_ID', statusCode: 400 });
    }
    return withTaskExecutionTransaction(options, async query => {
        const params = [id];
        const visible = buildTaskVisibilityScope(actor, params, 't').replace(/^AND\s+/, '');
        const authored = buildTaskAuthorMatch(actor, params, 't');
        const business = appendTaskBusinessScopeSql(params, options.businessScope, 't');
        const { rows: [task] } = await query.query(`SELECT t.* FROM tasks t
            WHERE t.id = $1 AND ((${visible}) OR (${authored})) ${business} FOR UPDATE`, params);
        if (!task) throw Object.assign(new Error('Задачу не знайдено'), { code: 'TASK_NOT_FOUND', statusCode: 404 });
        // «Не зможу» under a request in the chat: the person gives back the task they took there themselves.
        const released = options.releasedByOwner === true && Number(task.owner_user_id) === normalizeUserId(actor);
        if (!released && !canCancelTask(actor, task)) throw forbidden('Недостатньо прав для скасування задачі', 'TASK_CANCEL_FORBIDDEN');
        const undo = options.undoCreate;
        if (undo && (task.version !== undo.version || task.status !== 'todo'
            || task.workflow_state !== 'todo' || Number(task.created_by_user_id) !== Number(actor.id))) {
            throw Object.assign(new Error('Задачу вже змінили або почали виконувати'), { code: 'TASK_STALE_WRITE', statusCode: 409 });
        }
        if (undo && (await query.query('SELECT 1 FROM my_day_time_entries WHERE task_id=$1 LIMIT 1', [task.id])).rowCount) {
            throw Object.assign(new Error('На задачу вже записано час'), { code: 'TASK_STALE_WRITE', statusCode: 409 });
        }
        if (task.status === 'cancelled') return { id: task.id, status: task.status, version: task.version, unchanged: true };
        if (isTerminalOrArchived(task)) {
            throw Object.assign(new Error('Скасувати можна лише відкриту задачу'), { code: 'TASK_NOT_ACTIVE', statusCode: 409 });
        }
        const { rows: [updated] } = await query.query(`UPDATE tasks SET status = 'cancelled',
            workflow_state = 'archived', schedule_status = 'cancelled', hold_reason = $3, updated_at = NOW(),
            version = COALESCE(version, 1) + 1
            WHERE id = $1 AND ($2::timestamptz IS NULL OR clock_timestamp() < $2::timestamptz)
            RETURNING id, status, version`, [task.id, undo?.until ?? null, options.reason || null]);
        if (!updated) {
            throw Object.assign(new Error('30 секунд на швидке скасування минули'), { code: 'TELEGRAM_UNDO_EXPIRED', statusCode: 410 });
        }
        await query.query(`UPDATE my_day_time_entries
            SET ended_at = GREATEST(clock_timestamp(), started_at + INTERVAL '1 millisecond'), updated_at = NOW()
            WHERE task_id = $1 AND ended_at IS NULL`, [task.id]);
        const historyEvent = await logTaskActionEvent({ taskId: task.id, actor,
            actionType: TASK_ACTION_TYPES.CANCELLED, sourceSurface: sourceSurface(options.sourceSurface),
            oldValue: { status: task.status }, newValue: { status: updated.status },
            ...(options.reason && { meta: { reason: options.reason } }) }, { pool: query });
        return { ...updated, historyEvent };
    });
}

function normalizeTaskStatusForExecution(status) {
    const normalized = String(status || '').trim().toLowerCase();
    if (['todo', 'in_progress'].includes(normalized)) return normalized;
    const err = new Error('Status must be todo or in_progress. Use completeTask for done.');
    err.statusCode = 400;
    err.code = 'INVALID_TASK_STATUS';
    throw err;
}

async function updateTaskStatus(taskId, status, actor, options = {}) {
    const targetStatus = normalizeTaskStatusForExecution(status);
    return withTaskExecutionTransaction(options, async query => {
        const task = await getVisibleTask(taskId, actor, { pool: query, businessScope: options.businessScope || options.businessContext });
        if (!canChangeTaskStatus(actor, task)) {
            throw forbidden('You cannot update this task status');
        }
        const currentStatus = String(task.status || 'todo').trim().toLowerCase();
        const markPrintOrdered = options.markPrintOrdered === true;
        const bookingRule = task.controlMeta?.bookingRule || task.control_meta?.bookingRule;
        if (markPrintOrdered && (task.source_module !== 'booking_task_rules' || bookingRule?.operation !== 'pinata_print')) {
            throw Object.assign(new Error('Ця задача не стосується друку піньяти'), { statusCode: 400, code: 'TASK_NOT_PINATA_PRINT' });
        }
        const reopeningCompleted = options.allowCompletedReopen === true && currentStatus === 'done' && !task.archived_at;
        if (['done', 'completed', 'cancelled', 'canceled', 'archived'].includes(currentStatus) && !reopeningCompleted) {
            const err = new Error('Task is already closed or cannot be updated');
            err.statusCode = 409;
            err.code = 'TASK_NOT_ACTIVE';
            throw err;
        }
        if (currentStatus === targetStatus && (!markPrintOrdered || (bookingRule.orderedAt && !bookingRule.artworkNeedsReview))) {
            const updated = normalizeTaskRow(task);
            return { task: updated, historyEvent: null, unchanged: true };
        }
        const result = await query.query(
            `UPDATE tasks
             SET status = $2::text,
                 workflow_state = CASE WHEN $2::text = 'in_progress' THEN 'in_progress' ELSE COALESCE(NULLIF(workflow_state, 'done'), 'todo') END,
                 schedule_status = CASE WHEN scheduled_start_at IS NOT NULL AND schedule_status = 'completed' THEN 'scheduled' ELSE schedule_status END,
                 completed_at = NULL,
                 control_meta = CASE WHEN $6::boolean THEN jsonb_set(COALESCE(control_meta, '{}'::jsonb), '{bookingRule}',
                     (control_meta->'bookingRule') || jsonb_build_object('orderedAt', NOW(), 'orderedByUserId', $7::int, 'artworkNeedsReview', FALSE))
                     ELSE control_meta END,
                 updated_at = NOW(),
                 version = COALESCE(version, 1) + 1
             WHERE id = $1
               AND COALESCE(version, 1) = $3
               AND COALESCE(business_context, 'event_genix') = $4
               AND (COALESCE(status, 'todo') NOT IN ('done','cancelled','archived')
                    OR ($5::boolean AND status = 'done' AND archived_at IS NULL))
             RETURNING *`,
            [task.id, targetStatus, task.version || 1, task.business_context || 'event_genix', reopeningCompleted, markPrintOrdered, normalizeUserId(actor)]
        );
        if (!result.rows.length) {
            const err = new Error('Task was changed by another user or is already closed');
            err.statusCode = 409;
            err.code = 'TASK_STALE_WRITE';
            throw err;
        }
        const updated = normalizeTaskRow(result.rows[0]);
        const historyEvent = await logTaskActionEvent({
            taskId: task.id,
            actionType: TASK_ACTION_TYPES.STATUS_CHANGED,
            actor,
            sourceSurface: sourceSurface(options.sourceSurface),
            oldValue: { status: currentStatus },
            newValue: { status: targetStatus, ...(markPrintOrdered ? { printStage: 'ordered' } : {}) },
            meta: {
                route: options.route || 'work_queue_task_status',
                ownerStateBefore: task.ownerState,
                canonicalField: 'tasks.status'
            }
        }, { pool: query });
        return { task: updated, historyEvent, unchanged: false };
    });
}

async function actorRetainsTaskObserverAccess(taskId, actor, options = {}) {
    const actorId = normalizeUserId(actor);
    if (!actorId) return false;
    const query = options.pool || pool;
    const result = await query.query(
        `SELECT 1
         FROM task_observers
         WHERE task_id = $1
           AND user_id = $2
         LIMIT 1`,
        [taskId, actorId]
    );
    return result.rows.length > 0;
}

async function reviewBookingTaskOutcome(taskId, outcome, actor, options = {}) {
    if (!['completed_in_fact', 'missed', 'cancelled'].includes(outcome)) {
        throw Object.assign(new Error('Оберіть результат перевірки'), { statusCode: 400, code: 'INVALID_BOOKING_TASK_OUTCOME' });
    }
    return withTaskExecutionTransaction(options, async query => {
        const task = await getVisibleTask(taskId, actor, { pool: query, businessScope: options.businessScope });
        if (!canUseTaskRouteCapability(actor, 'review') || !canMutateTask(actor, task)) {
            throw forbidden('Недостатньо прав для перевірки результату');
        }
        if (!isBookingTaskOutcomeReviewable(task) || !task.archived_at) {
            throw Object.assign(new Error('Ця задача не очікує перевірки строку'), { statusCode: 409, code: 'TASK_NOT_PENDING_BOOKING_REVIEW' });
        }
        const { rows } = await query.query(
            `UPDATE tasks SET control_meta = jsonb_set(
                    control_meta, '{bookingRule,review}',
                    jsonb_build_object('outcome', $2::text, 'reviewedAt', NOW(), 'reviewedByUserId', $3::int)
                ), updated_at = NOW(), version = COALESCE(version, 1) + 1
             WHERE id = $1 AND COALESCE(version, 1) = $4
             RETURNING *`,
            [task.id, outcome, normalizeUserId(actor), task.version || 1]
        );
        if (!rows.length) throw Object.assign(new Error('Задачу вже оновлено. Відкрийте її повторно.'), { statusCode: 409, code: 'TASK_STALE_WRITE' });
        const historyEvent = await logTaskActionEvent({
            taskId: task.id, actionType: TASK_ACTION_TYPES.STATUS_CHANGED, actor,
            sourceSurface: sourceSurface(options.sourceSurface),
            oldValue: { outcome: taskControlMeta(task).bookingRule?.review?.outcome || null },
            newValue: { outcome }, meta: { route: 'tasks_booking_archive_review' }
        }, { pool: query });
        return { task: normalizeTaskRow(rows[0]), historyEvent };
    });
}

async function assertPrivateTaskHandoffConfirmed(task, nextOwner, actor, options = {}) {
    if (!isPrivateTaskVisibility(task)) return;
    const actorRetainsObserverAccess = await actorRetainsTaskObserverAccess(task.id, actor, options);
    if (!privateTaskHandoffNeedsConfirmation(task, actor, nextOwner?.id, actorRetainsObserverAccess)) return;
    if (options.confirmPrivateHandoff === true) return;

    const err = new Error('This private task will be transferred and you will lose access. Confirm the handoff to continue.');
    err.statusCode = 409;
    err.code = 'TASK_PRIVATE_HANDOFF_CONFIRM_REQUIRED';
    err.meta = {
        privateHandoff: {
            confirmationRequired: true,
            actorWillLoseAccess: true,
            visibility: String(task.visibility || '').trim().toLowerCase(),
            nextOwner: {
                id: nextOwner?.id || null,
                label: nextOwner?.label || nextOwner?.name || nextOwner?.username || null
            }
        }
    };
    throw err;
}

async function reassignTaskOwner(taskId, ownerUserId, actor, options = {}) {
    return withTaskExecutionTransaction(options, async query => {
        const task = await getVisibleTask(taskId, actor, { pool: query, businessScope: options.businessScope || options.businessContext });
        if (!canReassignTask(actor, task)) {
            throw forbidden('You cannot reassign this task');
        }
        if (task.status === 'cancelled') {
            throw Object.assign(new Error('Задачу скасовано'), { code: 'TASK_NOT_ACTIVE', statusCode: 409 });
        }
        assertTaskOpenForHandover(task);
        const owner = await getAssignableTaskOwner(ownerUserId, {
            pool: query, actor, businessContext: task.business_context,
            telegramCrmPeerAssignment: options.telegramCrmPeerAssignment === true
        });
        if (Number(task.owner_user_id || 0) === Number(owner.id)) {
            const err = new Error('Task already has this owner');
            err.statusCode = 409;
            err.code = 'TASK_OWNER_UNCHANGED';
            throw err;
        }
        await assertPrivateTaskHandoffConfirmed(task, owner, actor, { pool: query, confirmPrivateHandoff: options.confirmPrivateHandoff === true });
        const result = await query.query(
            `UPDATE tasks
             SET owner_user_id = $2,
                 assigned_to = $3,
                 ${taskOutcomeOwnerChangeSql('$2')},
                 updated_at = NOW(),
                 version = COALESCE(version, 1) + 1
             WHERE id = $1
               AND COALESCE(version, 1) = $4
               AND ${taskActiveWorkSql('tasks')}
               AND COALESCE(business_context, 'event_genix') = $5
               AND (SELECT set_config('eventgenix.task_assigner_id', COALESCE($6::text, ''), true)) IS NOT NULL
             RETURNING *`,
            [task.id, owner.id, owner.label, task.version || 1, task.business_context || 'event_genix', normalizeUserId(actor) || null]
        );
        await query.query("SELECT set_config('eventgenix.task_assigner_id', '', true)");
        if (!result.rows.length) {
            const err = new Error('Task was changed by another user');
            err.statusCode = 409;
            err.code = 'TASK_STALE_WRITE';
            throw err;
        }
        const updated = normalizeTaskRow({ ...result.rows[0], owner_name: owner.name, owner_username: owner.username });
        const historyEvent = await logTaskActionEvent({
            taskId: task.id,
            actionType: TASK_ACTION_TYPES.OWNER_REASSIGNED,
            actor,
            sourceSurface: sourceSurface(options.sourceSurface),
            oldValue: {
                ownerUserId: task.owner_user_id || null,
                assignedTo: task.assigned_to || null,
                owner: task.owner || null
            },
            newValue: {
                ownerUserId: owner.id,
                assignedTo: owner.label,
                owner: updated.owner || null
            },
            meta: {
                route: options.route || 'work_queue_task_owner',
                ownerStateBefore: task.ownerState,
                canonicalField: 'tasks.owner_user_id'
            }
        }, { pool: query });
        return { task: updated, owner, historyEvent };
    });
}

module.exports = {
    ASSIGNABLE_TASK_ROLES,
    assertPrivateTaskHandoffConfirmed,
    completeTask,
    cancelTask,
    getAssignableTaskOwner,
    getAssignableTaskOwners,
    getVisibleTask,
    listTaskOwnerCandidates,
    taskPersonLabel,
    taskCompletionReportId,
    taskControlMeta,
    reassignTaskOwner,
    resolveDeadline,
    rescheduleTask: canonicalRescheduleTask,
    updateTaskStatus,
    reviewBookingTaskOutcome,
    normalizeTaskRow,
    withTaskExecutionTransaction
};
