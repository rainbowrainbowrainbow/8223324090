'use strict';

const { isPersonalTask } = require('../js/task-mode-policy');
const { taskIsPersonalSql } = require('./taskModeSql');
const { TASK_ACTION_TYPES } = require('./taskActionConstants');
const { isRoundTestTask } = require('./locationRoundTestMode');

const TASK_AUTOMATION_POLICY_VERSION = 'task_automation_policy_v1';
const PARK_SCHEDULE_DEADLINE_SOURCE = 'park_schedule_deadline';
const MANUAL_SCHEDULE_TASK_SOURCE = 'park_schedule_manual';
const TASK_AUTOMATION_MARKER_SCOPE_VERSION = 'task_automation_marker_scope_v1';
const MACHINE_LIFECYCLE_MARKER_VERSION = 'machine_lifecycle_marker_v1_2026_08_11';
const MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING = 'strict_cancelled_booking_auto_archive_v1_2026_08_11';

const TERMINAL_STATUSES = Object.freeze(['done', 'completed', 'complete', 'cancelled', 'canceled', 'archived']);
const KPI_EXCLUDED_STATUSES = Object.freeze(['archived', 'cancelled', 'canceled']);
const PRIVATE_OR_PERSONAL = Object.freeze(['private', 'me_only', 'personal']);
const SYSTEM_ACTORS = Object.freeze(['', 'system', 'scheduler', 'kleshnya', 'rule_engine', 'task_lifecycle', 'automation', 'attendance-review-scheduler']);
const MACHINE_CREATORS = Object.freeze(['system', 'scheduler', 'kleshnya', 'rule_engine', 'task_lifecycle', 'attendance-review-scheduler']);
const MACHINE_TASK_TYPES = Object.freeze(['auto', 'auto_complete', 'recurring']);
const MACHINE_SOURCE_TYPES = Object.freeze(['booking', 'recurring', 'attendance', 'attendance_daily_review']);
const PROTECTED_SOURCE_TYPES = Object.freeze(['ai_draft', 'ai_draft_bundle', 'hermes', 'integration', 'attendance', 'attendance_daily_review']);
const INTEGRATION_SOURCE_TYPES = Object.freeze(['hermes', 'integration']);
const AI_SOURCE_TYPES = Object.freeze(['ai_draft', 'ai_draft_bundle']);
// Read the same way by JavaScript and PostgreSQL. «ai» counts only as a whole word («tasks_ai_draft_commit»):
// inside a word it is something else, like in «task_checklist_repair», which is work of a person.
const PROTECTED_MARK_PATTERN = 'attendance|hermes|integration|(^|[^a-z])ai([^a-z]|$)';
const PROTECTED_MARK_RE = new RegExp(PROTECTED_MARK_PATTERN);
const AUTOMATION_MARKER_SOURCE_TYPES = Object.freeze([
    'automation',
    'trigger',
    'booking',
    'recurring',
    'attendance',
    'attendance_daily_review',
    'hermes',
    'integration',
    'ai_draft',
    'ai_draft_bundle'
]);
const AUTOMATION_MARKER_TASK_TYPES = Object.freeze(['auto', 'auto_complete', 'recurring', 'ai_draft', 'ai_draft_bundle']);
const AUTOMATION_MARKER_CREATORS = Object.freeze([...MACHINE_CREATORS, 'automation']);
const BOOKING_TERMINAL_STATUSES = Object.freeze(['cancelled', 'canceled']);

const OWNER_ACCEPTANCE_ACTIONS = Object.freeze([
    TASK_ACTION_TYPES.ACKNOWLEDGED,
    TASK_ACTION_TYPES.COMPLETED,
    TASK_ACTION_TYPES.STATUS_CHANGED,
    TASK_ACTION_TYPES.RESCHEDULED,
    TASK_ACTION_TYPES.SNOOZED,
    TASK_ACTION_TYPES.SCHEDULED,
    TASK_ACTION_TYPES.SCHEDULE_MOVED,
    TASK_ACTION_TYPES.SCHEDULE_MANUAL_OVERRIDE,
    TASK_ACTION_TYPES.PRIORITY_CHANGED,
    TASK_ACTION_TYPES.SUBTASK_COMPLETED,
    TASK_ACTION_TYPES.URGENT_COMMITMENT_SET,
    TASK_ACTION_TYPES.COMMENTED
].filter(Boolean));

function normalize(value) {
    return String(value || '').trim().toLowerCase();
}

function numeric(value) {
    const parsed = Number(value || 0);
    return Number.isFinite(parsed) ? parsed : 0;
}

function bool(value) {
    return value === true || value === 'true' || value === 1 || value === '1';
}

function quoteSqlList(values) {
    return values.map(value => `'${String(value).replace(/'/g, "''")}'`).join(', ');
}

function listToSql(values) {
    return quoteSqlList(values);
}

function hasTypedCreator(row = {}) {
    return numeric(row.created_by_user_id) > 0;
}

function isTerminalStatus(value) {
    return TERMINAL_STATUSES.includes(normalize(value));
}

function isTerminalOrArchived(row = {}) {
    return Boolean(row.archived_at) || bool(row.archived) || isTerminalStatus(row.task_status || row.status);
}

function isPrivateOrPersonal(row = {}) {
    return PRIVATE_OR_PERSONAL.includes(normalize(row.visibility))
        || PRIVATE_OR_PERSONAL.includes(normalize(row.task_mode));
}

function isAiAssisted(row = {}) {
    const sourceType = normalize(row.source_type);
    const taskType = normalize(row.type || row.task_type || row.task_type_legacy);
    return AI_SOURCE_TYPES.includes(sourceType)
        || AI_SOURCE_TYPES.includes(taskType)
        || numeric(row.ai_bundle_count) > 0;
}

function isIntegration(row = {}) {
    const sourceType = normalize(row.source_type);
    const sourceModule = normalize(row.source_module);
    const creatorClass = normalize(row.creator_class || row.created_by_normalized || row.created_by);
    return INTEGRATION_SOURCE_TYPES.includes(sourceType)
        || INTEGRATION_SOURCE_TYPES.includes(sourceModule)
        || /hermes|integration/.test(creatorClass);
}

function isAttendance(row = {}) {
    return normalize(row.source_type) === 'attendance'
        || normalize(row.source_type) === 'attendance_daily_review'
        || normalize(row.source_module) === 'attendance';
}

function hasStrictMachineProvenance(row = {}) {
    if (hasTypedCreator(row)) return false;
    const sourceType = normalize(row.source_type);
    const taskType = normalize(row.type || row.task_type || row.task_type_legacy);
    const creator = normalize(row.creator_class || row.created_by_normalized || row.created_by);
    if (sourceType === 'booking' && creator === 'rule_engine' && MACHINE_TASK_TYPES.includes(taskType)) return true;
    if (sourceType === 'recurring' && creator === 'system' && taskType === 'recurring') return true;
    if (sourceType === 'attendance_daily_review' && creator === 'attendance-review-scheduler') return true;
    return false;
}

function protectionFlags(row = {}) {
    const flags = [];
    if (hasTypedCreator(row)) flags.push('typed_creator');
    if (isPrivateOrPersonal(row)) flags.push('private_or_personal');
    if (normalize(row.task_status || row.status) === 'in_progress' || normalize(row.workflow_state) === 'in_progress') flags.push('in_progress');
    if (numeric(row.focus_rank) > 0 || bool(row.is_focused)) flags.push('focus');
    if (bool(row.has_future_snooze) || bool(row.has_snooze)) flags.push('snooze');
    if (bool(row.human_touched)) flags.push('human_touched');
    if (numeric(row.subtask_count) > 0) flags.push('subtasks');
    if (numeric(row.dependency_count) > 0) flags.push('dependencies');
    if (numeric(row.observer_count) > 0) flags.push('observers');
    if (isAiAssisted(row)) flags.push('ai_assisted');
    if (isIntegration(row)) flags.push('integration');
    if (isAttendance(row)) flags.push('attendance');
    return flags;
}

function classifyTaskAutomation(row = {}) {
    if (isTerminalOrArchived(row) || !bool(row.active ?? true)) {
        return { classification: 'terminal_or_archived', protected: true, reason: 'terminal_or_archived' };
    }
    if (isAiAssisted(row)) return { classification: 'ambiguous_protected', protected: true, reason: 'ai_assisted' };
    if (isIntegration(row)) return { classification: 'ambiguous_protected', protected: true, reason: 'integration' };
    if (isAttendance(row)) return { classification: 'ambiguous_protected', protected: true, reason: 'attendance' };
    if (isPrivateOrPersonal(row)) return { classification: 'ambiguous_protected', protected: true, reason: 'private_or_personal' };
    if (hasTypedCreator(row)) return { classification: 'human_created', protected: true, reason: 'typed_creator' };
    const flags = protectionFlags(row);
    if (flags.length) {
        return { classification: 'ambiguous_protected', protected: true, reason: flags.join(',') };
    }
    if (hasStrictMachineProvenance(row)) {
        return bool(row.owner_accepted)
            ? { classification: 'machine_owner_accepted', protected: false, reason: 'owner_accepted' }
            : { classification: 'machine_unaccepted', protected: false, reason: 'strict_machine_unaccepted' };
    }
    const sourceType = normalize(row.source_type);
    const taskType = normalize(row.type || row.task_type || row.task_type_legacy);
    const creator = normalize(row.creator_class || row.created_by_normalized || row.created_by);
    if (
        MACHINE_SOURCE_TYPES.includes(sourceType)
        || MACHINE_TASK_TYPES.includes(taskType)
        || MACHINE_CREATORS.includes(creator)
    ) {
        return { classification: 'ambiguous_protected', protected: true, reason: 'unproven_machine_lineage' };
    }
    return { classification: 'human_created', protected: true, reason: 'manual_or_human' };
}

const BLAMELESS_OUTCOMES = Object.freeze(['excused', 'created_by_mistake']);

// «Не виконано» closes a task but keeps it in the indicators as an overdue one; an accepted reason and a
// task created by mistake leave them. See services/taskOutcome.js.
function isMissedOutcome(row = {}) {
    return normalize(row.outcome) === 'missed' && Boolean(row.archived_at);
}

function taskMissedOutcomeSql(taskAlias = 't') {
    return `(${taskAlias}.archived_at IS NOT NULL AND COALESCE(${taskAlias}.outcome, '') = 'missed')`;
}

// Status as the indicators see it: a missed task counts exactly like the open overdue task it was.
function taskKpiStatusSql(taskAlias = 't') {
    return `CASE WHEN ${taskMissedOutcomeSql(taskAlias)} THEN 'todo' ELSE COALESCE(${taskAlias}.status, 'todo') END`;
}

function isKpiExcluded(row = {}) {
    if (BLAMELESS_OUTCOMES.includes(normalize(row.outcome))) return true;
    if (isMissedOutcome(row)) return false;
    return Boolean(row.archived_at)
        || bool(row.archived)
        || KPI_EXCLUDED_STATUSES.includes(normalize(row.task_status || row.status));
}

function hasMachineSignal(row = {}) {
    const sourceType = normalize(row.source_type);
    const taskType = normalize(row.type || row.task_type || row.task_type_legacy);
    const creator = normalize(row.creator_class || row.created_by_normalized || row.created_by);
    const sourceModule = normalize(row.source_module);
    return MACHINE_CREATORS.includes(creator)
        || [...MACHINE_SOURCE_TYPES, ...PROTECTED_SOURCE_TYPES].includes(sourceType)
        || MACHINE_TASK_TYPES.includes(taskType)
        || AI_SOURCE_TYPES.includes(taskType)
        || PROTECTED_MARK_RE.test(sourceModule);
}

function hasHumanCreatedSignal(row = {}) {
    const sourceType = normalize(row.source_type);
    const taskType = normalize(row.type || row.task_type || row.task_type_legacy);
    const creator = normalize(row.creator_class || row.created_by_normalized || row.created_by);
    return hasTypedCreator(row)
        || (
            sourceType === 'manual'
            && !MACHINE_TASK_TYPES.includes(taskType)
            && !MACHINE_CREATORS.includes(creator)
        );
}


function hasAutomationMarkerScope(row = {}) {
    const sourceType = normalize(row.source_type);
    const sourceModule = normalize(row.source_module);
    const sourceEntityType = normalize(row.source_entity_type);
    const relatedEntityType = normalize(row.related_entity_type);
    const taskType = normalize(row.type || row.task_type || row.task_type_legacy);
    const creator = normalize(row.creator_class || row.created_by_normalized || row.created_by);
    return AUTOMATION_MARKER_SOURCE_TYPES.includes(sourceType)
        || AUTOMATION_MARKER_SOURCE_TYPES.includes(sourceModule)
        || AUTOMATION_MARKER_SOURCE_TYPES.includes(sourceEntityType)
        || AUTOMATION_MARKER_SOURCE_TYPES.includes(relatedEntityType)
        || AUTOMATION_MARKER_TASK_TYPES.includes(taskType)
        || AUTOMATION_MARKER_CREATORS.includes(creator)
        || bool(row.has_template_id)
        || numeric(row.template_id) > 0;
}

function isParkScheduleDeadlineTask(row) {
    const automatic = row.source_module === PARK_SCHEDULE_DEADLINE_SOURCE && row.source_type === 'recurring'
        && row.created_by === 'system' && !hasTypedCreator(row);
    const manual = row.source_module === MANUAL_SCHEDULE_TASK_SOURCE && row.source_type === 'manual' && hasTypedCreator(row);
    return row.business_context === 'event_genix' && (automatic || manual)
        && numeric(row.owner_user_id) > 0 && Boolean(row.deadline);
}

function classifyTaskKpiEligibility(row = {}, now = Date.now()) {
    if (isKpiExcluded(row)) {
        return { eligible: false, classification: 'terminal_excluded', reason: 'archived_or_cancelled' };
    }
    if (isPersonalTask(row) || PRIVATE_OR_PERSONAL.includes(normalize(row.visibility))) {
        return { eligible: false, classification: 'ambiguous_excluded', reason: 'private_or_personal' };
    }
    if (isAiAssisted(row)) {
        return { eligible: false, classification: 'ambiguous_excluded', reason: 'ai_assisted' };
    }
    if (isIntegration(row)) {
        return { eligible: false, classification: 'ambiguous_excluded', reason: 'integration' };
    }
    if (isAttendance(row)) {
        return { eligible: false, classification: 'ambiguous_excluded', reason: 'attendance' };
    }
    if (isParkScheduleDeadlineTask(row)) {
        const completed = ['done', 'completed', 'complete'].includes(normalize(row.task_status || row.status));
        return completed || new Date(row.deadline).getTime() < now
            ? { eligible: true, classification: 'schedule_deadline', reason: 'assigned_schedule_task' }
            : { eligible: false, classification: 'schedule_deadline_pending', reason: 'deadline_not_passed' };
    }
    if (hasMachineSignal(row)) {
        if (bool(row.owner_accepted || row.ownerAccepted || row.has_owner_acceptance)) {
            return { eligible: true, classification: 'machine_owner_accepted', reason: 'owner_action_history' };
        }
        return { eligible: false, classification: 'machine_unaccepted', reason: 'missing_owner_action_history' };
    }
    if (hasHumanCreatedSignal(row)) {
        return { eligible: true, classification: 'human_created', reason: 'human_created' };
    }
    return { eligible: false, classification: 'ambiguous_excluded', reason: 'ambiguous_provenance' };
}

function taskTerminalExclusionSql(taskAlias = 't') {
    return `(
        COALESCE(${taskAlias}.outcome, '') IN (${listToSql(BLAMELESS_OUTCOMES)})
        OR (NOT ${taskMissedOutcomeSql(taskAlias)} AND (
            ${taskAlias}.archived_at IS NOT NULL
            OR LOWER(COALESCE(${taskAlias}.status, 'todo')) IN (${listToSql(KPI_EXCLUDED_STATUSES)})
        ))
    )`;
}

function taskMachineSignalSql(taskAlias = 't') {
    return `(
        LOWER(COALESCE(${taskAlias}.created_by, '')) IN (${listToSql(MACHINE_CREATORS)})
        OR LOWER(COALESCE(${taskAlias}.source_type, '')) IN (${listToSql([...MACHINE_SOURCE_TYPES, ...PROTECTED_SOURCE_TYPES])})
        OR LOWER(COALESCE(${taskAlias}.type, '')) IN (${listToSql(MACHINE_TASK_TYPES)})
        OR LOWER(COALESCE(${taskAlias}.type, '')) IN (${listToSql(AI_SOURCE_TYPES)})
        OR LOWER(COALESCE(${taskAlias}.source_module, '')) ~ '${PROTECTED_MARK_PATTERN}'
        OR LOWER(COALESCE(${taskAlias}.source_entity_type, '')) ~ '${PROTECTED_MARK_PATTERN}'
        OR LOWER(COALESCE(${taskAlias}.related_entity_type, '')) ~ '${PROTECTED_MARK_PATTERN}'
    )`;
}

// Display provenance is independent of archive eligibility and human activity.
function taskAutomaticOriginSql(taskAlias = 't') {
    const source = `LOWER(COALESCE(${taskAlias}.source_type, ''))`;
    const type = `LOWER(COALESCE(${taskAlias}.type, ''))`;
    return `(
        COALESCE(${taskAlias}.created_by_user_id, 0) = 0
        AND ${source} NOT IN (${listToSql(AI_SOURCE_TYPES)})
        AND ${type} NOT IN (${listToSql(AI_SOURCE_TYPES)})
        AND (
            (${taskAlias}.control_meta #>> '{automationProvenance,policyVersion}' = '${TASK_AUTOMATION_POLICY_VERSION}'
             AND ${taskAlias}.control_meta #>> '{automationProvenance,serviceOwned}' = 'true')
            OR ${type} IN (${listToSql(MACHINE_TASK_TYPES)})
            OR LOWER(COALESCE(${taskAlias}.created_by, '')) IN (${listToSql(AUTOMATION_MARKER_CREATORS)})
        )
    ) IS TRUE`;
}

function taskProtectedKpiSignalSql(taskAlias = 't') {
    return `(
        LOWER(COALESCE(${taskAlias}.visibility, '')) IN (${listToSql(PRIVATE_OR_PERSONAL)})
        OR ${taskIsPersonalSql(taskAlias)}
        OR LOWER(COALESCE(${taskAlias}.source_type, '')) IN (${listToSql(PROTECTED_SOURCE_TYPES)})
        OR LOWER(COALESCE(${taskAlias}.type, '')) IN (${listToSql([...AI_SOURCE_TYPES, 'attendance', 'attendance_daily_review'])})
        OR LOWER(COALESCE(${taskAlias}.source_module, '')) ~ '${PROTECTED_MARK_PATTERN}'
        OR LOWER(COALESCE(${taskAlias}.source_entity_type, '')) ~ '${PROTECTED_MARK_PATTERN}'
        OR LOWER(COALESCE(${taskAlias}.related_entity_type, '')) ~ '${PROTECTED_MARK_PATTERN}'
    )`;
}


function taskHumanCreatedSql(taskAlias = 't') {
    return `(
        COALESCE(${taskAlias}.created_by_user_id, 0) > 0
        OR (
            LOWER(COALESCE(${taskAlias}.source_type, '')) = 'manual'
            AND LOWER(COALESCE(${taskAlias}.type, '')) NOT IN (${listToSql(MACHINE_TASK_TYPES)})
            AND LOWER(COALESCE(${taskAlias}.created_by, '')) NOT IN (${listToSql(MACHINE_CREATORS)})
        )
    )`;
}

function taskOwnerAcceptedSql(taskAlias = 't', historyAlias = 'task_owner_acceptance_history') {
    return `EXISTS (
        SELECT 1
        FROM task_action_history ${historyAlias}
        WHERE ${historyAlias}.task_id = ${taskAlias}.id
          AND ${historyAlias}.actor_user_id = ${taskAlias}.owner_user_id
          AND ${historyAlias}.actor_user_id IS NOT NULL
          AND ${historyAlias}.action_type IN (${listToSql(OWNER_ACCEPTANCE_ACTIONS)})
        LIMIT 1
    )`;
}

function taskParkScheduleDeadlineSql(taskAlias = 't') {
    return `COALESCE((
        ${taskAlias}.business_context = 'event_genix'
        AND (
            (${taskAlias}.source_module = '${PARK_SCHEDULE_DEADLINE_SOURCE}' AND ${taskAlias}.source_type = 'recurring'
                AND ${taskAlias}.created_by = 'system' AND COALESCE(${taskAlias}.created_by_user_id, 0) = 0)
            OR (${taskAlias}.source_module = '${MANUAL_SCHEDULE_TASK_SOURCE}' AND ${taskAlias}.source_type = 'manual'
                AND COALESCE(${taskAlias}.created_by_user_id, 0) > 0)
        )
        AND COALESCE(${taskAlias}.owner_user_id, 0) > 0
        AND ${taskAlias}.deadline IS NOT NULL
    ), FALSE)`;
}

function taskKpiEligibleSql(taskAlias = 't') {
    return `(
        NOT ${taskTerminalExclusionSql(taskAlias)}
        AND NOT ${taskProtectedKpiSignalSql(taskAlias)}
        AND CASE WHEN ${taskParkScheduleDeadlineSql(taskAlias)} THEN (
            ${taskCompletedSql(taskAlias)} OR ${taskAlias}.deadline < (NOW() AT TIME ZONE 'UTC')
        ) ELSE (
            (NOT ${taskMachineSignalSql(taskAlias)} AND ${taskHumanCreatedSql(taskAlias)})
            OR (${taskMachineSignalSql(taskAlias)} AND ${taskOwnerAcceptedSql(taskAlias)})
        ) END
    )`;
}

function taskCompletedSql(taskAlias = 't') {
    return `LOWER(COALESCE(${taskAlias}.status, 'todo')) IN ('done', 'completed', 'complete')`;
}

function taskActiveWorkSql(taskAlias = 't') {
    return `(
        ${taskAlias}.archived_at IS NULL
        AND LOWER(COALESCE(${taskAlias}.status, 'todo')) NOT IN ('done', 'completed', 'complete', 'cancelled', 'canceled', 'archived')
    )`;
}

const CALENDAR_DATE_TEXT_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

// True only for a real calendar day such as 2026-02-28 (never 2026-02-31).
function isCalendarDateText(value) {
    const match = typeof value === 'string' ? CALENDAR_DATE_TEXT_RE.exec(value) : null;
    if (!match) return false;
    const [year, month, day] = match.slice(1).map(Number);
    if (year < 1 || month < 1 || month > 12 || day < 1) return false;
    return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// Casts a YYYY-MM-DD text expression to DATE, or NULL when it is not a real
// calendar day. The nested CASE keeps PostgreSQL from evaluating the cast for
// values such as 2026-02-31, which would abort the whole statement.
function taskSafeDateSql(textSql) {
    return `CASE WHEN (${textSql}) ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
            AND SUBSTRING((${textSql}) FROM 1 FOR 4) <> '0000'
        THEN CASE WHEN SUBSTRING((${textSql}) FROM 9 FOR 2)::int <= EXTRACT(DAY FROM (
                make_date(SUBSTRING((${textSql}) FROM 1 FOR 4)::int, SUBSTRING((${textSql}) FROM 6 FOR 2)::int, 1)
                + INTERVAL '1 month - 1 day'))
            THEN (${textSql})::date END END`;
}

function taskPeriodStartSql(taskAlias = 't') {
    return taskSafeDateSql(`${taskAlias}.date`);
}

function taskPeriodEndSql(taskAlias = 't') {
    return `CASE WHEN ${taskAlias}.active_until >= (${taskPeriodStartSql(taskAlias)}) THEN ${taskAlias}.active_until END`;
}

function taskPeriodDeadlineSql(taskAlias = 't') {
    return `(((${taskPeriodEndSql(taskAlias)}) + 1)::timestamp AT TIME ZONE 'Europe/Kyiv') - INTERVAL '1 millisecond'`;
}

function taskWorkloadDateSql(taskAlias = 't', todaySql = "(NOW() AT TIME ZONE 'Europe/Kyiv')::date") {
    return `CASE WHEN (${taskPeriodEndSql(taskAlias)}) IS NOT NULL
        THEN LEAST(${taskAlias}.active_until, GREATEST((${taskPeriodStartSql(taskAlias)}), ${todaySql}))
        ELSE COALESCE(
        (${taskAlias}.scheduled_start_at AT TIME ZONE 'Europe/Kyiv')::date,
        (${taskAlias}.snoozed_until AT TIME ZONE 'Europe/Kyiv')::date,
        ${taskSafeDateSql(`LEFT(${taskAlias}.date, 10)`)},
        (${taskAlias}.deadline AT TIME ZONE 'Europe/Kyiv')::date,
        (${taskAlias}.remind_at AT TIME ZONE 'Europe/Kyiv')::date
    ) END`;
}

// Overdue by the task's own day: the last day for a period, otherwise its date or due time.
function taskWorkloadOverdueSql(taskAlias = 't', todaySql = "(NOW() AT TIME ZONE 'Europe/Kyiv')::date") {
    return `(${taskWorkloadDateSql(taskAlias, todaySql)}) < ${todaySql}`;
}

function taskCanonicalOverdueSql(taskAlias = 't', todaySql = "(NOW() AT TIME ZONE 'Europe/Kyiv')::date") {
    return `(
        ${taskActiveWorkSql(taskAlias)}
        AND ${taskKpiEligibleSql(taskAlias)}
        AND NOT (${taskAlias}.snoozed_until IS NOT NULL AND ${taskAlias}.snoozed_until > NOW())
        AND ${taskWorkloadDateSql(taskAlias)} IS NOT NULL
        AND ${taskWorkloadDateSql(taskAlias, todaySql)} < ${todaySql}
    )`;
}

function taskHumanTouchSql(taskAlias = 't', options = {}) {
    const logAlias = options.logAlias || 'tl';
    const historyAlias = options.historyAlias || 'tah';
    const checks = [];
    if (options.includeTaskLogs !== false) {
        checks.push(`EXISTS (
            SELECT 1
            FROM task_logs ${logAlias}
            WHERE ${logAlias}.task_id = ${taskAlias}.id
              AND LOWER(COALESCE(${logAlias}.actor, '')) NOT IN (${listToSql(SYSTEM_ACTORS)})
            LIMIT 1
        )`);
    }
    if (options.includeTaskActionHistory !== false) {
        checks.push(`EXISTS (
            SELECT 1
            FROM task_action_history ${historyAlias}
            WHERE ${historyAlias}.task_id = ${taskAlias}.id
              AND (
                  ${historyAlias}.actor_user_id IS NOT NULL
                  OR LOWER(COALESCE(${historyAlias}.actor_name_snapshot, '')) NOT IN (${listToSql(SYSTEM_ACTORS)})
              )
            LIMIT 1
        )`);
    }
    return checks.length ? `(${checks.join('\n        OR ')})` : 'FALSE';
}

function buildMachineTaskControlMetaPatch(source, details = {}) {
    const patch = {
        automationProvenance: {
            policyVersion: TASK_AUTOMATION_POLICY_VERSION,
            source,
            serviceOwned: true,
            triggerActor: details.triggerActor || null,
            ruleCode: details.ruleCode || null,
            ruleId: details.ruleId || null,
            eventId: details.eventId || null
        }
    };

    patch.machineLifecycle = {
        markerVersion: MACHINE_LIFECYCLE_MARKER_VERSION,
        serviceOwned: true,
        source,
        autoArchivePolicy: details.lifecycleAutoArchivePolicy || null
    };

    return patch;
}

function isTrustedCancelledBookingAutoArchiveMarked(row = {}) {
    const controlMeta = row.control_meta || row.controlMeta || {};
    const lifecycle = controlMeta.machineLifecycle || {};
    return lifecycle.markerVersion === MACHINE_LIFECYCLE_MARKER_VERSION
        && lifecycle.serviceOwned === true
        && lifecycle.autoArchivePolicy === MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING;
}

// Historical checklist rows are evidence of human work. Keep this guard while
// these rows exist; retiring the checklist UI must not widen archive eligibility.
function historicalTaskWorkSql(taskAlias = 't') {
    return `EXISTS (SELECT 1 FROM task_subtasks history WHERE history.task_id = ${taskAlias}.id)`;
}

const TASK_OUTCOME_COLUMNS = Object.freeze([
    'outcome', 'outcome_at', 'outcome_by_user_id', 'outcome_reason',
    'excuse_requested_at', 'excuse_requested_by_user_id', 'excuse_reason',
    'excuse_decision', 'excuse_decided_at', 'excuse_decided_by_user_id'
]);

/** SET list for a new owner: an excuse or its outcome belongs to the person who had the task. */
function taskOutcomeOwnerChangeSql(nextOwnerParam) {
    return TASK_OUTCOME_COLUMNS
        .map(column => `${column} = CASE WHEN owner_user_id IS DISTINCT FROM ${nextOwnerParam}::integer THEN NULL ELSE ${column} END`)
        .join(', ');
}

const CLOSED_TASK_HANDOVER = Object.freeze({ code: 'TASK_CLOSED_HANDOVER', message: 'Спершу відкрий задачу знову', statusCode: 409 });

/** The result of a closed task belongs to the person who had it, so nobody else may receive that task. */
function assertTaskOpenForHandover(task) {
    if (isRoundTestTask(task)) {
        throw Object.assign(new Error('Це тестова задача обходу: передати її іншій людині не можна'),
            { code: 'ROUND_TEST_TASK', statusCode: 409 });
    }
    if (isTerminalOrArchived(task)) throw Object.assign(new Error(CLOSED_TASK_HANDOVER.message), CLOSED_TASK_HANDOVER);
}

/**
 * A person closed this automatic task with a recorded result, so automation must not make a copy of it.
 * Another day of the event is new work, unless the task itself was a mistake. The task's own date may have been
 * moved by hand, so the day of the event is kept in control_meta.eventDate; older tasks have only their date.
 * Automation that archives a task writes its own archive reason, and such a task may be replaced.
 */
function isDecidedTaskForDate(task, date) {
    const decided = Boolean(task.outcome) && isTerminalOrArchived(task)
        && /^task_(missed|excused|created_by_mistake)$/.test(task.archive_reason || '');
    return decided && (task.outcome === 'created_by_mistake' || (task.control_meta?.eventDate || task.date) === date);
}

module.exports = {
    CLOSED_TASK_HANDOVER,
    TASK_OUTCOME_COLUMNS,
    assertTaskOpenForHandover,
    historicalTaskWorkSql,
    BOOKING_TERMINAL_STATUSES,
    MACHINE_CREATORS,
    MACHINE_AUTO_ARCHIVE_POLICY_CANCELLED_BOOKING,
    MACHINE_LIFECYCLE_MARKER_VERSION,
    MACHINE_SOURCE_TYPES,
    MACHINE_TASK_TYPES,
    OWNER_ACCEPTANCE_ACTIONS,
    PARK_SCHEDULE_DEADLINE_SOURCE,
    MANUAL_SCHEDULE_TASK_SOURCE,
    taskParkScheduleDeadlineSql,
    PRIVATE_OR_PERSONAL,
    SYSTEM_ACTORS,
    TASK_AUTOMATION_POLICY_VERSION,
    TASK_AUTOMATION_MARKER_SCOPE_VERSION,
    TERMINAL_STATUSES,
    bool,
    buildMachineTaskControlMetaPatch,
    classifyTaskAutomation,
    classifyTaskKpiEligibility,
    hasAutomationMarkerScope,
    hasStrictMachineProvenance,
    isAiAssisted,
    isAttendance,
    isDecidedTaskForDate,
    isIntegration,
    isPrivateOrPersonal,
    isTerminalOrArchived,
    isTerminalStatus,
    isTrustedCancelledBookingAutoArchiveMarked,
    normalize,
    numeric,
    protectionFlags,
    taskActiveWorkSql,
    taskAutomaticOriginSql,
    taskCanonicalOverdueSql,
    taskCompletedSql,
    taskHumanCreatedSql,
    taskHumanTouchSql,
    taskKpiEligibleSql,
    taskKpiStatusSql,
    taskMachineSignalSql,
    taskOutcomeOwnerChangeSql,
    taskOwnerAcceptedSql,
    taskProtectedKpiSignalSql,
    taskTerminalExclusionSql,
    isCalendarDateText,
    taskPeriodDeadlineSql,
    taskPeriodEndSql,
    taskPeriodStartSql,
    taskSafeDateSql,
    taskWorkloadDateSql,
    taskWorkloadOverdueSql
};
