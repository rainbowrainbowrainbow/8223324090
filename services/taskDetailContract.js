'use strict';

const {
    canManageTaskObservers,
    canChangeTaskStatus,
    canCancelTask,
    canMutateTask,
    canReassignTask,
    canRescheduleTask,
    taskRouteCapabilityDecision
} = require('./taskPolicy');
const { isTerminalOrArchived } = require('./taskAutomationPolicy');
const BOOKING_OUTCOME_REVIEW_REASONS = Object.freeze([
    'booking_rule_expired', 'booking_rule_missed', 'booking_rule_confirmation_unknown', 'booking_rule_late_confirmation'
]);

// Loaded on use: taskOutcome reads tasks through taskExecution, which needs this file.
function taskOutcome() {
    return require('./taskOutcome');
}

const SOURCE_LABELS = Object.freeze({
    booking: 'Бронювання',
    lead: 'Лід',
    customer: 'Клієнт',
    event: 'Подія',
    order: 'Замовлення',
    hr: 'HR',
    finance: 'Фінанси',
    birthday_calls: 'Дзвінки до дня народження',
    automation: 'Автоматизація',
    chat_message: 'Повідомлення в чаті',
    manual: 'Створено вручну'
});

function sourceTypeOf(task = {}) {
    return String(task.sourceType || task.source_type || task.sourceEntityType || task.source_entity_type || '').trim().toLowerCase();
}

function sourceIdOf(task = {}) {
    const value = task.sourceId ?? task.source_id ?? task.sourceEntityId ?? task.source_entity_id ?? null;
    return value === null || value === undefined || value === '' ? null : String(value);
}

function safeSourceHref(type, id, businessContext) {
    if (!id) return null;
    const encoded = encodeURIComponent(id);
    if (type === 'booking') return `/?open=${encoded}`;
    if (type === 'lead') return `/sales-funnel?lead=${encoded}&businessContext=${encodeURIComponent(businessContext || 'event_genix')}`;
    if (type === 'customer') return `/customers?open=${encoded}`;
    if (type === 'event') return `/afisha?open=${encoded}`;
    return null;
}

function taskSourceSummary(task = {}) {
    const type = sourceTypeOf(task);
    const id = sourceIdOf(task);
    const module = String(task.sourceModule || task.source_module || '').trim() || null;
    const surface = String(task.sourceSurface || task.source_surface || '').trim() || null;
    if (!type && !id && !module && !surface) return null;
    const context = task.businessContext || task.business_context || task.taskContext?.businessContext;
    const href = type === 'chat_message' && Number(task.chatChannelId) > 0
        ? `/chat?channelId=${Number(task.chatChannelId)}`
        : ['booking_task_rules', 'booking_day_task_rules'].includes(module) && type === 'booking' && id
        ? '/booking-summary.html?' + new URLSearchParams({ id, mode: 'staff', businessContext: context || 'event_genix' })
        : safeSourceHref(type, id, context);
    return {
        type: type || 'manual',
        label: SOURCE_LABELS[type] || module || type || 'Джерело задачі',
        id,
        module,
        surface,
        href
    };
}

function isTerminalTask(task = {}) {
    return ['done', 'archived', 'cancelled'].includes(String(task.status || '').trim());
}

function isBookingTaskOutcomeReviewable(task) {
    return (task.source_module || task.sourceModule) === 'booking_task_rules'
        && BOOKING_OUTCOME_REVIEW_REASONS.includes(task.archive_reason || task.archiveReason);
}

function taskDrawerActionContract(task = {}, user = {}) {
    const cancelled = String(task.status || '').trim() === 'cancelled';
    const canEdit = !cancelled && canMutateTask(user, task);
    const canChangeStatus = canChangeTaskStatus(user, task);
    const terminal = isTerminalTask(task);
    const review = taskRouteCapabilityDecision(user, 'review');
    const remove = taskRouteCapabilityDecision(user, 'delete');
    const actions = {
        view: true,
        edit: canEdit,
        save: canEdit,
        complete: canChangeStatus && !terminal,
        cancel: canCancelTask(user, task) && !isTerminalOrArchived(task),
        changeStatus: canChangeStatus && !terminal,
        reassign: !cancelled && canReassignTask(user, task),
        manageCoAssignees: canEdit && canReassignTask(user, task),
        reschedule: !cancelled && canRescheduleTask(user, task),
        manageObservers: canManageTaskObservers(user, task),
        manageSubtasks: canEdit,
        review: review.allowed && String(task.status || '').trim() === 'done',
        reviewBookingOutcome: review.allowed && canEdit && isBookingTaskOutcomeReviewable(task),
        markMissed: taskOutcome().canMarkMissed(user, task),
        requestExcuse: taskOutcome().canRequestExcuse(user, task),
        decideExcuse: taskOutcome().canDecideExcuse(user, task),
        markMistake: taskOutcome().canMarkMistake(user, task),
        delete: remove.allowed,
        readHistory: true,
        openSource: Boolean(taskSourceSummary(task)?.href)
    };
    return {
        actions,
        reasons: {
            edit: canEdit ? null : 'TASK_MUTATION_FORBIDDEN',
            save: canEdit ? null : 'TASK_MUTATION_FORBIDDEN',
            complete: canChangeStatus ? (terminal ? 'TASK_ALREADY_TERMINAL' : null) : 'TASK_MUTATION_FORBIDDEN',
            changeStatus: canChangeStatus ? (terminal ? 'TASK_ALREADY_TERMINAL' : null) : 'TASK_MUTATION_FORBIDDEN',
            reassign: actions.reassign ? null : 'TASK_REASSIGN_FORBIDDEN',
            manageCoAssignees: actions.manageCoAssignees ? null : 'TASK_REASSIGN_FORBIDDEN',
            reschedule: actions.reschedule ? null : 'TASK_RESCHEDULE_FORBIDDEN',
            manageObservers: actions.manageObservers ? null : 'TASK_OBSERVERS_FORBIDDEN',
            manageSubtasks: canEdit ? null : 'TASK_MUTATION_FORBIDDEN',
            review: review.allowed ? (actions.review ? null : 'TASK_REVIEW_REQUIRES_DONE') : review.reasonCode,
            delete: remove.reasonCode
        }
    };
}


function taskControlMeta(task = {}) {
    const value = task.controlMeta || task.control_meta || {};
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    try {
        const parsed = JSON.parse(value || '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function bookingTaskDeadline(task = {}) {
    if ((task.source_module || task.sourceModule) !== 'booking_task_rules') return null;
    const dueAt = taskControlMeta(task).bookingRule?.dueAt;
    if (typeof dueAt !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(dueAt)) return null;
    const instant = Date.parse(dueAt);
    return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
}

function withTaskDrawerContract(task = {}, user = {}, { authorReadOnly = false } = {}) {
    const source = taskSourceSummary(task);
    const controlMeta = taskControlMeta(task);
    const actionContract = taskDrawerActionContract(task, user);
    if (authorReadOnly) {
        for (const action of Object.keys(actionContract.actions)) {
            if (action === 'view' || action === 'cancel') continue;
            actionContract.actions[action] = false;
            actionContract.reasons[action] = 'TASK_MUTATION_FORBIDDEN';
        }
    }
    return {
        ...task,
        drawer: {
            contract: 'task_drawer_v1',
            actions: actionContract.actions,
            actionReasons: actionContract.reasons,
            source,
            completion: {
                reportId: task.reportId || task.report_id || controlMeta.reportId || controlMeta.report_id || null
            }
        }
    };
}

module.exports = {
    bookingTaskDeadline,
    BOOKING_OUTCOME_REVIEW_REASONS,
    isBookingTaskOutcomeReviewable,
    taskControlMeta,
    taskDrawerActionContract,
    taskSourceSummary,
    withTaskDrawerContract
};
