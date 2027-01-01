'use strict';

const { taskPeriodWorkloadDate } = require('./taskPeriod');

const {
    canMutateTask,
    canReassignTask,
    canRescheduleTask,
    normalizeUserId
} = require('./taskPolicy');
const { buildTaskPersonalQuery } = require('./taskPersonalScope');
const { buildParkScheduleSupervisorMatch } = require('./parkScheduleTaskControl');
const { getPermissions } = require('../config/roles');
const {
    attachTaskSchedule,
    canonicalTaskOrderSql,
    dateOnly: taskKyivDateOnly
} = require('./taskScheduling');
const { normalizeTaskPayload: normalizeTaskContractPayload } = require('./taskContract');
const { TASK_SUBSTITUTION_SELECT } = require('./taskSubstitutionReadModel');

const { deriveTaskIntelligence } = require('./taskIntelligence');
const {
    buildPostponementExplanation,
    normalizePostponementCount,
    postponementAttentionLevel
} = require('./taskPostponementPolicy');
const {
    appendTaskBusinessScopeSql,
    taskBusinessScopeMeta
} = require('./taskBusinessScope');
const {
    normalizeCompletionHistoryLimit,
    queryTaskCompletionHistoryPage
} = require('./taskCompletionHistory');
const { loadTaskClassifications } = require('./myDayTaxonomy');
const { loadTaskDependencyStates } = require('./taskDependencies');
const {
    loadTaskTimeTotals,
    loadTaskTimeTotalsForDate
} = require('./myDayTimeTracking');
const { listLatestTaskPostponementEvents } = require('./taskActionHistory');

const { PARK_SCHEDULE_DEADLINE_SOURCE, taskWorkloadDateSql, taskAutomaticOriginSql, taskSafeDateSql } = require('./taskAutomationPolicy');

const DEFAULT_TASK_CABINET_PLANNING_ROW_LIMIT = 260;
const MAX_TASK_CABINET_PLANNING_ROW_LIMIT = 500;
const DEFAULT_TASK_CABINET_BUCKET_PAGE_LIMIT = 80;
const MAX_TASK_CABINET_BUCKET_PAGE_LIMIT = 200;
const DEFAULT_TASK_CABINET_COMPLETED_TODAY_LIMIT = 120;
const TASK_CABINET_PLANNING_BUCKETS = Object.freeze([
    'overdue',
    'today',
    'tomorrow',
    'dayAfterTomorrow',
    'plusThreeDays',
    'monthEnd',
    'noDate',
    'future',
    'focusDate'
]);
const TASK_CABINET_PAGE_BUCKETS = Object.freeze([
    ...TASK_CABINET_PLANNING_BUCKETS,
    'control',
    'controlCompleted',
    'completedToday',
    'completedHistory'
]);

function workflowFromStatus(status = 'todo') {
    if (status === 'done') return 'done';
    if (status === 'archived') return 'archived';
    if (status === 'in_progress') return 'in_progress';
    return 'todo';
}

function taskPriorityOrderSql(alias = 't') {
    return `CASE ${alias}.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 WHEN 'low' THEN 3 ELSE 2 END`;
}

function taskDateOnly(value) {
    return taskKyivDateOnly(value);
}

function taskWorkloadDate(task = {}, today = todayKyivDate()) {
    const legacyDate = taskDateOnly(
        task.workload_date || task.scheduledStartAt ||
        task.scheduled_start_at ||
        task.schedule?.startAt ||
        task.snoozedUntil ||
        task.snoozed_until ||
        task.date ||
        task.deadline ||
        task.remindAt ||
        task.remind_at
    );
    return taskPeriodWorkloadDate(task, legacyDate, today);
}

function taskPlanningAudienceSql(personalQuery, options) {
    if (options.automaticOnly) return `AND ${personalQuery.owner} AND ${taskAutomaticOriginSql('t')}`;
    return options.excludeControlFromPlanning
        ? `AND (NOT ${personalQuery.control} OR (${personalQuery.owner} OR ${personalQuery.participant}) IS TRUE)`
        : '';
}

// Automatic tasks stay out of My Day unless the owner must act on them:
// booking day rules, the Park "set the schedule" deadline task and the catalog reprint.
function taskMyDayWorkSql(personalQuery) {
    return `(NOT ${taskAutomaticOriginSql('t')}
        OR (t.source_module IN ('booking_day_task_rules', '${PARK_SCHEDULE_DEADLINE_SOURCE}', 'catalogs') AND ${personalQuery.owner}))`;
}

// The cabinet computes "today" once per request; every workload date in it uses that day.
function kyivDateLiteralSql(dateText) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateText))) throw new Error('Invalid cabinet date');
    return `'${dateText}'::date`;
}

function todayKyivDate(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(now);
    const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${map.year}-${map.month}-${map.day}`;
}

function addDays(dateText, days) {
    const d = new Date(`${dateText}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

function monthEndDate(dateText) {
    const d = new Date(`${dateText}T12:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + 1, 0);
    return d.toISOString().slice(0, 10);
}

function normalizeTaskCabinetFocusDate(value) {
    const raw = Array.isArray(value) ? value[0] : value;
    const text = String(raw || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return '';
    const parsed = new Date(`${text}T12:00:00Z`);
    if (Number.isNaN(parsed.getTime())) return '';
    return parsed.toISOString().slice(0, 10) === text ? text : '';
}

function normalizeTaskCabinetPlanningLimit(value) {
    const numeric = Number(value);
    if (!Number.isInteger(numeric) || numeric <= 0) return DEFAULT_TASK_CABINET_PLANNING_ROW_LIMIT;
    return Math.min(numeric, MAX_TASK_CABINET_PLANNING_ROW_LIMIT);
}

function normalizeTaskCabinetBucketLimit(value, fallback = DEFAULT_TASK_CABINET_BUCKET_PAGE_LIMIT) {
    const numeric = Number(value);
    if (!Number.isInteger(numeric) || numeric <= 0) return fallback;
    return Math.min(numeric, MAX_TASK_CABINET_BUCKET_PAGE_LIMIT);
}

function normalizeTaskCabinetBucketOffset(value) {
    const numeric = Number(value);
    if (!Number.isInteger(numeric) || numeric <= 0) return 0;
    return Number.isSafeInteger(numeric) ? numeric : 0;
}

function normalizeTaskCabinetBucket(value) {
    const text = String(Array.isArray(value) ? value[0] : value || '').trim();
    if (!text) return '';
    return TASK_CABINET_PAGE_BUCKETS.includes(text) ? text : '';
}

function projectionRowTaskId(row = {}) {
    const id = Number(row.id || row.task_id || row.taskId);
    return Number.isInteger(id) && id > 0 ? id : 0;
}

function uniqueTaskIdsFromRows(rows = []) {
    return [...new Set((Array.isArray(rows) ? rows : [])
        .map(projectionRowTaskId)
        .filter(id => Number.isInteger(id) && id > 0))];
}

function taskCabinetPageCursor(bucket, offset, returned, total, limit) {
    const nextOffset = Number(offset || 0) + Number(returned || 0);
    if (!Number.isInteger(total) || nextOffset >= total) return null;
    return {
        bucket,
        offset: nextOffset,
        limit
    };
}

function taskCabinetBucketPageMeta(bucket, { total = 0, returned = 0, offset = 0, limit = DEFAULT_TASK_CABINET_BUCKET_PAGE_LIMIT } = {}) {
    const normalizedTotal = Math.max(0, Number(total || 0));
    const normalizedReturned = Math.max(0, Number(returned || 0));
    const normalizedOffset = Math.max(0, Number(offset || 0));
    const normalizedLimit = normalizeTaskCabinetBucketLimit(limit);
    const hasMore = normalizedOffset + normalizedReturned < normalizedTotal;
    return {
        bucket,
        total: normalizedTotal,
        returned: normalizedReturned,
        offset: normalizedOffset,
        limit: normalizedLimit,
        hasMore,
        isPartial: hasMore || normalizedOffset > 0,
        nextCursor: taskCabinetPageCursor(bucket, normalizedOffset, normalizedReturned, normalizedTotal, normalizedLimit)
    };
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

function taskProjectionUniqueKey(task = {}, fallback = '') {
    return task.id || task.taskId || task.task_id || fallback;
}

function buildTaskCabinetPlanningProjection(rows = [], calendar = {}, now = new Date()) {
    const planning = {
        all: [],
        overdue: [],
        today: [],
        tomorrow: [],
        dayAfterTomorrow: [],
        plusThreeDays: [],
        monthEnd: [],
        noDate: [],
        future: [],
        focusDate: []
    };
    const seen = new Set();
    rows.forEach((task, index) => {
        if (isTaskDeferred(task, now)) return;
        const key = taskProjectionUniqueKey(task, `planning:${index}`);
        if (seen.has(key)) return;
        seen.add(key);
        planning.all.push(task);
        const dueDate = taskWorkloadDate(task, calendar.today || todayKyivDate(now));
        if (!dueDate) {
            planning.noDate.push(task);
            return;
        }
        if (calendar.today && dueDate < calendar.today) planning.overdue.push(task);
        if (dueDate === calendar.today) planning.today.push(task);
        if (calendar.today && dueDate > calendar.today && (!calendar.planningEnd || dueDate <= calendar.planningEnd)) planning.future.push(task);
        if (calendar.focusDate && taskPeriodWorkloadDate(task, dueDate, calendar.focusDate) === calendar.focusDate) planning.focusDate.push(task);
        if (dueDate === calendar.tomorrow) planning.tomorrow.push(task);
        if (dueDate === calendar.dayAfterTomorrow) planning.dayAfterTomorrow.push(task);
        if (dueDate === calendar.plusThreeDays) planning.plusThreeDays.push(task);
        if (dueDate === calendar.monthEnd) planning.monthEnd.push(task);
    });
    return planning;
}

const normalizeTaskPayload = normalizeTaskContractPayload;

function defaultTaskPreferences(userId) {
    return {
        id: null,
        user_id: userId,
        focus_limit: 3,
        digest_mode: 'important_only',
        default_task_mode: 'personal',
        default_privacy: 'me_only',
        show_private_in_tasks_page: false,
        enable_telegram_reminders: true,
        enable_evening_review: true,
        task_sound_enabled: true,
        task_sound_volume: 0.4,
        task_sound_theme: 'subtle',
        saved_task_views: [],
        saved_task_views_revision: 0,
        created_at: null,
        updated_at: null
    };
}

async function ensureTaskPreferences(queryable, userId) {
    const result = await queryable.query(
        `INSERT INTO task_user_preferences (user_id)
         VALUES ($1)
         ON CONFLICT (user_id) DO UPDATE SET updated_at = task_user_preferences.updated_at
         RETURNING *`,
        [userId]
    );
    return result.rows[0] || defaultTaskPreferences(userId);
}

async function readTaskPreferences(queryable, userId) {
    const result = await queryable.query(
        `SELECT *
         FROM task_user_preferences
         WHERE user_id = $1
         LIMIT 1`,
        [userId]
    );
    return result.rows[0] || defaultTaskPreferences(userId);
}

async function taskPreferencesForProjection(queryable, userId, options = {}) {
    return options.ensurePreferences === false
        ? readTaskPreferences(queryable, userId)
        : ensureTaskPreferences(queryable, userId);
}

async function normalizeTaskCabinetRows(queryable, user, userId, rows = [], today, includeLegacyMetadata = true) {
    const sourceRows = Array.isArray(rows) ? rows : [];
    const ids = uniqueTaskIdsFromRows(sourceRows);
    const myDayClassificationsByTaskId = includeLegacyMetadata ? await loadTaskClassifications(queryable, userId, ids) : new Map();
    const dependencyStatesByTaskId = await loadTaskDependencyStates(queryable, ids);
    const taskTimeTotalsByTaskId = includeLegacyMetadata ? await loadTaskTimeTotals(queryable, userId, ids) : new Map();
    const taskTimeTotalsTodayByTaskId = includeLegacyMetadata ? await loadTaskTimeTotalsForDate(queryable, userId, ids, today) : new Map();
    const explanationTaskIds = [...new Set(sourceRows
        .filter(row => normalizePostponementCount(row.postponement_count ?? row.postponementCount) > 0)
        .map(projectionRowTaskId)
        .filter(id => Number.isInteger(id) && id > 0))];
    const postponementEventsByTaskId = await listLatestTaskPostponementEvents(explanationTaskIds, {
        pool: queryable
    });
    return sourceRows.map(row => {
        const taskId = projectionRowTaskId(row);
        const dependencyState = dependencyStatesByTaskId.get(taskId);
        const completedParentToday = String(row.status || row.workflowState || row.workflow_state || '').toLowerCase() === 'done'
            && row.completed_at
            && taskDateOnly(row.completed_at) === today;
        const completedTodayKind = completedParentToday ? 'task' : 'none';
        const task = normalizeTaskPayload({
            ...row,
            dependency_count: dependencyState?.dependencyCount || 0,
            open_dependency_count: dependencyState?.openDependencyCount || 0,
            blocked_by_titles: dependencyState?.blockedByTitles || null,
            dependencies: dependencyState?.dependencies || []
        }, { postponementEvent: postponementEventsByTaskId.get(taskId) || null, user });
        return {
            ...task,
            actualSeconds: taskTimeTotalsByTaskId.get(taskId) || 0,
            actualSecondsToday: taskTimeTotalsTodayByTaskId.get(taskId) || 0,
            completedParentToday,
            completedTodayKind,
            myDay: myDayClassificationsByTaskId.get(taskId) || { direction: null, impacts: [] }
        };
    });
}

function mapNormalizedRowsById(rows = []) {
    const map = new Map();
    (Array.isArray(rows) ? rows : []).forEach(row => {
        const id = projectionRowTaskId(row);
        if (id && !map.has(id)) map.set(id, row);
    });
    return map;
}

function rowsFromMap(sourceRows = [], normalizedByTaskId = new Map()) {
    return (Array.isArray(sourceRows) ? sourceRows : [])
        .map(row => normalizedByTaskId.get(projectionRowTaskId(row)))
        .filter(Boolean);
}

// A snoozed task returns to planning when its snooze expires. Use the same
// filter for the initial page, its totals, and follow-up pages.
const TASK_CABINET_READY_FILTER_SQL = '(t.snoozed_until IS NULL OR t.snoozed_until <= CURRENT_TIMESTAMP)';

function taskCabinetPlanningBucketCondition(bucket, dateSql, todayParam, planningEndParam) {
    switch (bucket) {
        case 'overdue':
            return `${dateSql} < $${todayParam}::date`;
        case 'today':
            return `${dateSql} = $${todayParam}::date`;
        case 'tomorrow':
            return `${dateSql} = ($${todayParam}::date + INTERVAL '1 day')::date`;
        case 'dayAfterTomorrow':
            return `${dateSql} = ($${todayParam}::date + INTERVAL '2 days')::date`;
        case 'plusThreeDays':
            return `${dateSql} = ($${todayParam}::date + INTERVAL '3 days')::date`;
        case 'monthEnd':
            return `${dateSql} = $${planningEndParam}::date`;
        case 'noDate':
            return `${dateSql} IS NULL`;
        case 'future':
            return `${dateSql} > $${todayParam}::date`;
        default:
            return '';
    }
}

async function buildTaskCabinetBucketPage(options = {}) {
    const queryable = options.pool;
    if (!queryable || typeof queryable.query !== 'function') {
        const err = new Error('Task cabinet projection requires a queryable pool');
        err.statusCode = 500;
        err.code = 'TASK_CABINET_POOL_REQUIRED';
        throw err;
    }

    const user = options.user || {};
    const userId = normalizeUserId(user);
    if (!userId) {
        const err = new Error('Unauthenticated');
        err.statusCode = 401;
        err.code = 'TASK_CABINET_UNAUTHENTICATED';
        throw err;
    }

    const bucket = normalizeTaskCabinetBucket(options.bucket);
    if (!bucket) {
        const err = new Error('Unsupported My Cabinet bucket');
        err.statusCode = 400;
        err.code = 'TASK_CABINET_BUCKET_UNSUPPORTED';
        throw err;
    }

    const businessScope = options.businessScope;
    const now = options.now instanceof Date ? options.now : new Date();
    const today = todayKyivDate(now);
    const tomorrow = addDays(today, 1);
    const dayAfterTomorrow = addDays(today, 2);
    const plusThreeDays = addDays(today, 3);
    const monthEnd = monthEndDate(today);
    const planningEnd = monthEnd > plusThreeDays ? monthEnd : plusThreeDays;
    const limit = normalizeTaskCabinetBucketLimit(options.bucketLimit);
    const offset = normalizeTaskCabinetBucketOffset(options.bucketOffset);
    const params = [];
    const personalQuery = buildTaskPersonalQuery(user, params, 't');
    const ownMatch = options.excludeControlFromPlanning
        ? `(${personalQuery.match}) AND ${taskMyDayWorkSql(personalQuery)}`
        : personalQuery.match;
    const controlBucket = bucket === 'control' || bucket === 'controlCompleted';
    const parkSupervisor = controlBucket ? buildParkScheduleSupervisorMatch(user, params) : 'FALSE';
    const visibleMatch = controlBucket ? `((${ownMatch}) OR ${parkSupervisor})` : ownMatch;
    const controlMatch = `(${personalQuery.control} OR ${parkSupervisor})`;
    const ownBusinessCondition = appendTaskBusinessScopeSql(params, businessScope, 't');
    params.push(today);
    const todayParam = params.length;
    params.push(planningEnd);
    const planningEndParam = params.length;
    params.push(monthEnd);
    const monthEndParam = params.length;
    const dateSql = taskWorkloadDateSql('t', `$${todayParam}::date`);
    const focusDate = normalizeTaskCabinetFocusDate(options.focusDate);
    if (bucket === 'focusDate' && !focusDate) {
        const error = new Error('A valid focus date is required');
        error.statusCode = 400;
        throw error;
    }
    if (bucket === 'focusDate') params.push(focusDate);
    const focusDateParam = params.length;
    const limitParam = params.length + 1;
    const offsetParam = params.length + 2;
    params.push(limit + 1, offset);

    let whereSql;
    let orderSql;
    if (bucket === 'control') {
        whereSql = `COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived') AND ${controlMatch}`;
        orderSql = `${dateSql} ASC NULLS LAST, ${taskPriorityOrderSql('t')}, t.id DESC`;
    } else if (bucket === 'controlCompleted') {
        // The completed control list covers the last 30 days; a row without a
        // completion time is judged by its last update.
        whereSql = `t.status = 'done' AND COALESCE(t.completed_at, t.updated_at) >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '30 days' AND ${controlMatch}`;
        orderSql = `t.completed_at DESC NULLS LAST, t.id DESC`;
    } else if (TASK_CABINET_PLANNING_BUCKETS.includes(bucket)) {
        const planningBucketCondition = bucket === 'monthEnd'
            ? `${dateSql} = $${monthEndParam}::date`
            : bucket === 'focusDate'
                ? `${taskWorkloadDateSql('t', `$${focusDateParam}::date`)} = $${focusDateParam}::date`
                : taskCabinetPlanningBucketCondition(bucket, dateSql, todayParam, planningEndParam);
        whereSql = `COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')
            AND ${TASK_CABINET_READY_FILTER_SQL}
            AND ${planningBucketCondition}
            ${taskPlanningAudienceSql(personalQuery, options)}`;
        orderSql = `${dateSql} ASC NULLS LAST,
             ${taskPriorityOrderSql('t')},
             CASE WHEN COALESCE(t.focus_rank, 0) > 0 THEN 0 ELSE 1 END,
             COALESCE(t.focus_rank, 99),
             ${canonicalTaskOrderSql('t')},
             t.created_at DESC,
             t.id DESC`;
    } else if (bucket === 'completedHistory') {
        whereSql = `COALESCE(t.status, 'todo') = 'done'`;
        orderSql = `COALESCE(t.completed_at, t.updated_at, t.created_at) DESC, t.id DESC`;
    } else {
        whereSql = `t.status = 'done' AND (t.completed_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date = $${todayParam}::date`;
        orderSql = `t.completed_at DESC, t.id DESC`;
    }
    const commonPageParamGuard = `$${todayParam}::date IS NOT NULL
        AND $${planningEndParam}::date IS NOT NULL
        AND $${monthEndParam}::date IS NOT NULL`;
    whereSql = `(${whereSql})
        AND ${commonPageParamGuard}`;

    const countParams = params.slice(0, -2);
    const countResult = await queryable.query(
        `SELECT COUNT(*)::int AS total
         FROM tasks t
         WHERE ${visibleMatch}
           ${ownBusinessCondition}
           AND ${whereSql}`,
        countParams
    );
    const result = await queryable.query(
        `SELECT t.*, ${dateSql}::text AS workload_date, t.completed_at AT TIME ZONE 'UTC' AS completed_at,
                u.name AS owner_name, u.username AS owner_username, ${personalQuery.roles} AS viewer_roles,
                ${personalQuery.coAssignee} AS viewer_is_co_assignee,
                t.deadline AT TIME ZONE 'UTC' AS deadline,
                ${TASK_SUBSTITUTION_SELECT}
         FROM tasks t
         LEFT JOIN users u ON u.id = t.owner_user_id
         WHERE ${visibleMatch}
           ${ownBusinessCondition}
           AND ${whereSql}
         ORDER BY ${orderSql}
         LIMIT $${limitParam}
         OFFSET $${offsetParam}`,
        params
    );
    const rawRows = Array.isArray(result.rows) ? result.rows : [];
    const sourceRows = rawRows.slice(0, limit);
    const tasks = await normalizeTaskCabinetRows(queryable, user, userId, sourceRows, today, options.includeLegacyMetadata);
    const total = Number(countResult.rows?.[0]?.total || tasks.length);
    return {
        success: true,
        bucket,
        tasks,
        items: tasks,
        meta: {
            canonicalOwnerField: 'tasks.owner_user_id',
            projection: 'my_cabinet_bucket',
            calendar: {
                timezone: 'Europe/Kyiv',
                today,
                tomorrow,
                dayAfterTomorrow,
                plusThreeDays,
                monthEnd,
                planningEnd
            },
            bucketPage: taskCabinetBucketPageMeta(bucket, {
                total,
                returned: tasks.length,
                offset,
                limit
            }),
            privacyRule: 'private/me_only tasks are owner-only',
            businessScope: taskBusinessScopeMeta(businessScope)
        }
    };
}

// Menu badge numbers only. Ownership, business scope and the overdue rule match
// buildTaskCabinetProjection: snoozed tasks stay open but are not overdue.
async function buildTaskCounters({ pool, user = {}, businessScope, now = new Date() } = {}) {
    if (!normalizeUserId(user)) {
        const err = new Error('Unauthenticated');
        err.statusCode = 401;
        err.code = 'TASK_CABINET_UNAUTHENTICATED';
        throw err;
    }
    const params = [];
    const personalQuery = buildTaskPersonalQuery(user, params, 't');
    const businessCondition = appendTaskBusinessScopeSql(params, businessScope, 't');
    params.push(todayKyivDate(now));
    const todaySql = `$${params.length}::date`;
    const result = await pool.query(
        `SELECT COUNT(*)::int AS open,
                COUNT(*) FILTER (
                    WHERE ${TASK_CABINET_READY_FILTER_SQL}
                      AND ${taskWorkloadDateSql('t', todaySql)} < ${todaySql}
                )::int AS overdue
         FROM tasks t
         WHERE ${personalQuery.match}
           ${businessCondition}
           AND COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')`,
        params
    );
    const row = result.rows[0] || {};
    return { open: Number(row.open || 0), overdue: Number(row.overdue || 0) };
}

async function buildTaskCabinetProjection(options = {}) {
    const queryable = options.pool;
    if (!queryable || typeof queryable.query !== 'function') {
        const err = new Error('Task cabinet projection requires a queryable pool');
        err.statusCode = 500;
        err.code = 'TASK_CABINET_POOL_REQUIRED';
        throw err;
    }

    const user = options.user || {};
    const userId = normalizeUserId(user);
    if (!userId) {
        const err = new Error('Unauthenticated');
        err.statusCode = 401;
        err.code = 'TASK_CABINET_UNAUTHENTICATED';
        throw err;
    }

    const businessScope = options.businessScope;
    const ownParams = [];
    const personalQuery = buildTaskPersonalQuery(user, ownParams, 't');
    const ownMatch = options.excludeControlFromPlanning
        ? `(${personalQuery.match}) AND ${taskMyDayWorkSql(personalQuery)}`
        : personalQuery.match;
    const ownBusinessCondition = appendTaskBusinessScopeSql(ownParams, businessScope, 't');
    const now = options.now instanceof Date ? options.now : new Date();
    const today = todayKyivDate(now);
    const tomorrow = addDays(today, 1);
    const dayAfterTomorrow = addDays(today, 2);
    const plusThreeDays = addDays(today, 3);
    const monthEnd = monthEndDate(today);
    const planningEnd = monthEnd > plusThreeDays ? monthEnd : plusThreeDays;
    const focusDate = normalizeTaskCabinetFocusDate(options.focusDate);
    const planningRowLimit = normalizeTaskCabinetPlanningLimit(options.planningRowLimit);
    const planningFetchLimit = planningRowLimit + 1;
    const nextWeek = addDays(today, 7);
    const completedHistoryLimit = normalizeCompletionHistoryLimit(options.completedHistoryLimit);

    // Independent reads run together; at most four pool connections are used at once.
    const activeRead = queryable.query(
        `SELECT t.*, ${taskWorkloadDateSql('t', kyivDateLiteralSql(today))}::text AS workload_date, u.name AS owner_name, u.username AS owner_username, ${personalQuery.roles} AS viewer_roles,
                ${personalQuery.coAssignee} AS viewer_is_co_assignee,
                t.deadline AT TIME ZONE 'UTC' AS deadline,
                ${TASK_SUBSTITUTION_SELECT}
         FROM tasks t
         LEFT JOIN users u ON u.id = t.owner_user_id
         WHERE ${ownMatch}
           ${ownBusinessCondition}
           AND COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')
          ORDER BY
             ${taskPriorityOrderSql('t')},
             CASE WHEN COALESCE(t.focus_rank, 0) > 0 THEN 0 ELSE 1 END,
             COALESCE(t.focus_rank, 99),
             ${canonicalTaskOrderSql('t')},
             COALESCE(t.snoozed_until, t.deadline, t.remind_at, (${taskSafeDateSql('LEFT(t.date, 10)')})::timestamp, t.created_at) ASC,
             t.created_at DESC,
             t.id DESC
         LIMIT 160`,
        ownParams
    );

    const countParams = [...ownParams];
    let controlCountSql = '';
    if (options.excludeControlFromPlanning) {
        const parkSupervisor = buildParkScheduleSupervisorMatch(user, countParams);
        controlCountSql = `, (COUNT(*) FILTER (WHERE ${personalQuery.control}) + (
            SELECT COUNT(*)
            FROM tasks t
            WHERE ${parkSupervisor}
              ${ownBusinessCondition}
              AND COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')
              AND ((${ownMatch}) AND ${personalQuery.control}) IS NOT TRUE
        ))::int AS control_count`;
    }
    const openCountRead = queryable.query(
        `SELECT COUNT(*)::int AS open_count${controlCountSql}
         FROM tasks t
         WHERE ${ownMatch}
           ${ownBusinessCondition}
           AND COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')`,
        countParams
    );
    const calendar = {
        timezone: 'Europe/Kyiv',
        today,
        tomorrow,
        dayAfterTomorrow,
        plusThreeDays,
        monthEnd,
        planningEnd,
        focusDate: focusDate || null,
        planningWindow: 'overdue_undated_through_planning_end'
    };
    const planningParams = [...ownParams, today, planningEnd];
    const planningStartParam = ownParams.length + 1;
    const planningEndParam = ownParams.length + 2;
    const planningFocusParam = focusDate ? planningParams.length + 1 : null;
    if (focusDate) planningParams.push(focusDate);
    const planningLimitParam = planningParams.length + 1;
    planningParams.push(planningFetchLimit);
    const planningDateSql = taskWorkloadDateSql('t', `$${planningStartParam}::date`);
    const planningAudienceSql = taskPlanningAudienceSql(personalQuery, options);
    const planningFocusDateSql = focusDate
        ? `OR ${taskWorkloadDateSql('t', `$${planningFocusParam}::date`)} = $${planningFocusParam}::date`
        : '';
    const planningRead = queryable.query(
        `SELECT t.*, ${taskWorkloadDateSql('t', `$${planningStartParam}::date`)}::text AS workload_date, u.name AS owner_name, u.username AS owner_username, ${personalQuery.roles} AS viewer_roles,
                ${personalQuery.coAssignee} AS viewer_is_co_assignee,
                t.deadline AT TIME ZONE 'UTC' AS deadline,
                ${TASK_SUBSTITUTION_SELECT}
         FROM tasks t
         LEFT JOIN users u ON u.id = t.owner_user_id
         WHERE ${ownMatch}
           ${ownBusinessCondition}
           AND COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')
           AND ${TASK_CABINET_READY_FILTER_SQL}
           ${planningAudienceSql}
           AND (
                ${planningDateSql} IS NULL
                OR ${planningDateSql} < $${planningStartParam}::date
                OR ${planningDateSql} BETWEEN $${planningStartParam}::date AND $${planningEndParam}::date
                ${planningFocusDateSql}
           )
         ORDER BY
             CASE
                 WHEN ${planningDateSql} IS NULL THEN 4
                 WHEN ${planningDateSql} < $${planningStartParam}::date THEN 0
                 WHEN ${planningDateSql} = $${planningStartParam}::date THEN 1
                 ELSE 2
             END,
             ${planningDateSql} ASC NULLS LAST,
             ${taskPriorityOrderSql('t')},
             CASE WHEN COALESCE(t.focus_rank, 0) > 0 THEN 0 ELSE 1 END,
             COALESCE(t.focus_rank, 99),
             ${canonicalTaskOrderSql('t')},
             t.created_at DESC,
             t.id DESC
         LIMIT $${planningLimitParam}`,
        planningParams
    );
    const [result, openCountResult, planningResult] = await Promise.all([activeRead, openCountRead, planningRead]);
    const activeSourceRowsRaw = Array.isArray(result.rows) ? result.rows : [];
    const openTaskCount = Number(openCountResult.rows[0]?.open_count ?? activeSourceRowsRaw.length);
    const planningResultRows = Array.isArray(planningResult.rows) ? planningResult.rows : [];
    const planningIsPartial = planningResultRows.length > planningRowLimit;
    const planningSourceRowsRaw = planningResultRows.slice(0, planningRowLimit);

    const completedHistoryRead = queryTaskCompletionHistoryPage(queryable, {
        user,
        businessScope,
        limit: completedHistoryLimit,
        excludeAutomatic: options.excludeControlFromPlanning,
    });
    const cancelledHistoryRead = queryable.query(
        `SELECT t.id, t.title, t.status, event.created_at AS "cancelledAt"
         FROM tasks t
         JOIN LATERAL (
             SELECT h.created_at
             FROM task_action_history h
             WHERE h.task_id = t.id AND h.action_type = 'task_cancelled'
             ORDER BY h.id DESC LIMIT 1
         ) event ON TRUE
         WHERE ${ownMatch} ${ownBusinessCondition}
           AND t.status = 'cancelled' AND 'executor' = ANY(${personalQuery.roles})
         ORDER BY event.created_at DESC, t.id DESC
         LIMIT $${ownParams.length + 1}`,
        [...ownParams, completedHistoryLimit]
    );
    const completedTodayRowLimit = normalizeTaskCabinetBucketLimit(
        options.completedTodayLimit,
        DEFAULT_TASK_CABINET_COMPLETED_TODAY_LIMIT
    );
    const completedTodayFetchLimit = completedTodayRowLimit + 1;
    const completedTodayParams = [...ownParams, today, completedTodayFetchLimit];
    const completedTodayLimitParam = completedTodayParams.length;
    const completedTodayDatePlaceholder = completedTodayParams.length - 1;
    const completedTodayRead = queryable.query(
        `SELECT t.*, t.completed_at AT TIME ZONE 'UTC' AS completed_at,
                u.name AS owner_name, u.username AS owner_username, ${personalQuery.roles} AS viewer_roles,
                ${personalQuery.coAssignee} AS viewer_is_co_assignee
         FROM tasks t
         LEFT JOIN users u ON u.id = t.owner_user_id
         WHERE ${ownMatch}
           ${ownBusinessCondition}
           AND t.status = 'done'
           AND (t.completed_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date = $${completedTodayDatePlaceholder}::date
         ORDER BY t.completed_at DESC, t.id DESC
         LIMIT $${completedTodayLimitParam}`,
        completedTodayParams
    );
    const completedTodayCountRead = queryable.query(
        `SELECT COUNT(*)::int AS total
         FROM tasks t
         WHERE ${ownMatch}
           ${ownBusinessCondition}
           AND t.status = 'done'
           AND (t.completed_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date = $${completedTodayDatePlaceholder}::date`,
        completedTodayParams.slice(0, -1)
    );
    const [completedHistoryPage, { rows: cancelledHistory }, completedTodayResult, completedTodayCountResult] = await Promise.all([
        completedHistoryRead,
        cancelledHistoryRead,
        completedTodayRead,
        completedTodayCountRead
    ]);
    const completedHistorySourceRowsRaw = Array.isArray(completedHistoryPage.sourceRows)
        ? completedHistoryPage.sourceRows
        : [];
    const completedTodayResultRows = Array.isArray(completedTodayResult.rows)
        ? completedTodayResult.rows
        : [];
    const completedTodayIsPartial = completedTodayResultRows.length > completedTodayRowLimit;
    const completedTodaySourceRowsRaw = completedTodayResultRows.slice(0, completedTodayRowLimit);
    const completedTodayTotal = Number(completedTodayCountResult.rows?.[0]?.total || completedTodaySourceRowsRaw.length);
    const allSourceRowsRaw = [
        ...activeSourceRowsRaw,
        ...planningSourceRowsRaw,
        ...completedHistorySourceRowsRaw,
        ...completedTodaySourceRowsRaw
    ];
    const normalizedAllRows = await normalizeTaskCabinetRows(queryable, user, userId, allSourceRowsRaw, today, options.includeLegacyMetadata);
    const normalizedByTaskId = mapNormalizedRowsById(normalizedAllRows);
    const rows = rowsFromMap(activeSourceRowsRaw, normalizedByTaskId);
    const planningRows = rowsFromMap(planningSourceRowsRaw, normalizedByTaskId);
    const planning = buildTaskCabinetPlanningProjection(planningRows, calendar, now);
    const planningVisibleCounts = Object.fromEntries(
        Object.entries(planning).map(([key, value]) => [key, Array.isArray(value) ? value.length : 0])
    );
    const planningCountParams = [...ownParams, today, planningEnd, monthEnd];
    const planningCountStartParam = ownParams.length + 1;
    const planningCountEndParam = ownParams.length + 2;
    const planningCountMonthEndParam = ownParams.length + 3;
    planningCountParams.push(focusDate || null);
    const planningCountFocusParam = planningCountParams.length;
    const planningCountResult = await queryable.query(
        `WITH counted AS (
             SELECT ${planningDateSql} AS due
             FROM tasks t
             WHERE ${ownMatch}
               ${ownBusinessCondition}
               AND COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')
               AND ${TASK_CABINET_READY_FILTER_SQL}
               ${planningAudienceSql}
         )
         SELECT bucket, COUNT(*)::int AS total
         FROM counted
         CROSS JOIN LATERAL (VALUES
             (CASE
                 WHEN due IS NULL THEN 'noDate'
                 WHEN due < $${planningCountStartParam}::date THEN 'overdue'
                 WHEN due = $${planningCountStartParam}::date THEN 'today'
                 WHEN due = ($${planningCountStartParam}::date + INTERVAL '1 day')::date THEN 'tomorrow'
                 WHEN due = ($${planningCountStartParam}::date + INTERVAL '2 days')::date THEN 'dayAfterTomorrow'
                 WHEN due = ($${planningCountStartParam}::date + INTERVAL '3 days')::date THEN 'plusThreeDays'
                 WHEN due = $${planningCountMonthEndParam}::date THEN 'monthEnd'
                 WHEN due <= $${planningCountEndParam}::date THEN 'later'
             END),
             (CASE WHEN due > $${planningCountStartParam}::date THEN 'future' END),
             (CASE WHEN due = $${planningCountFocusParam}::date THEN 'focusDate' END)
         ) AS buckets(bucket)
         WHERE bucket IS NOT NULL
         GROUP BY bucket`,
        planningCountParams
    );
    const planningTotals = Object.fromEntries(
        TASK_CABINET_PLANNING_BUCKETS.map(bucket => [bucket, 0])
    );
    (planningCountResult.rows || []).forEach(row => {
        if (Object.hasOwn(planningTotals, row.bucket)) planningTotals[row.bucket] = Number(row.total || 0);
    });
    const planningBucketMeta = Object.fromEntries(TASK_CABINET_PLANNING_BUCKETS.map(bucket => {
        const returned = planningVisibleCounts[bucket] || 0;
        return [bucket, taskCabinetBucketPageMeta(bucket, {
            total: planningTotals[bucket] ?? returned,
            returned,
            offset: 0,
            limit: planningRowLimit
        })];
    }));
    const planningMeta = {
        rowLimit: planningRowLimit,
        returnedRows: planningRows.length,
        fetchedRows: planningResultRows.length,
        isPartial: planningIsPartial,
        hasMore: planningIsPartial,
        overflowRowsSampled: planningIsPartial ? planningResultRows.length - planningRows.length : 0,
        totals: planningTotals,
        visibleCounts: planningVisibleCounts,
        buckets: planningBucketMeta,
        order: 'overdue_today_later_no_date'
    };
    const completedHistory = rowsFromMap(completedHistorySourceRowsRaw, normalizedByTaskId);
    const completedTodayTasks = rowsFromMap(completedTodaySourceRowsRaw, normalizedByTaskId);
    const completedTodayMeta = taskCabinetBucketPageMeta('completedToday', {
        total: completedTodayTotal,
        returned: completedTodayTasks.length,
        offset: 0,
        limit: completedTodayRowLimit
    });

    const buckets = {
        focus: [],
        today: [],
        next: [],
        deferred: [],
        waiting: [],
        private: [],
        overdue: [],
        inbox: []
    };
    rows.forEach(task => {
        const dueDate = taskWorkloadDate(task, today);
        const workflow = task.workflowState || 'todo';
        const visibility = task.visibility || 'team';
        const mode = task.taskMode || 'work';
        if (Number(task.focusRank || 0) > 0) buckets.focus.push(task);
        if (workflow === 'waiting' || task.taskKind === 'waiting') buckets.waiting.push(task);
        if (visibility === 'private' || mode === 'private') buckets.private.push(task);
        if (workflow === 'inbox') buckets.inbox.push(task);
        if (isTaskDeferred(task, now)) {
            buckets.deferred.push(task);
            return;
        }
        if (dueDate && dueDate < today) buckets.overdue.push(task);
        if (dueDate === today) buckets.today.push(task);
        if (dueDate && dueDate >= tomorrow && dueDate <= nextWeek) buckets.next.push(task);
    });

    const quickParams = [];
    const quickPersonalQuery = buildTaskPersonalQuery(user, quickParams, 't');
    const quickOwnerMatch = quickPersonalQuery.match;
    const quickAudience = taskPlanningAudienceSql(quickPersonalQuery, options);
    const quickBusinessCondition = appendTaskBusinessScopeSql(quickParams, businessScope, 't');
    quickParams.push(today);
    const quickDateSql = taskWorkloadDateSql('t', `$${quickParams.length}::date`);
    const quickResult = await queryable.query(
        `SELECT
                COUNT(*) FILTER (WHERE t.status = 'done')::int AS parent_done_total,
                COUNT(*) FILTER (WHERE t.status = 'done' AND (t.completed_at AT TIME ZONE 'UTC' AT TIME ZONE 'Europe/Kyiv')::date = $${quickParams.length}::date)::int AS parent_done_today,
                COUNT(*) FILTER (
                    WHERE COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')
                      AND ${TASK_CABINET_READY_FILTER_SQL}
                      AND ${quickDateSql} = $${quickParams.length}::date
                )::int AS remaining_today,
                COUNT(*) FILTER (
                    WHERE COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')
                      AND ${quickDateSql} < $${quickParams.length}::date
                )::int AS overdue_carryover,
                COUNT(*) FILTER (
                    WHERE COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')
                      AND (${quickDateSql} <= $${quickParams.length}::date OR ${quickDateSql} IS NULL)
                )::int AS active_my_day
         FROM tasks t
         WHERE ${quickOwnerMatch}
           ${quickBusinessCondition}
           ${options.excludeControlFromPlanning ? `AND ${taskMyDayWorkSql(personalQuery)} ${quickAudience}` : ''}`,
        quickParams
    );
    const quickStats = quickResult.rows[0] || {};
    const remainingToday = Number(quickStats.remaining_today || 0);
    const overdueCarryover = Number(quickStats.overdue_carryover || 0);
    const activeMyDay = Number(quickStats.active_my_day || 0) || remainingToday + overdueCarryover || buckets.today.length + buckets.overdue.length;
    const completedParentTotal = Number(quickStats.parent_done_total || 0);
    const completedUnitsTotal = completedParentTotal;
    const completedParentToday = Number(quickStats.parent_done_today || 0);
    const completedUnitsToday = completedParentToday;
    const prefs = await taskPreferencesForProjection(queryable, userId, {
        ensurePreferences: options.ensurePreferences !== false
    });

    return {
        success: true,
        focus: buckets.focus.slice(0, prefs.focus_limit || 3),
        today: buckets.today,
        next: buckets.next,
        deferred: buckets.deferred,
        waiting: buckets.waiting,
        private: buckets.private,
        overdue: buckets.overdue,
        inbox: buckets.inbox,
        completedTodayTasks,
        completedHistory,
        cancelledHistory,
        all: rows,
        planning,
        preferences: prefs,
        stats: {
            todayDone: completedUnitsToday,
            todayPlanned: remainingToday || buckets.today.length,
            todayWorkloadCount: remainingToday || buckets.today.length,
            overdueCarryover,
            overdueCarryoverCount: overdueCarryover,
            activeMyDay,
            activeMyDayCount: activeMyDay,
            openTaskCount,
            ...(options.excludeControlFromPlanning ? { controlCount: Number(openCountResult.rows[0]?.control_count || 0) } : {}),
            activeOpenCount: openTaskCount,
            taskQuick: {
                completed: completedUnitsToday,
                completedToday: completedUnitsToday,
                completedTotal: completedUnitsTotal,
                completedUnitsTotal,
                completedParentTotal,
                completedUnitsToday,
                completedParentToday,
                completedHistoryShown: completedHistory.length,
                completedHistoryOverflow: Math.max(0, completedParentTotal - completedHistory.length),
                remaining: activeMyDay,
                todayRemaining: remainingToday || buckets.today.length,
                overdueCarryover,
                activeMyDay,
                open: openTaskCount,
                openTotal: openTaskCount,
                sidebarOpenWorkload: openTaskCount,
                sidebarScope: 'all_open_owned_tasks_in_business_scope',
                scope: 'completed_units_today_and_active_my_day_or_undated',
                completedMetricContract: 'completed_units = completed_tasks',
                completedHistoryContract: 'completed_history_contains_parent_tasks_only',
                completedTodayTasksContract: 'task_completed_today'
            },
            waitingCount: buckets.waiting.length,
            deferredCount: buckets.deferred.length,
            overdueCount: buckets.overdue.length,
            privateCount: buckets.private.length,
            inboxCount: buckets.inbox.length,
            focusCount: buckets.focus.length
        },
        meta: {
            canonicalOwnerField: 'tasks.owner_user_id',
            projection: 'my_cabinet',
            calendar,
            buckets: {
                planning: planningBucketMeta,
                completedToday: completedTodayMeta,
                completedHistory: taskCabinetBucketPageMeta('completedHistory', {
                    total: completedParentTotal,
                    returned: completedHistory.length,
                    offset: 0,
                    limit: completedHistoryLimit
                })
            },
            postponementExplanationContract: 'postponement_explanation_v1',
            planning: planningMeta,
            completedHistory: {
                ...completedHistoryPage.pagination,
                source: 'parent_tasks_keyset_history',
                order: 'COALESCE(completed_at, updated_at, created_at) DESC, id DESC'
            },
            privacyRule: 'private/me_only tasks are owner-only',
            businessScope: taskBusinessScopeMeta(businessScope)
        }
    };
}

module.exports = {
    buildTaskCabinetBucketPage,
    buildTaskCabinetProjection,
    buildTaskCounters,
    ensureTaskPreferences,
    normalizeTaskCabinetBucket,
    normalizeTaskCabinetFocusDate,
    normalizeTaskCabinetBucketLimit,
    normalizeTaskCabinetBucketOffset,
    normalizeTaskPayload,
    taskWorkloadDateSql
};
