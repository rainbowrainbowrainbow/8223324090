'use strict';

const { taskActiveUntil } = require('./taskPeriod');

/**
 * Canonical task response contract shared by the Tasks API and My Day projection.
 * It adds stable camelCase read fields without removing legacy database fields.
 */
const {
    canMutateTask,
    canChangeTaskStatus,
    isTaskCoAssignee,
    canReassignTask,
    canRescheduleTask,
    taskOwnerState
} = require('./taskPolicy');
const { effectiveTaskMode } = require('../js/task-mode-policy');
const { getPermissions } = require('../config/roles');
const { taskViewerRoles } = require('./taskPersonalScope');
const { attachTaskSchedule } = require('./taskScheduling');
const {
    taskCompletionReportId,
    taskControlMeta
} = require('./taskExecution');
const { deriveTaskIntelligence } = require('./taskIntelligence');
const { bookingTaskDeadline } = require('./taskDetailContract');
const { isRepairTask } = require('./taskTaxonomy');
const {
    buildPostponementExplanation,
    normalizePostponementCount,
    postponementAttentionLevel
} = require('./taskPostponementPolicy');

function workflowFromStatus(status = 'todo') {
    if (status === 'done') return 'done';
    if (status === 'archived') return 'archived';
    if (status === 'in_progress') return 'in_progress';
    return 'todo';
}

function isExplicitFalse(value) {
    return value === false || value === 'false' || value === '0' || value === 0 || value === 'off' || value === 'no';
}

function normalizeTaskPayload(row = {}, options = {}) {
    // PostgreSQL's legacy timestamp has no zone. The booking rule records the
    // same deadline as an explicit instant and is safe to serialize on any host.
    const deadline = bookingTaskDeadline(row);
    const activeUntil = taskActiveUntil(row);
    const scheduledRow = attachTaskSchedule(deadline ? { ...row, deadline } : row);
    const ownerLabel = row.owner_name || row.owner_username || row.assigned_to || row.owner || null;
    const ownerState = taskOwnerState(row);
    const status = row.status || 'todo';
    const taskMode = effectiveTaskMode(row);
    const taskKind = row.task_kind || 'action';
    const visibility = row.visibility || (taskMode === 'private' ? 'private' : 'team');
    const workflowState = row.workflow_state || workflowFromStatus(status);
    const { myDayOperation, ...controlMeta } = taskControlMeta(row);
    const fallbackCanReschedule = !isExplicitFalse(controlMeta.canReschedule)
        && !isExplicitFalse(controlMeta.allowReschedule)
        && !isExplicitFalse(controlMeta.rescheduleAllowed);
    const user = options.user || null;
    const permissions = user ? getPermissions(user) : null;
    const canUseTaskWriteRoutes = Boolean(permissions?.canCreateTasks)
        || ['senior_instructor', 'instructor'].includes(String(user?.role || ''));
    const authorReadOnly = row.task_standard_visibility === false || row.task_standard_visibility === null;
    const canMutate = user && !authorReadOnly ? canMutateTask(user, row) : false;
    const actionPermissions = user ? {
        canMutate,
        canChangeStatus: !authorReadOnly && canChangeTaskStatus(user, row),
        canSplit: canUseTaskWriteRoutes && canMutate,
        canReassign: !authorReadOnly && canReassignTask(user, row),
        canReschedule: !authorReadOnly && canRescheduleTask(user, row),
        canArchive: canUseTaskWriteRoutes && canMutate
    } : null;
    const canReschedule = actionPermissions ? actionPermissions.canReschedule : fallbackCanReschedule;
    const reportId = taskCompletionReportId(row);
    const postponementCount = normalizePostponementCount(row.postponement_count ?? row.postponementCount);
    const postponementExplanation = buildPostponementExplanation(row, options.postponementEvent);

    return {
        ...scheduledRow,
        ...(myDayOperation ? { control_meta: controlMeta } : {}),
        ...(myDayOperation && myDayOperation.actorId === Number(user?.id) ? { myDayOperation } : {}),
        activeUntil,
        active_until: activeUntil,
        ownerLabel,
        ownerState,
        ownerUserId: row.owner_user_id || null,
        viewerRoles: taskViewerRoles(user, row),
        taskMode,
        taskKind,
        visibility,
        observerCount: Number(row.observer_count || 0),
        viewerIsObserver: row.viewer_is_observer === true,
        viewerIsCoAssignee: Boolean(user && isTaskCoAssignee(user, row)),
        viewerObserverAccessLevel: row.viewer_observer_access_level || null,
        observers: Array.isArray(row.observers) ? row.observers : [],
        observerUserIds: Array.isArray(row.observers) ? row.observers.map(item => item.userId || item.user_id).filter(Boolean) : [],
        materialAccess: row.viewer_is_observer === true ? 'observer_full_read' : 'policy_default',
        workflowState,
        focusRank: row.focus_rank || 0,
        remindAt: row.remind_at || null,
        snoozedUntil: row.snoozed_until || null,
        postponementCount,
        attentionLevel: postponementAttentionLevel(postponementCount),
        originalDueAt: row.original_due_at || row.originalDueAt || null,
        lastPostponedAt: row.last_postponed_at || row.lastPostponedAt || null,
        ...(postponementExplanation ? { postponementExplanation } : {}),
        nextNotificationAt: row.next_notification_at || null,
        completedAt: row.completed_at || null,
        archivedAt: row.archived_at || null,
        archiveReason: row.archive_reason || null,
        outcome: row.outcome || null,
        outcomeAt: row.outcome_at || null,
        outcomeReason: row.outcome_reason || null,
        excuseRequestedAt: row.excuse_requested_at || null,
        excuseReason: row.excuse_reason || null,
        excuseDecision: row.excuse_decision || null,
        duplicateOfTaskId: row.duplicate_of_task_id || null,
        eveningReviewDate: row.evening_review_date || null,
        relatedEntityType: row.related_entity_type || null,
        relatedEntityId: row.related_entity_id || null,
        sourceType: row.source_type || null,
        sourceId: row.source_id || null,
        sourceModule: row.source_module || null,
        sourceSurface: row.source_surface || null,
        creatorLabel: row.created_by || row.creator_name || row.creator_username || null,
        expectedResult: row.expected_result || row.expectedResult || null,
        effortMinutes: row.effort_minutes || null,
        ...(isRepairTask(row) && {
            category: 'repair',
            repairZoneId: row.repair_zone_id || null,
            repairZoneName: row.repair_zone_name || null,
            chatChannelId: row.chat_channel_id || null,
            // A reason outlives its postponement in the row; it is shown only while it still applies.
            holdReason: row.repair_on_hold === false ? null : row.hold_reason || null
        }),
        subcategory: row.subcategory || null,
        checklistTemplateKey: row.checklist_template_key || null,
        sourceEntityType: row.source_entity_type || null,
        sourceEntityId: row.source_entity_id || null,
        packId: row.pack_id || null,
        packStatus: row.pack_status || null,
        ownerRole: row.owner_role || null,
        slaMinutes: row.sla_minutes || null,
        escalateAfter: row.escalate_after || null,
        controlMode: row.control_mode || 'normal',
        criticalReason: row.critical_reason || null,
        controlMeta,
        canReschedule,
        allowReschedule: canReschedule,
        ...(actionPermissions ? { actionPermissions } : {}),
        reportId,
        dependencyCount: Number(row.dependency_count || 0),
        openDependencyCount: Number(row.open_dependency_count || 0),
        blockedByTitles: row.blocked_by_titles || null,
        dependencies: Array.isArray(row.dependencies) ? row.dependencies : [],
        isBlocked: Number(row.open_dependency_count || 0) > 0,
        intelligence: deriveTaskIntelligence({
            ...scheduledRow,
            owner_label: ownerLabel,
            ownerState
        })
    };
}

module.exports = {
    normalizeTaskPayload
};
