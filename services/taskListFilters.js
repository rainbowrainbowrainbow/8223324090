'use strict';

// Filter values the Task Center page offers and the server understands.
// js/tasks-page.js keeps the same lists; tests/task-list-filters.test.js compares both sides.
const { taskActiveWorkSql, taskAutomaticOriginSql } = require('./taskAutomationPolicy');

const TERMINAL_STATUSES = Object.freeze(['done', 'archived', 'cancelled']);
const STORED_STATUSES = Object.freeze(['todo', 'in_progress', 'done', 'archived', 'cancelled', 'overdue']);
// Not values of tasks.status: the page shows them as statuses, the data lives in the workflow fields.
const WORKFLOW_STATUSES = Object.freeze(['waiting', 'scheduled']);
const LIST_SCOPES = Object.freeze(['private', 'waiting', 'idea']);
const SOURCE_ALIASES = Object.freeze({
    booking: Object.freeze(['booking', 'booking_task_rules', 'booking_day_task_rules', 'banquet_deposit']),
    lead: Object.freeze(['lead', 'omni_lead_followup']),
    customer: Object.freeze(['customer', 'conversation_reply', 'inbox_reply']),
    event: Object.freeze(['event', 'afisha']),
    order: Object.freeze(['order', 'orders']),
    hr: Object.freeze(['hr', 'hr_shift', 'hr_onboarding', 'onboarding', 'attendance_review']),
    finance: Object.freeze(['finance'])
});
const LIST_SOURCES = Object.freeze(['manual', ...Object.keys(SOURCE_ALIASES), 'automation']);

function parseTaskStatusFilter(value, storedStatuses = STORED_STATUSES) {
    const requested = [...new Set(String(value || '').split(',').map(item => item.trim()).filter(Boolean))];
    const stored = requested.filter(item => storedStatuses.includes(item));
    const workflow = requested.filter(item => WORKFLOW_STATUSES.includes(item));
    return {
        stored,
        workflow,
        onlyTerminal: stored.length > 0 && !workflow.length && stored.every(item => TERMINAL_STATUSES.includes(item))
    };
}

function waitingTaskSql(alias = 't') {
    return `(COALESCE(${alias}.workflow_state, '') = 'waiting' OR COALESCE(${alias}.task_kind, 'action') = 'waiting')`;
}

function addTaskStatusFilter(conditions, params, { stored = [], workflow = [] } = {}, alias = 't') {
    const parts = [];
    if (stored.length) {
        params.push(stored);
        parts.push(`COALESCE(${alias}.status, 'todo') = ANY($${params.length}::text[])`);
    }
    if (workflow.includes('waiting')) parts.push(`(${taskActiveWorkSql(alias)} AND ${waitingTaskSql(alias)})`);
    if (workflow.includes('scheduled')) {
        parts.push(`(${taskActiveWorkSql(alias)} AND (COALESCE(${alias}.workflow_state, '') = 'scheduled' OR ${alias}.scheduled_start_at IS NOT NULL))`);
    }
    if (parts.length) conditions.push(`(${parts.join(' OR ')})`);
}

function addTaskScopeFilter(conditions, scope, alias = 't') {
    if (scope === 'private') {
        conditions.push(`(COALESCE(${alias}.visibility, '') = 'private' OR COALESCE(${alias}.task_mode, '') = 'private')`);
    }
    if (scope === 'waiting') conditions.push(waitingTaskSql(alias));
    if (scope === 'idea') conditions.push(`COALESCE(${alias}.task_kind, 'action') = 'idea'`);
}

function addTaskSourceFilter(conditions, params, value, alias = 't') {
    const source = String(value || '').trim().toLowerCase().slice(0, 80);
    if (!source) return;
    if (source === 'automation') {
        conditions.push(taskAutomaticOriginSql(alias));
        return;
    }
    if (source === 'manual') {
        conditions.push(`(NOT ${taskAutomaticOriginSql(alias)} AND LOWER(COALESCE(${alias}.source_type, '')) IN ('', 'manual'))`);
        return;
    }
    params.push(SOURCE_ALIASES[source] || [source]);
    const match = ['source_type', 'source_module', 'source_entity_type', 'related_entity_type']
        .map(column => `LOWER(COALESCE(${alias}.${column}, '')) = ANY($${params.length}::text[])`);
    conditions.push(`(${match.join(' OR ')})`);
}

module.exports = {
    LIST_SCOPES,
    LIST_SOURCES,
    SOURCE_ALIASES,
    STORED_STATUSES,
    WORKFLOW_STATUSES,
    addTaskScopeFilter,
    addTaskSourceFilter,
    addTaskStatusFilter,
    parseTaskStatusFilter
};
