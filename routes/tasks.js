/**
 * routes/tasks.js — Tasks CRUD + Kleshnya integration (v10.0)
 */
const router = require('express').Router();
const crypto = require('crypto');
const { isChatMessageSource, lockChatMessageTask } = require('../services/chatMessageTask');
const { isRequestMessage } = require('../services/chatCards/requests');
const { notRoundTestSql } = require('../services/locationRoundTestMode');
const { lockMessageRepair, readableMessage, refreshCardsAfterChange } = require('../services/chatRepairs');
const { taskUrl } = require('../js/task-links');
const { REPAIR_COLUMNS, holdReason, listRepairZones, listRepairs, parseRepairZone } = require('../services/repairs');
const { TASK_MODES: VALID_TASK_MODES, DEFAULT_TASK_MODE, normalizeExplicitTaskMode, effectiveTaskMode } = require('../js/task-mode-policy');
const { effectiveTaskModeSql, taskIsPersonalSql } = require('../services/taskModeSql');
const { pool } = require('../db');
const { normalizeCreationCoAssignees, validateCreationCoAssignees, saveCreationCoAssignees } = require('../services/taskCreationCoAssignees');
const { listTaskShiftGroups, normalizeTaskShiftAssignment, normalizeTaskShiftDate, shiftAssignmentError } = require('../services/taskShiftAssignment');
const { canAccessParkStaffAccounts } = require('../services/legacyBusinessSurface');
const { requireAction, authenticateToken, canUseAction, JWT_SECRET } = require('../middleware/auth');
const {
    installRevenueResponseShaper,
    parseOptionalRevenueAmount
} = require('../services/revenueAccessPolicy');
const { buildTaskPaginationMetadata } = require('../services/taskPagination');
const {
    addTaskScopeFilter,
    addTaskSourceFilter,
    addTaskStatusFilter,
    parseTaskStatusFilter
} = require('../services/taskListFilters');
const { taskKpiCanonicalOverdueSql } = require('../services/taskPerformancePolicy');
const { buildAuthoredTeamTaskMatch, buildTaskPersonalQuery } = require('../services/taskPersonalScope');
const { buildParkScheduleSupervisorMatch } = require('../services/parkScheduleTaskControl');
const { getVisibleBookingScope } = require('../services/bookingVisibility');
const { loadCanonicalRuleBooking } = require('../services/bookingTaskRulePreview');
const {
    bookingActionIdentity, classifyBookingActionCandidates, isBookingAction, listBookingActionTasks, lockBookingTaskBusiness
} = require('../services/bookingTaskOccurrence');

// v39.8: Security — require authentication for all task endpoints
router.use(authenticateToken);
// access-fix:S4 AC-16: team-scope object checks need the actor's team members.
router.use(async (req, res, next) => {
    try {
        await attachTaskTeamScope(pool, req.user);
    } catch (error) {
        // Fail closed: without team ids the object checks fall back to own tasks.
        log.warn('Task team scope unavailable', { code: error.code });
    }
    next();
});
router.use(refreshCardsAfterChange(pool));
// access-fix:S4 AC-15: task mutations are gated by taskPolicy object checks; the
// route only requires an active account with a registry role (no guests).
function requireTaskMutationActor(req, res, next) {
    const user = req.user;
    const active = user && user.is_active !== false && user.isActive !== false;
    const roles = [user?.role, ...(Array.isArray(user?.roles) ? user.roles : [])];
    if (!active || !normalizeUserId(user) || !roles.some(role => ROLE_HIERARCHY.includes(role))) {
        return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
}
// v40: Validate :id param is numeric
router.param('id', (req, res, next, val) => { if (val && !/^\d+$/.test(val)) return res.status(400).json({ error: 'Invalid ID format' }); next(); });
const { createLogger } = require('../utils/logger');
const { getPermissions } = require('../config/roles');
const {
    buildTaskOwnerMatch,
    buildTaskCoAssigneeMatch,
    buildTaskVisibilityScope,
    attachTaskTeamScope,
    canChangeTaskStatus,
    canBulkManageTasks,
    canViewTask,
    canManageTaskObservers,
    canMutateTask,
    canReassignTask,
    normalizeUserId,
    taskRouteCapabilityDecision
} = require('../services/taskPolicy');
const { ROLE_HIERARCHY } = require('../config/permissionRegistry');
const {
    completeTask,
    cancelTask,
    assertPrivateTaskHandoffConfirmed,
    getAssignableTaskOwner,
    listTaskOwnerCandidates,
    taskControlMeta,
    updateTaskStatus,
    reviewBookingTaskOutcome,
    reassignTaskOwner,
    resolveDeadline,
    rescheduleTask
} = require('../services/taskExecution');
const { setTaskOutcome, requestTaskExcuse, decideTaskExcuse } = require('../services/taskOutcome');
const { undoQuickTodayReschedule } = require('../services/taskReschedule');
const { parseMyDayTaskOperation, isMyDayTaskOperationApplied, assertMyDayTaskOperationVersion } = require('../services/myDayTaskOperation');
const { listTaskActionHistory, logBulkTaskActionEvents, logTaskActionEvent, TASK_ACTION_TYPES } = require('../services/taskActionHistory');
const { validateTaskActiveUntil } = require('../services/taskPeriod');
const { assertTaskOpenForHandover, historicalTaskWorkSql, isCalendarDateText, isTerminalStatus, taskActiveWorkSql, taskAutomaticOriginSql, taskOutcomeOwnerChangeSql, taskPeriodEndSql, taskWorkloadDateSql } = require('../services/taskAutomationPolicy');
const { normalizeTaskPayload: normalizeTaskContractPayload } = require('../services/taskContract');
const { withTaskDrawerContract } = require('../services/taskDetailContract');
const { listScheduleTaskOwners, createManualScheduleTask, eligibleOwnersSql } = require('../services/parkScheduleDeadlineTasks');
const { loadParkScheduleRule, saveParkScheduleRule, OWNER_TITLES } = require('../services/parkScheduleRule');
const { runBulkTaskAction } = require('../services/taskBulk');
const { loadTaskWishes } = require('../services/scheduleWishes');
const { isParkScheduleTask, loadParkScheduleTaskProgress, assertParkScheduleTaskComplete } = require('../services/parkScheduleTaskProgress');
const { completionEventKey, listControlCompletions, markControlCompletionsRead } = require('../services/taskControlCompletionInbox');
const { TASK_SUBSTITUTION_SELECT } = require('../services/taskSubstitutionReadModel');
const { buildTaskOverview } = require('../services/taskOverviewProjection');
const {
    buildTaskTeamControlProjection,
    compactTaskTeamControlProjection
} = require('../services/taskTeamControlProjection');
const { loadTaskOwnerCapacity, normalizeTaskPlanningRange } = require('../services/taskTeamCapacityReadModel');
const { savedViewsPatchFromBody, taskSavedViewsFromPreferences } = require('../services/taskSavedViews');
const {
    attachTaskSchedule,
    canonicalTaskOrderSql,
    dateOnly: taskKyivDateOnly,
    getAvailability,
    getSchedulePolicy,
    hasSchedulePayload,
    scheduleTask
} = require('../services/taskScheduling');
const {
    TaskDuplicateError,
    activeDuplicateCanonicalFilterSql,
    canForceTaskDuplicate,
    duplicateSignatureSql,
    findActiveDuplicateTask
} = require('../services/taskDuplicatePolicy');
const {
    generateTaskAiDraftPreview,
    stableStringify,
    TASK_AI_DRAFT_CONTRACT_VERSION,
    TASK_AI_DRAFT_PROMPT_VERSION,
    TASK_AI_DRAFT_SCHEMA_NAME
} = require('../services/taskAiDraftPreview');
const { commitTaskAiDraft } = require('../services/taskAiDraftCommit');
const { commitTaskAiDraftBundle, readTaskBundleForUser } = require('../services/taskAiDraftBundleCommit');
const {
    assertTaskAiDraftBundleFeatureEnabled,
    assertTaskAiDraftFeatureEnabled,
    publicTaskAiDraftBundleFeatureStatus,
    publicTaskAiDraftFeatureStatus
} = require('../services/taskAiDraftFeatureGate');
const { checkTaskAiDraftRateLimit } = require('../services/taskAiDraftLimiter');
const { recordTaskAiDraftTelemetry } = require('../services/taskAiDraftTelemetry');
const {
    VALID_TASK_CATEGORIES,
    VALID_TASK_SUBCATEGORIES,
    ORDER_OPERATION_PRESETS,
    isRepairTask,
    pushTaskCategoryFilter,
    normalizeTaskCategory,
    normalizeTaskSubcategory,
    normalizePackStatus,
    normalizeSourceEntityType,
    normalizeSourceEntityId,
    normalizeUuid,
    normalizeOwnerRole,
    normalizeSlaMinutes,
    getOperationTaskTemplate
} = require('../services/taskTaxonomy');
const {
    activeTaskBusinessContext,
    appendTaskBusinessScopeSql,
    ensureTaskBusinessScope,
    ensureWritableTaskBusinessScope,
    pushTaskBusinessScopeCondition,
    taskBusinessScopeMeta
} = require('../services/taskBusinessScope');
const {
    emitTaskAssignedToOwner: emitCanonicalTaskAssignedToOwner,
    refreshTaskAuthorAlerts
} = require('../services/taskNotifications');
const {
    buildTaskCabinetBucketPage,
    buildTaskCabinetProjection,
    buildTaskCounters,
    ensureTaskPreferences,
    normalizeTaskCabinetBucket,
    normalizeTaskCabinetBucketLimit,
    normalizeTaskCabinetBucketOffset,
    normalizeTaskCabinetFocusDate
} = require('../services/taskCabinetProjection');
const { listTaskCompletionHistory } = require('../services/taskCompletionHistory');
const { listTaxonomy } = require('../services/myDayTaxonomy');
const { loadMyDayAiImpactCatalog } = require('../services/myDayAiImpactCatalog');
const { hmacSafetyIdentifier } = require('../services/myDayTaskOpenAIClient');

const {
    addTaskDependency,
    dependencyError,
    listTaskDependencies,
    removeTaskDependency
} = require('../services/taskDependencies');
const {
    checklistError, checklistId, checklistText, normalizeChecklistItems, insertChecklistItems,
    loadChecklistTask, lockChecklistItem, saveChecklistResult, attachChecklistRepair, linkExistingChecklistRepair, addRepairObservers
} = require('../services/taskChecklists');
const { DEFAULT_BUSINESS_CONTEXT } = require('../services/businessContext');
const { zoneAssignee, zoneResponsible } = require('../services/workZones');
const { sendTelegramMessage, getConfiguredChatId } = require('../services/telegram');
const { formatTaskNotification } = require('../services/templates');
const log = createLogger('Tasks');
let _triggerAlertBroadcast;
try { _triggerAlertBroadcast = require('./dashboard').triggerAlertBroadcast; } catch {}
function _alertPush() { if (_triggerAlertBroadcast) _triggerAlertBroadcast(); }

function requireTaskRouteCapability(capability) {
    return (req, res, next) => {
        const decision = taskRouteCapabilityDecision(req.user, capability);
        if (!decision.allowed) {
            return res.status(403).json({
                success: false,
                error: 'Insufficient permissions',
                code: decision.reasonCode || 'TASK_ACTION_FORBIDDEN',
                capability: decision.action || decision.key || capability
            });
        }
        next();
    };
}

function emitTaskAssignedToOwner(task, actor, options = {}) {
    return emitCanonicalTaskAssignedToOwner(task, actor, {
        source: 'routes/tasks',
        ...options
    });
}

function emitTaskCreationAssignments(task, actor, source) {
    const options = { assignmentEvent: 'created', source };
    emitTaskAssignedToOwner(task, actor, options);
    for (const recipientUserId of task.co_assignee_user_ids || []) {
        emitTaskAssignedToOwner(task, actor, { ...options, recipientUserId });
    }
}

// Lazy require to avoid circular dependency
function getTaskEngine() {
    return require('../services/taskEngine');
}

// v19.10: Send task notification to Telegram (fire-and-forget)
async function notifyTaskAssignment(task, username) {
    try {
        const chatId = await getConfiguredChatId();
        if (!chatId) return { sent: false, reason: 'no_chat_id' };
        const text = formatTaskNotification('task_assigned', task, { username });
        if (!text) return { sent: false, reason: 'empty_template' };
        const result = await sendTelegramMessage(chatId, text, { company: task.business_context || task.businessContext || DEFAULT_BUSINESS_CONTEXT, standardNotice: true });
        return { sent: !!result?.ok, result };
    } catch (err) {
        log.error(`Task notification failed: ${err.message}`);
        return { sent: false, reason: 'error', error: err.message };
    }
}

function taskAssigneeChanged(oldTask = {}, newTask = {}) {
    const oldOwner = Number(oldTask.owner_user_id || 0);
    const newOwner = Number(newTask.owner_user_id || 0);
    const oldLabel = String(oldTask.assigned_to || '');
    const newLabel = String(newTask.assigned_to || '');
    return oldOwner !== newOwner || oldLabel !== newLabel;
}

function normalizedComparable(value) {
    if (value === undefined || value === null) return null;
    return String(value);
}

function taskOwnerHistoryValue(task) {
    return {
        ownerUserId: task.owner_user_id || null,
        assignedTo: task.assigned_to || null,
        owner: task.owner || null
    };
}

async function rollbackTaskHistoryWrite(client) {
    try {
        await client.query('ROLLBACK');
        client.release();
    } catch (error) {
        client.release(error);
        log.warn(`Task history transaction rollback failed: ${error.message}`);
    }
}

async function logTaskContentUpdate(query, oldTask, updatedTask, actor, body) {
    const fields = ['title', 'description'].filter(field =>
        normalizedComparable(oldTask[field]) !== normalizedComparable(updatedTask[field])
    );
    if (!fields.length) return null;
    const snapshot = task => Object.fromEntries(fields.map(field => [field, task[field] ?? null]));
    return logTaskActionEvent({
        taskId: updatedTask.id,
        actionType: TASK_ACTION_TYPES.CONTENT_UPDATED,
        actor,
        sourceSurface: sourceSurface(body, 'task_detail'),
        oldValue: snapshot(oldTask),
        newValue: snapshot(updatedTask),
        meta: { route: 'tasks_put_update', changedFields: fields }
    }, { pool: query });
}

function bulkTaskHistoryEvent(action, before, after) {
    const taskId = after.id;
    if (action === 'assign') {
        if (!taskAssigneeChanged(before, after)) return null;
        return {
            taskId,
            actionType: TASK_ACTION_TYPES.OWNER_REASSIGNED,
            oldValue: taskOwnerHistoryValue(before),
            newValue: taskOwnerHistoryValue(after)
        };
    }
    const field = action === 'priority' ? 'priority' : 'status';
    if (before[field] === after[field]) return null;
    if (action === 'done') {
        return {
            taskId,
            actionType: TASK_ACTION_TYPES.COMPLETED,
            oldValue: { status: before.status ?? null, ...taskOwnerHistoryValue(before) },
            newValue: { status: after.status ?? null, ...taskOwnerHistoryValue(after) }
        };
    }
    const actionType = action === 'priority' ? TASK_ACTION_TYPES.PRIORITY_CHANGED
        : TASK_ACTION_TYPES.STATUS_CHANGED;
    return {
        taskId,
        actionType,
        oldValue: { [field]: before[field] ?? null },
        newValue: { [field]: after[field] ?? null }
    };
}

async function logDirectTaskUpdateHistory(oldTask = {}, updatedTask = {}, actor = {}, body = {}) {
    const historyEvents = [];
    const taskId = Number(updatedTask.id || oldTask.id);
    if (!Number.isInteger(taskId) || taskId <= 0) return historyEvents;

    async function record(event) {
        try {
            const historyEvent = await logTaskActionEvent({
                taskId,
                actor,
                sourceSurface: sourceSurface(body, 'task_detail'),
                ...event
            });
            historyEvents.push(historyEvent);
        } catch (historyErr) {
            log.warn(`Direct task update history skipped: ${historyErr.message}`);
        }
    }

    if (normalizedComparable(oldTask.status) !== normalizedComparable(updatedTask.status)) {
        await record({
            actionType: TASK_ACTION_TYPES.STATUS_CHANGED,
            oldValue: { status: oldTask.status || null },
            newValue: { status: updatedTask.status || null },
            meta: { route: 'tasks_put_update', canonicalField: 'tasks.status' }
        });
    }

    if (taskAssigneeChanged(oldTask, updatedTask)) {
        await record({
            actionType: TASK_ACTION_TYPES.OWNER_REASSIGNED,
            oldValue: taskOwnerHistoryValue(oldTask),
            newValue: taskOwnerHistoryValue(updatedTask),
            meta: {
                route: 'tasks_put_update',
                canonicalField: 'tasks.owner_user_id',
                legacyDisplayFields: ['assigned_to', 'owner']
            }
        });
    }

    const timingChanged = ['date', 'deadline', 'time_window_start', 'time_window_end'].some(field =>
        normalizedComparable(oldTask[field]) !== normalizedComparable(updatedTask[field])
    );
    if (timingChanged && !hasSchedulePayload(body)) {
        await record({
            actionType: TASK_ACTION_TYPES.RESCHEDULED,
            oldValue: {
                date: oldTask.date || null,
                deadline: oldTask.deadline || null,
                timeWindowStart: oldTask.time_window_start || null,
                timeWindowEnd: oldTask.time_window_end || null
            },
            newValue: {
                date: updatedTask.date || null,
                deadline: updatedTask.deadline || null,
                timeWindowStart: updatedTask.time_window_start || null,
                timeWindowEnd: updatedTask.time_window_end || null
            },
            meta: { route: 'tasks_put_update', canonicalField: 'tasks.deadline' }
        });
    }

    if (normalizedComparable(oldTask.priority) !== normalizedComparable(updatedTask.priority)) {
        await record({
            actionType: TASK_ACTION_TYPES.PRIORITY_CHANGED,
            oldValue: { priority: oldTask.priority || null },
            newValue: { priority: updatedTask.priority || null },
            meta: { route: 'tasks_put_update', canonicalField: 'tasks.priority' }
        });
    }

    return historyEvents;
}

const VALID_STATUSES = ['todo', 'in_progress', 'done'];
const FILTERABLE_STATUSES = [...VALID_STATUSES, 'archived', 'cancelled', 'overdue'];
const VALID_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const URGENT_PRIORITY_ESCALATION_MINUTES = 90;
const URGENT_PRIORITY_NOTIFICATION_COOLDOWN_MINUTES = 60;
const TASK_SOUND_THEMES = ['rock', 'classic', 'subtle'];
const URGENT_TASK_MOVEMENT_ACTION_TYPES = [
    TASK_ACTION_TYPES.COMPLETED,
    TASK_ACTION_TYPES.STATUS_CHANGED,
    TASK_ACTION_TYPES.RESCHEDULED,
    TASK_ACTION_TYPES.SCHEDULED,
    TASK_ACTION_TYPES.SCHEDULE_MOVED,
    TASK_ACTION_TYPES.SCHEDULE_MANUAL_OVERRIDE,
    TASK_ACTION_TYPES.SCHEDULE_PROPOSAL_CREATED,
    TASK_ACTION_TYPES.SNOOZED,
    TASK_ACTION_TYPES.URGENT_COMMITMENT_SET,
    TASK_ACTION_TYPES.PRIORITY_CHANGED,
    TASK_ACTION_TYPES.SUBTASK_COMPLETED
];
const VALID_CATEGORIES = VALID_TASK_CATEGORIES;
const VALID_TASK_TYPES = ['human', 'bot'];
const VALID_TASK_KINDS = ['action', 'checklist', 'reminder', 'followup', 'deep_work', 'routine', 'waiting', 'idea', 'decision'];
const VALID_TASK_VISIBILITIES = ['team', 'me_only', 'private'];
const VALID_WORKFLOW_STATES = ['inbox', 'todo', 'in_progress', 'waiting', 'scheduled', 'done', 'archived'];

function isTruthy(value) {
    return value === true || value === 'true' || value === '1' || value === 1;
}

function optionalInteger(value) {
    if (value === null || value === undefined || value === '') return null;
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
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

function hasOwn(body = {}, key) {
    return Object.prototype.hasOwnProperty.call(body, key);
}

function normalizeTaskPriority(value = 'normal') {
    const priority = String(value || 'normal').trim().toLowerCase();
    return VALID_PRIORITIES.includes(priority) ? priority : 'normal';
}

function taskPriorityOrderSql(alias = 't') {
    return `CASE ${alias}.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 WHEN 'low' THEN 3 ELSE 2 END`;
}

function normalizeTaskControlMeta(body = {}, oldTask = {}) {
    const base = taskControlMeta(oldTask);
    const incoming = { ...parseJsonObject(body.controlMeta || body.control_meta || {}) };
    // Ignore retired flags from old clients; preserve stored metadata for other consumers.
    for (const key of ['reportRequired', 'requiresReport', 'report_required', 'requires_report', 'myDayOperation', 'bookingAction', 'inspectionPilot']) delete incoming[key];
    const meta = { ...base, ...incoming };

    const rescheduleRaw = hasOwn(body, 'allowReschedule')
        ? body.allowReschedule
        : (hasOwn(body, 'allow_reschedule') ? body.allow_reschedule
            : (hasOwn(body, 'canReschedule') ? body.canReschedule
                : (hasOwn(body, 'can_reschedule') ? body.can_reschedule : undefined)));
    if (rescheduleRaw !== undefined) {
        const allowed = isTruthy(rescheduleRaw);
        meta.canReschedule = allowed;
        meta.allowReschedule = allowed;
    }

    const reportIdRaw = body.reportId || body.report_id || meta.reportId || meta.report_id;
    const reportId = optionalInteger(reportIdRaw);
    if (reportId) meta.reportId = reportId;
    return meta;
}

async function ensureTaskReportReference(reportId, businessContext = null, query = pool) {
    const id = optionalInteger(reportId);
    if (!id) return null;
    const params = [id];
    let businessCondition = '';
    if (businessContext) {
        params.push(activeTaskBusinessContext(businessContext));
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

function enumValue(value, allowed, fallback) {
    const raw = String(value || '').trim();
    return allowed.includes(raw) ? raw : fallback;
}

function workflowFromStatus(status = 'todo') {
    if (status === 'done') return 'done';
    if (status === 'archived') return 'archived';
    if (status === 'in_progress') return 'in_progress';
    return 'todo';
}

function defaultVisibilityForMode(mode, explicitVisibility) {
    if (VALID_TASK_VISIBILITIES.includes(explicitVisibility)) return explicitVisibility;
    if (mode === 'private') return 'private';
    if (mode === 'personal') return 'me_only';
    return 'team';
}

function normalizeOptionalDateTime(value) {
    if (value === undefined) return undefined;
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : value;
}

function normalizeTaskOperations(body = {}, oldTask = {}) {
    const categoryInput = body.category !== undefined ? body.category : oldTask.category;
    const category = normalizeTaskCategory(categoryInput, oldTask.category || 'admin');
    const subcategoryInput = body.subcategory !== undefined
        ? body.subcategory
        : (body.category_leaf !== undefined ? body.category_leaf
            : (body.categoryLeaf !== undefined ? body.categoryLeaf : oldTask.subcategory));
    const subcategory = normalizeTaskSubcategory(category, subcategoryInput);
    const checklistTemplateKey = oldTask.checklist_template_key || null;
    const sourceEntityType = body.source_entity_type !== undefined
        ? normalizeSourceEntityType(body.source_entity_type)
        : (body.sourceEntityType !== undefined ? normalizeSourceEntityType(body.sourceEntityType) : (oldTask.source_entity_type || null));
    const sourceEntityId = body.source_entity_id !== undefined
        ? normalizeSourceEntityId(body.source_entity_id)
        : (body.sourceEntityId !== undefined ? normalizeSourceEntityId(body.sourceEntityId) : (oldTask.source_entity_id || null));
    const packId = body.pack_id !== undefined
        ? normalizeUuid(body.pack_id)
        : (body.packId !== undefined ? normalizeUuid(body.packId) : (oldTask.pack_id || null));
    const packStatus = body.pack_status !== undefined
        ? normalizePackStatus(body.pack_status, null)
        : (body.packStatus !== undefined ? normalizePackStatus(body.packStatus, null) : (oldTask.pack_status || null));
    const ownerRole = body.owner_role !== undefined
        ? normalizeOwnerRole(body.owner_role)
        : (body.ownerRole !== undefined ? normalizeOwnerRole(body.ownerRole) : (oldTask.owner_role || null));
    const slaMinutes = body.sla_minutes !== undefined
        ? normalizeSlaMinutes(body.sla_minutes)
        : (body.slaMinutes !== undefined ? normalizeSlaMinutes(body.slaMinutes) : (oldTask.sla_minutes || null));
    const escalateAfter = normalizeOptionalDateTime(
        body.escalate_after !== undefined
            ? body.escalate_after
            : (body.escalateAfter !== undefined ? body.escalateAfter : oldTask.escalate_after)
    );

    return {
        category,
        subcategory,
        checklist_template_key: checklistTemplateKey,
        source_entity_type: sourceEntityType,
        source_entity_id: sourceEntityId,
        pack_id: packId,
        pack_status: packStatus,
        owner_role: ownerRole,
        sla_minutes: slaMinutes,
        escalate_after: escalateAfter
    };
}

function normalizeDependencyIds(value) {
    if (!Array.isArray(value)) return [];
    return value
        .map(id => parseInt(id, 10))
        .filter(id => Number.isInteger(id) && id > 0);
}

function normalizeObserverIds(value) {
    const raw = Array.isArray(value)
        ? value
        : (typeof value === 'string' ? value.split(',') : []);
    return [...new Set(raw
        .map(item => {
            if (item && typeof item === 'object') return parseInt(item.userId || item.user_id || item.id, 10);
            return parseInt(item, 10);
        })
        .filter(id => Number.isInteger(id) && id > 0))];
}

function observerIdsFromBody(body = {}) {
    if (body.observerUserIds !== undefined) return normalizeObserverIds(body.observerUserIds);
    if (body.observer_user_ids !== undefined) return normalizeObserverIds(body.observer_user_ids);
    if (body.observers !== undefined) return normalizeObserverIds(body.observers);
    if (body.watchers !== undefined) return normalizeObserverIds(body.watchers);
    return [];
}

function hasObserverPatch(body = {}) {
    return body.observerUserIds !== undefined
        || body.observer_user_ids !== undefined
        || body.observers !== undefined
        || body.watchers !== undefined;
}

function normalizeObserverRow(row = {}) {
    return {
        userId: row.user_id || row.id || null,
        username: row.username || null,
        name: row.name || null,
        role: row.role || null,
        label: row.name || row.username || (row.user_id ? `User #${row.user_id}` : null),
        accessLevel: row.access_level || 'materials',
        addedBy: row.added_by || null,
        createdAt: row.created_at || null
    };
}

async function listTaskObservers(taskId, options = {}) {
    const query = options.pool || pool;
    const result = await query.query(
        `SELECT tob.user_id, tob.access_level, tob.added_by, tob.created_at,
                u.username, u.name, u.role
         FROM task_observers tob
         JOIN users u ON u.id = tob.user_id
         WHERE tob.task_id = $1
         ORDER BY COALESCE(NULLIF(u.name, ''), u.username), u.id`,
        [taskId]
    );
    return result.rows.map(normalizeObserverRow);
}

async function replaceTaskObservers(task, observerIds = [], actor) {
    const taskId = Number(task?.id);
    if (!Number.isInteger(taskId) || taskId <= 0) {
        const err = new Error('Valid task id is required');
        err.statusCode = 400;
        err.code = 'INVALID_TASK_ID';
        throw err;
    }
    if (!canManageTaskObservers(actor, task)) {
        const err = new Error('Недостатньо прав для зміни спостерігачів задачі');
        err.statusCode = 403;
        err.code = 'TASK_OBSERVERS_FORBIDDEN';
        throw err;
    }

    const ownerId = Number(task.owner_user_id || task.ownerUserId || 0);
    const uniqueIds = normalizeObserverIds(observerIds).filter(id => id !== ownerId);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const previous = await listTaskObservers(taskId, { pool: client });
        const validated = [];
        for (const userId of uniqueIds) {
            const owner = await getAssignableTaskOwner(userId, { pool: client, actor, businessContext: task.business_context });
            validated.push(owner);
        }

        await client.query('DELETE FROM task_observers WHERE task_id = $1', [taskId]);
        for (const owner of validated) {
            await client.query(
                `INSERT INTO task_observers (task_id, user_id, access_level, added_by)
                 VALUES ($1, $2, 'materials', $3)
                 ON CONFLICT (task_id, user_id) DO UPDATE
                 SET access_level = EXCLUDED.access_level,
                     added_by = EXCLUDED.added_by`,
                [taskId, owner.id, normalizeUserId(actor)]
            );
        }
        const observers = await listTaskObservers(taskId, { pool: client });
        const historyValue = items => ({
            observerUserIds: items.map(item => item.userId),
            namesByUserId: Object.fromEntries(items.map(item => [item.userId, item.name?.trim() || item.username?.trim() || null]))
        });
        await logTaskActionEvent({
            taskId,
            actionType: TASK_ACTION_TYPES.OBSERVERS_UPDATED,
            actor,
            sourceSurface: 'task_page',
            oldValue: historyValue(previous),
            newValue: historyValue(observers),
            meta: {
                route: 'tasks_task_observers',
                accessLevel: 'materials',
                policy: 'observers_can_read_task_materials'
            }
        }, { pool: client });
        await client.query('COMMIT');
        return observers;
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch {}
        throw err;
    } finally {
        client.release();
    }
}

async function createTaskDependencyRows(taskId, dependencyIds = [], options = {}) {
    const query = options.pool || pool;
    const ids = normalizeDependencyIds(dependencyIds).filter(id => Number(id) !== Number(taskId));
    const states = [];
    for (const dependsOnTaskId of ids) {
        states.push(await addTaskDependency(query, { taskId, dependsOnTaskId }));
    }
    return states;
}

function normalizeTaskOsFields(body = {}, oldTask = {}) {
    const requestedMode = normalizeExplicitTaskMode(body.task_mode ?? body.taskMode);
    // Preserve the historical stored value on edits that do not set the mode.
    const mode = requestedMode ?? (Object.hasOwn(oldTask, 'task_mode') ? oldTask.task_mode : DEFAULT_TASK_MODE);
    const previousVisibility = Object.hasOwn(oldTask, 'visibility') ? oldTask.visibility ?? 'team' : undefined;
    const visibility = defaultVisibilityForMode(mode, body.visibility ?? previousVisibility);
    const kind = enumValue(body.task_kind ?? body.taskKind ?? oldTask.task_kind, VALID_TASK_KINDS,
        VALID_TASK_KINDS.includes(oldTask.task_kind) ? oldTask.task_kind : 'action');
    const workflow = enumValue(
        body.workflow_state ?? body.workflowState ?? oldTask.workflow_state,
        VALID_WORKFLOW_STATES,
        oldTask.workflow_state || workflowFromStatus(body.status || oldTask.status || 'todo')
    );
    const focusRankRaw = body.focus_rank ?? body.focusRank ?? oldTask.focus_rank ?? 0;
    const focusRank = Math.max(0, Math.min(99, parseInt(focusRankRaw, 10) || 0));
    const effortRaw = body.effort_minutes ?? body.effortMinutes ?? oldTask.effort_minutes;
    const effortMinutes = effortRaw === undefined || effortRaw === null || effortRaw === ''
        ? null
        : Math.max(1, parseInt(effortRaw, 10) || 0) || null;

    return {
        task_mode: mode,
        task_kind: kind,
        visibility,
        workflow_state: workflow,
        focus_rank: focusRank,
        remind_at: normalizeOptionalDateTime(body.remind_at ?? body.remindAt ?? oldTask.remind_at),
        snoozed_until: normalizeOptionalDateTime(body.snoozed_until ?? body.snoozedUntil ?? oldTask.snoozed_until),
        last_notified_at: normalizeOptionalDateTime(body.last_notified_at ?? body.lastNotifiedAt ?? oldTask.last_notified_at),
        next_notification_at: normalizeOptionalDateTime(body.next_notification_at ?? body.nextNotificationAt ?? oldTask.next_notification_at),
        evening_review_date: body.evening_review_date ?? body.eveningReviewDate ?? oldTask.evening_review_date ?? null,
        related_entity_type: body.related_entity_type ?? body.relatedEntityType ?? oldTask.related_entity_type ?? null,
        related_entity_id: body.related_entity_id ?? body.relatedEntityId ?? oldTask.related_entity_id ?? null,
        source_module: body.source_module ?? body.sourceModule ?? oldTask.source_module ?? null,
        effort_minutes: effortMinutes
    };
}

function taskDateOnly(value) {
    return taskKyivDateOnly(value);
}

function taskWorkloadDate(task = {}) {
    return taskDateOnly(
        task.scheduledStartAt ||
        task.scheduled_start_at ||
        task.schedule?.startAt ||
        task.snoozedUntil ||
        task.snoozed_until ||
        task.date ||
        task.deadline ||
        task.remindAt ||
        task.remind_at
    );
}

function todayKyivDate() {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());
    const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${map.year}-${map.month}-${map.day}`;
}

function addDays(dateText, days) {
    const d = new Date(`${dateText}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

function minutesFromNow(minutes) {
    const d = new Date();
    d.setMinutes(d.getMinutes() + minutes);
    return d.toISOString();
}

function applyUrgentPriorityDefaults(priority, osFields = {}, opsFields = {}, controlMeta = {}, oldTask = {}) {
    const normalized = normalizeTaskPriority(priority);
    const wasUrgent = normalizeTaskPriority(oldTask.priority) === 'urgent';
    if (normalized === 'urgent') {
        const firstEscalationAt = minutesFromNow(URGENT_PRIORITY_ESCALATION_MINUTES);
        if (!opsFields.escalate_after) {
            opsFields.escalate_after = oldTask.escalate_after || firstEscalationAt;
        }
        if (!osFields.next_notification_at) {
            osFields.next_notification_at = oldTask.next_notification_at || opsFields.escalate_after || firstEscalationAt;
        }
        controlMeta.urgentPriority = {
            ...(controlMeta.urgentPriority || {}),
            enabled: true,
            escalation: 'no_movement',
            commitment: 'time_required',
            escalationMinutes: URGENT_PRIORITY_ESCALATION_MINUTES,
            cooldownMinutes: URGENT_PRIORITY_NOTIFICATION_COOLDOWN_MINUTES
        };
        return;
    }
    if (wasUrgent) {
        opsFields.escalate_after = null;
        osFields.next_notification_at = null;
        if (controlMeta.urgentPriority) {
            controlMeta.urgentPriority = {
                ...controlMeta.urgentPriority,
                enabled: false,
                disabledAt: new Date().toISOString()
            };
        }
    }
}

function urgentPriorityControlMeta(base = {}, patch = {}) {
    const meta = { ...parseJsonObject(base) };
    meta.urgentPriority = {
        ...(parseJsonObject(meta.urgentPriority) || {}),
        ...patch
    };
    return meta;
}

function urgentPriorityActivatedMeta(base = {}, patch = {}) {
    return urgentPriorityControlMeta(base, {
        enabled: true,
        activatedAt: base?.urgentPriority?.activatedAt || new Date().toISOString(),
        escalation: 'no_movement',
        commitment: 'time_required',
        escalationMinutes: URGENT_PRIORITY_ESCALATION_MINUTES,
        cooldownMinutes: URGENT_PRIORITY_NOTIFICATION_COOLDOWN_MINUTES,
        ...patch
    });
}

function urgentPriorityDisabledMeta(base = {}, patch = {}) {
    return urgentPriorityControlMeta(base, {
        ...(base?.urgentPriority || {}),
        enabled: false,
        disabledAt: new Date().toISOString(),
        ...patch
    });
}

function normalizeRequiredFutureDateTime(value) {
    const normalized = normalizeOptionalDateTime(value);
    if (!normalized) return null;
    const parsed = new Date(normalized);
    if (Number.isNaN(parsed.getTime())) return null;
    if (parsed.getTime() <= Date.now()) return null;
    return parsed.toISOString();
}

function taskSnoozedUntilDate(task = {}) {
    const raw = task.snoozedUntil || task.snoozed_until || '';
    const parsed = raw ? new Date(raw) : null;
    return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null;
}

function isTaskDeferred(task = {}, now = new Date()) {
    const snoozedUntil = taskSnoozedUntilDate(task);
    return Boolean(snoozedUntil && snoozedUntil > now);
}

async function markUrgentTaskMovement(taskId, task = {}, actor = {}, movementType = 'task_movement', options = {}) {
    if (normalizeTaskPriority(task.priority) !== 'urgent') return null;
    const now = new Date().toISOString();
    const nextNotificationAt = options.nextNotificationAt || minutesFromNow(URGENT_PRIORITY_NOTIFICATION_COOLDOWN_MINUTES);
    const controlMeta = urgentPriorityActivatedMeta(taskControlMeta(task), {
        lastMovementAt: now,
        lastMovementType: movementType,
        lastMovementBy: normalizeUserId(actor) || null
    });
    const result = await pool.query(
        `UPDATE tasks
         SET next_notification_at = $2,
             control_meta = $3::jsonb,
             updated_at = NOW(),
             version = COALESCE(version, 1) + 1
         WHERE id = $1
         RETURNING *`,
        [taskId, nextNotificationAt, JSON.stringify(controlMeta)]
    );
    return result.rows[0] || null;
}

async function resolveTypedTaskOwner(input = {}, actor = null, query = pool) {
    const ownerUserId = input.owner_user_id ?? input.ownerUserId;
    const assigned = input.assigned_to ?? input.assignedTo;
    const candidate = ownerUserId ?? (/^\d+$/.test(String(assigned || '')) ? assigned : null);
    if (!candidate) return null;
    const owner = await getAssignableTaskOwner(candidate, { actor, pool: query });
    return {
        ownerUserId: owner.id,
        assignedToSnapshot: owner.label,
        owner
    };
}

const normalizeTaskPayload = normalizeTaskContractPayload;
function serializeTaskPreferences(preferences = {}) {
    return {
        ...preferences,
        ...taskSavedViewsFromPreferences(preferences)
    };
}

function sourceSurface(body = {}, fallback = 'task_detail') {
    const raw = String(body.sourceSurface || body.source_surface || fallback).trim();
    if ([
        'manager_queue_task_execution_v2',
        'task_detail',
        'task_page',
        'task_page_overdue_badge',
        'profile_my_cabinet',
        'profile_my_cabinet_overdue_badge',
        'profile_my_cabinet_overdue_to_today_button',
        'profile_my_cabinet_overdue_to_today_drop',
        'profile_my_cabinet_move_to_today_button',
        'profile_my_cabinet_move_to_today_drop',
        'alerts_panel'
    ].includes(raw)) return raw;
    return fallback;
}

function normalizeDirectTaskCreateIdempotencyKey(value = '') {
    const key = String(value || '').trim();
    if (!key) return '';
    return /^[A-Za-z0-9._:-]{12,160}$/.test(key) ? key : '';
}

function hashDirectTaskCreateRequest(payload = {}) {
    return crypto.createHash('sha256').update(stableStringify(payload)).digest('base64url');
}

function directTaskCreateRequestHashPayload(fields = {}) {
    const dependencyIds = normalizeDependencyIds(fields.dependency_ids || fields.dependencyIds || []);
    return {
        title: String(fields.title || '').trim(),
        description: String(fields.description || '').trim(),
        date: fields.date || null,
        ...(fields.active_until && { activeUntil: fields.active_until }),
        priority: fields.priority || 'normal',
        assignedTo: String(fields.assigned_to || fields.assignedTo || '').trim(),
        ownerUserId: Number(fields.owner_user_id || fields.ownerUserId || 0) || null,
        ...(fields.coAssigneeUserIds?.length ? { coAssigneeUserIds: fields.coAssigneeUserIds } : {}),
        ...(fields.shiftAssignment ? { shiftAssignment: fields.shiftAssignment } : {}),
        owner: String(fields.owner || '').trim(),
        taskType: fields.task_type || fields.taskType || 'human',
        deadline: fields.deadline || null,
        timeWindowStart: fields.time_window_start || fields.timeWindowStart || null,
        timeWindowEnd: fields.time_window_end || fields.timeWindowEnd || null,
        dependencyIds,
        controlPolicy: fields.control_policy || fields.controlPolicy || null,
        sourceType: fields.source_type || fields.sourceType || 'manual',
        sourceId: fields.source_id || fields.sourceId || null,
        ...(fields.bookingOperation && { bookingOperation: fields.bookingOperation }),
        ...(fields.checklistItems?.length && { checklistItems: fields.checklistItems }),
        ...(fields.inspectionIssue && { inspectionIssue: fields.inspectionIssue }),
        ...(fields.repairZoneId && { repairZoneId: Number(fields.repairZoneId) }),
        category: fields.category || 'admin',
        subcategory: fields.subcategory || null,
        checklistTemplateKey: fields.checklist_template_key || fields.checklistTemplateKey || null,
        sourceEntityType: fields.source_entity_type || fields.sourceEntityType || null,
        sourceEntityId: fields.source_entity_id || fields.sourceEntityId || null,
        packId: fields.pack_id || fields.packId || null,
        packStatus: fields.pack_status || fields.packStatus || null,
        ownerRole: fields.owner_role || fields.ownerRole || null,
        slaMinutes: fields.sla_minutes || fields.slaMinutes || null,
        escalateAfter: fields.escalate_after || fields.escalateAfter || null,
        templateId: fields.template_id || fields.templateId || null,
        afishaId: fields.afisha_id || fields.afishaId || null,
        os: {
            taskMode: fields.task_mode || fields.taskMode || 'work',
            taskKind: fields.task_kind || fields.taskKind || 'action',
            visibility: fields.visibility || 'team',
            workflowState: fields.workflow_state || fields.workflowState || 'todo',
            effortMinutes: fields.effort_minutes || fields.effortMinutes || null,
            sourceModule: fields.source_module || fields.sourceModule || null
        },
        schedule: fields.schedule || null,
        controlMeta: fields.controlMeta || fields.control_meta || null,
        allowReschedule: fields.allowReschedule !== false && fields.allow_reschedule !== false,
        force: isTruthy(fields.force || fields.forceDuplicate)
    };
}

async function findDirectTaskCreateReplay(query, { userId, idempotencyKey, businessContext }) {
    const params = [
        TASK_ACTION_TYPES.CREATED,
        Number(userId),
        idempotencyKey
    ];
    let businessSql = '';
    if (businessContext) {
        params.push(activeTaskBusinessContext(businessContext));
        businessSql = ` AND COALESCE(t.business_context, 'event_genix') = $${params.length}`;
    }
    const result = await query.query(
        `SELECT h.id AS idempotency_history_id,
                h.task_id AS idempotency_history_task_id,
                h.action_type AS idempotency_action_type,
                h.meta_json AS idempotency_meta_json,
                h.created_at AS idempotency_created_at,
                t.*,
                ARRAY(SELECT ca.user_id FROM task_co_assignees ca WHERE ca.task_id = t.id ORDER BY ca.user_id) AS co_assignee_user_ids
         FROM task_action_history h
         JOIN tasks t ON t.id = h.task_id
         WHERE h.action_type = $1
           AND h.actor_user_id = $2
           AND h.meta_json->>'idempotencyKey' = $3
           ${businessSql}
         ORDER BY h.created_at DESC, h.id DESC
         LIMIT 1`,
        params
    );
    return result.rows?.[0] || null;
}

function directTaskCreateReplayPayload(row = {}) {
    return {
        success: true,
        replayed: true,
        task: normalizeTaskPayload(row),
        postCreateWarnings: [],
        schedule: null,
        historyEvent: {
            id: row.idempotency_history_id || null,
            taskId: row.idempotency_history_task_id || row.id || null,
            actionType: row.idempotency_action_type || TASK_ACTION_TYPES.CREATED,
            meta: row.idempotency_meta_json || null,
            createdAt: row.idempotency_created_at || null
        },
        meta: {
            idempotencyReplay: true,
            canonicalOwnerField: 'tasks.owner_user_id'
        }
    };
}

const INVALID_TASK_DATE_RESPONSE = Object.freeze({
    code: 'INVALID_TASK_DATE',
    error: 'Вкажіть справжню дату у форматі РРРР-ММ-ДД.'
});

function sendTaskActionError(res, err) {
    if (err.constraint === 'task_inspection_complete') {
        err = checklistError('Заповніть усі пункти обходу й зафіксуйте кожну поломку.', 409, 'TASK_CHECKLIST_INCOMPLETE');
    }
    const status = err.statusCode || 500;
    if (status >= 500) log.error('Task action error', err);
    return res.status(status).json({
        success: false,
        error: err.message || 'Task action failed',
        code: err.code || 'TASK_ACTION_FAILED',
        task: err.task || null,
        meta: err.meta
    });
}

function requireTaskReadScope(req, res) {
    return ensureTaskBusinessScope(req, res);
}

function requireTaskWriteScope(req, res) {
    return ensureWritableTaskBusinessScope(req, res);
}

function isParkMyDayAiSurface(body = {}) {
    const surface = sourceSurface(body, '') || sourceSurface(body.draft || {}, '');
    return ['profile_my_cabinet', 'profile_my_day', 'profile_myday'].includes(surface);
}

function taskAiDraftPayloadFromBody(body = {}) {
    const source = body.currentDraft || body.draft || body;
    return {
        title: source.title ?? body.title,
        description: source.description ?? body.description,
        mode: source.mode ?? body.mode,
        taskMode: source.taskMode ?? source.task_mode ?? body.taskMode ?? body.task_mode,
        taskKind: source.taskKind ?? source.task_kind ?? body.taskKind ?? body.task_kind,
        category: source.category ?? body.category,
        subcategory: source.subcategory ?? body.subcategory,
        sourceType: source.sourceType ?? source.source_type ?? body.sourceType ?? body.source_type,
        sourceModule: source.sourceModule ?? source.source_module ?? body.sourceModule ?? body.source_module,
        scheduleDate: source.scheduleDate ?? source.schedule_date ?? source.dueDate ?? source.due_date ?? source.date ?? body.scheduleDate ?? body.schedule_date ?? body.dueDate ?? body.due_date ?? body.date,
        impactIds: source.impactIds ?? source.impact_ids ?? body.impactIds ?? body.impact_ids ?? []
    };
}

function taskAiFinalDraftFromBody(body = {}) {
    const source = body.finalDraft || body.final_draft || body.draft || body.currentDraft || body;
    return {
        ...source,
        scheduleDate: source.scheduleDate ?? source.schedule_date ?? source.dueDate ?? source.due_date ?? source.date ?? null
    };
}

function taskAiBundleTasksFromBody(body = {}) {
    const tasks = body.tasks || body.finalTasks || body.final_tasks || [];
    return (Array.isArray(tasks) ? tasks : []).map(task => ({
        ...task,
        scheduleDate: task.scheduleDate ?? task.schedule_date ?? task.dueDate ?? task.due_date ?? task.date ?? null
    }));
}

function taskAiPreviewFailureStatus(result = {}) {
    if (result.statusCode) return result.statusCode;
    if (result.code === 'TASK_AI_PROVIDER_UNAVAILABLE') return 503;
    if (result.code === 'TASK_AI_DRAFT_TIMEOUT') return 504;
    return 422;
}

function idempotencyKeyFromRequest(req) {
    return String(req.get('Idempotency-Key') || req.get('idempotency-key') || req.body?.idempotencyKey || req.body?.idempotency_key || '').trim();
}

function taskRequestId(req, res) {
    return String(res?.getHeader?.('X-Request-ID') || req?.headers?.['x-request-id'] || '').trim();
}

async function buildTaskAiDraftPreview(req, res) {
    const businessScope = requireTaskWriteScope(req, res);
    if (!businessScope) return null;
    assertTaskAiDraftFeatureEnabled(req.user);
    const userId = normalizeUserId(req.user);
    const businessContext = businessScope.businessContext || businessScope.business_context || activeTaskBusinessContext(businessScope);
    const rateLimit = await checkTaskAiDraftRateLimit({ userId, businessContext, action: 'preview' });
    if (!rateLimit.allowed) {
        res.set('Retry-After', String(rateLimit.retryAfterSeconds));
        recordTaskAiDraftTelemetry({
            type: 'preview',
            status: 'rate_limited',
            latencyMs: 0,
            model: 'gpt-5.6-luna',
            provider: 'openai',
            reasonCode: 'TASK_AI_DRAFT_RATE_LIMITED',
            route: '/api/tasks/ai-draft/preview',
            requestId: taskRequestId(req, res),
            userHash: hmacSafetyIdentifier(`task_ai_draft:${userId}`, JWT_SECRET),
            businessContext
        });
        return {
            ok: false,
            code: 'TASK_AI_DRAFT_RATE_LIMITED',
            statusCode: 429,
            reason: 'rate_limited',
            provider: 'openai',
            model: 'gpt-5.6-luna'
        };
    }
    const omitClassification = isParkMyDayAiSurface(req.body);
    const { impacts } = omitClassification ? { impacts: [] } : await loadMyDayAiImpactCatalog(pool, userId);
    const draft = taskAiDraftPayloadFromBody(req.body || {});
    if (omitClassification) draft.impactIds = [];
    const result = await generateTaskAiDraftPreview({
        draft,
        impacts,
        userId,
        user: req.user,
        businessScope
    }, {
        proposalSecret: JWT_SECRET,
        safetySecret: JWT_SECRET,
        safetyIdentifier: hmacSafetyIdentifier(`task_ai_draft:${userId}`, JWT_SECRET),
        telemetry: {
            defaults: {
                requestId: taskRequestId(req, res),
                route: '/api/tasks/ai-draft/preview'
            }
        }
    });
    if (!result?.ok || result.proposal?.decision !== 'task_bundle') return result;
    try {
        assertTaskAiDraftBundleFeatureEnabled(req.user);
    } catch (error) {
        return {
            ok: false,
            code: error.code || 'TASK_AI_DRAFT_BUNDLE_DISABLED',
            statusCode: error.statusCode || 403,
            reason: 'bundle_disabled',
            provider: 'openai',
            model: result.model || 'gpt-5.6-luna',
            meta: error.meta || undefined
        };
    }
    const ownerCatalog = await listTaskOwnerCandidates({ actor: req.user });
    return {
        ...result,
        currentUserId: userId,
        ownerCatalog: ownerCatalog.map(owner => ({
            id: Number(owner.id),
            label: owner.label || owner.name || owner.username || `User #${owner.id}`,
            role: owner.role || null
        }))
    };
}

function taskAiSourceContext(body) {
    const context = body.sourceContext || {};
    const entityId = normalizeSourceEntityId(context.sourceEntityId);
    const relatedType = String(context.sourceEntityType || '').trim().toLowerCase();
    if (!entityId || !/^[a-z][a-z0-9_-]{0,79}$/.test(relatedType)) return null;
    const entityType = normalizeSourceEntityType(relatedType);
    return {
        ...(entityType && { source_entity_type: entityType, source_entity_id: entityId }),
        related_entity_type: relatedType,
        related_entity_id: entityId
    };
}

async function buildTaskAiDraftCommit(req, res) {
    const businessScope = requireTaskWriteScope(req, res);
    if (!businessScope) return null;
    assertTaskAiDraftFeatureEnabled(req.user);
    const userId = normalizeUserId(req.user);
    const body = req.body || {};
    const omitClassification = isParkMyDayAiSurface(body);
    const impacts = omitClassification ? [] : await listTaxonomy(pool, userId, 'impacts');
    return commitTaskAiDraft({
        omitClassification,
        sourceContext: taskAiSourceContext(body),
        proposalToken: body.proposalToken || body.proposal_token,
        finalDraft: taskAiFinalDraftFromBody(body),
        coAssigneeUserIds: body.coAssigneeUserIds ?? body.co_assignee_user_ids,
        acceptedFieldMask: body.acceptedFieldMask || body.accepted_field_mask || body.acceptedFields || body.accepted_fields || [],
        editedFieldMask: body.editedFieldMask || body.edited_field_mask || body.editedFields || body.edited_fields || [],
        idempotencyKey: idempotencyKeyFromRequest(req),
        proposalHash: body.proposalHash || body.proposal_hash,
        proposal: body.proposal,
        draftFingerprint: body.draftFingerprint || body.draft_fingerprint,
        baseDraftFingerprint: body.baseDraftFingerprint || body.base_draft_fingerprint,
        activeImpacts: impacts,
        userId,
        user: req.user,
        businessScope,
        requestId: taskRequestId(req, res),
        sourceSurface: sourceSurface(body, 'task_ai_draft_commit')
    }, {
        proposalSecret: JWT_SECRET,
        safetySecret: JWT_SECRET,
        telemetry: {
            defaults: {
                requestId: taskRequestId(req, res),
                route: '/api/tasks/ai-draft/commit'
            }
        }
    });
}

function normalizeArchiveSystemMode(value) {
    const mode = String(value || '').trim().toLowerCase();
    if (['include', 'all', '1', 'true', 'yes'].includes(mode)) return 'include';
    if (['only', 'system'].includes(mode)) return 'only';
    return 'hide';
}

function taskSystemArchiveSql(alias = 't') {
    const task = alias || 't';
    const machineSignalSql = `(
        LOWER(COALESCE(${task}.created_by, '')) IN ('system','scheduler','kleshnya','rule_engine','task_lifecycle','attendance-review-scheduler')
        OR LOWER(COALESCE(${task}.source_type, '')) IN ('booking','recurring','attendance','hermes','integration','automation','trigger')
        OR LOWER(COALESCE(${task}.type, '')) IN ('auto','auto_complete','recurring')
        OR LOWER(COALESCE(${task}.source_module, '')) IN ('booking','recurring','attendance','hermes','integration','automation','trigger')
        OR LOWER(COALESCE(${task}.related_entity_type, '')) IN ('booking','recurring','attendance','hermes','integration')
    )`;
    const humanProtectionSql = `(
        COALESCE(${task}.created_by_user_id, 0) > 0
        OR LOWER(COALESCE(${task}.visibility, 'team')) IN ('private','me_only')
        OR LOWER(COALESCE(${task}.task_mode, 'work')) IN ('private','me_only','personal')
        OR EXISTS (
            SELECT 1 FROM task_logs system_archive_tl
            WHERE system_archive_tl.task_id = ${task}.id
              AND LOWER(COALESCE(system_archive_tl.actor, '')) NOT IN ('', 'system', 'kleshnya', 'rule_engine', 'scheduler', 'task_lifecycle')
        )
        OR EXISTS (
            SELECT 1 FROM task_action_history system_archive_tah
            WHERE system_archive_tah.task_id = ${task}.id
              AND (
                  system_archive_tah.actor_user_id IS NOT NULL
                  OR LOWER(COALESCE(system_archive_tah.actor_name_snapshot, '')) NOT IN ('', 'system', 'kleshnya', 'rule_engine', 'scheduler', 'task_lifecycle')
              )
        )
        OR ${historicalTaskWorkSql(task)}
        OR EXISTS (
            SELECT 1 FROM task_dependencies system_archive_td
            WHERE system_archive_td.task_id = ${task}.id OR system_archive_td.depends_on_task_id = ${task}.id
        )
        OR EXISTS (SELECT 1 FROM task_observers system_archive_tob WHERE system_archive_tob.task_id = ${task}.id)
        OR EXISTS (SELECT 1 FROM task_co_assignees system_archive_ca WHERE system_archive_ca.task_id = ${task}.id)
    )`;
    return `(${task}.archived_at IS NOT NULL AND (
        COALESCE((${task}.source_module = 'booking_task_rules' AND ${task}.archive_reason IN (
            'booking_rule_completed', 'booking_rule_expired', 'booking_rule_cancelled', 'booking_rule_no_longer_applies',
            'booking_rule_missed', 'booking_rule_confirmation_unknown', 'booking_rule_late_confirmation', 'booking_rule_merged'
        )), false)
        OR (${machineSignalSql} AND NOT (${humanProtectionSql}))
    ))`;
}

// GET /api/tasks — list with optional filters + pagination (v19.10)
async function buildTaskAiDraftBundleCommit(req, res) {
    const businessScope = requireTaskWriteScope(req, res);
    if (!businessScope) return null;
    assertTaskAiDraftFeatureEnabled(req.user);
    const userId = normalizeUserId(req.user);
    const body = req.body || {};
    const omitClassification = isParkMyDayAiSurface(body);
    const impacts = omitClassification ? [] : await listTaxonomy(pool, userId, 'impacts');
    return commitTaskAiDraftBundle({
        omitClassification,
        sourceContext: taskAiSourceContext(body),
        proposalToken: body.proposalToken || body.proposal_token,
        proposalHash: body.proposalHash || body.proposal_hash,
        proposal: body.proposal,
        draftFingerprint: body.draftFingerprint || body.draft_fingerprint,
        baseDraftFingerprint: body.baseDraftFingerprint || body.base_draft_fingerprint,
        bundleTitle: body.bundleTitle || body.bundle_title,
        tasks: taskAiBundleTasksFromBody(body),
        coAssigneeUserIds: body.coAssigneeUserIds ?? body.co_assignee_user_ids,
        acceptedTaskMask: body.acceptedTaskMask || body.accepted_task_mask || body.acceptedTasks || body.accepted_tasks || [],
        rejectedTaskMask: body.rejectedTaskMask || body.rejected_task_mask || body.rejectedTasks || body.rejected_tasks || [],
        acceptedFieldMasks: body.acceptedFieldMasks || body.accepted_field_masks || body.acceptedTaskFieldMasks || body.accepted_task_field_masks || [],
        editedFieldMasks: body.editedFieldMasks || body.edited_field_masks || body.editedTaskFieldMasks || body.edited_task_field_masks || [],
        idempotencyKey: idempotencyKeyFromRequest(req),
        activeImpacts: impacts,
        userId,
        user: req.user,
        businessScope,
        requestId: taskRequestId(req, res),
        sourceSurface: sourceSurface(body, 'task_ai_draft_bundle_commit')
    }, {
        proposalSecret: JWT_SECRET,
        safetySecret: JWT_SECRET,
        telemetry: {
            defaults: {
                requestId: taskRequestId(req, res),
                route: '/api/tasks/ai-draft/bundle/commit'
            }
        }
    });
}

function addTaskListTextFilters(conditions, params, { source, search, q }) {
    addTaskSourceFilter(conditions, params, source, 't');
    let idx = params.length + 1;
    const searchTerm = String(search || q || '').trim().slice(0, 120);
    if (searchTerm) {
        const like = `%${searchTerm.replace(/[\\%_]/g, '\\$&')}%`;
        const exactId = /^\d+$/.test(searchTerm) ? Number(searchTerm) : null;
        const searchParam = `$${idx++}`;
        params.push(like);
        const searchIdParam = exactId ? `$${idx++}` : null;
        if (exactId) params.push(exactId);
        conditions.push(`(
            t.title ILIKE ${searchParam} ESCAPE '\\'
            OR COALESCE(t.description, '') ILIKE ${searchParam} ESCAPE '\\'
            OR COALESCE(t.owner, '') ILIKE ${searchParam} ESCAPE '\\'
            OR COALESCE(t.assigned_to, '') ILIKE ${searchParam} ESCAPE '\\'
            OR COALESCE(t.source_module, '') ILIKE ${searchParam} ESCAPE '\\'
            OR COALESCE(t.source_entity_type, '') ILIKE ${searchParam} ESCAPE '\\'
            OR COALESCE(t.related_entity_type, '') ILIKE ${searchParam} ESCAPE '\\'
            OR EXISTS (
                SELECT 1 FROM users search_owner
                WHERE search_owner.id = t.owner_user_id
                  AND (COALESCE(search_owner.name, '') ILIKE ${searchParam} ESCAPE '\\'
                       OR COALESCE(search_owner.username, '') ILIKE ${searchParam} ESCAPE '\\')
            )
            ${searchIdParam ? `OR t.id = ${searchIdParam}` : ''}
        )`);
    }
}

// The author of a delegated task sees the task, not its participants or blocking tasks.
function hideTeamDetailsFromAuthor(row) {
    Object.assign(row, {
        observer_count: 0, dependency_count: 0, open_dependency_count: 0, blocked_by_titles: null
    });
}

router.get('/', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const {
            status, date, assigned_to, owner, owner_user_id, afisha_id, type, task_type, category, subcategory,
            task_mode, taskMode, task_class, task_kind, taskKind, visibility: visibilityFilter, workflow_state, workflowState,
            date_from, date_to, page, limit: lim, mine, private: privateOnly, focus,
            related_entity_type, relatedEntityType, related_entity_id, relatedEntityId, source_module, sourceModule,
            source_entity_type, sourceEntityType, source_entity_id, sourceEntityId, pack_id, packId, pack_status, packStatus,
            view, include_duplicates, includeDuplicates, pagination, paginated, priority, source, source_type, overdue, dashboardFilter, search, q,
            archive_system, archiveSystem, system_archive, systemArchive, automatic, unassigned, overdue_work
        } = req.query;
        const conditions = [];
        const params = [];
        let idx = 1;
        let hasOnlyTerminalStatuses = false;
        let standardVisibilitySelect = '';

        if (status) {
            const statusFilter = parseTaskStatusFilter(status, FILTERABLE_STATUSES);
            hasOnlyTerminalStatuses = statusFilter.onlyTerminal;
            addTaskStatusFilter(conditions, params, statusFilter, 't');
            idx = params.length + 1;
        }
        if (priority) {
            const priorities = String(priority).split(',').map(value => value.trim()).filter(value => VALID_PRIORITIES.includes(value));
            if (priorities.length === 1) {
                conditions.push(`t.priority = $${idx++}`);
                params.push(priorities[0]);
            } else if (priorities.length > 1) {
                conditions.push(`t.priority = ANY($${idx++}::text[])`);
                params.push(priorities);
            }
        }        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
            conditions.push(`(t.date = $${idx}::text OR (t.date < $${idx}::text AND (${taskPeriodEndSql('t')})::text >= $${idx}::text))`);
            idx++;
            params.push(date);
        }
        // The page asks for a range by the day it shows on the card; other callers keep the stored date.
        const rangeByWorkloadDate = Boolean(view) && isTruthy(pagination ?? paginated);
        if (date_from && isCalendarDateText(date_from)) {
            const startsInRange = rangeByWorkloadDate
                ? `(${taskWorkloadDateSql('t')}) >= $${idx}::date`
                : `t.date >= $${idx}::text`;
            conditions.push(`(${startsInRange} OR (${taskPeriodEndSql('t')})::text >= $${idx}::text)`);
            idx++;
            params.push(date_from);
        }
        if (date_to && isCalendarDateText(date_to)) {
            conditions.push(rangeByWorkloadDate
                ? `(${taskWorkloadDateSql('t')}) <= $${idx++}::date`
                : `t.date <= $${idx++}`);
            params.push(date_to);
        }
        if (assigned_to) {
            if (/^\d+$/.test(String(assigned_to))) {
                conditions.push(`(t.owner_user_id = $${idx} OR EXISTS (SELECT 1 FROM task_co_assignees ca WHERE ca.task_id = t.id AND ca.user_id = $${idx}))`); idx++;
                params.push(parseInt(assigned_to, 10));
            } else if (assigned_to === 'me') {
                const ownerMatch = buildTaskOwnerMatch(req.user, params, 't');
                const coAssigneeMatch = buildTaskCoAssigneeMatch(req.user, params, 't');
                conditions.push(`(${ownerMatch} OR ${coAssigneeMatch})`);
                idx = params.length + 1;
            } else {
                conditions.push(`(t.owner_user_id IS NULL AND t.assigned_to = $${idx++})`);
                params.push(assigned_to);
            }
        }
        if (owner) {
            conditions.push(`(t.owner_user_id IS NULL AND t.owner = $${idx++})`);
            params.push(owner);
        }
        if (owner_user_id && /^\d+$/.test(String(owner_user_id))) {
            conditions.push(`(t.owner_user_id = $${idx} OR EXISTS (SELECT 1 FROM task_co_assignees ca WHERE ca.task_id = t.id AND ca.user_id = $${idx}))`); idx++;
            params.push(parseInt(owner_user_id, 10));
        }
        if (afisha_id && /^\d+$/.test(afisha_id)) {
            conditions.push(`afisha_id = $${idx++}`);
            params.push(parseInt(afisha_id));
        }
        if (type && ['recurring', 'afisha', 'manual', 'template', 'auto_complete', 'auto'].includes(type)) {
            conditions.push(`type = $${idx++}`);
            params.push(type);
        }
        if (task_type && VALID_TASK_TYPES.includes(task_type)) {
            conditions.push(`t.task_type = $${idx++}`);
            params.push(task_type);
        }
        const classFilter = ['work', 'personal'].includes(task_class) ? task_class : category === 'personal' ? 'personal' : null;
        if (classFilter) conditions.push(classFilter === 'personal' ? taskIsPersonalSql() : `NOT ${taskIsPersonalSql()}`);
        addTaskScopeFilter(conditions, req.query.scope, 't');
        if (category && category !== 'personal' && VALID_CATEGORIES.includes(category)) {
            pushTaskCategoryFilter(conditions, params, category);
            idx = params.length + 1;
        }
        if (subcategory && VALID_TASK_SUBCATEGORIES.includes(subcategory)) {
            if (category === 'orders' && subcategory === 'confectionery') {
                conditions.push(`t.subcategory = ANY($${idx++}::text[])`);
                params.push(['confectionery', 'cakes', 'cake_decor']);
            } else {
                conditions.push(`t.subcategory = $${idx++}`);
                params.push(subcategory);
            }
        }
        const modeFilter = task_mode || taskMode;
        if (modeFilter && VALID_TASK_MODES.includes(modeFilter)) {
            conditions.push(`${effectiveTaskModeSql()} = $${idx++}`);
            params.push(modeFilter);
        }
        const kindFilter = task_kind || taskKind;
        if (kindFilter && VALID_TASK_KINDS.includes(kindFilter)) {
            conditions.push(`COALESCE(t.task_kind, 'action') = $${idx++}`);
            params.push(kindFilter);
        }
        if (visibilityFilter && VALID_TASK_VISIBILITIES.includes(visibilityFilter)) {
            conditions.push(`COALESCE(t.visibility, 'team') = $${idx++}`);
            params.push(visibilityFilter);
        }
        const workflowFilter = workflow_state || workflowState;
        if (workflowFilter && VALID_WORKFLOW_STATES.includes(workflowFilter)) {
            conditions.push(`COALESCE(t.workflow_state, 'todo') = $${idx++}`);
            params.push(workflowFilter);
        }
        if (isTruthy(mine)) {
            conditions.push(buildTaskPersonalQuery(req.user, params, 't').match);
            if (!status && !workflowFilter && !view) conditions.push("COALESCE(t.status,'todo') NOT IN ('done','cancelled','archived')");
            idx = params.length + 1;
        }
        if (isTruthy(privateOnly)) {
            conditions.push(`COALESCE(t.visibility, 'team') = 'private'`);
        }
        if (isTruthy(focus)) {
            conditions.push(`COALESCE(t.focus_rank, 0) > 0`);
        }
        const relType = related_entity_type || relatedEntityType;
        const relId = related_entity_id || relatedEntityId;
        const srcModule = source_module || sourceModule;
        if (relType) {
            conditions.push(`t.related_entity_type = $${idx++}`);
            params.push(String(relType).slice(0, 80));
        }
        if (relId) {
            conditions.push(`t.related_entity_id = $${idx++}`);
            params.push(String(relId).slice(0, 120));
        }
        if (srcModule) {
            conditions.push(`t.source_module = $${idx++}`);
            params.push(String(srcModule).slice(0, 80));
        }
        addTaskListTextFilters(conditions, params, { source, search, q });
        idx = params.length + 1;
        const srcEntityType = source_entity_type || sourceEntityType;
        const srcEntityId = source_entity_id || sourceEntityId;
        const packIdFilter = pack_id || packId;
        const packStatusFilter = pack_status || packStatus;
        const normalizedSourceEntityType = normalizeSourceEntityType(srcEntityType);
        const normalizedSourceEntityId = normalizeSourceEntityId(srcEntityId);
        const normalizedPackId = normalizeUuid(packIdFilter);
        const normalizedPackStatus = normalizePackStatus(packStatusFilter, null);
        if (normalizedSourceEntityType) {
            conditions.push(`t.source_entity_type = $${idx++}`);
            params.push(normalizedSourceEntityType);
        }
        if (normalizedSourceEntityId) {
            conditions.push(`t.source_entity_id = $${idx++}`);
            params.push(normalizedSourceEntityId);
        }
        if (normalizedPackId) {
            conditions.push(`t.pack_id = $${idx++}`);
            params.push(normalizedPackId);
        }
        if (normalizedPackStatus) {
            conditions.push(`t.pack_status = $${idx++}`);
            params.push(normalizedPackStatus);
        }

        const includeDuplicateRows = isTruthy(include_duplicates || includeDuplicates);
        // Terminal rows always pass canonical selection; avoid its unnecessary
        // subplan when the requested statuses/view already guarantee that case.
        const activeDuplicateFilterRequired = !includeDuplicateRows
            && !['archive', 'done_today'].includes(view)
            && !hasOnlyTerminalStatuses;
        if (activeDuplicateFilterRequired) {
            conditions.push(activeDuplicateCanonicalFilterSql('t'));
        }

        conditions.push(pushTaskBusinessScopeCondition(params, businessScope, 't'));
        idx = params.length + 1;

        // Role/object visibility: typed owner_user_id first, legacy string fallback for unmapped tasks.
        if (req.user) {
            const visibility = buildTaskVisibilityScope(req.user, params, 't').replace(/^AND\s+/i, '');
            if (visibility && (isTruthy(mine) || view === 'my')) {
                // Personal lists also show team tasks the viewer created for somebody else.
                conditions.push(`((${visibility}) OR ${buildAuthoredTeamTaskMatch(req.user, params, 't')})`);
                standardVisibilitySelect = `(${visibility}) AS task_standard_visibility,`;
            } else if (visibility) {
                conditions.push(visibility);
            }
            idx = params.length + 1;
        }

        // Dashboard preparation drilldown uses the same canonical overdue and
        // linked-booking visibility predicates as its aggregate count.
        if (source_type === 'booking' && isTruthy(overdue)) {
            const bookingVisibility = getVisibleBookingScope(req.user, params, 'b');
            const bookingBusinessScope = pushTaskBusinessScopeCondition(params, businessScope, 'b');
            conditions.push(taskKpiCanonicalOverdueSql('t'));
            conditions.push(`EXISTS (
                SELECT 1 FROM bookings b
                WHERE t.source_type = 'booking' AND t.source_id = b.id::text
                  AND COALESCE(b.status, 'confirmed') <> 'cancelled'
                  ${bookingVisibility.sql}
                  AND ${bookingBusinessScope}
            )`);
            idx = params.length + 1;
        }

        if (dashboardFilter === 'my-overdue') {
            const ownerMatch = buildTaskOwnerMatch(req.user, params, 't');
            const coAssigneeMatch = buildTaskCoAssigneeMatch(req.user, params, 't');
            conditions.push(taskKpiCanonicalOverdueSql('t'), `(${ownerMatch} OR ${coAssigneeMatch})`);
            conditions.push(`(COALESCE(t.focus_rank, 0) > 0 OR t.scheduled_start_at IS NULL OR t.scheduled_start_at <= NOW())`);
            idx = params.length + 1;
        }

        // `pagination=1` is an opt-in response contract. Keep the historical array
        // response intact for integrations that call /api/tasks without it.
        const paginatedResponse = isTruthy(pagination || paginated);
        const taskView = String(view || '').trim();
        const archiveSystemMode = normalizeArchiveSystemMode(archive_system || archiveSystem || system_archive || systemArchive);
        const activeTaskSql = taskActiveWorkSql('t');
        const todaySql = "(NOW() AT TIME ZONE 'Europe/Kyiv')::date";
        const notDeferredSql = `(t.snoozed_until IS NULL OR t.snoozed_until <= NOW())`;
        const workloadDateSql = taskWorkloadDateSql('t');
        const weekStartSql = `date_trunc('week', ${todaySql}::timestamp)::date`;
        if (isTruthy(automatic)) conditions.push(taskAutomaticOriginSql('t'));
        if (isTruthy(unassigned)) conditions.push(`t.owner_user_id IS NULL
            AND NULLIF(BTRIM(t.assigned_to), '') IS NULL
            AND NULLIF(BTRIM(t.owner), '') IS NULL`);
        if (isTruthy(overdue_work)) conditions.push(activeTaskSql, notDeferredSql, `${workloadDateSql} < ${todaySql}`);

        const viewerTasksRequested = Boolean(owner_user_id) && Number(owner_user_id) === normalizeUserId(req.user);
        const newestCompletedFirst = taskView === 'done_today' || (taskView === 'team' && hasOnlyTerminalStatuses);

        // Apply the active view before LIMIT/OFFSET so populated views cannot be
        // hidden behind unrelated rows in the first legacy page.
        switch (taskView) {
            case 'inbox':
                conditions.push(activeTaskSql, notDeferredSql);
                conditions.push(`(COALESCE(t.workflow_state, 'todo') = 'inbox' OR (t.date IS NULL AND t.deadline IS NULL AND t.scheduled_start_at IS NULL))`);
                break;
            case 'today':
                conditions.push(activeTaskSql, notDeferredSql, `${workloadDateSql} = ${todaySql}`);
                break;
            case 'next':
                conditions.push(activeTaskSql, notDeferredSql, `${workloadDateSql} > ${todaySql}`, `${workloadDateSql} <= (${weekStartSql} + 6)`);
                break;
            case 'deferred':
                conditions.push(activeTaskSql, `t.snoozed_until IS NOT NULL AND t.snoozed_until > NOW()`);
                break;
            case 'waiting':
                conditions.push(activeTaskSql, `(COALESCE(t.workflow_state, 'todo') = 'waiting' OR COALESCE(t.task_kind, 'action') = 'waiting')`);
                break;
            case 'team':
                // An explicit «done» filter lists finished tasks instead of an always-empty page.
                if (!hasOnlyTerminalStatuses) conditions.push(activeTaskSql);
                // An explicit personal filter and the viewer's own tasks use the standard
                // task visibility scope applied above.
                if (classFilter !== 'personal' && !viewerTasksRequested) {
                    conditions.push(`COALESCE(t.visibility, 'team') = 'team'`, `COALESCE(t.task_mode, 'work') = 'work'`);
                }
                break;
            case 'week':
                conditions.push(activeTaskSql, notDeferredSql, `${workloadDateSql} >= ${weekStartSql}`, `${workloadDateSql} <= (${weekStartSql} + 6)`);
                break;
            case 'my': {
                const viewerId = normalizeUserId(req.user) || 0;
                const coAssigneeMatch = buildTaskCoAssigneeMatch(req.user, params, 't');
                idx = params.length + 1;
                conditions.push(activeTaskSql, `(t.owner_user_id = $${idx++} OR t.created_by_user_id = $${idx++} OR ${coAssigneeMatch})`);
                params.push(viewerId, viewerId);
                break;
            }
            case 'board':
                conditions.push(`COALESCE(t.status, 'todo') NOT IN ('archived','cancelled')`);
                break;
            case 'routines':
                conditions.push(activeTaskSql, `(COALESCE(t.task_kind, 'action') = 'routine' OR t.type = 'recurring')`);
                break;
            case 'done_today':
                conditions.push(`t.status = 'done'`, `(t.completed_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date = (NOW() AT TIME ZONE 'Europe/Kyiv')::date`);
                break;
            case 'archive':
                conditions.push(`(t.status = 'archived' OR (t.status = 'done' AND t.source_module = 'booking_task_rules' AND t.archived_at IS NOT NULL))`);
                if (archiveSystemMode === 'only') {
                    conditions.push(taskSystemArchiveSql('t'));
                } else if (archiveSystemMode === 'hide') {
                    conditions.push(`NOT (${taskSystemArchiveSql('t')})`);
                }
                break;
            default:
                break;
        }

        const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        // Pagination (optional — backwards compatible: omit page/limit to get all)
        const limit = Math.max(1, Math.min(parseInt(lim, 10) || (paginatedResponse ? 100 : 500), 500));
        const currentPage = Math.max(1, parseInt(page, 10) || 1);
        const offset = (currentPage - 1) * limit;
        let total = null;
        if (paginatedResponse) {
            const countResult = await pool.query(
                `SELECT COUNT(*)::int AS total FROM tasks t ${where}`,
                params
            );
            total = Number(countResult.rows[0]?.total || 0);
        }
        const viewerUserIdParam = idx++;
        params.push(normalizeUserId(req.user) || 0);
        const orderViewParam = idx++;
        params.push(newestCompletedFirst);
        params.push(limit, offset);

        // Compute child summaries once for active lists; terminal/explicit
        // duplicate views retain planner inlining for their smaller result sets.
        const materializeTaskAggregates = activeDuplicateFilterRequired;

        const result = await pool.query(
            `WITH task_list_dependency_counts AS ${materializeTaskAggregates ? 'MATERIALIZED' : 'NOT MATERIALIZED'} (
                SELECT d.task_id,
                       COUNT(*)::int AS total,
                       COUNT(*) FILTER (WHERE COALESCE(blocker.status, 'todo') NOT IN ('done','archived','cancelled'))::int AS open,
                       STRING_AGG(blocker.title, ', ' ORDER BY blocker.id)
                           FILTER (WHERE COALESCE(blocker.status, 'todo') NOT IN ('done','archived','cancelled')) AS blocked_by_titles
                FROM task_dependencies d
                JOIN tasks owner_task ON owner_task.id = d.task_id
                JOIN tasks blocker ON blocker.id = d.depends_on_task_id
                    AND COALESCE(blocker.business_context, 'event_genix') = COALESCE(owner_task.business_context, 'event_genix')
                GROUP BY d.task_id
             )
             SELECT t.*, u.name AS owner_name, u.username AS owner_username, ${REPAIR_COLUMNS},
                    ${taskAutomaticOriginSql('t')} AS is_automatic,
                    ${workloadDateSql}::text AS workload_date,
                    ${standardVisibilitySelect}
                    t.deadline AT TIME ZONE 'UTC' AS deadline,
                    (SELECT COUNT(participants.user_id)::int FROM task_co_assignees participants WHERE participants.task_id = t.id) AS additional_assignee_count,
                    EXISTS (SELECT 1 FROM task_co_assignees viewer_ca WHERE viewer_ca.task_id = t.id AND viewer_ca.user_id = $${viewerUserIdParam}) AS viewer_is_co_assignee,
                    COALESCE((SELECT COUNT(*) FROM task_observers tob WHERE tob.task_id = t.id), 0)::int AS observer_count,
                    EXISTS (
                        SELECT 1
                        FROM task_observers viewer_tob
                        WHERE viewer_tob.task_id = t.id
                          AND viewer_tob.user_id = $${viewerUserIdParam}
                    ) AS viewer_is_observer,
                    (
                        SELECT viewer_tob.access_level
                        FROM task_observers viewer_tob
                        WHERE viewer_tob.task_id = t.id
                          AND viewer_tob.user_id = $${viewerUserIdParam}
                        LIMIT 1
                    ) AS viewer_observer_access_level,
                    COALESCE(dep.total, 0)::int AS dependency_count,
                    COALESCE(dep.open, 0)::int AS open_dependency_count,
                    dep.blocked_by_titles,
                    ${TASK_SUBSTITUTION_SELECT}
             FROM tasks t
             LEFT JOIN users u ON u.id = t.owner_user_id
             LEFT JOIN task_list_dependency_counts dep ON dep.task_id = t.id
             ${where}
             ORDER BY
                 CASE WHEN $${orderViewParam}::boolean THEN COALESCE(t.completed_at, t.updated_at, t.created_at) END DESC NULLS LAST,
                 ${taskPriorityOrderSql('t')},
                 ${canonicalTaskOrderSql('t')},
                 CASE t.status WHEN 'in_progress' THEN 0 WHEN 'todo' THEN 1 WHEN 'done' THEN 2 END,
                 t.created_at DESC, t.id DESC
            LIMIT $${idx++} OFFSET $${idx++}`,
            params
        );
        const tasks = result.rows.map(row => {
            if (standardVisibilitySelect && !row.task_standard_visibility) {
                hideTeamDetailsFromAuthor(row);
                row.additional_assignee_count = 0;
            }
            return normalizeTaskPayload(row, { user: req.user });
        });
        if (!paginatedResponse) return res.json(tasks);
        const responsePayload = {
            success: true,
            tasks,
            pagination: buildTaskPaginationMetadata({ total, page: currentPage, limit, returned: tasks.length })
        };
        if (taskView === 'archive') {
            responsePayload.meta = {
                archiveSystemMode,
                systemArchiveModes: ['hide', 'include', 'only']
            };
        }
        return res.json(responsePayload);
    } catch (err) {
        log.error('Get error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/tasks/overview — full-scope, read-only exception projection.
// This deliberately does not use the list endpoint pagination: counts must describe
// every task the current user is allowed to see in the current business context.
router.get('/overview', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;

        const params = [];
        const conditions = [
            `COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')`,
            activeDuplicateCanonicalFilterSql('t'),
            pushTaskBusinessScopeCondition(params, businessScope, 't')
        ];
        const visibility = buildTaskVisibilityScope(req.user, params, 't');
        if (visibility) conditions.push(visibility.replace(/^AND\s+/i, ''));
        const where = `WHERE ${conditions.join(' AND ')}`;
        const result = await pool.query(
            `SELECT t.*, u.name AS owner_name, u.username AS owner_username,
                    COALESCE(dep.total, 0)::int AS dependency_count,
                    COALESCE(dep.open, 0)::int AS open_dependency_count,
                    dep.blocked_by_titles
             FROM tasks t
             LEFT JOIN users u ON u.id = t.owner_user_id
             LEFT JOIN (
                SELECT d.task_id,
                       COUNT(*)::int AS total,
                       COUNT(*) FILTER (WHERE COALESCE(blocker.status, 'todo') NOT IN ('done','archived','cancelled'))::int AS open,
                       STRING_AGG(blocker.title, ', ' ORDER BY blocker.id)
                           FILTER (WHERE COALESCE(blocker.status, 'todo') NOT IN ('done','archived','cancelled')) AS blocked_by_titles
                FROM task_dependencies d
                JOIN tasks owner_task ON owner_task.id = d.task_id
                JOIN tasks blocker ON blocker.id = d.depends_on_task_id
                    AND COALESCE(blocker.business_context, 'event_genix') = COALESCE(owner_task.business_context, 'event_genix')
                GROUP BY d.task_id
             ) dep ON dep.task_id = t.id
             ${where}
             ORDER BY t.id ASC`,
            params
        );
        const tasks = result.rows.map(row => withTaskDrawerContract(normalizeTaskPayload(row, { user: req.user }), req.user));
        const overview = buildTaskOverview(tasks);
        res.json({
            success: true,
            ...overview,
            meta: {
                ...overview.meta,
                paginationIndependent: true,
                businessScope: taskBusinessScopeMeta(businessScope)
            }
        });
    } catch (err) {
        log.error('Task overview error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});
// GET /api/tasks/repairs: open repairs, held ones with the reason, and zones for the forms.
router.get('/repairs', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const repairs = await listRepairs(pool, params => {
            const visibility = buildTaskVisibilityScope(req.user, params, 't');
            return `${visibility} AND ${pushTaskBusinessScopeCondition(params, businessScope, 't')}`;
        });
        res.json({ success: true, ...repairs, zones: await listRepairZones(pool, activeTaskBusinessContext(businessScope)) });
    } catch (err) {
        log.error('Task repairs error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// GET /api/tasks/team-control — task-scoped workload and planning projection.
// HR schedule-derived capacity is included only for users who already hold
// hr.schedule.view; task visibility and business scope always apply first.
router.get('/team-control', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const capacityAvailable = canUseAction(req.user, 'hr.schedule.view');
        const range = normalizeTaskPlanningRange(req.query || {});
        const owner = String(req.query.ownerUserId || req.query.owner_user_id || '');
        const ownerUserId = /^\d+$/.test(owner) && Number(owner) > 0 && Number(owner) <= 2147483647 ? Number(owner) : null;
        const { category, priority, source, search, q, automatic, unassigned, overdue_work } = req.query;
        const statusFilter = parseTaskStatusFilter(req.query.status, FILTERABLE_STATUSES.filter(value => value !== 'overdue'));
        const mode = req.query.mode === 'planning' ? 'planning' : 'team';
        const department = String(req.query.department || '').trim();
        if (department && !capacityAvailable) {
            return res.status(403).json({ success: false, error: 'Capacity data is unavailable for the current access level' });
        }

        const params = [];
        const conditions = [
            `COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')`,
            activeDuplicateCanonicalFilterSql('t'),
            pushTaskBusinessScopeCondition(params, businessScope, 't')
        ];
        const taskClass = ['personal', 'work'].includes(req.query.task_class)
            ? req.query.task_class : category === 'personal' ? 'personal' : null;
        if (taskClass === 'personal' || taskClass === 'work') {
            conditions.push(taskClass === 'personal' ? taskIsPersonalSql() : `NOT ${taskIsPersonalSql()}`);
        }
        if (ownerUserId) {
            params.push(ownerUserId);
            // Main owner only: the drill-down must open exactly the tasks counted on the person's card.
            conditions.push(`t.owner_user_id = $${params.length}`);
        }
        addTaskStatusFilter(conditions, params, statusFilter, 't');
        addTaskScopeFilter(conditions, req.query.scope, 't');
        if (category !== 'personal' && VALID_CATEGORIES.includes(category)) {
            pushTaskCategoryFilter(conditions, params, category);
        }
        const priorities = String(priority || '').split(',').map(value => value.trim()).filter(value => VALID_PRIORITIES.includes(value));
        if (priorities.length) {
            params.push(priorities);
            conditions.push(`t.priority = ANY($${params.length}::text[])`);
        }
        addTaskListTextFilters(conditions, params, { source, search, q });
        if (isTruthy(automatic)) conditions.push(taskAutomaticOriginSql('t'));
        if (isTruthy(unassigned)) conditions.push(`t.owner_user_id IS NULL
            AND NULLIF(BTRIM(t.assigned_to), '') IS NULL
            AND NULLIF(BTRIM(t.owner), '') IS NULL`);
        if (isTruthy(overdue_work)) conditions.push(taskActiveWorkSql('t'),
            `(t.snoozed_until IS NULL OR t.snoozed_until <= NOW())`,
            `${taskWorkloadDateSql('t')} < (NOW() AT TIME ZONE 'Europe/Kyiv')::date`);
        const visibility = buildTaskVisibilityScope(req.user, params, 't');
        if (visibility) conditions.push(visibility.replace(/^AND\s+/i, ''));
        const staffJoin = capacityAvailable
            ? `LEFT JOIN LATERAL (
                    SELECT ep.staff_id
                    FROM employee_profiles ep
                    WHERE ep.user_id = t.owner_user_id AND ep.is_active = true
                    ORDER BY ep.id DESC
                    LIMIT 1
               ) owner_profile ON true
               LEFT JOIN staff owner_staff ON owner_staff.id = owner_profile.staff_id`
            : '';
        const departmentField = capacityAvailable ? ', owner_staff.department AS owner_department' : '';
        const where = `WHERE ${conditions.join(' AND ')}`;
        const result = await pool.query(
            `SELECT t.*, u.name AS owner_name, u.username AS owner_username, ${REPAIR_COLUMNS},
                    (${taskWorkloadDateSql('t')})::text AS workload_date
                    ${departmentField},
                    COALESCE(dep.total, 0)::int AS dependency_count,
                    COALESCE(dep.open, 0)::int AS open_dependency_count,
                    dep.blocked_by_titles
             FROM tasks t
             LEFT JOIN users u ON u.id = t.owner_user_id
             ${staffJoin}
             LEFT JOIN (
                SELECT d.task_id,
                       COUNT(*)::int AS total,
                       COUNT(*) FILTER (WHERE COALESCE(blocker.status, 'todo') NOT IN ('done','archived','cancelled'))::int AS open,
                       STRING_AGG(blocker.title, ', ' ORDER BY blocker.id)
                           FILTER (WHERE COALESCE(blocker.status, 'todo') NOT IN ('done','archived','cancelled')) AS blocked_by_titles
                FROM task_dependencies d
                JOIN tasks owner_task ON owner_task.id = d.task_id
                JOIN tasks blocker ON blocker.id = d.depends_on_task_id
                    AND COALESCE(blocker.business_context, 'event_genix') = COALESCE(owner_task.business_context, 'event_genix')
                GROUP BY d.task_id
             ) dep ON dep.task_id = t.id
             ${where}
             ORDER BY t.id ASC`,
            params
        );
        let tasks = result.rows.map(row => withTaskDrawerContract(normalizeTaskPayload(row, { user: req.user }), req.user));
        if (department) tasks = tasks.filter(task => String(task.owner_department || '').trim() === department);
        const capacityRows = capacityAvailable ? await loadTaskOwnerCapacity(pool, tasks, range) : [];
        const projection = buildTaskTeamControlProjection(tasks, {
            ...range,
            capacityRows,
            capacityAvailable
        });
        res.json({
            success: true,
            ...compactTaskTeamControlProjection(projection),
            meta: {
                ...projection.meta,
                paginationIndependent: true,
                businessScope: taskBusinessScopeMeta(businessScope),
                mode,
                filters: { ownerUserId, department: department || null, status: [...statusFilter.stored, ...statusFilter.workflow].join(',') || null }
            }
        });
    } catch (err) {
        log.error('Task team control error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});
// v20.9.16: GET /api/tasks/permissions — current user's task permissions
router.get('/permissions', (req, res) => {
    const perms = getPermissions(req.user);
    const capabilities = Object.fromEntries(
        ['create', 'delete', 'review'].map(capability => {
            const decision = taskRouteCapabilityDecision(req.user, capability);
            return [capability, {
                allowed: decision.allowed,
                reasonCode: decision.reasonCode,
                capability: decision.action,
                source: decision.source,
                reason: decision.reason
            }];
        })
    );
    const permissions = { ...perms, canBulkManageTasks: canBulkManageTasks(req.user) };
    res.json({ success: true, permissions, capabilities, role: req.user?.role });
});

router.get('/shift-assignees', requireTaskRouteCapability('create'), async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const date = normalizeTaskShiftDate(req.query.date);
        const groups = await listTaskShiftGroups(pool, req, businessScope, date);
        res.json({ success: true, date, groups });
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

// GET /api/tasks/create-status?key= — did the caller's own create request with this key go through?
// A page left before the answer asks this to drop the draft of a task that was saved.
router.get('/create-status', requireTaskRouteCapability('create'), async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const idempotencyKey = normalizeDirectTaskCreateIdempotencyKey(req.query.key);
        if (!idempotencyKey) {
            return res.status(400).json({ success: false, error: 'Invalid idempotency key', code: 'TASK_CREATE_IDEMPOTENCY_INVALID' });
        }
        const userId = normalizeUserId(req.user);
        const businessContext = activeTaskBusinessContext(businessScope);
        // The create request holds this lock until its commit: wait for one still running.
        await pool.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [
            `task_create_idempotency:${userId}:${businessContext}:${idempotencyKey}`
        ]);
        const existing = await findDirectTaskCreateReplay(pool, { userId, idempotencyKey, businessContext });
        res.json({ success: true, taskId: existing?.id || null });
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

// GET /api/tasks/owners — active assignable users for typed task ownership
router.get('/owners', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const perms = getPermissions(req.user);
        if (!perms.canCreateTasks && !perms.canAssignAnyone && !['all', 'department'].includes(perms.taskVisibility)) {
            return res.status(403).json({ error: 'Insufficient permissions' });
        }
        const ownerOptions = { actor: req.user };
        if (typeof req.query.q === 'string') {
            ownerOptions.search = req.query.q.trim();
            ownerOptions.businessScope = businessScope;
            ownerOptions.searchStaff = canUseAction(req.user, 'hr.schedule.view') && canAccessParkStaffAccounts(req);
            const afterUserId = Number(req.query.after || 0);
            if (!Number.isSafeInteger(afterUserId) || afterUserId < 0) return res.status(400).json({ error: 'Invalid owner cursor' });
            ownerOptions.afterUserId = afterUserId;
        }
        const candidates = await listTaskOwnerCandidates(ownerOptions);
        const more = ownerOptions.search !== undefined && candidates.length > 200;
        const users = more ? candidates.slice(0, 200) : candidates;
        res.json({
            success: true,
            users,
            meta: {
                canonicalField: 'tasks.owner_user_id',
                legacyDisplayFields: ['assigned_to', 'owner']
            },
            ...(ownerOptions.search !== undefined ? { nextAfter: more ? users.at(-1).id : null } : {})
        });
    } catch (err) {
        log.error('Task owners lookup error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/tasks/dedup-report — active duplicate groups without mutating data
router.get('/dedup-report', requireAction('tasks.ai_tools.use'), async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const params = [];
        const businessCondition = pushTaskBusinessScopeCondition(params, businessScope, 't');
        // The report counts only tasks this user can already see.
        const visibility = buildTaskVisibilityScope(req.user, params, 't');
        const signature = duplicateSignatureSql('t');
        const result = await pool.query(
            `WITH active AS (
                SELECT t.*, ${signature} AS duplicate_signature
                FROM tasks t
                WHERE COALESCE(t.status, 'todo') NOT IN ('done','archived','cancelled')
                  AND COALESCE(trim(t.title), '') <> ''
                  AND ${businessCondition}
                  ${visibility}
             ),
             ranked AS (
                SELECT *,
                       MIN(id) OVER (PARTITION BY duplicate_signature) AS canonical_id,
                       ROW_NUMBER() OVER (PARTITION BY duplicate_signature ORDER BY id ASC) AS rn,
                       COUNT(*) OVER (PARTITION BY duplicate_signature) AS group_count
                FROM active
             )
             SELECT duplicate_signature,
                    MIN(canonical_id) AS canonical_id,
                    COUNT(*)::int AS total,
                    (COUNT(*) - 1)::int AS duplicate_count,
                    MIN(title) AS title,
                    json_agg(json_build_object(
                        'id', id,
                        'title', title,
                        'status', status,
                        'date', date,
                        'ownerUserId', owner_user_id,
                        'sourceType', source_type,
                        'sourceId', source_id,
                        'createdAt', created_at
                    ) ORDER BY id ASC) AS tasks
             FROM ranked
             WHERE group_count > 1
             GROUP BY duplicate_signature
             ORDER BY duplicate_count DESC, canonical_id ASC
             LIMIT 100`,
            params
        );
        res.json({
            success: true,
            groups: result.rows,
            meta: {
                policy: 'active signature: title + day + category + subcategory + owner + checklist + stable source anchor',
                cleanup: 'archives duplicates, no DELETE',
                businessScope: taskBusinessScopeMeta(businessScope)
            }
        });
    } catch (err) {
        log.error('Dedup report error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/tasks/dedup-cleanup — archive duplicate active records without deleting history
router.post('/dedup-cleanup', requireTaskRouteCapability('delete'), async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const dryRun = isTruthy(req.body?.dryRun);
        const signature = duplicateSignatureSql('t');
        if (dryRun) {
            const params = [];
            const businessCondition = pushTaskBusinessScopeCondition(params, businessScope, 't');
            const report = await pool.query(
                `WITH active AS (
                    SELECT t.*, ${signature} AS duplicate_signature
                    FROM tasks t
                    WHERE COALESCE(t.status, 'todo') NOT IN ('done','archived','cancelled')
                      AND COALESCE(trim(t.title), '') <> '' AND ${notRoundTestSql('t')}
                      AND ${businessCondition}
                 ),
                 ranked AS (
                    SELECT *,
                           MIN(id) OVER (PARTITION BY duplicate_signature) AS canonical_id,
                           COUNT(*) OVER (PARTITION BY duplicate_signature) AS group_count
                    FROM active
                 )
                 SELECT COUNT(*)::int AS victims
                 FROM ranked
                 WHERE group_count > 1 AND id <> canonical_id`,
                params
            );
            return res.json({ success: true, dryRun: true, victims: report.rows[0]?.victims || 0 });
        }

        const params = [];
        const businessCondition = pushTaskBusinessScopeCondition(params, businessScope, 't');
        const cleanup = await pool.query(
            `WITH active AS (
                SELECT t.*, ${signature} AS duplicate_signature
                FROM tasks t
                WHERE COALESCE(t.status, 'todo') NOT IN ('done','archived','cancelled')
                  AND COALESCE(trim(t.title), '') <> '' AND ${notRoundTestSql('t')}
                  AND ${businessCondition}
             ),
             ranked AS (
                SELECT id,
                       MIN(id) OVER (PARTITION BY duplicate_signature) AS canonical_id,
                       ROW_NUMBER() OVER (PARTITION BY duplicate_signature ORDER BY id ASC) AS rn,
                       COUNT(*) OVER (PARTITION BY duplicate_signature) AS group_count
                FROM active
             ),
             victims AS (
                SELECT id, canonical_id
                FROM ranked
                WHERE group_count > 1 AND rn > 1
             )
             UPDATE tasks t
             SET status = 'archived',
                 workflow_state = 'archived',
                 archived_at = COALESCE(t.archived_at, NOW()),
                 archive_reason = 'auto_duplicate',
                 duplicate_of_task_id = victims.canonical_id,
                 updated_at = NOW()
             FROM victims
             WHERE t.id = victims.id
             RETURNING t.id, t.title, t.duplicate_of_task_id`,
            params
        );
        log.info(`Dedup cleanup archived ${cleanup.rowCount} duplicate active tasks`);
        res.json({
            success: true,
            archived: cleanup.rowCount,
            tasks: cleanup.rows
        });
        _alertPush();
    } catch (err) {
        log.error('Dedup cleanup error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/tasks/preferences — personal task OS preferences
router.get('/preferences', async (req, res) => {
    try {
        const userId = normalizeUserId(req.user);
        if (!userId) return res.status(401).json({ error: 'Unauthenticated' });
        const prefs = await ensureTaskPreferences(pool, userId);
        res.json({ success: true, preferences: serializeTaskPreferences(prefs) });
    } catch (err) {
        log.error('Task preferences lookup error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PATCH /api/tasks/preferences — update personal task OS preferences
router.patch('/preferences', async (req, res) => {
    try {
        const userId = normalizeUserId(req.user);
        if (!userId) return res.status(401).json({ error: 'Unauthenticated' });
        await ensureTaskPreferences(pool, userId);

        const allowed = {
            focus_limit: value => Math.max(1, Math.min(9, parseInt(value, 10) || 3)),
            digest_mode: value => ['off', 'important_only', 'daily', 'all'].includes(value) ? value : 'important_only',
            default_task_mode: value => VALID_TASK_MODES.includes(value) ? value : 'personal',
            default_privacy: value => VALID_TASK_VISIBILITIES.includes(value) ? value : 'me_only',
            show_private_in_tasks_page: value => isTruthy(value),
            enable_telegram_reminders: value => isTruthy(value),
            enable_evening_review: value => isTruthy(value),
            task_sound_enabled: value => isTruthy(value),
            task_sound_volume: value => Math.max(0, Math.min(1, Number(value) || 0)),
            task_sound_theme: value => TASK_SOUND_THEMES.includes(String(value || '').trim()) ? String(value).trim() : 'subtle'
        };
        const savedViewsPatch = savedViewsPatchFromBody(req.body || {});
        const sets = [];
        const values = [];
        Object.entries(allowed).forEach(([field, normalize]) => {
            const camel = field.replace(/_([a-z])/g, (_, ch) => ch.toUpperCase());
            const raw = req.body[field] !== undefined ? req.body[field] : req.body[camel];
            if (raw !== undefined) {
                values.push(normalize(raw));
                sets.push(`${field} = $${values.length}`);
            }
        });
        let savedViewsRevisionCondition = '';
        if (savedViewsPatch) {
            values.push(JSON.stringify(savedViewsPatch.views));
            sets.push(`saved_task_views = $${values.length}::jsonb`);
            sets.push('saved_task_views_revision = COALESCE(saved_task_views_revision, 0) + 1');
            values.push(savedViewsPatch.revision);
            savedViewsRevisionCondition = ` AND COALESCE(saved_task_views_revision, 0) = $${values.length}`;
        }        if (!sets.length) {
            const prefs = await ensureTaskPreferences(pool, userId);
            return res.json({ success: true, preferences: serializeTaskPreferences(prefs) });
        }
        values.push(userId);
        const result = await pool.query(
            `UPDATE task_user_preferences
             SET ${sets.join(', ')}, updated_at = NOW()
             WHERE user_id = $${values.length}${savedViewsRevisionCondition}
             RETURNING *`,
            values
        );
        if (!result.rows.length && savedViewsPatch) {
            const current = await pool.query(
                `SELECT saved_task_views, saved_task_views_revision
                 FROM task_user_preferences
                 WHERE user_id = $1`,
                [userId]
            );
            return res.status(409).json({
                success: false,
                code: 'TASK_SAVED_VIEWS_CONFLICT',
                error: 'Saved views were changed in another session. Reload and retry.',
                preferences: serializeTaskPreferences(current.rows[0] || {})
            });
        }
        res.json({ success: true, preferences: serializeTaskPreferences(result.rows[0] || {}) });
    } catch (err) {
        if (err.statusCode) return res.status(err.statusCode).json({ success: false, error: err.message, code: err.code || 'TASK_SAVED_VIEWS_INVALID' });
        log.error('Task preferences update error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/decomposition-templates', requireAction('tasks.ai_tools.use'), retiredTaskChecklist);

// GET /api/tasks/ai-draft/status - public rollout status for the authenticated user; no secrets.
router.get('/ai-draft/status', requireAction('tasks.ai_tools.use'), async (req, res) => {
    res.json({
        success: true,
        feature: publicTaskAiDraftFeatureStatus(req.user),
        bundleFeature: publicTaskAiDraftBundleFeatureStatus(req.user),
        provider: 'openai',
        model: 'gpt-5.6-luna'
    });
});

// POST /api/tasks/ai-draft/preview - direct OpenAI/Luna draft proposal; no database writes.
router.post('/ai-draft/preview', requireAction('tasks.ai_tools.use'), async (req, res) => {
    try {
        const result = await buildTaskAiDraftPreview(req, res);
        if (!result) return;
        if (!result.ok) {
            return res.status(taskAiPreviewFailureStatus(result)).json({
                success: false,
                code: result.code,
                error: result.reason || 'task_ai_draft_preview_failed',
                provider: result.provider,
                model: result.model
            });
        }
        res.json({ success: true, ...result });
    } catch (err) {
        const status = err.statusCode || 500;
        if (status >= 500) log.error('Task AI draft preview error', err);
        res.status(status).json({
            success: false,
            code: err.code || 'TASK_AI_DRAFT_PREVIEW_FAILED',
            error: status >= 500 ? 'Task AI draft preview failed. Nothing was saved.' : err.message,
            meta: err.meta || undefined
        });
    }
});

// POST /api/tasks/ai-draft/commit - atomic AI-assisted task creation from a signed preview.
router.post('/ai-draft/commit', requireTaskRouteCapability('create'), async (req, res) => {
    try {
        const result = await buildTaskAiDraftCommit(req, res);
        if (!result) return;
        if (!result.replayed) {
            try {
                emitTaskCreationAssignments(result.task, req.user, 'routes/tasks.ai_draft_commit');
            } catch (err) {
                log.error(`Task AI draft assignment event error: ${err.message}`);
            }
            notifyTaskAssignment(result.task, req.user?.username || req.user?.name || 'ai-draft')
                .catch(err => log.error(`Task AI draft notification error: ${err.message}`));
            _alertPush();
        }
        res.json({
            success: true,
            replayed: result.replayed === true,
            task: normalizeTaskPayload(result.task),
            subtasks: result.subtasks || [],
            classification: result.classification || null,
            historyEvent: result.historyEvent || null,
            meta: {
                atomic: true,
                notificationTiming: 'after_commit',
                source: 'task_ai_draft_commit'
            }
        });
    } catch (err) {
        const status = err.statusCode || (err instanceof TaskDuplicateError || err.code === 'TASK_DUPLICATE_ACTIVE' ? 409 : 500);
        if (status >= 500) log.error('Task AI draft commit error', err);
        res.status(status).json({
            success: false,
            code: err.code || 'TASK_AI_DRAFT_COMMIT_FAILED',
            error: status >= 500 ? 'Task AI draft commit failed. Nothing was saved.' : err.message
        });
    }
});

// POST /api/tasks/ai-draft/bundle/commit - atomic AI-assisted multi-task creation from a signed preview.
router.post('/ai-draft/bundle/commit', requireTaskRouteCapability('create'), async (req, res) => {
    try {
        const result = await buildTaskAiDraftBundleCommit(req, res);
        if (!result) return;
        if (!result.replayed) {
            for (const task of result.tasks || []) {
                try {
                    emitTaskCreationAssignments(task, req.user, 'routes/tasks.ai_draft_bundle_commit');
                } catch (err) {
                    log.error(`Task AI draft bundle assignment event error: ${err.message}`);
                }
                notifyTaskAssignment(task, req.user?.username || req.user?.name || 'ai-draft-bundle')
                    .catch(err => log.error(`Task AI draft bundle notification error: ${err.message}`));
            }
            _alertPush();
        }
        res.json({
            success: true,
            replayed: result.replayed === true,
            bundle: result.bundle || null,
            tasks: (result.tasks || []).map(normalizeTaskPayload),
            classifications: result.classifications || [],
            historyEvent: result.historyEvent || null,
            meta: {
                atomic: true,
                notificationTiming: 'after_commit',
                source: 'task_ai_draft_bundle_commit'
            }
        });
    } catch (err) {
        const status = err.statusCode || (err instanceof TaskDuplicateError || err.code === 'TASK_DUPLICATE_ACTIVE' ? 409 : 500);
        if (status >= 500) log.error('Task AI draft bundle commit error', err);
        res.status(status).json({
            success: false,
            code: err.code || 'TASK_AI_BUNDLE_COMMIT_FAILED',
            error: status >= 500 ? 'Task AI draft bundle commit failed. Nothing was saved.' : err.message
        });
    }
});

// GET /api/tasks/ai-draft/bundles/:bundleId - canonical bundle read for its creator.
router.get('/ai-draft/bundles/:bundleId', requireAction('tasks.ai_tools.use'), async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const bundle = await readTaskBundleForUser({
            bundleId: req.params.bundleId,
            userId: normalizeUserId(req.user),
            businessScope
        });
        if (!bundle) {
            return res.status(404).json({
                success: false,
                code: 'TASK_AI_BUNDLE_NOT_FOUND',
                error: 'Task bundle not found.'
            });
        }
        return res.json({
            success: true,
            bundle: {
                ...bundle,
                tasks: (bundle.tasks || []).map(normalizeTaskPayload)
            }
        });
    } catch (err) {
        log.error('Task AI bundle read error', err);
        return res.status(500).json({
            success: false,
            code: 'TASK_AI_BUNDLE_READ_FAILED',
            error: 'Task bundle could not be loaded.'
        });
    }
});

router.post('/decomposition-draft', requireAction('tasks.ai_tools.use'), retiredTaskChecklist);
router.post('/decompose-draft', requireAction('tasks.ai_tools.use'), retiredTaskChecklist);
router.get('/decomposition-saved-templates', requireAction('tasks.ai_tools.use'), retiredTaskChecklist);
router.post('/decomposition-saved-templates', requireAction('tasks.ai_tools.use'), retiredTaskChecklist);
router.put('/decomposition-saved-templates/:templateId', requireAction('tasks.ai_tools.use'), retiredTaskChecklist);
router.delete('/decomposition-saved-templates/:templateId', requireAction('tasks.ai_tools.use'), retiredTaskChecklist);
router.post('/decomposition-saved-templates/:templateId/apply', requireAction('tasks.ai_tools.use'), retiredTaskChecklist);
router.post('/decomposition-suggestions', requireAction('tasks.ai_tools.use'), retiredTaskChecklist);

// GET /api/tasks/my-cabinet/completions — paginated parent task completion history
router.get('/my-cabinet/completions', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const period = String(req.query.period || 'history').trim().toLowerCase();
        if (period !== 'history') {
            return res.status(400).json({
                success: false,
                error: 'Unsupported completion period',
                code: 'TASK_COMPLETION_PERIOD_UNSUPPORTED'
            });
        }
        const history = await listTaskCompletionHistory(pool, {
            user: req.user,
            businessScope,
            excludeAutomatic: req.query.planningView === 'my-day',
            cursor: req.query.cursor,
            limit: req.query.limit
        });
        res.json(history);
    } catch (err) {
        if (err.statusCode) {
            return res.status(err.statusCode).json({
                success: false,
                error: err.message,
                code: err.code || 'TASK_COMPLETION_HISTORY_FAILED'
            });
        }
        log.error('My cabinet completion history error', err);
        res.status(500).json({ success: false, error: 'Internal server error', code: 'TASK_COMPLETION_HISTORY_FAILED' });
    }
});

// GET /api/tasks/my-cabinet — personal task projection for Profile/My Cabinet
router.get('/my-counters', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const counters = await buildTaskCounters({ pool, user: req.user, businessScope });
        res.json({ success: true, counters });
    } catch (err) {
        log.error('My counters error', err);
        res.status(err.statusCode || 500).json({ success: false, error: 'Не вдалося порахувати задачі' });
    }
});

router.get('/my-cabinet', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const rawBucket = req.query.bucket || req.query.pageBucket || req.query.page_bucket;
        const bucket = normalizeTaskCabinetBucket(rawBucket);
        const excludeControlFromPlanning = req.query.planningView === 'my-day';
        if (rawBucket && !bucket) {
            return res.status(400).json({ success: false, error: 'Unsupported My Cabinet bucket' });
        }
        if (bucket) {
            const page = await buildTaskCabinetBucketPage({
                pool,
                user: req.user,
                businessScope,
                bucket,
                excludeControlFromPlanning,
                automaticOnly: !excludeControlFromPlanning && isTruthy(req.query.automatic),
                includeLegacyMetadata: false,
                focusDate: normalizeTaskCabinetFocusDate(req.query.focusDate || req.query.focus_date),
                bucketLimit: normalizeTaskCabinetBucketLimit(req.query.limit || req.query.bucketLimit || req.query.bucket_limit),
                bucketOffset: normalizeTaskCabinetBucketOffset(req.query.offset || req.query.bucketOffset || req.query.bucket_offset)
            });
            return res.json(page);
        }
        const projection = await buildTaskCabinetProjection({
            pool,
            user: req.user,
            businessScope,
            excludeControlFromPlanning,
            automaticOnly: !excludeControlFromPlanning && isTruthy(req.query.automatic),
            includeLegacyMetadata: false,
            focusDate: normalizeTaskCabinetFocusDate(req.query.focusDate || req.query.focus_date),
            planningRowLimit: req.query.planningRowLimit || req.query.planning_row_limit,
            completedTodayLimit: req.query.completedTodayLimit || req.query.completed_today_limit
        });
        const { listHrPersonalReminders } = require('../services/hrPersonalReminders');
        const hrReminders = await listHrPersonalReminders(pool, req.user, businessScope).catch(error => {
            log.warn('My cabinet HR reminders unavailable', { code: error.code });
            return null;
        });
        res.json({ ...projection, hrReminders });
    } catch (err) {
        log.error('My cabinet task projection error', err);
        res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal server error' });
    }
});

async function loadPersonalDependencyTask(queryable, rawTaskId, user, businessScope, options = {}) {
    const id = Number(rawTaskId);
    if (!Number.isInteger(id) || id <= 0) throw dependencyError('Invalid task dependency identifier.');
    const params = [id];
    const visibility = buildTaskVisibilityScope(user, params, 't');
    const businessCondition = appendTaskBusinessScopeSql(params, businessScope, 't');
    const result = await queryable.query(
        `SELECT t.* FROM tasks t
         WHERE t.id = $1 ${visibility} ${businessCondition}
         LIMIT 1${options.forUpdate ? ' FOR UPDATE' : ''}`,
        params
    );
    const task = result.rows?.[0];
    if (!task) throw dependencyError('Task not found.', 404, 'TASK_DEPENDENCY_NOT_FOUND');
    if (options.mutable && !canMutateTask(user, task)) {
        throw dependencyError('You cannot change this task.', 403, 'TASK_DEPENDENCY_FORBIDDEN');
    }
    const userId = normalizeUserId(user);
    if (!userId || Number(task.owner_user_id || 0) !== userId) {
        throw dependencyError('Prerequisites are available only for your personal tasks.', 403, 'TASK_DEPENDENCY_CROSS_USER_FORBIDDEN');
    }
    return task;
}

async function withDependencyTransaction(work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
    } finally {
        client.release();
    }
}

router.get('/:id/dependencies', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        await loadPersonalDependencyTask(pool, req.params.id, req.user, businessScope);
        const state = await listTaskDependencies(pool, req.params.id);
        res.json({ success: true, dependencies: state.dependencies, state });
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

router.post('/:id/dependencies', requireTaskMutationActor, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const state = await withDependencyTransaction(async client => {
            await loadPersonalDependencyTask(client, req.params.id, req.user, businessScope, { mutable: true, forUpdate: true });
            await loadPersonalDependencyTask(client, req.body?.dependsOnTaskId, req.user, businessScope, { forUpdate: true });
            return addTaskDependency(client, { taskId: req.params.id, dependsOnTaskId: req.body?.dependsOnTaskId });
        });
        res.status(201).json({ success: true, dependencies: state.dependencies, state });
        _alertPush();
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

router.delete('/:id/dependencies/:dependsOnTaskId', requireTaskMutationActor, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const state = await withDependencyTransaction(async client => {
            await loadPersonalDependencyTask(client, req.params.id, req.user, businessScope, { mutable: true, forUpdate: true });
            return removeTaskDependency(client, { taskId: req.params.id, dependsOnTaskId: req.params.dependsOnTaskId });
        });
        res.json({ success: true, dependencies: state.dependencies, state });
        _alertPush();
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

router.post('/:id/dependencies/quick-create', requireTaskRouteCapability('create'), async (req, res) => {
    const title = String(req.body?.title || '').trim();
    if (!title) return res.status(400).json({ success: false, error: 'title required', code: 'TASK_DEPENDENCY_VALIDATION_ERROR' });
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const userId = normalizeUserId(req.user);
        const afterCommit = [];
        const result = await withDependencyTransaction(async client => {
            const blockedTask = await loadPersonalDependencyTask(client, req.params.id, req.user, businessScope, { mutable: true, forUpdate: true });
            const prerequisite = await getTaskEngine().createTask({
                businessContext: activeTaskBusinessContext(blockedTask.business_context),
                title,
                date: todayKyivDate(),
                priority: 'normal',
                assigned_to: blockedTask.assigned_to || null,
                owner: blockedTask.owner || null,
                owner_user_id: blockedTask.owner_user_id,
                task_type: 'human',
                source_type: 'manual',
                category: blockedTask.category || 'admin',
                task_mode: effectiveTaskMode(blockedTask),
                task_kind: 'action',
                visibility: blockedTask.visibility || 'me_only',
                workflow_state: 'inbox',
                source_module: 'profile_my_day_prerequisite',
                created_by: req.user?.username || 'system',
                created_by_user_id: userId,
                duplicateMode: 'reject'
            }, { pool: client, afterCommit });
            if (prerequisite.duplicateSkipped) throw dependencyError('A matching prerequisite already exists.', 409, 'TASK_DUPLICATE_ACTIVE');
            const state = await addTaskDependency(client, { taskId: blockedTask.id, dependsOnTaskId: prerequisite.id });
            await client.query(
                `INSERT INTO my_day_task_metadata (user_id, task_id, direction_id)
                 SELECT user_id, $2, direction_id
                 FROM my_day_task_metadata
                 WHERE user_id = $1 AND task_id = $3
                 ON CONFLICT (user_id, task_id) DO NOTHING`,
                [userId, prerequisite.id, blockedTask.id]
            );
            return { prerequisite, state };
        });
        afterCommit.forEach(callback => {
            try { callback(); } catch (error) { log.warn(`Quick prerequisite after-commit callback failed: ${error.message}`); }
        });
        res.status(201).json({ success: true, task: normalizeTaskPayload(result.prerequisite), dependencies: result.state.dependencies, state: result.state });
        _alertPush();
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

router.get('/schedule-policy', async (req, res) => {
    res.json({ success: true, policy: getSchedulePolicy() });
});

router.get('/schedule/availability', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const availability = await getAvailability({
            ownerUserId: req.query.ownerUserId || req.query.owner_user_id,
            date: req.query.date || req.query.scheduledDate || req.query.scheduled_date,
            slot: req.query.slot || req.query.scheduleSlot || req.query.schedule_slot,
            durationMinutes: req.query.durationMinutes || req.query.duration_minutes,
            excludeTaskId: req.query.excludeTaskId || req.query.exclude_task_id
        }, { businessScope });
        res.json({ success: true, availability });
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

router.get('/control-completions', async (req, res) => {
    const scope = requireTaskReadScope(req, res);
    if (!scope) return;
    const { cursor } = req.query;
    if (cursor && !completionEventKey(cursor)) return res.status(400).json({ error: 'Invalid completion cursor' });
    try {
        res.set('Cache-Control', 'private, no-store');
        res.json(await listControlCompletions(pool, req.user, scope, { cursor, summary: req.query.summary === '1' }));
    } catch (error) {
        log.warn('Alert center control completions unavailable', { code: error.code });
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/control-completions/read', async (req, res) => {
    const scope = requireTaskReadScope(req, res);
    if (!scope) return;
    const { eventKey, all } = req.body || {};
    if (all !== true && !completionEventKey(eventKey)) return res.status(400).json({ error: 'Invalid completion event' });
    try {
        await markControlCompletionsRead(pool, req.user, scope, { eventKey, all: all === true });
        res.json({ success: true });
    } catch (error) {
        log.warn('Alert center completion acknowledgement failed', { code: error.code });
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/tasks/hr-reminders/hide — hide the viewer's own HR reminders for two days
router.post('/hr-reminders/hide', async (req, res) => {
    try {
        const userId = normalizeUserId(req.user);
        if (!userId) return res.status(401).json({ error: 'Unauthenticated' });
        const { hideHrPersonalReminders } = require('../services/hrPersonalReminders');
        res.json({ success: true, hiddenUntil: await hideHrPersonalReminders(pool, userId) });
    } catch (error) {
        log.error('HR reminders hide error', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/park-schedule/owners', requireTaskRouteCapability('create'), async (req, res) => {
    try {
        const scope = requireTaskWriteScope(req, res);
        if (!scope) return;
        if (activeTaskBusinessContext(scope) !== 'event_genix') {
            return res.status(403).json({ error: 'Задачі графіка доступні у Парку.' });
        }
        res.json({ owners: await listScheduleTaskOwners(pool) });
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

router.post('/park-schedule', requireTaskRouteCapability('create'), async (req, res) => {
    try {
        const scope = requireTaskWriteScope(req, res);
        if (!scope) return;
        if (activeTaskBusinessContext(scope) !== 'event_genix') {
            return res.status(403).json({ error: 'Задачі графіка доступні у Парку.' });
        }
        const owner = await resolveTypedTaskOwner({ ownerUserId: req.body?.ownerUserId }, req.user);
        const task = await createManualScheduleTask(pool, getTaskEngine().createTask, {
            from: req.body?.from, ownerUserId: owner?.ownerUserId, actor: req.user
        });
        res.status(201).json({ success: true, task: normalizeTaskPayload(task) });
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

// The «Виставити графік» rule is edited by schedule supervisors only (no new right; AC-18).
function requireParkScheduleRuleEditor(req, res) {
    if (!canUseAction(req.user, 'hr.schedule.supervise')) {
        res.status(403).json({ error: 'Потрібне право «Нагляд за заповненням графіка».' });
        return null;
    }
    const scope = requireTaskWriteScope(req, res);
    if (!scope) return null;
    if (activeTaskBusinessContext(scope) !== 'event_genix') {
        res.status(403).json({ error: 'Задачі графіка доступні у Парку.' });
        return null;
    }
    return scope;
}

async function parkScheduleRulePayload() {
    const rule = await loadParkScheduleRule(pool, 'event_genix');
    if (!rule) {
        throw Object.assign(new Error('Правило задачі на графік не знайдене.'), { statusCode: 404, code: 'PARK_SCHEDULE_RULE_MISSING' });
    }
    const owners = Object.keys(OWNER_TITLES);
    const { rows } = await pool.query(`SELECT s.role_type, s.name ${eligibleOwnersSql} ORDER BY s.name`, [owners, 'event_genix']);
    return {
        rule,
        owners: owners.map(profession => ({
            profession,
            title: OWNER_TITLES[profession],
            names: rows.filter(row => row.role_type === profession).map(row => row.name)
        }))
    };
}

router.get('/park-schedule/rule', async (req, res) => {
    try {
        if (!requireParkScheduleRuleEditor(req, res)) return;
        res.json(await parkScheduleRulePayload());
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

router.put('/park-schedule/rule', async (req, res) => {
    try {
        if (!requireParkScheduleRuleEditor(req, res)) return;
        await saveParkScheduleRule(pool, req.body, { actor: req.user, context: 'event_genix' });
        res.json(await parkScheduleRulePayload());
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

router.get('/:id', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const { id } = req.params;
        if (id === 'logs') return res.status(400).json({ error: 'Use /api/tasks/:id/logs' });
        const params = [id];
        const visibility = buildTaskVisibilityScope(req.user, params, 't');
        const authoredTeam = buildAuthoredTeamTaskMatch(req.user, params, 't');
        // access-fix:S4 AC-18: schedule supervision is the registry right, not named people.
        const parkSupervisor = canUseAction(req.user, 'hr.schedule.supervise')
            ? buildParkScheduleSupervisorMatch(req.user, params)
            : 'FALSE';
        const standardVisibility = visibility.replace(/^AND\s+/, '');
        const businessCondition = appendTaskBusinessScopeSql(params, businessScope, 't');
        const viewerUserIdParam = params.length + 1;
        params.push(normalizeUserId(req.user) || 0);
        const result = await pool.query(
            `SELECT t.*, u.name AS owner_name, u.username AS owner_username, ${REPAIR_COLUMNS},
                    (SELECT p.avatar_url FROM user_profiles_ext p WHERE p.username = u.username) AS owner_avatar_url,
                    ${standardVisibility} AS task_standard_visibility,
                    ARRAY(SELECT ca.user_id FROM task_co_assignees ca WHERE ca.task_id = t.id) AS co_assignee_user_ids,
                    COALESCE((SELECT json_agg(json_build_object('userId', ca.user_id, 'name', cu.name, 'username', cu.username) ORDER BY COALESCE(NULLIF(cu.name, ''), cu.username)) FROM task_co_assignees ca JOIN users cu ON cu.id = ca.user_id WHERE ca.task_id = t.id), '[]'::json) AS co_assignees,
                    COALESCE((SELECT COUNT(*) FROM task_observers tob WHERE tob.task_id = t.id), 0)::int AS observer_count,
                    EXISTS (
                        SELECT 1
                        FROM task_observers viewer_tob
                        WHERE viewer_tob.task_id = t.id
                          AND viewer_tob.user_id = $${viewerUserIdParam}
                    ) AS viewer_is_observer,
                    (
                        SELECT viewer_tob.access_level
                        FROM task_observers viewer_tob
                        WHERE viewer_tob.task_id = t.id
                          AND viewer_tob.user_id = $${viewerUserIdParam}
                        LIMIT 1
                    ) AS viewer_observer_access_level,
                    COALESCE((SELECT json_agg(checklist_item) FROM (
                        SELECT sub.id, sub.title, sub.is_done, sub.inspection_status, sub.inspection_note
                        FROM task_subtasks sub WHERE sub.task_id = t.id
                        ORDER BY sub.sort_order, sub.id LIMIT 100
                    ) checklist_item), '[]'::json) AS checklist,
                    COALESCE(observer_rows.observers, '[]'::json) AS observers,
                    COALESCE(dep.total, 0)::int AS dependency_count,
                    COALESCE(dep.open, 0)::int AS open_dependency_count,
                    dep.blocked_by_titles,
                    COALESCE(dep.dependencies, '[]'::json) AS dependencies,
                    t.deadline AT TIME ZONE 'UTC' AS deadline,
                    ${TASK_SUBSTITUTION_SELECT}
             FROM tasks t
             LEFT JOIN users u ON u.id = t.owner_user_id
             LEFT JOIN (
                SELECT d.task_id,
                       COUNT(*)::int AS total,
                       COUNT(*) FILTER (WHERE COALESCE(blocker.status, 'todo') NOT IN ('done','archived','cancelled'))::int AS open,
                       STRING_AGG(blocker.title, ', ' ORDER BY blocker.id)
                           FILTER (WHERE COALESCE(blocker.status, 'todo') NOT IN ('done','archived','cancelled')) AS blocked_by_titles,
                       JSON_AGG(JSON_BUILD_OBJECT(
                           'id', blocker.id,
                           'title', blocker.title,
                           'status', blocker.status,
                           'ownerUserId', blocker.owner_user_id,
                           'date', blocker.date,
                           'deadline', blocker.deadline
                       ) ORDER BY blocker.id) AS dependencies
                FROM task_dependencies d
                JOIN tasks owner_task ON owner_task.id = d.task_id
                JOIN tasks blocker ON blocker.id = d.depends_on_task_id
                    AND COALESCE(blocker.business_context, 'event_genix') = COALESCE(owner_task.business_context, 'event_genix')
                GROUP BY d.task_id
             ) dep ON dep.task_id = t.id
             LEFT JOIN (
                SELECT tob.task_id,
                       json_agg(json_build_object(
                           'userId', tob.user_id,
                           'username', ou.username,
                           'name', ou.name,
                           'role', ou.role,
                           'accessLevel', tob.access_level,
                           'createdAt', tob.created_at
                       ) ORDER BY COALESCE(NULLIF(ou.name, ''), ou.username), ou.id) AS observers
                FROM task_observers tob
                JOIN users ou ON ou.id = tob.user_id
                GROUP BY tob.task_id
             ) observer_rows ON observer_rows.task_id = t.id
             WHERE t.id = $1 AND ((${standardVisibility}) OR ${authoredTeam} OR ${parkSupervisor}) ${businessCondition}
             LIMIT 1`,
            params
        );
        if (result.rows.length === 0) return res.status(404).json({ error: 'Task not found' });
        const row = result.rows[0];
        if (!row.task_standard_visibility) {
            row.checklist = [];
            row.co_assignee_user_ids = [];
            row.co_assignees = [];
            row.observers = [];
            row.dependencies = [];
            hideTeamDetailsFromAuthor(row);
        }
        const task = withTaskDrawerContract(normalizeTaskPayload(row, { user: req.user }), req.user,
            { authorReadOnly: !row.task_standard_visibility });
        if (isParkScheduleTask(row)) {
            const { rows: supervisors } = await pool.query(
                `SELECT supervisor.supervisor_name AS name
                 FROM tasks t CROSS JOIN LATERAL park_schedule_task_supervisors(t) supervisor
                 WHERE t.id = $1 ORDER BY supervisor.supervisor_name, supervisor.user_id`,
                [row.id]
            );
            task.scheduleSupervisors = supervisors.map(({ name }) => name);
            if (!['done', 'archived', 'cancelled'].includes(row.status)) {
                task.scheduleProgress = await loadParkScheduleTaskProgress(pool, row);
                task.scheduleWishes = await loadTaskWishes(pool, req, row).catch(error => {
                    // Without the wishes the task still opens and says that they are missing.
                    log.error('Schedule wishes of a task were not loaded', error);
                    return { failed: true };
                });
            }
        }
        res.json(task);
    } catch (err) {
        log.error('Get by id error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/tasks/:id/history — durable task execution action history
router.get('/:id/history', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const visibleParams = [req.params.id];
        const visibility = buildTaskVisibilityScope(req.user, visibleParams, 't');
        const businessCondition = appendTaskBusinessScopeSql(visibleParams, businessScope, 't');
        const visible = await pool.query(`SELECT t.id FROM tasks t WHERE t.id = $1 ${visibility} ${businessCondition} LIMIT 1`, visibleParams);
        if (!visible.rows.length) return res.status(404).json({ error: 'Task not found' });
        const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 10, 50));
        const history = await listTaskActionHistory(req.params.id, { limit });
        res.json({
            success: true,
            history,
            meta: {
                source: 'task_action_history',
                newestFirst: true,
                bounded: limit
            }
        });
    } catch (err) {
        log.error('Get task action history error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// Replace co-assignees atomically under the existing reassignment policy.
router.put('/:id/co-assignees', requireTaskMutationActor, async (req, res) => {
    let client;
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const ids = req.body?.userIds;
        if (!Array.isArray(ids) || ids.some(id => !/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id)) || Number(id) > 2147483647) || ids.length > 100) {
            return res.status(400).json({ error: 'Потрібен список коректних ідентифікаторів виконавців' });
        }
        client = await pool.connect();
        await client.query('BEGIN');
        const params = [req.params.id];
        const visibility = buildTaskVisibilityScope(req.user, params, 't');
        const business = appendTaskBusinessScopeSql(params, businessScope, 't');
        const found = await client.query(`SELECT t.* FROM tasks t WHERE t.id = $1 ${visibility} ${business} FOR UPDATE`, params);
        const task = found.rows[0];
        if (!task) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Task not found' }); }
        if (!canMutateTask(req.user, task) || !canReassignTask(req.user, task)) {
            await client.query('ROLLBACK');
            return res.status(403).json({ error: 'Недостатньо прав для призначення виконавців' });
        }
        if (task.status === 'cancelled') {
            await client.query('ROLLBACK');
            return res.status(409).json({ code: 'TASK_NOT_ACTIVE', error: 'Задачу скасовано' });
        }
        const uniqueIds = [...new Set(ids.map(Number))].filter(id => id !== Number(task.owner_user_id));
        const old = await client.query('SELECT user_id FROM task_co_assignees WHERE task_id = $1 ORDER BY user_id', [task.id]);
        const oldIds = new Set(old.rows.map(row => Number(row.user_id)));
        if (Array.isArray(req.body.previousUserIds)) {
            const expected = [...new Set(req.body.previousUserIds.map(Number))].sort((a, b) => a - b);
            const actual = [...oldIds].sort((a, b) => a - b);
            if (expected.length !== actual.length || expected.some((id, index) => id !== actual[index])) {
                await client.query('ROLLBACK');
                return res.status(409).json({ error: 'Список виконавців змінився. Оновіть задачу та повторіть.' });
            }
        }
        for (const id of uniqueIds) {
            if (!oldIds.has(id)) await getAssignableTaskOwner(id, { pool: client, actor: req.user, businessContext: task.business_context });
        }
        await client.query('DELETE FROM task_co_assignees WHERE task_id = $1 AND NOT (user_id = ANY($2::int[]))', [task.id, uniqueIds]);
        for (const id of uniqueIds) {
            await client.query('INSERT INTO task_co_assignees (task_id, user_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [task.id, id, normalizeUserId(req.user)]);
        }
        if (oldIds.size !== uniqueIds.length || uniqueIds.some(id => !oldIds.has(id))) {
            // Serialize assignment removal with version-checked status mutations.
            await client.query('UPDATE tasks SET version = COALESCE(version, 1) + 1, updated_at = NOW() WHERE id = $1', [task.id]);
        }
        await logTaskActionEvent({ taskId: task.id, actionType: TASK_ACTION_TYPES.CO_ASSIGNEES_UPDATED, actor: req.user, sourceSurface: 'task_page', oldValue: { userIds: old.rows.map(row => row.user_id) }, newValue: { userIds: uniqueIds } }, { pool: client });
        await client.query('COMMIT');
        try { _alertPush(); } catch (err) { log.warn(`Task co-assignee broadcast skipped: ${err.message}`); }
        res.json({ success: true, userIds: uniqueIds });
    } catch (err) {
        if (client) try { await client.query('ROLLBACK'); } catch {}
        return sendTaskActionError(res, err);
    } finally {
        if (client) client.release();
    }
});

// GET /api/tasks/:id/observers — people with read/materials access to this task.
router.get('/:id/observers', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const visibleParams = [req.params.id];
        const visibility = buildTaskVisibilityScope(req.user, visibleParams, 't');
        const businessCondition = appendTaskBusinessScopeSql(visibleParams, businessScope, 't');
        const visible = await pool.query(`SELECT t.id FROM tasks t WHERE t.id = $1 ${visibility} ${businessCondition} LIMIT 1`, visibleParams);
        if (!visible.rows.length) return res.status(404).json({ error: 'Task not found' });
        const observers = await listTaskObservers(req.params.id);
        res.json({
            success: true,
            observers,
            meta: {
                policy: 'task_observers',
                access: 'read_task_detail_subtasks_history_materials',
                mutation: 'not_granted_by_observer'
            }
        });
    } catch (err) {
        log.error('Get task observers error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/tasks/:id/observers — replace observer list for a visible mutable task.
router.put('/:id/observers', requireTaskMutationActor, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const task = await loadMutableTask(req.params.id, req.user, businessScope);
        const observers = await replaceTaskObservers(task, observerIdsFromBody(req.body || {}), req.user);
        res.json({
            success: true,
            observers,
            meta: {
                policy: 'task_observers',
                accessLevel: 'materials',
                materialsAccess: 'detail_subtasks_history_logs'
            }
        });
    } catch (err) {
        return sendTaskActionError(res, err);
    }
});

function requireTaskReportAmountAccess(req, res, next) {
    const hasAmount = Object.prototype.hasOwnProperty.call(req.body || {}, 'amount');
    if (!hasAmount || canUseAction(req.user, 'view_revenue')) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
}

function shapeTaskReportRevenueResponse(req, res, next) {
    return installRevenueResponseShaper(
        req,
        res,
        next,
        canUseAction(req.user, 'view_revenue')
    );
}

router.post('/:id/completion-report', requireTaskReportAmountAccess, shapeTaskReportRevenueResponse, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const task = await loadMutableTask(req.params.id, req.user, businessScope);
        const reportText = String(req.body?.reportText || req.body?.report_text || req.body?.description || '').trim();
        if (!reportText) {
            return res.status(400).json({ success: false, error: 'Заповніть звіт перед виконанням задачі', code: 'TASK_REPORT_TEXT_REQUIRED' });
        }
        const reportType = ['income', 'expense'].includes(req.body?.type) ? req.body.type : 'expense';
        const amount = parseOptionalRevenueAmount(req.body || {});
        const rawData = {
            taskCompletionReport: {
                taskId: task.id,
                taskTitle: task.title || null,
                sourceSurface: sourceSurface(req.body, 'task_detail'),
                submittedByUserId: normalizeUserId(req.user),
                submittedByUsername: req.user?.username || null,
                submittedAt: new Date().toISOString()
            },
            text: reportText
        };
        const result = await pool.query(
            `INSERT INTO reports (business_context, type, amount, description, category, submitted_by, submitted_by_id,
                submitted_via, raw_data, hashtags)
             VALUES ($1,$2,$3,$4,$5,$6,NULL,'web',$7,$8)
             RETURNING *`,
            [
                activeTaskBusinessContext(task.business_context),
                reportType,
                amount,
                `Звіт по задачі #${task.id}: ${task.title || 'Без назви'}\n\n${reportText}`,
                req.body?.category || 'Задача',
                req.user?.name || req.user?.displayName || req.user?.username || 'Unknown',
                JSON.stringify(rawData),
                JSON.stringify(['task-report', `task-${task.id}`])
            ]
        );
        const report = result.rows[0];
        const accountant = await pool.query('SELECT id FROM accountants WHERE is_on_duty = true ORDER BY id ASC LIMIT 1').catch(() => ({ rows: [] }));
        if (accountant.rows[0]?.id) {
            await pool.query('UPDATE reports SET assigned_to = $1, assigned_at = NOW(), updated_at = NOW() WHERE id = $2', [accountant.rows[0].id, report.id]);
        }
        const update = await pool.query(
            `UPDATE tasks
             SET control_meta = COALESCE(control_meta, '{}'::jsonb) || jsonb_build_object(
                    'reportId', $2::int,
                    'reportSubmittedAt', NOW(),
                    'reportSubmittedBy', $3::text
                 ),
                 updated_at = NOW(),
                 version = COALESCE(version, 1) + 1
             WHERE id = $1
             RETURNING *`,
            [task.id, report.id, req.user?.username || req.user?.name || 'system']
        );
        res.status(201).json({
            success: true,
            report: {
                id: report.id,
                category: report.category,
                amount: parseOptionalRevenueAmount({ amount: report.amount }),
                createdAt: report.created_at || null
            },
            reportId: report.id,
            task: normalizeTaskPayload(update.rows[0] || task),
            meta: {
                durableReport: 'reports',
                linkField: 'tasks.control_meta.reportId'
            }
        });
        _alertPush();
    } catch (err) {
        return sendTaskActionError(res, err);
    }
});

async function loadMutableTask(id, user, businessScope = null) {
    const params = [id];
    const visibility = buildTaskVisibilityScope(user, params, 't');
    const businessCondition = businessScope ? appendTaskBusinessScopeSql(params, businessScope, 't') : '';
    const result = await pool.query(`SELECT t.* FROM tasks t WHERE t.id = $1 ${visibility} ${businessCondition} LIMIT 1`, params);
    if (!result.rows.length) {
        const err = new Error('Task not found');
        err.statusCode = 404;
        throw err;
    }
    const task = result.rows[0];
    if (!canMutateTask(user, task)) {
        const err = new Error('Недостатньо прав для зміни задачі');
        err.statusCode = 403;
        throw err;
    }
    return task;
}

// PATCH /api/tasks/:id/priority — quick priority change with urgent defaults.
router.patch('/:id/priority', requireTaskMutationActor, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const task = await loadMutableTask(req.params.id, req.user, businessScope);
        const rawPriority = String(req.body.priority || '').trim().toLowerCase();
        if (!VALID_PRIORITIES.includes(rawPriority)) return res.status(400).json({ error: 'Invalid priority' });

        const oldPriority = normalizeTaskPriority(task.priority);
        const controlMeta = taskControlMeta(task);
        const changedAt = new Date().toISOString();
        let escalateAfter = task.escalate_after || null;
        let nextNotificationAt = task.next_notification_at || null;
        let nextControlMeta = controlMeta;

        if (rawPriority === 'urgent') {
            const firstEscalationAt = minutesFromNow(URGENT_PRIORITY_ESCALATION_MINUTES);
            escalateAfter = escalateAfter || firstEscalationAt;
            nextNotificationAt = nextNotificationAt || escalateAfter || firstEscalationAt;
            nextControlMeta = urgentPriorityActivatedMeta(controlMeta, {
                lastMovementAt: changedAt,
                lastMovementType: 'priority_changed',
                lastPriorityChangedAt: changedAt,
                lastPriorityChangedBy: normalizeUserId(req.user) || null
            });
        } else if (oldPriority === 'urgent') {
            escalateAfter = null;
            nextNotificationAt = null;
            nextControlMeta = urgentPriorityDisabledMeta(controlMeta, {
                lastPriorityChangedAt: changedAt,
                lastPriorityChangedBy: normalizeUserId(req.user) || null
            });
        }

        const result = await pool.query(
            `UPDATE tasks
             SET priority = $1,
                 escalate_after = $2,
                 next_notification_at = $3,
                 control_meta = $4::jsonb,
                 updated_at = NOW(),
                 version = COALESCE(version, 1) + 1
             WHERE id = $5
             RETURNING *`,
            [rawPriority, escalateAfter, nextNotificationAt, JSON.stringify(nextControlMeta), req.params.id]
        );
        const updated = result.rows[0];
        const historyEvent = await logTaskActionEvent({
            taskId: task.id,
            actionType: TASK_ACTION_TYPES.PRIORITY_CHANGED,
            actor: req.user,
            sourceSurface: sourceSurface(req.body, 'task_page'),
            oldValue: { priority: oldPriority },
            newValue: { priority: rawPriority, escalateAfter, nextNotificationAt },
            meta: {
                urgentMovementActionTypes: URGENT_TASK_MOVEMENT_ACTION_TYPES
            }
        });
        _alertPush();
        res.json({ success: true, task: normalizeTaskPayload(updated), historyEvent });
    } catch (err) {
        return sendTaskActionError(res, err);
    }
});

// PATCH /api/tasks/:id/commitment — save when an urgent task will move next.
router.patch('/:id/commitment', requireTaskMutationActor, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const task = await loadMutableTask(req.params.id, req.user, businessScope);
        if (normalizeTaskPriority(task.priority) !== 'urgent') {
            return res.status(400).json({ error: 'Commitment is available only for urgent tasks' });
        }
        const commitmentAt = normalizeRequiredFutureDateTime(
            req.body.commitmentAt || req.body.commitment_at || req.body.snoozedUntil || req.body.snoozed_until
        );
        if (!commitmentAt) return res.status(400).json({ error: 'Valid commitmentAt is required' });

        const now = new Date().toISOString();
        const controlMeta = urgentPriorityActivatedMeta(taskControlMeta(task), {
            commitmentAt,
            committedAt: now,
            committedBy: normalizeUserId(req.user) || null,
            lastMovementAt: now,
            lastMovementType: 'urgent_commitment'
        });
        const result = await pool.query(
            `UPDATE tasks
             SET snoozed_until = $2,
                 next_notification_at = $2,
                 control_meta = $3::jsonb,
                 workflow_state = CASE
                    WHEN COALESCE(workflow_state, 'todo') IN ('done','archived','waiting') THEN workflow_state
                    ELSE 'scheduled'
                 END,
                 updated_at = NOW(),
                 version = COALESCE(version, 1) + 1
             WHERE id = $1
             RETURNING *`,
            [req.params.id, commitmentAt, JSON.stringify(controlMeta)]
        );
        const updated = result.rows[0];
        const historyEvent = await logTaskActionEvent({
            taskId: task.id,
            actionType: TASK_ACTION_TYPES.URGENT_COMMITMENT_SET,
            actor: req.user,
            sourceSurface: sourceSurface(req.body, 'alerts_panel'),
            oldValue: {
                snoozedUntil: task.snoozed_until || null,
                nextNotificationAt: task.next_notification_at || null
            },
            newValue: { commitmentAt, snoozedUntil: commitmentAt, nextNotificationAt: commitmentAt },
            meta: { priority: 'urgent', commitment: true }
        });
        _alertPush();
        res.json({ success: true, task: normalizeTaskPayload(updated), historyEvent });
    } catch (err) {
        return sendTaskActionError(res, err);
    }
});

function retiredTaskChecklist(req, res) {
    res.status(410).json({ success: false, code: 'TASK_CHECKLIST_RETIRED', error: 'Чеклісти задач вимкнено.' });
}

router.get('/:id/inspection/:itemId/owners', requireTaskRouteCapability('create'), async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const { task, item } = await lockChecklistItem(pool, req.params.id, req.params.itemId, req.user, businessScope, { lock: false });
        const people = await listTaskOwnerCandidates({ actor: req.user, businessScope });
        // Authorized checklist executors can report a fault to whoever is responsible for
        // this item's zone, without gaining access to other assignment targets.
        const responsible = await zoneResponsible(pool, { task, item, user: req.user, businessScope, businessContext: activeTaskBusinessContext(businessScope) });
        const zoneIds = new Set(responsible.people.map(person => person.id));
        res.json({
            success: true,
            people: [...responsible.people, ...people.filter(person => !zoneIds.has(person.id))],
            defaultOwnerId: responsible.defaultOwnerId,
            zone: responsible.zone
        });
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

router.get('/:id/inspection', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const task = await loadChecklistTask(pool, req.params.id, req.user, businessScope, { allowAuthor: true });
        const params = [task.id];
        const visibility = buildTaskVisibilityScope(req.user, params, 't').replace(/^AND\s+/, '');
        const authored = buildAuthoredTeamTaskMatch(req.user, params, 't');
        const scope = appendTaskBusinessScopeSql(params, businessScope, 't');
        const access = `AND ((${visibility}) OR (${authored})) ${scope}`;
        const results = await pool.query(
            `SELECT repair.subtask_id, t.id, t.title, t.status, 'repair' AS relation, repair.note,
                (SELECT outbox.status FROM telegram_crm_delivery_outbox outbox
                 WHERE outbox.task_id = t.id AND outbox.event_kind = 'assignment' AND outbox.assignment_role = 'observer'
                 LIMIT 1) AS telegram_status
             FROM task_checklist_repairs repair
             JOIN task_subtasks item ON item.id = repair.subtask_id
             JOIN tasks t ON t.id = repair.repair_task_id
             WHERE item.task_id = $1 ${access}
             UNION ALL
             SELECT item.id, t.id, t.title, t.status, 'inspection' AS relation, NULL::text, NULL::text
             FROM task_checklist_repairs repair
             JOIN task_subtasks item ON item.id = repair.subtask_id
             JOIN tasks t ON t.id = item.task_id
             WHERE repair.repair_task_id = $1 ${access}
             ORDER BY subtask_id, id`,
            params
        );
        res.json({ success: true, links: results.rows });
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

router.patch('/:id/inspection/:itemId', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        await withDependencyTransaction(async client => {
            const { item } = await lockChecklistItem(client, req.params.id, req.params.itemId, req.user, businessScope);
            await saveChecklistResult(client, item, req.body?.status, req.body?.note, { actorId: normalizeUserId(req.user) });
        });
        res.json({ success: true });
        _alertPush();
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

router.post('/:id/inspection/:itemId/repairs', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const observerNotification = await withDependencyTransaction(async client => {
            const { task, item } = await lockChecklistItem(client, req.params.id, req.params.itemId, req.user, businessScope);
            return linkExistingChecklistRepair(client, {
                task, item, repairId: req.body?.repairId, note: req.body?.note, user: req.user, businessScope
            });
        });
        res.json({ success: true, observerNotification });
        _alertPush();
    } catch (error) {
        sendTaskActionError(res, error);
    }
});

router.get('/:id/subtasks', retiredTaskChecklist);
router.post('/:id/subtasks', requireAction('tasks.subtasks.manage'), retiredTaskChecklist);
router.post('/:id/subtasks/reorder', requireAction('tasks.subtasks.manage'), retiredTaskChecklist);
router.patch('/:id/subtasks/:subtaskId', requireAction('tasks.subtasks.manage'), retiredTaskChecklist);
router.delete('/:id/subtasks/:subtaskId', requireAction('tasks.subtasks.manage'), retiredTaskChecklist);

// POST /api/tasks/:id/focus — pin/unpin in personal focus lane
router.post('/:id/focus', requireTaskMutationActor, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        await loadMutableTask(req.params.id, req.user, businessScope);
        const enabled = req.body.enabled === undefined ? true : isTruthy(req.body.enabled);
        const rank = enabled ? Math.max(1, Math.min(99, parseInt(req.body.rank ?? req.body.focusRank ?? 1, 10) || 1)) : 0;
        const result = await pool.query(
            `UPDATE tasks
             SET focus_rank = $1,
                 workflow_state = CASE WHEN $1 > 0 AND workflow_state IN ('inbox','todo') THEN 'in_progress' ELSE workflow_state END,
                 updated_at = NOW(),
                 version = COALESCE(version, 1) + 1
             WHERE id = $2
             RETURNING *`,
            [rank, req.params.id]
        );
        res.json({ success: true, task: normalizeTaskPayload(result.rows[0]) });
    } catch (err) {
        return sendTaskActionError(res, err);
    }
});

// POST /api/tasks/:id/snooze — postpone reminder/attention state
router.post('/:id/snooze', requireTaskMutationActor, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const task = await loadMutableTask(req.params.id, req.user, businessScope);
        const reason = holdReason(req.body.reason);
        let until = normalizeOptionalDateTime(req.body.until || req.body.snoozed_until || req.body.snoozedUntil);
        if (!until) {
            const minutes = parseInt(req.body.minutes ?? req.body.snoozeMinutes ?? 0, 10);
            const hours = parseInt(req.body.hours ?? req.body.snoozeHours ?? 0, 10);
            until = minutesFromNow(minutes || (hours ? hours * 60 : 60));
        }
        const result = await pool.query(
            `UPDATE tasks
             SET snoozed_until = $1,
                 next_notification_at = $1,
                 workflow_state = 'scheduled',
                 hold_reason = $3,
                 updated_at = NOW(),
                 version = COALESCE(version, 1) + 1
             WHERE id = $2
             RETURNING *`,
            [until, req.params.id, reason]
        );
        const updated = result.rows[0];
        let historyEvent = null;
        try {
            historyEvent = await logTaskActionEvent({
                taskId: task.id,
                actionType: TASK_ACTION_TYPES.SNOOZED,
                actor: req.user,
                sourceSurface: sourceSurface(req.body, 'task_page'),
                oldValue: { snoozedUntil: task.snoozed_until || null, nextNotificationAt: task.next_notification_at || null },
                newValue: { snoozedUntil: until, nextNotificationAt: until },
                meta: { movement: 'snooze', ...(reason && { reason }) }
            });
        } catch (historyErr) {
            log.warn(`Task snooze history skipped: ${historyErr.message}`);
        }
        res.json({ success: true, task: normalizeTaskPayload(updated), historyEvent });
    } catch (err) {
        return sendTaskActionError(res, err);
    }
});

router.post('/:id/complete', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const result = await completeTask(req.params.id, req.user, {
            sourceSurface: sourceSurface(req.body),
            route: 'tasks_task_complete',
            reportId: req.body?.reportId || req.body?.report_id,
            myDayOperation: parseMyDayTaskOperation(req.body, req.user, 'complete'),
            businessScope
        });
        res.json({
            success: true,
            task: normalizeTaskPayload(result.task),
            historyEvent: result.historyEvent,
            meta: {
                durableMutation: true,
                canonicalField: 'tasks.status'
            }
        });
        if (!result.idempotent && !req.frontlinePilot) {
            void refreshTaskAuthorAlerts(result.task, req.user);
            _alertPush();
        }
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

router.post('/:id/booking-outcome', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const result = await reviewBookingTaskOutcome(req.params.id, req.body?.outcome, req.user, {
            businessScope, sourceSurface: sourceSurface(req.body)
        });
        res.json({ success: true, task: normalizeTaskPayload(result.task), historyEvent: result.historyEvent });
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

// «Не виконано» / «Створено помилково», «Є причина» and its decision (services/taskOutcome.js).
for (const [path, action] of [
    ['outcome', setTaskOutcome], ['excuse', requestTaskExcuse], ['excuse-decision', decideTaskExcuse]
]) {
    router.post(`/:id/${path}`, async (req, res) => {
        try {
            const businessScope = requireTaskWriteScope(req, res);
            if (!businessScope) return;
            const result = await action(req.params.id, req.body || {}, req.user, {
                businessScope, sourceSurface: sourceSurface(req.body)
            });
            res.json({ success: true, task: normalizeTaskPayload(result.task), historyEvent: result.historyEvent });
        } catch (err) {
            sendTaskActionError(res, err);
        }
    });
}

router.post('/:id/pinata-ordered', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const result = await updateTaskStatus(req.params.id, 'in_progress', req.user, {
            sourceSurface: sourceSurface(req.body), route: 'tasks_pinata_ordered', businessScope, markPrintOrdered: true
        });
        res.json({ success: true, task: normalizeTaskPayload(result.task), historyEvent: result.historyEvent });
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

router.post('/:id/reassign', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const ownerUserId = req.body?.ownerUserId ?? req.body?.owner_user_id;
        const result = await reassignTaskOwner(req.params.id, ownerUserId, req.user, {
            sourceSurface: sourceSurface(req.body),
            route: 'tasks_task_reassign',
            confirmPrivateHandoff: req.body?.confirmPrivateHandoff === true,
            businessScope
        });
        notifyTaskAssignment(result.task, req.user?.username || 'system').catch(() => {});
        emitTaskAssignedToOwner(result.task, req.user, { assignmentEvent: 'reassigned', source: 'routes/tasks.reassign' });
        res.json({
            success: true,
            task: normalizeTaskPayload(result.task),
            owner: result.owner,
            historyEvent: result.historyEvent,
            meta: {
                durableMutation: true,
                canonicalField: 'tasks.owner_user_id'
            }
        });
        _alertPush();
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

router.post('/:id/reschedule', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        if (hasSchedulePayload(req.body || {})) {
            const result = await scheduleTask(req.params.id, req.body || {}, req.user, {
                sourceSurface: sourceSurface(req.body),
                route: 'tasks_task_schedule',
                businessScope,
                reason: req.body?.reason || 'manual_schedule',
                idempotencyKey: req.body?.idempotencyKey || req.body?.idempotency_key
            });
            _alertPush();
            return res.json({
                success: true,
                task: normalizeTaskPayload(result.task),
                historyEvent: result.historyEvent,
                proposals: result.proposals || [],
                meta: {
                    durableMutation: true,
                    canonicalField: 'tasks.scheduled_start_at'
                }
            });
        }
        const dateOnly = req.body?.dateOnly;
        if (dateOnly !== undefined) {
            const calendar = typeof dateOnly === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateOnly)
                ? new Date(dateOnly + 'T00:00:00Z') : null;
            if (!calendar || Number.isNaN(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== dateOnly) {
                return res.status(400).json({ code: 'INVALID_TASK_RESCHEDULE', error: 'Вкажіть коректну дату.' });
            }
        }
        const deadline = dateOnly === undefined ? resolveDeadline(req.body || {}) : { date: dateOnly };
        const myDayOperation = parseMyDayTaskOperation(req.body, req.user, 'schedule');
        const result = await rescheduleTask(req.params.id, deadline, req.user, {
            sourceSurface: sourceSurface(req.body),
            route: 'tasks_task_reschedule',
            businessScope,
            reason: req.body?.reason || 'manual_reschedule',
            myDayOperation,
            idempotencyKey: myDayOperation ? 'my-day:' + myDayOperation.actorId + ':' + myDayOperation.id
                : req.body?.idempotencyKey || req.body?.idempotency_key
        });
        res.json({
            success: true,
            task: normalizeTaskPayload(result.task),
            historyEvent: result.historyEvent,
            meta: {
                durableMutation: true,
                canonicalField: dateOnly === undefined ? 'tasks.deadline' : 'tasks.date'
            }
        });
        if (!result.idempotent) _alertPush();
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

router.post('/:id/reschedule/undo', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const task = await undoQuickTodayReschedule(req.params.id, req.body?.eventId, req.user, { businessScope });
        res.json({ success: true, task: normalizeTaskPayload(task) });
        _alertPush();
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

// v10.0: GET /api/tasks/:id/logs — task change history
router.post('/:id/schedule', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const result = await scheduleTask(req.params.id, req.body || {}, req.user, {
            sourceSurface: sourceSurface(req.body),
            route: 'tasks_task_schedule',
            businessScope,
            reason: req.body?.reason || 'manual_schedule',
            idempotencyKey: req.body?.idempotencyKey || req.body?.idempotency_key
        });
        _alertPush();
        res.json({
            success: true,
            task: normalizeTaskPayload(result.task),
            historyEvent: result.historyEvent,
            proposals: result.proposals || [],
            meta: {
                durableMutation: true,
                canonicalField: 'tasks.scheduled_start_at'
            }
        });
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

router.get('/:id/logs', async (req, res) => {
    try {
        const businessScope = requireTaskReadScope(req, res);
        if (!businessScope) return;
        const { id } = req.params;
        const visibleParams = [id];
        const visibility = buildTaskVisibilityScope(req.user, visibleParams, 't');
        const businessCondition = appendTaskBusinessScopeSql(visibleParams, businessScope, 't');
        const visible = await pool.query(`SELECT t.id FROM tasks t WHERE t.id = $1 ${visibility} ${businessCondition} LIMIT 1`, visibleParams);
        if (!visible.rows.length) return res.status(404).json({ error: 'Task not found' });
        const result = await pool.query(
            'SELECT * FROM task_logs WHERE task_id = $1 ORDER BY created_at DESC LIMIT 100',
            [id]
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Get task logs error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/tasks/operation-pack — create preset-driven checklist bundle
router.post('/operation-pack', requireTaskRouteCapability('create'), async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const businessContext = activeTaskBusinessContext(businessScope);
        const presetKey = String(req.body.preset || req.body.presetKey || '').trim();
        const preset = ORDER_OPERATION_PRESETS[presetKey];
        if (!preset) return res.status(400).json({ error: 'Invalid operation preset' });

        const date = req.body.date && /^\d{4}-\d{2}-\d{2}$/.test(req.body.date) ? req.body.date : todayKyivDate();
        const packId = normalizeUuid(req.body.pack_id || req.body.packId) || crypto.randomUUID();
        const packStatus = normalizePackStatus(req.body.pack_status || req.body.packStatus, 'draft');
        const sourceEntityType = normalizeSourceEntityType(req.body.source_entity_type || req.body.sourceEntityType);
        const sourceEntityId = normalizeSourceEntityId(req.body.source_entity_id || req.body.sourceEntityId);
        const baseTitle = String(req.body.title || preset.title || 'Операційний пакет').trim();
        const priority = normalizeTaskPriority(req.body.priority);
        const username = req.user?.username || 'system';
        const kleshnya = getTaskEngine();
        const afterCommit = [];
        const authorId = normalizeUserId(req.user);
        const created = await withDependencyTransaction(async client => {
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [`task_operation_pack:${businessContext}:${packId}`]);
            const existing = await client.query(
                `SELECT * FROM tasks WHERE pack_id = $1 AND business_context = $2 ORDER BY id`,
                [packId, businessContext]);
            if (existing.rows.length) {
                if (existing.rows.some(task => task.created_by_user_id !== authorId)) {
                    throw dependencyError('This operation pack ID is already in use.', 409, 'TASK_OPERATION_PACK_ID_IN_USE');
                }
                return existing.rows;
            }
            const created = [];
            const taskByTemplateKey = {};

            for (const item of preset.bundle) {
                const template = getOperationTaskTemplate(item.templateKey);
                if (!template) continue;
                const taskTitle = preset.bundle.length > 1
                    ? `${baseTitle}: ${template.label}`
                    : `${baseTitle}`;
                const task = await kleshnya.createTask({
                    businessContext,
                    title: taskTitle,
                    description: item.description || null,
                    date,
                    priority,
                    assigned_to: null,
                    owner_user_id: null,
                    task_type: 'human',
                    source_type: 'operation_pack',
                    source_id: packId,
                    category: 'checklist',
                    subcategory: template.subcategory,
                    source_entity_type: sourceEntityType,
                    source_entity_id: sourceEntityId,
                    pack_id: packId,
                    pack_status: packStatus,
                    owner_role: item.owner_role || template.owner_role,
                    sla_minutes: item.sla_minutes || template.sla_minutes,
                    escalate_after: null,
                    created_by: username,
                    created_by_user_id: normalizeUserId(req.user),
                    task_mode: 'work',
                    task_kind: 'action',
                    visibility: 'team',
                    workflow_state: 'todo',
                    source_module: 'tasks_operation_pack'
                }, { pool: client, afterCommit });
                created.push(task);
                taskByTemplateKey[item.templateKey] = task;
            }

            for (const dependency of preset.dependencies || []) {
                const task = taskByTemplateKey[dependency.taskTemplateKey];
                const dependsOn = taskByTemplateKey[dependency.dependsOnTemplateKey];
                if (task && dependsOn) await createTaskDependencyRows(task.id, [dependsOn.id], { pool: client });
            }

            return created;
        });
        afterCommit.forEach(callback => {
            try { callback(); } catch (error) { log.warn(`Operation pack after-commit callback failed: ${error.message}`); }
        });

        res.json({
            success: true,
            packId,
            preset: presetKey,
            tasks: created,
            meta: {
                packStatus,
                sourceEntityType,
                sourceEntityId,
                businessScope: taskBusinessScopeMeta(businessScope)
            }
        });
        _alertPush();
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

// POST /api/tasks — create (via Kleshnya) — admin/user only
router.post('/', requireTaskRouteCapability('create'), async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const businessContext = activeTaskBusinessContext(businessScope);
        const b = req.body;
        // Support both snake_case and camelCase (for external integrations like OpenClaw)
        let title = b.title;
        let description = b.description;
        const date = b.date || b.schedule?.date || b.scheduledDate || b.scheduled_date;
        const priority = b.priority;
        const typedOwner = await resolveTypedTaskOwner(b, req.user).catch(async error => {
            if (!b.inspectionIssue || error.code !== 'TASK_OWNER_NOT_ASSIGNABLE') throw error;
            const { task, item } = await lockChecklistItem(pool, b.inspectionIssue.taskId,
                b.inspectionIssue.itemId, req.user, businessScope, { lock: false, allowTerminal: true });
            const routing = await zoneAssignee(pool, { task, item, user: req.user, businessScope, businessContext }, b.ownerUserId ?? b.owner_user_id);
            if (!routing) throw error;
            return { ownerUserId: routing.id, assignedToSnapshot: routing.label, inspectionRouting: true };
        });
        const assigned_to = typedOwner?.assignedToSnapshot || b.assigned_to || b.assignedTo;
        const owner_user_id = typedOwner?.ownerUserId || null;
        const coAssigneeUserIds = normalizeCreationCoAssignees(b.coAssigneeUserIds ?? b.co_assignee_user_ids, owner_user_id);
        const shiftAssignment = normalizeTaskShiftAssignment(b.shiftAssignment);
        const owner = b.owner;
        const type = b.type;
        const template_id = b.template_id || b.templateId;
        const afisha_id = b.afisha_id || b.afishaId;
        const category = b.category;
        const task_type = b.task_type || b.taskType;
        const deadline = b.deadline;
        const time_window_start = b.time_window_start || b.timeWindowStart;
        const time_window_end = b.time_window_end || b.timeWindowEnd;
        const dependency_ids = b.dependency_ids || b.dependencyIds;
        const control_policy = b.control_policy || b.controlPolicy;
        const source_type = b.source_type || b.sourceType;
        const source_id = b.source_id || b.sourceId;
        const checklistItems = normalizeChecklistItems(b.checklistItems);
        const inspectionIssue = b.inspectionIssue === undefined ? null : {
            taskId: checklistId(b.inspectionIssue?.taskId),
            itemId: checklistId(b.inspectionIssue?.itemId),
            cleaning: b.inspectionIssue?.kind === 'cleaning',
            note: checklistText(b.inspectionIssue?.note, 2000, true),
            stepsTaken: checklistText(b.inspectionIssue?.stepsTaken, 2000),
            nextSteps: checklistText(b.inspectionIssue?.nextSteps, 2000)
        };
        const osFields = normalizeTaskOsFields(b, { status: 'todo' });
        if (checklistItems.length) osFields.task_kind = 'checklist';
        if (inspectionIssue && (osFields.task_mode !== 'work' || osFields.visibility !== 'team'
            || osFields.task_kind !== 'action' || !owner_user_id || checklistItems.length)) {
            throw checklistError('Для поломки потрібна робоча задача з відповідальним.');
        }
        const opsFields = normalizeTaskOperations(b, { category: 'admin' });
        if (isParkScheduleTask({ business_context: 'event_genix', source_module: osFields.source_module })) {
            return res.status(400).json({ error: 'Для задачі графіка використайте окрему форму.' });
        }
        const controlMeta = normalizeTaskControlMeta(b);
        if (checklistItems.length && b.inspectionPilot === true && osFields.task_mode === 'work'
            && osFields.visibility === 'team' && businessContext === 'event_genix') {
            controlMeta.inspectionPilot = true;
        }
        const taskPriority = normalizeTaskPriority(priority);
        applyUrgentPriorityDefaults(taskPriority, osFields, opsFields, controlMeta);

        if (!title || !title.trim()) return res.status(400).json({ error: 'title required' });
        if (date && !isCalendarDateText(date)) return res.status(400).json(INVALID_TASK_DATE_RESPONSE);

        const srcType = inspectionIssue ? (inspectionIssue.cleaning ? 'checklist_cleaning' : 'checklist_repair') : source_type || 'manual';
        if (isRepairTask({ category: opsFields.category, source_type: srcType })) {
            opsFields.category = 'repair';
            opsFields.subcategory = null;
        }
        const repairZoneId = await parseRepairZone(pool, b, { category: opsFields.category, businessContext });
        const activeUntil = validateTaskActiveUntil(date, b.activeUntil ?? b.active_until);
        if (activeUntil && (srcType !== 'manual' || task_type === 'bot' || shiftAssignment || deadline || hasSchedulePayload(b))) {
            return res.status(400).json({ code: 'INVALID_TASK_PERIOD', error: 'Період доступний для звичайних задач без окремого часу виконання.' });
        }
        const bookingOperation = b.bookingOperation || null;
        if (bookingOperation && (!isBookingAction(bookingOperation) || srcType !== 'booking' || !source_id
            || osFields.visibility !== 'team' || osFields.task_mode !== 'work')) {
            return res.status(400).json({ code: 'TASK_BOOKING_ACTION_INVALID', error: 'Для дії з бронювання потрібна робоча задача та ID бронювання.' });
        }
        const force = isTruthy(b.force || b.forceDuplicate);
        if (force && srcType !== 'manual') {
            return res.status(400).json({ error: 'force is available only for manual tasks' });
        }
        if (force && !canForceTaskDuplicate(req.user)) {
            return res.status(403).json({ error: 'Only managers can force duplicate manual tasks' });
        }
        const username = req.user?.username || 'system';
        const kleshnya = getTaskEngine();
        const actorUserId = normalizeUserId(req.user);
        const rawDirectIdempotencyKey = idempotencyKeyFromRequest(req);
        const directIdempotencyKey = normalizeDirectTaskCreateIdempotencyKey(rawDirectIdempotencyKey);
        if (rawDirectIdempotencyKey && !directIdempotencyKey) {
            return res.status(400).json({
                success: false,
                error: 'Invalid idempotency key',
                code: 'TASK_CREATE_IDEMPOTENCY_INVALID'
            });
        }
        if (shiftAssignment && (!owner_user_id || osFields.visibility !== 'team' || osFields.task_mode !== 'work' || !directIdempotencyKey)) {
            throw shiftAssignmentError(400, 'TASK_SHIFT_ASSIGNMENT_INVALID', 'Для зміни потрібна робоча задача з відповідальним.');
        }
        if (inspectionIssue && !directIdempotencyKey) throw checklistError('Оновіть форму створення поломки.');
        const directRequestHash = directIdempotencyKey
            ? hashDirectTaskCreateRequest(directTaskCreateRequestHashPayload({
                ...b,
                title,
                description,
                date,
                active_until: activeUntil,
                priority: taskPriority,
                assigned_to,
                owner_user_id,
                coAssigneeUserIds,
                checklistItems,
                inspectionIssue,
                shiftAssignment,
                owner,
                task_type: VALID_TASK_TYPES.includes(task_type) ? task_type : 'human',
                deadline,
                time_window_start,
                time_window_end,
                dependency_ids,
                control_policy,
                source_type: srcType,
                source_id,
                category: opsFields.category,
                subcategory: opsFields.subcategory,
                checklist_template_key: opsFields.checklist_template_key,
                source_entity_type: opsFields.source_entity_type,
                source_entity_id: opsFields.source_entity_id,
                pack_id: opsFields.pack_id,
                pack_status: opsFields.pack_status,
                owner_role: opsFields.owner_role,
                sla_minutes: opsFields.sla_minutes,
                escalate_after: opsFields.escalate_after,
                template_id,
                afisha_id,
                controlMeta,
                ...osFields
            }))
            : '';
        const afterCommit = [];
        let client = null;
        let query = pool;
        let transactionStarted = false;
        let transactionCommitted = false;
        let task = null;
        let responseTask = null;
        let scheduleResult = null;
        const postCreateWarnings = [];
        const recordPostCreateWarning = (step, err) => {
            const warning = {
                step,
                code: err?.code || err?.statusCode || null,
                message: err?.message || 'post-create step failed'
            };
            postCreateWarnings.push(warning);
            log.error(`Task create post-step failed after task #${task?.id || 'unknown'} [${step}]`, err);
        };
        const optionalCreateStep = async (name, perform) => {
            if (transactionStarted) await query.query('SAVEPOINT task_create_optional');
            try {
                await perform();
            } catch (error) {
                if (transactionStarted) await query.query('ROLLBACK TO SAVEPOINT task_create_optional');
                recordPostCreateWarning(name, error);
            }
            if (transactionStarted) await query.query('RELEASE SAVEPOINT task_create_optional');
        };
        let directCreateHistoryEvent = null, observerNotification = null;
        if (isChatMessageSource(srcType, source_id) && await isRequestMessage(pool, Number(source_id))) {
            return res.status(409).json({ error: 'Це прохання. Задача з\'явиться, коли хтось натисне «Беру» під ним.', code: 'CHAT_REQUEST_TASK' });
        }
        try {
            // A task from a chat message is one record per message and creator.
            const chatMessageOnce = !force && isChatMessageSource(srcType, source_id);
            if (directIdempotencyKey || coAssigneeUserIds.length || bookingOperation || checklistItems.length || chatMessageOnce) {
                client = await pool.connect();
                query = client;
                await client.query('BEGIN');
                transactionStarted = true;
            }
            if (directIdempotencyKey) {
                await client.query('SELECT pg_advisory_xact_lock(hashtext($1)::bigint)', [
                    `task_create_idempotency:${actorUserId}:${businessContext}:${directIdempotencyKey}`
                ]);
                const existing = await findDirectTaskCreateReplay(client, {
                    userId: actorUserId,
                    idempotencyKey: directIdempotencyKey,
                    businessContext
                });
                if (existing) {
                    const meta = existing.idempotency_meta_json || {};
                    if (meta.requestHash && meta.requestHash !== directRequestHash) {
                        const conflict = new Error('Idempotency key was already used with a different task create request.');
                        conflict.statusCode = 409;
                        conflict.code = 'TASK_CREATE_IDEMPOTENCY_CONFLICT';
                        throw conflict;
                    }
                    await client.query('COMMIT');
                    transactionCommitted = true;
                    return res.json(directTaskCreateReplayPayload(existing));
                }
            }

            if (chatMessageOnce) {
                // A team repair is one per message for the whole chat, any other task is one per message and creator.
                const sharedRepair = category === 'repair' && osFields.visibility === 'team' && businessContext === 'event_genix'
                    && await readableMessage(client, req.user, source_id);
                const existingFromMessage = (sharedRepair && await lockMessageRepair(client, sharedRepair.id))
                    || await lockChatMessageTask(client, { actorUserId, sourceId: source_id, businessContext });
                if (existingFromMessage) {
                    await client.query('COMMIT');
                    transactionCommitted = true;
                    return res.json({
                        success: true,
                        replayed: true,
                        task: normalizeTaskPayload(existingFromMessage),
                        postCreateWarnings: [],
                        schedule: null,
                        historyEvent: null,
                        meta: { chatMessageReplay: true, canonicalOwnerField: 'tasks.owner_user_id' }
                    });
                }
            }

            let inspectionItem = null, inspectionTask = null;
            if (inspectionIssue) {
                const locked = await lockChecklistItem(query, inspectionIssue.taskId, inspectionIssue.itemId, req.user, businessScope);
                if (locked.task.visibility !== 'team' || locked.task.task_mode !== 'work') {
                    throw checklistError('Задачі на поломки доступні з робочого чек-листа.');
                }
                if (typedOwner?.inspectionRouting) {
                    const routing = await zoneAssignee(query, { ...locked, user: req.user, businessScope, businessContext }, owner_user_id);
                    if (!routing) throw checklistError('Уточніть відповідального за цю зону.', 409);
                }
                inspectionItem = locked.item;
                inspectionTask = locked.task;
                title = `${inspectionIssue.cleaning ? 'Прибирання' : 'Поломка'} · ${String(title).trim()}`.slice(0, 200);
                description = [
                    `Пункт обходу: ${inspectionItem.title}`,
                    `${inspectionIssue.cleaning ? 'Прибрати' : 'Поломка'}: ${inspectionIssue.note}`,
                    inspectionIssue.stepsTaken && `Вже зробили: ${inspectionIssue.stepsTaken}`,
                    inspectionIssue.nextSteps && `Що ще треба зробити: ${inspectionIssue.nextSteps}`
                ].filter(Boolean).join('\n');
            }

            let canonicalSourceId = inspectionIssue
                ? `${inspectionItem.id}:${hashDirectTaskCreateRequest({ title, detail: inspectionIssue.note }).slice(0, 24)}`
                : source_id;
            if (bookingOperation) {
                await lockBookingTaskBusiness(client, businessContext);
                const booking = await loadCanonicalRuleBooking(client, bookingOperation, { bookingId: source_id, businessContext, actor: req.user });
                if (!booking) {
                    await client.query('ROLLBACK');
                    transactionCommitted = true;
                    return res.status(404).json({ code: 'TASK_BOOKING_ACTION_NOT_FOUND', error: 'Бронювання не знайдено.' });
                }
                const occurrenceTasks = await listBookingActionTasks(client, { businessContext, booking, operation: bookingOperation });
                const { open, final, unresolved } = classifyBookingActionCandidates(occurrenceTasks, bookingOperation);
                const existing = open.length === 1 && !unresolved.length ? open[0] : !open.length && !unresolved.length ? final : null;
                if (open.length || final || unresolved.length) {
                    await client.query('ROLLBACK');
                    transactionCommitted = true;
                    const visible = existing && canViewTask(req.user, existing);
                    return res.status(409).json({
                        error: visible ? 'duplicate' : 'Потрібно звірити задачі на цю дію.',
                        code: visible ? 'TASK_DUPLICATE_ACTIVE' : 'TASK_BOOKING_ACTION_REVIEW',
                        ...(visible ? { existingId: existing.id, existingStatus: existing.status } : {}),
                        forceAllowed: false,
                        hint: 'У цієї дії вже є задача або запис для перевірки.'
                    });
                }
                controlMeta.bookingAction = bookingActionIdentity(bookingOperation, booking);
                canonicalSourceId = booking.id;
            }

            if (shiftAssignment) {
                const groups = await listTaskShiftGroups(query, req, businessScope, shiftAssignment.date);
                const group = groups.find(item => item.key === shiftAssignment.group);
                const recipients = group?.users.map(person => person.id).sort((a, b) => a - b);
                const selected = [owner_user_id, ...coAssigneeUserIds].sort((a, b) => a - b);
                if (!recipients?.length || group.unavailableCount || recipients.join(',') !== selected.join(',')) {
                    throw shiftAssignmentError(409, 'TASK_SHIFT_ROSTER_CHANGED', 'Перевірте оновлений склад зміни й підтвердьте його повторно.');
                }
                controlMeta.shiftAssignment = { ...shiftAssignment, label: group.label };
            }
            const duplicate = await findActiveDuplicateTask(query, {
                title,
                date,
                deadline,
                owner_user_id,
                category: opsFields.category,
                subcategory: opsFields.subcategory,
                source_type: srcType,
                source_id: canonicalSourceId,
                template_id,
                source_entity_type: opsFields.source_entity_type,
                source_entity_id: opsFields.source_entity_id,
                pack_id: opsFields.pack_id,
                checklist_template_key: opsFields.checklist_template_key,
                afisha_id,
                businessContext
            });
            if (duplicate && !force) {
                if (client && transactionStarted && !transactionCommitted) {
                    await client.query('ROLLBACK');
                    transactionCommitted = true;
                }
                return res.status(409).json({
                    error: 'duplicate',
                    code: 'TASK_DUPLICATE_ACTIVE',
                    message: `Задача "${title.trim()}" вже існує`,
                    existingId: duplicate.id,
                    existingStatus: duplicate.status,
                    forceAllowed: srcType === 'manual' && canForceTaskDuplicate(req.user),
                    hint: 'Активний дубль не створено. Відкрий існуючу задачу або завершуй її.'
                });
            }

            await validateCreationCoAssignees(query, coAssigneeUserIds, req.user, businessContext);
            task = await kleshnya.createTask({
                businessContext,
                title, description, date, active_until: activeUntil,
                priority: taskPriority,
                assigned_to: assigned_to || null,
                owner_user_id,
                owner: owner || null,
                task_type: VALID_TASK_TYPES.includes(task_type) ? task_type : 'human',
                deadline: deadline || null,
                time_window_start: time_window_start || null,
                time_window_end: time_window_end || null,
                dependency_ids: dependency_ids || [],
                control_policy: control_policy || undefined,
                source_type: srcType,
                source_id: canonicalSourceId || null,
                category: opsFields.category,
                subcategory: opsFields.subcategory,
                checklist_template_key: opsFields.checklist_template_key,
                source_entity_type: opsFields.source_entity_type,
                source_entity_id: opsFields.source_entity_id,
                pack_id: opsFields.pack_id,
                pack_status: opsFields.pack_status,
                owner_role: opsFields.owner_role,
                sla_minutes: opsFields.sla_minutes,
                escalate_after: opsFields.escalate_after,
                template_id: template_id || null,
                afisha_id: afisha_id || null,
                created_by: username,
                created_by_user_id: actorUserId,
                control_meta: controlMeta,
                forceDuplicate: force,
                duplicateMode: 'reject',
                ...osFields
            }, {
                pool: query,
                afterCommit: transactionStarted ? afterCommit : undefined
            });
            if (repairZoneId || inspectionItem?.zone_id) {
                task.repair_zone_id = repairZoneId || inspectionItem.zone_id;
                await query.query('UPDATE tasks SET repair_zone_id = $2 WHERE id = $1', [task.id, task.repair_zone_id]);
            }
            responseTask = task;
            await insertChecklistItems(query, task.id, checklistItems);
            if (inspectionItem) {
                await saveChecklistResult(query, inspectionItem, 'issue', inspectionIssue.note, {
                    addRepair: true, actorId: normalizeUserId(req.user)
                });
                await attachChecklistRepair(query, inspectionItem.id, task.id, inspectionIssue.note);
                if (!inspectionIssue.cleaning) observerNotification = await addRepairObservers(query, task, req.user, businessScope,
                    inspectionTask.control_meta?.inspectionPilot === true);
            }
            await saveCreationCoAssignees(query, task, coAssigneeUserIds, req.user, sourceSurface(b, 'task_page'));
            if (!task.duplicateSkipped && hasSchedulePayload(b)) {
                await optionalCreateStep('schedule', async () => {
                    scheduleResult = await scheduleTask(task.id, { ...b, date }, req.user, {
                        pool: query,
                        sourceSurface: sourceSurface(b, 'task_page'),
                        route: 'tasks_create_schedule',
                        businessScope
                    });
                    Object.assign(task, scheduleResult.task);
                    responseTask = scheduleResult.task;
                });
            }
            await optionalCreateStep('dependencies', () => createTaskDependencyRows(task.id, dependency_ids, { pool: query }));
            if (coAssigneeUserIds.length) responseTask.co_assignee_user_ids = coAssigneeUserIds;
            const recordCreation = async () => {
                directCreateHistoryEvent = await logTaskActionEvent({
                    taskId: task.id,
                    actionType: TASK_ACTION_TYPES.CREATED,
                    actor: req.user,
                    sourceSurface: sourceSurface(b, 'task_page'),
                    oldValue: null,
                    newValue: {
                        taskId: Number(task.id),
                        scheduleWritten: Boolean(scheduleResult?.task?.date || date || deadline),
                        postCreateWarningCount: postCreateWarnings.length
                    },
                    meta: {
                        ...(directIdempotencyKey ? { idempotencyKey: directIdempotencyKey, requestHash: directRequestHash } : {}),
                        route: 'tasks_create',
                        businessScope: taskBusinessScopeMeta(businessScope),
                        source: 'routes/tasks.create',
                        rawRequestStored: false
                    },
                    summary: 'Task created'
                }, { pool: query });
            };
            if (directIdempotencyKey) {
                await recordCreation();
            } else if (!task.duplicateSkipped) {
                await optionalCreateStep('history', recordCreation);
            }
            if (client && transactionStarted && !transactionCommitted) {
                await client.query('COMMIT');
                transactionCommitted = true;
                afterCommit.forEach(fn => {
                    try { fn(); } catch (err) { log.error(`Task create after-commit hook failed: ${err.message}`); }
                });
            }
        } catch (err) {
            if (client && transactionStarted && !transactionCommitted) {
                try { await client.query('ROLLBACK'); } catch {}
            }
            throw err;
        } finally {
            if (client) client.release();
        }
        if (hasObserverPatch(b)) {
            try {
                task.observers = await replaceTaskObservers(task, observerIdsFromBody(b), req.user);
                task.observer_count = task.observers.length;
            } catch (err) {
            recordPostCreateWarning('observers', err);
            }
        }
        try {
            emitTaskCreationAssignments(task, req.user, 'routes/tasks.create');
        } catch (err) {
            recordPostCreateWarning('assignment_event', err);
        }

        res.json({
            success: true,
            task: normalizeTaskPayload(responseTask),
            taskHref: taskUrl(responseTask.id, { businessContext: responseTask.business_context }),
            postCreateWarnings,
            ...(observerNotification && { observerNotification }),
            schedule: scheduleResult ? { historyEvent: scheduleResult.historyEvent, proposals: scheduleResult.proposals || [] } : null,
            historyEvent: directCreateHistoryEvent,
            meta: {
                canonicalOwnerField: 'tasks.owner_user_id',
                legacyDisplayFields: ['assigned_to', 'owner'],
                sourceMetadata: {
                    typeField: 'tasks.source_type',
                    idField: 'tasks.source_id',
                    supportedChatSources: ['chat_message', 'chat_channel', 'chat_command']
                },
                notificationTrigger: 'services/taskEngine.notifyTaskAssigned',
                notificationFailure: 'logged_non_blocking',
                postCreateWarningCount: postCreateWarnings.length
            }
        });
        _alertPush();
    } catch (err) {
        if (err.code?.startsWith('TASK_CHECKLIST_')) return sendTaskActionError(res, err);
        if (['INVALID_TASK_PERIOD', 'REPAIR_ZONE_INVALID'].includes(err.code)) return sendTaskActionError(res, err);
        if (err.code === 'TASK_CREATE_IDEMPOTENCY_CONFLICT') {
            return res.status(err.statusCode || 409).json({
                success: false,
                error: err.message,
                code: err.code
            });
        }
        if (err instanceof TaskDuplicateError || err.code === 'TASK_DUPLICATE_ACTIVE') {
            return res.status(409).json({
                error: 'duplicate',
                code: err.code || 'TASK_DUPLICATE_ACTIVE',
                message: err.message,
                existingId: err.task?.id || null,
                existingStatus: err.task?.status || null
            });
        }
        if (err.code?.startsWith('TASK_SHIFT_')
            || ['TASK_OWNER_NOT_ASSIGNABLE', 'TASK_REASSIGN_FORBIDDEN', 'TASK_CO_ASSIGNEES_INVALID'].includes(err.code)) {
            return sendTaskActionError(res, err);
        }
        log.error('Create error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/tasks/:id — full update — admin/user only
// v19.10: Optimistic locking via version column
router.put('/:id', requireTaskMutationActor, async (req, res) => {
    let contentClient;
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const { id } = req.params;
        const b = req.body;
        const myDayOperation = parseMyDayTaskOperation(b, req.user, 'editor');
        const periodChangeRequested = Object.hasOwn(b, 'activeUntil') || Object.hasOwn(b, 'active_until');
        // v40: Support partial updates — merge with existing task
        const existingParams = [id];
        const visibility = buildTaskVisibilityScope(req.user, existingParams, 't');
        const businessCondition = appendTaskBusinessScopeSql(existingParams, businessScope, 't');
        if (b.title !== undefined || b.description !== undefined || b.status === 'done' || periodChangeRequested) {
            contentClient = await pool.connect();
            await contentClient.query('BEGIN');
        }
        const query = contentClient || pool;
        const existing = await query.query(
            `SELECT t.* FROM tasks t WHERE t.id = $1 ${visibility} ${businessCondition} LIMIT 1${contentClient ? ' FOR UPDATE OF t' : ''}`,
            existingParams
        );
        if (!existing.rows.length) return res.status(404).json({ error: 'Task not found' });
        const old = existing.rows[0];
        if (!canMutateTask(req.user, old)) return res.status(403).json({ error: 'Недостатньо прав для зміни задачі' });
        if (old.status === 'cancelled') return res.status(409).json({ code: 'TASK_NOT_ACTIVE', error: 'Задачу скасовано' });
        if (isMyDayTaskOperationApplied(old, myDayOperation)) return res.json({ success: true, task: normalizeTaskPayload(old) });
        assertMyDayTaskOperationVersion(old, myDayOperation);

        const title = b.title || old.title;
        const description = b.description !== undefined ? b.description : old.description;
        const date = b.date !== undefined ? b.date : old.date;
        const status = b.status || old.status;
        const priority = b.priority || old.priority;
        const typedOwner = await resolveTypedTaskOwner(b, req.user, query);
        const assigned_to = typedOwner?.assignedToSnapshot || b.assigned_to || b.assignedTo || old.assigned_to;
        const owner_user_id = typedOwner ? typedOwner.ownerUserId : old.owner_user_id;
        const owner = b.owner !== undefined ? b.owner : old.owner;
        const directLegacyOwnerChanged = !typedOwner && (
            (b.assigned_to !== undefined && normalizedComparable(b.assigned_to) !== normalizedComparable(old.assigned_to))
            || (b.assignedTo !== undefined && normalizedComparable(b.assignedTo) !== normalizedComparable(old.assigned_to))
            || (b.owner !== undefined && normalizedComparable(b.owner) !== normalizedComparable(old.owner))
        );
        if (directLegacyOwnerChanged) {
            const err = new Error('Use the canonical reassign endpoint to change a task owner.');
            err.statusCode = 400;
            err.code = 'TASK_REASSIGN_USE_CANONICAL_ENDPOINT';
            throw err;
        }
        if (typedOwner && Number(old.owner_user_id || 0) !== Number(typedOwner.ownerUserId)) {
            if (!canReassignTask(req.user, old)) {
                const err = new Error('You cannot reassign this task');
                err.statusCode = 403;
                err.code = 'TASK_REASSIGN_FORBIDDEN';
                throw err;
            }
            assertTaskOpenForHandover(old);
            await assertPrivateTaskHandoffConfirmed(old, typedOwner.owner, req.user, {
                pool: query,
                confirmPrivateHandoff: b.confirmPrivateHandoff === true
            });
        }
        const category = b.category || old.category;
        const task_type = b.task_type || b.taskType || old.task_type;
        const deadline = b.deadline !== undefined ? b.deadline : old.deadline;
        if (b.date !== undefined && b.date !== null && b.date !== ''
            && !isCalendarDateText(String(b.date).slice(0, 10))) {
            return res.status(400).json(INVALID_TASK_DATE_RESPONSE);
        }
        const activeUntil = periodChangeRequested ? validateTaskActiveUntil(date, b.activeUntil ?? b.active_until) : null;
        if (periodChangeRequested && ((old.source_type && old.source_type !== 'manual') || old.task_type === 'bot'
            || isParkScheduleTask(old) || old.control_meta?.shiftAssignment || hasSchedulePayload(b))) {
            return res.status(400).json({ code: 'INVALID_TASK_PERIOD', error: 'Для цієї задачі період недоступний.' });
        }
        // Same rule as on create: a period is for tasks without their own deadline or exact time.
        if (activeUntil && (deadline || old.scheduled_start_at)) {
            return res.status(400).json({
                code: 'INVALID_TASK_PERIOD',
                error: 'Період доступний для задач без дедлайну й точного часу. Спершу приберіть дедлайн або час.'
            });
        }
        const dateChangeRequested = b.date !== undefined
            && normalizedComparable(b.date) !== normalizedComparable(old.date);
        const deadlineChangeRequested = b.deadline !== undefined
            && normalizedComparable(b.deadline) !== normalizedComparable(old.deadline);
        const time_window_start = b.time_window_start || b.timeWindowStart || old.time_window_start;
        const time_window_end = b.time_window_end || b.timeWindowEnd || old.time_window_end;
        const clientVersion = myDayOperation?.version ?? (b.version !== undefined ? parseInt(b.version) : null);
        if (!title || !title.trim()) return res.status(400).json({ error: 'title required' });

        const taskStatus = VALID_STATUSES.includes(status) ? status : 'todo';
        const taskPriority = normalizeTaskPriority(priority);
        const opsFields = normalizeTaskOperations(b, old);
        const taskCategory = opsFields.category;
        const osFields = normalizeTaskOsFields({ ...b, status: taskStatus }, old);
        if (isParkScheduleTask(old)) osFields.source_module = old.source_module;
        else if (isParkScheduleTask({ business_context: 'event_genix', source_module: osFields.source_module })) {
            return res.status(400).json({ error: 'Для задачі графіка використайте окрему форму.' });
        }
        const controlMeta = normalizeTaskControlMeta(b, old);
        if (isParkScheduleTask(old)) controlMeta.parkScheduleProfession = old.control_meta?.parkScheduleProfession;
        if (myDayOperation) controlMeta.myDayOperation = myDayOperation;
        if (taskStatus !== 'done') applyUrgentPriorityDefaults(taskPriority, osFields, opsFields, controlMeta, old);
        if (taskStatus === 'done') osFields.workflow_state = 'done';
        if (taskStatus === 'done') {
            if (old.status !== 'done') await assertParkScheduleTaskComplete(query, old);
            const reportId = await ensureTaskReportReference(b.reportId || b.report_id, old.business_context, query);
            if (reportId) {
                controlMeta.reportId = reportId;
                controlMeta.reportSubmittedAt = controlMeta.reportSubmittedAt || new Date().toISOString();
                controlMeta.reportSubmittedBy = controlMeta.reportSubmittedBy || (req.user?.username || req.user?.name || 'system');
            }
        }
        const setClauses = ['title=COALESCE($1, title)',
            b.description === undefined ? 'description=COALESCE($2, description)' : 'description=$2',
            'date=$3', 'status=$4', 'priority=$5',
            'assigned_to=$6', 'owner=$7', 'owner_user_id=$8', taskOutcomeOwnerChangeSql('$8'), `updated_at=NOW()`, `completed_at=CASE WHEN $9<>'done' THEN NULL WHEN status='done' AND completed_at IS NOT NULL THEN completed_at ELSE NOW() AT TIME ZONE 'UTC' END`,
            'version=COALESCE(version,1)+1'];
        const values = [b.title === undefined ? null : title.trim(),
                        b.description === undefined ? null : description || null, old.date || null, taskStatus, taskPriority,
                        assigned_to || null, owner || null, owner_user_id || null, taskStatus];
        let paramIdx = 10;

        setClauses.push(`category=$${paramIdx++}`);
        values.push(taskCategory);
        setClauses.push(`subcategory=$${paramIdx++}`);
        values.push(opsFields.subcategory);
        setClauses.push(`checklist_template_key=$${paramIdx++}`);
        values.push(opsFields.checklist_template_key);
        setClauses.push(`source_entity_type=$${paramIdx++}`);
        values.push(opsFields.source_entity_type);
        setClauses.push(`source_entity_id=$${paramIdx++}`);
        values.push(opsFields.source_entity_id);
        setClauses.push(`pack_id=$${paramIdx++}`);
        values.push(opsFields.pack_id);
        setClauses.push(`pack_status=$${paramIdx++}`);
        values.push(opsFields.pack_status);
        setClauses.push(`owner_role=$${paramIdx++}`);
        values.push(opsFields.owner_role);
        setClauses.push(`sla_minutes=$${paramIdx++}`);
        values.push(opsFields.sla_minutes);
        setClauses.push(`escalate_after=$${paramIdx++}`);
        values.push(opsFields.escalate_after || null);
        const repairZoneId = await parseRepairZone(query, b, {
            category: taskCategory, businessContext: activeTaskBusinessContext(old.business_context)
        });
        if (repairZoneId !== undefined) {
            setClauses.push(`repair_zone_id=$${paramIdx++}`);
            values.push(repairZoneId);
        }
        if (task_type && VALID_TASK_TYPES.includes(task_type)) {
            setClauses.push(`task_type=$${paramIdx++}`);
            values.push(task_type);
        }
        if (time_window_start !== undefined) {
            setClauses.push(`time_window_start=$${paramIdx++}`);
            values.push(time_window_start || null);
        }
        if (time_window_end !== undefined) {
            setClauses.push(`time_window_end=$${paramIdx++}`);
            values.push(time_window_end || null);
        }
        Object.entries(osFields).forEach(([field, value]) => {
            setClauses.push(`${field}=$${paramIdx++}`);
            values.push(value);
        });
        setClauses.push(`control_meta=$${paramIdx++}::jsonb`);
        values.push(JSON.stringify(controlMeta));

        values.push(id);
        let whereClause = `WHERE id=$${paramIdx}`;
        values.push(activeTaskBusinessContext(old.business_context));
        whereClause += ` AND COALESCE(business_context, 'event_genix')=$${++paramIdx} AND status IS DISTINCT FROM 'cancelled'
             AND (owner_user_id IS NOT DISTINCT FROM $8::integer OR ${taskActiveWorkSql('tasks')})`;

        // Optimistic locking: check version if client provides it
        if (clientVersion !== null) {
            values.push(clientVersion);
            whereClause += ` AND COALESCE(version,1)=$${++paramIdx}`;
        }

        values.push(normalizeUserId(req.user) || null);
        const assignmentActorIndex = ++paramIdx;
        const result = await query.query(
            `UPDATE tasks SET ${setClauses.join(', ')} ${whereClause}
             AND (SELECT set_config('eventgenix.task_assigner_id', COALESCE($${assignmentActorIndex}::text, ''), true)) IS NOT NULL
             RETURNING *`,
            values
        );

        if (result.rows.length === 0) {
            const staleParams = [id];
            const staleBusinessCondition = appendTaskBusinessScopeSql(staleParams, businessScope, 'tasks');
            const existing = await query.query(`SELECT * FROM tasks WHERE id = $1 ${staleBusinessCondition}`, staleParams);
            if (existing.rows.length === 0) {
                return res.status(404).json({ error: 'Task not found' });
            }
            if (existing.rows[0].status === 'cancelled') return res.status(409).json({ code: 'TASK_NOT_ACTIVE', error: 'Задачу скасовано' });
            return res.status(409).json({
                error: 'Задачу було змінено іншим користувачем',
                conflict: true,
                currentData: existing.rows[0]
            });
        }

        let contentEvent = null;
        if (contentClient && !periodChangeRequested) {
            contentEvent = await logTaskContentUpdate(contentClient, old, result.rows[0], req.user, b);
            await contentClient.query('COMMIT');
            contentClient.release();
            contentClient = null;
        }
        let updatedTask = result.rows[0];
        let scheduleResult = null;
        if (hasSchedulePayload(b)) {
            scheduleResult = await scheduleTask(id, { ...b, date }, req.user, {
                sourceSurface: sourceSurface(b, 'task_detail'),
                route: 'tasks_update_schedule',
                businessScope
            });
            updatedTask = scheduleResult.task;
        } else if (dateChangeRequested || deadlineChangeRequested || periodChangeRequested) {
            const duePatch = {
                ...(dateChangeRequested ? { date: date || null } : {}),
                ...(deadlineChangeRequested ? { deadline: deadline || null } : {}),
                ...(periodChangeRequested ? { active_until: activeUntil } : {})
            };
            scheduleResult = await rescheduleTask(id, duePatch, req.user, {
                sourceSurface: sourceSurface(b, 'task_detail'),
                route: 'tasks_update_reschedule',
                ...(periodChangeRequested && { pool: contentClient }),
                businessScope,
                reason: b.reason || 'task_full_update_reschedule',
                idempotencyKey: b.idempotencyKey || b.idempotency_key
            });
            updatedTask = scheduleResult.task;
        }
        if (contentClient) {
            contentEvent = await logTaskContentUpdate(contentClient, old, updatedTask, req.user, b);
            await contentClient.query('COMMIT');
            contentClient.release();
            contentClient = null;
        }
        const directHistoryEvents = await logDirectTaskUpdateHistory(old, result.rows[0], req.user, b);
        if (contentEvent) directHistoryEvents.unshift(contentEvent);

        const kleshnya = getTaskEngine();
        const actor = req.user?.username || 'system';
        await kleshnya.logTaskAction(parseInt(id), 'updated', null, title, actor);

        if (hasObserverPatch(b)) {
            updatedTask.observers = await replaceTaskObservers(updatedTask, observerIdsFromBody(b), req.user);
            updatedTask.observer_count = updatedTask.observers.length;
        }

        if (old.status !== 'done' && updatedTask.status === 'done') void refreshTaskAuthorAlerts(updatedTask, req.user);

        // v19.10/v0.48.12: Notify only when assignment actually changes.
        if (taskAssigneeChanged(old, updatedTask) && (updatedTask.owner_user_id || updatedTask.assigned_to)) {
            notifyTaskAssignment(updatedTask, actor).catch(() => {});
            emitTaskAssignedToOwner(updatedTask, req.user, { assignmentEvent: 'updated_assignment', source: 'routes/tasks.update' });
        }

        res.json({
            success: true,
            task: normalizeTaskPayload(updatedTask),
            historyEvents: directHistoryEvents,
            schedule: scheduleResult ? { historyEvent: scheduleResult.historyEvent, proposals: scheduleResult.proposals || [] } : null
        });
        _alertPush();
    } catch (err) {
        if (err.statusCode && err.statusCode < 500) {
            return sendTaskActionError(res, err);
        }
        log.error('Update error', err);
        res.status(500).json({ error: 'Internal server error' });
    } finally {
        if (contentClient) await rollbackTaskHistoryWrite(contentClient);
    }
});

// PATCH /api/tasks/:id/status — quick status change (via Kleshnya) — admin/user only
router.patch('/:id/status', requireTaskMutationActor, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const { id } = req.params;
        const { status } = req.body;
        if (!VALID_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });

        const visibleParams = [id];
        const visibility = buildTaskVisibilityScope(req.user, visibleParams, 't');
        const businessCondition = appendTaskBusinessScopeSql(visibleParams, businessScope, 't');
        const visible = await pool.query(`SELECT t.*, ARRAY(SELECT ca.user_id FROM task_co_assignees ca WHERE ca.task_id = t.id) AS co_assignee_user_ids FROM tasks t WHERE t.id = $1 ${visibility} ${businessCondition} LIMIT 1`, visibleParams);
        if (!visible.rows.length) return res.status(404).json({ error: 'Task not found' });
        const canEditTask = canMutateTask(req.user, visible.rows[0]);
        if (!canEditTask && (!canChangeTaskStatus(req.user, visible.rows[0]) || !['todo', 'in_progress', 'done'].includes(status))) return res.status(403).json({ error: 'Недостатньо прав для зміни задачі' });

        const actor = req.user?.username || 'system';
        if (status === 'done') {
            const result = await completeTask(id, req.user, {
                sourceSurface: sourceSurface(req.body, 'task_detail'),
                route: 'tasks_status_complete',
                reportId: req.body?.reportId || req.body?.report_id,
                businessScope
            });
            void refreshTaskAuthorAlerts(result.task, req.user);
            _alertPush();
            return res.json({
                success: true,
                task: normalizeTaskPayload(result.task),
                historyEvent: result.historyEvent,
                meta: {
                    durableMutation: true,
                    canonicalField: 'tasks.status'
                }
            });
        }
        if (!canEditTask) {
            const result = await updateTaskStatus(id, status, req.user, { businessScope, sourceSurface: 'task_detail', route: 'tasks_status_co_assignee', allowCompletedReopen: true });
            _alertPush();
            return res.json({ success: true, task: normalizeTaskPayload(result.task), historyEvent: result.historyEvent });
        }
        const kleshnya = getTaskEngine();
        const task = await kleshnya.updateTaskStatus(parseInt(id), status, actor, {
            allowTerminalReopen: visible.rows[0].archived_at == null
                && isTerminalStatus(visible.rows[0].status)
                && !isTerminalStatus(status),
            actor: req.user,
            actorUserId: req.user?.id || null,
            sourceSurface: sourceSurface(req.body, 'task_detail')
        });
        let responseTask = task;
        let historyEvent = null;
        try {
            historyEvent = await logTaskActionEvent({
                taskId: Number(id),
                actionType: TASK_ACTION_TYPES.STATUS_CHANGED,
                actor: req.user,
                sourceSurface: sourceSurface(req.body, 'task_detail'),
                oldValue: { status: visible.rows[0].status || 'todo' },
                newValue: { status },
                meta: { movement: status === 'in_progress' ? 'in_progress' : 'status_changed' }
            });
            if (status === 'in_progress') {
                const urgentMoved = await markUrgentTaskMovement(id, visible.rows[0], req.user, 'in_progress');
                if (urgentMoved) responseTask = urgentMoved;
            }
        } catch (historyErr) {
            log.warn(`Task status movement history skipped: ${historyErr.message}`);
        }

        _alertPush();
        res.json({
            success: true,
            task: normalizeTaskPayload(responseTask),
            historyEvent,
            meta: {
                durableMutation: true,
                canonicalField: 'tasks.status'
            }
        });
    } catch (err) {
        if (err.code || err.statusCode) {
            return sendTaskActionError(res, err);
        }
        if (err.message === 'Task not found') {
            return res.status(404).json({ error: 'Task not found' });
        }
        if (err.message.startsWith('Conflict:')) {
            return res.status(409).json({ error: 'Internal server error' });
        }
        log.error('Status change error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/:id/cancel', async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const cancelled = await cancelTask(req.params.id, req.user, {
            businessScope, sourceSurface: sourceSurface(req.body, 'task_page'), reason: holdReason(req.body?.reason)
        });
        if (!cancelled.unchanged) {
            try { _alertPush(); } catch (err) { log.warn(`Task cancellation broadcast skipped: ${err.message}`); }
        }
        return res.json({ success: true, ...cancelled });
    } catch (error) {
        return sendTaskActionError(res, error);
    }
});

// POST /api/tasks/:id/review — review/score a completed task (manager+)
router.post('/:id/review', requireTaskRouteCapability('review'), async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const { score, comment } = req.body;
        const reviewScore = parseInt(score);
        if (!Number.isInteger(reviewScore) || reviewScore < 1 || reviewScore > 10) {
            return res.status(400).json({ error: 'score повинен бути від 1 до 10' });
        }
        const visibleParams = [req.params.id];
        const visibility = buildTaskVisibilityScope(req.user, visibleParams, 't');
        const businessCondition = appendTaskBusinessScopeSql(visibleParams, businessScope, 't');
        const visible = await pool.query(`SELECT t.id FROM tasks t WHERE t.id = $1 ${visibility} ${businessCondition} LIMIT 1`, visibleParams);
        if (!visible.rows.length) return res.status(404).json({ error: 'Task not found' });

        const result = await pool.query(
             `UPDATE tasks SET review_score = $1, review_comment = $2,
             reviewed_by = $3, reviewed_at = NOW()
             WHERE id = $4
               AND status = 'done'
               AND COALESCE(business_context, 'event_genix') = $5
             RETURNING *`,
            [reviewScore, comment || null, req.user.id || req.user.userId, req.params.id, activeTaskBusinessContext(businessScope)]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Задачу не знайдено або вона не завершена' });
        }

        log.info(`Task ${req.params.id} reviewed: ${reviewScore}/10 by ${req.user.username}`);
        res.json({ success: true, task: result.rows[0] });
    } catch (err) {
        log.error('Review task error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/tasks/:id — admin only
router.delete('/:id', requireTaskRouteCapability('delete'), async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const { id } = req.params;
        const params = [id];
        const businessCondition = appendTaskBusinessScopeSql(params, businessScope, 'tasks');
        params.push(normalizeUserId(req.user) || 0);
        const result = await pool.query(
            `DELETE FROM tasks WHERE id = $1 ${businessCondition}
             AND (${notRoundTestSql('tasks')} OR owner_user_id = $${params.length}) RETURNING id`, params);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Task not found' });

        // Log deletion
        const kleshnya = getTaskEngine();
        const actor = req.user?.username || 'system';
        await kleshnya.logTaskAction(parseInt(id), 'deleted', null, null, actor);

        res.json({ success: true });
    } catch (err) {
        log.error('Delete error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// v33.3: POST /api/tasks/bulk — bulk actions on tasks.
// More than one distinct id is managers-only; managers get per-task results (services/taskBulk.js).
router.post('/bulk', requireTaskMutationActor, async (req, res) => {
    try {
        const businessScope = requireTaskWriteScope(req, res);
        if (!businessScope) return;
        const outcome = await runBulkTaskAction({ user: req.user, scope: businessScope, body: req.body || {} }, {
            pool,
            buildTaskVisibilityScope,
            appendTaskBusinessScopeSql,
            canMutateTask,
            canReassignTask,
            completeTask,
            resolveTypedTaskOwner,
            bulkTaskHistoryEvent,
            logBulkTaskActionEvents,
            VALID_PRIORITIES,
            URGENT_PRIORITY_ESCALATION_MINUTES,
            URGENT_PRIORITY_NOTIFICATION_COOLDOWN_MINUTES,
            afterCompleted: tasks => {
                if (!req.frontlinePilot) for (const task of tasks) void refreshTaskAuthorAlerts(task, req.user);
                _alertPush();
            },
            afterAssigned: tasks => {
                for (const task of tasks) {
                    notifyTaskAssignment(task, req.user?.username || 'system').catch(() => {});
                    emitTaskAssignedToOwner(task, req.user, { assignmentEvent: 'bulk_assign', source: 'routes/tasks.bulk_assign' });
                }
            }
        });
        res.status(outcome.status).json(outcome.body);
    } catch (err) {
        sendTaskActionError(res, err);
    }
});

module.exports = router;
