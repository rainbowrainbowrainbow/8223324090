const { taskUrl } = require('../js/task-links');
/**
 * routes/dashboard.js — Dashboard API (v24.3.0)
 * User dashboard config, widget data, /today aggregate, weather/currency cache
 */
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticateToken, canUseAction, ROLE_LEVEL } = require('../middleware/auth');
const { DEFAULT_WIDGETS, getDefaultWidgets, canAccessDashboardWidget } = require('../config/roles');
const { canReadStaffSchedule } = require('../services/parkStaffScheduleAccess');
const { createLogger } = require('../utils/logger');
const { getKyivDateStr } = require('../services/booking');
const { buildTaskVisibilityScope, buildTaskCoAssigneeMatch, normalizeUserId, taskOwnerState, userNameTokens } = require('../services/taskPolicy');
const { TASK_SUBSTITUTION_SELECT } = require('../services/taskSubstitutionReadModel');
const { buildTaskOperationsSummary, deriveTaskIntelligence } = require('../services/taskIntelligence');
const { getOnlineUserIds } = require('../services/websocket');
const { getVisibleBookingScope } = require('../services/bookingVisibility');
const { businessBookingSql } = require('../services/financeQaReadScope');
const { buildWorkQueue } = require('../services/workQueue');
const { taskPeriodDeadlineSql } = require('../services/taskAutomationPolicy');
const {
    taskKpiActiveWorkSql,
    taskKpiCanonicalOverdueSql,
    taskKpiCompletedSql,
    taskKpiEligibleSql,
    taskKpiWorkloadDateSql
} = require('../services/taskPerformancePolicy');
const {
    resolveBusinessScope,
    requireBusinessScope,
    pushBusinessScopeCondition
} = require('../services/businessContext');
const { installRevenueResponseShaper } = require('../services/revenueAccessPolicy');
const { legacyBusinessSurfaceAccess } = require('../services/legacyBusinessSurface');
const dashboardSignals = require('../services/dashboardSignals');

const log = createLogger('Dashboard');
const SALES_LEAD_TYPE_FILTER = "COALESCE(lead_type, 'quality') = 'quality'";

// All routes require authentication
router.use(authenticateToken);

function shapeDashboardRevenue(req, res, next) {
    return installRevenueResponseShaper(
        req,
        res,
        next,
        canUseAction(req.user, 'view_revenue'),
        { redactText: true }
    );
}

const REVENUE_ONLY_DASHBOARD_WIDGETS = new Set([
    'finance_today',
    'reports_today',
    'director_pnl'
]);

function requireDashboardWidgetRevenue(req, res, next) {
    if (!REVENUE_ONLY_DASHBOARD_WIDGETS.has(req.params.type)) return next();
    if (canUseAction(req.user, 'view_revenue')) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
}

function allowDashboardPublicCatalogResponse(req, res, next) {
    if (req.params.type === 'catalogs') res.locals.revenueResponseMode = 'public-catalog';
    return next();
}

function dashboardBusinessScope(req, res) {
    const scope = resolveBusinessScope(req);
    if (!requireBusinessScope(req, res, scope)) return null;
    return scope;
}

function appendDashboardBusinessScope(params, scope, alias = 't') {
    return `AND ${pushBusinessScopeCondition(params, scope, alias)}`;
}

function dashboardBusinessScopeMeta(scope = {}) {
    const selectedContexts = Array.isArray(scope.selectedContexts) && scope.selectedContexts.length
        ? scope.selectedContexts
        : [scope.activeContext || 'event_genix'];
    return {
        mode: scope.mode || 'single',
        activeContext: scope.activeContext || selectedContexts[0] || 'event_genix',
        selectedContexts,
        readOnly: scope.readOnly === true,
        canWrite: scope.canWrite !== false
    };
}

function buildOwnTaskFilter(user, params, alias = 't') {
    const userId = normalizeUserId(user);
    const typed = userId ? `${alias}.owner_user_id = $${params.push(userId)}` : 'FALSE';
    const tokenRefs = userNameTokens(user).map(token => `$${params.push(token)}`);
    const legacy = tokenRefs.length
        ? `(${alias}.owner_user_id IS NULL AND (${alias}.assigned_to IN (${tokenRefs.join(',')}) OR ${alias}.owner IN (${tokenRefs.join(',')})))`
        : 'FALSE';
    const coAssignee = buildTaskCoAssigneeMatch(user, params, alias);
    return `AND (${typed} OR ${legacy} OR ${coAssignee})`;
}

function taskWidgetPayload(rows = []) {
    return rows.map(row => {
        const ownerLabel = row.owner_name || row.owner_username || row.assigned_to || row.owner || null;
        const ownerState = taskOwnerState(row);
        return {
            ...row,
            ownerLabel,
            ownerState,
            ownerUserId: row.owner_user_id || null,
            intelligence: deriveTaskIntelligence({ ...row, owner_label: ownerLabel, ownerState })
        };
    });
}


function dashboardActiveBookingStatusSql(alias = 'b') {
    const column = alias ? `${alias}.status` : 'status';
    return `LOWER(COALESCE(NULLIF(BTRIM(${column}), ''), 'confirmed')) != 'cancelled'`;
}

function normalizeDashboardTime(value) {
    const match = String(value || '').trim().match(/^([01]\d|2[0-3]):([0-5]\d)/);
    if (!match) return null;
    return `${match[1]}:${match[2]}`;
}

function dashboardBookingStatusLabel(status) {
    const value = String(status || '').trim().toLowerCase();
    if (value === 'confirmed') return 'Підтверджено';
    if (value === 'preliminary') return 'Попередньо';
    if (value === 'completed') return 'Завершено';
    return value ? status : 'Статус не вказаний';
}

function dashboardEventSummaryHref(id, businessScope) {
    const params = new URLSearchParams({
        id: String(id),
        businessContext: businessScope?.activeContext || 'event_genix',
        return: '/dashboard'
    });
    return `/booking-summary.html?${params.toString()}`;
}

function normalizeNearestEventPayload(row = null, preparationTasks = [], options = {}) {
    const today = options.today || getKyivDateStr();
    const date = options.date || today;
    const nowTime = options.nowTime || dashboardKyivClock().nowTime;
    if (!row) {
        return {
            event: null,
            preparation: null,
            date,
            nowTime,
            meta: {
                state: 'empty',
                timeZone: 'Europe/Kyiv',
                source: 'bookings',
                visibleScopeOnly: true,
                scopeSource: options.bookingScopeSource || null,
                dateScope: options.dateScope || 'none',
                searchedDates: Array.isArray(options.searchedDates) ? options.searchedDates : [today],
                lookaheadDays: Number.isFinite(Number(options.lookaheadDays)) ? Number(options.lookaheadDays) : 0
            }
        };
    }

    const tasks = taskWidgetPayload(preparationTasks).map(row => dashboardFocusTask(row, today));
    const openTasks = tasks.filter(task => !isTaskerClosed(task));
    const doneTasks = tasks.filter(task => TASKER_DONE_STATUSES.has(normalizeTaskStatus(task.status)));
    const overdueTasks = tasks.filter(task => task.isOverdue);
    const status = String(row.status || '').trim().toLowerCase();
    const confirmed = status === 'confirmed' || Boolean(row.confirmed_at);
    const responsibleLabel = row.responsible_name
        || row.responsible_profile_name
        || row.responsible_user_name
        || row.responsible_username
        || null;
    const time = normalizeDashboardTime(row.start_time || row.time);
    const eventDate = String(row.date || date).slice(0, 10);
    const dateScope = options.dateScope || (eventDate === today ? 'today' : 'date');

    return {
        event: {
            id: row.id,
            date: eventDate,
            dateScope,
            time,
            startTime: time,
            startsAt: row.starts_at || null,
            clientName: row.client_name || row.label || null,
            program: row.program || row.program_name || row.program_code || null,
            programName: row.program || row.program_name || null,
            programCode: row.program_code || null,
            room: row.room || null,
            responsibleLabel,
            status: row.status || null,
            canonicalHref: dashboardEventSummaryHref(row.id, options.businessScope)
        },
        confirmation: {
            status: row.status || null,
            label: dashboardBookingStatusLabel(row.status),
            confirmed,
            confirmedAt: row.confirmed_at || null,
            source: 'bookings.status'
        },
        preparation: {
            tasks,
            totalCount: Number(preparationTasks[0]?.preparation_total ?? tasks.length),
            openCount: Number(preparationTasks[0]?.preparation_open ?? openTasks.length),
            doneCount: Number(preparationTasks[0]?.preparation_done ?? doneTasks.length),
            overdueCount: Number(preparationTasks[0]?.preparation_overdue ?? overdueTasks.length),
            source: 'tasks.source_type=booking AND tasks.source_id=bookings.id',
            noTasksMeans: 'unknown'
        },
        date: eventDate,
        nowTime,
        meta: {
            state: 'ready',
            timeZone: 'Europe/Kyiv',
            source: 'bookings',
            visibleScopeOnly: true,
            scopeSource: options.bookingScopeSource || null,
            preparationVisibilitySource: options.preparationScopeSource || null,
            dateScope,
            searchedDates: Array.isArray(options.searchedDates) ? options.searchedDates : [today],
            lookaheadDays: Number.isFinite(Number(options.lookaheadDays)) ? Number(options.lookaheadDays) : 0
        }
    };
}

function dashboardKyivClock(now = new Date()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(now).map(part => [part.type, part.value]));
    return { today: `${parts.year}-${parts.month}-${parts.day}`, nowTime: `${parts.hour}:${parts.minute}:${parts.second}` };
}

function dashboardKyivDateOffset(days = 0, now = new Date()) {
    return addDays(dashboardKyivClock(now instanceof Date ? now : new Date(now)).today, Number(days) || 0);
}

function dashboardWeekStart(today) {
    const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
    return addDays(today, -((weekday + 6) % 7));
}

function dashboardSourceMeta(businessScope) {
    return { sourceStates: {}, warnings: [], partial: false, businessScope: dashboardBusinessScopeMeta(businessScope) };
}

async function dashboardSource(meta, source, sql, params = []) {
    try {
        const result = await pool.query(sql, params);
        meta.sourceStates[source] = 'ready';
        return result;
    } catch (err) {
        log.warn(`Dashboard source unavailable: ${source}`, { code: err.code || 'source_error' });
        meta.sourceStates[source] = 'error';
        meta.warnings.push({ source, code: 'source_unavailable', message: 'Не вдалося отримати дані джерела' });
        meta.partial = true;
        return { rows: [], unavailable: true };
    }
}

function dashboardNumber(result, field) {
    if (result?.unavailable) return null;
    const value = result?.rows?.[0]?.[field];
    return value == null ? 0 : Number(value);
}

// A legacy source that is not migrated for this business (code *_not_migrated) can never load,
// so it is reported as a neutral 'not_in_business' state without a retry, not as a failure (D-04).
function dashboardUnavailableSource(meta, source, access) {
    const notInBusiness = /_not_migrated$/.test(String(access?.code || ''));
    meta.sourceStates[source] = notInBusiness ? 'not_in_business' : 'unavailable';
    meta.warnings.push({ source, code: access.code, message: access.message });
    if (notInBusiness) {
        meta.unavailableSources = [...new Set([...(meta.unavailableSources || []), source])];
    } else {
        meta.partial = true;
    }
    return { rows: [], unavailable: true, notInBusiness };
}

// Call after all sources settled: 'not_in_business' when nothing else loaded, else 'partial_not_in_business'.
function finalizeDashboardAvailability(meta) {
    if (!meta?.unavailableSources?.length) return meta;
    const states = Object.values(meta.sourceStates || {});
    meta.availability = states.every(state => state === 'not_in_business') ? 'not_in_business' : 'partial_not_in_business';
    return meta;
}

function dashboardTaskEffectiveDueSql(alias = 't') {
    // Safe cast: a stored day like 2026-02-31 yields NULL instead of failing the whole query.
    const { taskSafeDateSql } = require('../services/taskAutomationPolicy');
    return `COALESCE((${taskPeriodDeadlineSql(alias)}),
            ${alias}.scheduled_end_at, ${alias}.scheduled_start_at, ${alias}.snoozed_until,
            ((${taskSafeDateSql(`LEFT(${alias}.date, 10)`)}) + TIME '23:59:59') AT TIME ZONE 'Europe/Kyiv',
            ${alias}.deadline, ${alias}.remind_at)`;
}

function dashboardTaskTimingSelect(alias = 't') {
    return `${alias}.date, ${alias}.scheduled_start_at, ${alias}.scheduled_end_at, ${alias}.snoozed_until,
        ${taskKpiWorkloadDateSql(alias)}::text AS effective_date,
        ${dashboardTaskEffectiveDueSql(alias)} AS effective_due_at,
        ${taskKpiCanonicalOverdueSql(alias)} AS is_overdue`;
}

function dashboardActionableTaskSql(alias = 't') {
    return `${taskKpiActiveWorkSql(alias)} AND NOT (${alias}.snoozed_until IS NOT NULL AND ${alias}.snoozed_until > NOW())`;
}

function dashboardFocusAvailableSql(alias = 't') {
    return `${dashboardActionableTaskSql(alias)} AND (COALESCE(${alias}.focus_rank, 0) > 0
        OR ${alias}.scheduled_start_at IS NULL OR ${alias}.scheduled_start_at <= NOW())`;
}

function dashboardFocusTask(row, today) {
    const effectiveDate = row.effective_date || null;
    const isOverdue = row.is_overdue === true;
    // A moved working date takes precedence over the original deadline.
    const effectiveDueAt = row.effective_due_at || row.scheduled_end_at || row.scheduled_start_at || row.snoozed_until
        || (!row.date ? row.deadline : null) || null;
    return { ...row, isSelectedFocus: Number(row.focus_rank || 0) > 0, effectiveDate, effectiveDueAt,
        isOverdue, dueState: isOverdue ? 'overdue' : !effectiveDate ? 'unscheduled' : effectiveDate === today ? 'today' : effectiveDate > today ? 'upcoming' : 'review' };
}

async function loadNearestEventWidgetData(user, businessScope, options = {}) {
    const now = options.now || new Date();
    const { today, nowTime } = dashboardKyivClock(now);
    const tomorrow = dashboardKyivDateOffset(1, now);
    const searchedDates = [today, tomorrow].filter((date, index, list) => date && list.indexOf(date) === index);

    async function findNearestBookingForDate(date, minTime = null) {
        const eventParams = [date];
        const timeFilter = minTime ? `AND LEFT(BTRIM(b.time::text), 5)::time >= $${eventParams.length + 1}::time` : '';
        if (minTime) eventParams.push(minTime);
        const bookingVisibility = getVisibleBookingScope(user, eventParams, 'b');
        const bookingBusinessCondition = appendDashboardBusinessScope(eventParams, businessScope, 'b');
        const eventResult = await pool.query(`
            SELECT b.id, b.date, b.label AS client_name, b.program_name AS program,
                   b.program_name, b.program_code, b.time AS start_time, b.room, b.status,
                   (b.date::date + LEFT(BTRIM(b.time::text), 5)::time) AT TIME ZONE 'Europe/Kyiv' AS starts_at,
                   b.line_id, b.confirmed_at, b.confirmed_by, b.confirmation_source,
                   s.name AS responsible_name,
                   ep.full_name AS responsible_profile_name,
                   u.name AS responsible_user_name,
                   u.username AS responsible_username
            FROM bookings b
            LEFT JOIN staff s ON s.id::text = NULLIF(BTRIM(b.line_id::text), '')
            LEFT JOIN employee_profiles ep ON ep.staff_id = s.id AND ep.is_active = true
            LEFT JOIN users u ON u.id = ep.user_id
            WHERE b.date = $1
              AND ${dashboardActiveBookingStatusSql('b')}
              AND NULLIF(BTRIM(b.time::text), '') IS NOT NULL
              AND LEFT(BTRIM(b.time::text), 5) ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
              ${timeFilter}
              ${bookingVisibility.sql}
              ${bookingBusinessCondition}
            ORDER BY LEFT(BTRIM(b.time::text), 5)::time ASC, b.id ASC
            LIMIT 1
        `, eventParams);
        return {
            event: eventResult.rows[0] || null,
            bookingScopeSource: bookingVisibility.scopeSource
        };
    }

    const todaySearch = await findNearestBookingForDate(today, nowTime);
    const tomorrowSearch = todaySearch.event ? null : await findNearestBookingForDate(tomorrow);
    const event = todaySearch.event || tomorrowSearch?.event || null;
    const selectedDate = event ? String(event.date || today).slice(0, 10) : today;
    const dateScope = event && selectedDate === tomorrow ? 'tomorrow' : (event ? 'today' : 'none');
    const bookingScopeSource = (event && selectedDate === tomorrow)
        ? tomorrowSearch?.bookingScopeSource
        : todaySearch.bookingScopeSource;

    if (!event) {
        return normalizeNearestEventPayload(null, [], {
            today,
            nowTime,
            date: today,
            dateScope,
            tomorrow,
            searchedDates,
            lookaheadDays: 1,
            bookingScopeSource
        });
    }

    const taskParams = [String(event.id)];
    const taskVisibility = buildTaskVisibilityScope(user, taskParams, 't');
    const taskBusinessCondition = appendDashboardBusinessScope(taskParams, businessScope, 't');
    const preparationMeta = dashboardSourceMeta(businessScope);
    preparationMeta.sourceStates.bookings = 'ready';
    const taskResult = await dashboardSource(preparationMeta, 'preparation', `
        SELECT t.id, t.title, t.status, t.priority, t.deadline, t.category,
               t.owner_user_id, t.assigned_to, t.owner, t.updated_at, t.created_at,
               t.task_mode, t.task_kind, t.visibility, t.workflow_state, t.focus_rank,
               ${dashboardTaskTimingSelect('t')},
               u.name AS owner_name, u.username AS owner_username,
               ${TASK_SUBSTITUTION_SELECT},
               COUNT(*) OVER ()::int AS preparation_total,
               COUNT(*) FILTER (WHERE LOWER(COALESCE(t.status, 'todo')) NOT IN ('done','completed','complete')) OVER ()::int AS preparation_open,
               COUNT(*) FILTER (WHERE LOWER(COALESCE(t.status, 'todo')) IN ('done','completed','complete')) OVER ()::int AS preparation_done,
               COUNT(*) FILTER (WHERE ${taskKpiCanonicalOverdueSql('t')}) OVER ()::int AS preparation_overdue
        FROM tasks t
        LEFT JOIN users u ON u.id = t.owner_user_id
        WHERE t.source_type = 'booking'
          AND t.source_id = $1
          AND LOWER(COALESCE(t.status, 'todo')) NOT IN ('cancelled','canceled','archived') AND t.archived_at IS NULL
          ${taskVisibility}
          ${taskBusinessCondition}
        ORDER BY
          CASE WHEN COALESCE(t.status, 'todo') IN ('done','completed','complete') THEN 1 ELSE 0 END,
          ${taskKpiWorkloadDateSql('t')} ASC NULLS LAST,
          CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
          t.updated_at DESC
        LIMIT 6
    `, taskParams);

    const payload = normalizeNearestEventPayload(event, taskResult.rows, {
        today,
        nowTime,
        date: selectedDate,
        dateScope,
        tomorrow,
        searchedDates,
        lookaheadDays: 1,
        businessScope,
        bookingScopeSource,
        preparationScopeSource: taskVisibility ? 'taskPolicy' : null
    });
    payload.meta = { ...payload.meta, ...preparationMeta };
    if (taskResult.unavailable) payload.preparation = null;
    return payload;
}

const TASKER_DONE_STATUSES = new Set(['done', 'completed', 'complete']);
const TASKER_CLOSED_STATUSES = new Set(['done', 'completed', 'complete', 'cancelled', 'archived']);

function normalizeTaskStatus(value) {
    return String(value || 'todo').trim().toLowerCase();
}

function isTaskerClosed(row = {}) {
    return TASKER_CLOSED_STATUSES.has(normalizeTaskStatus(row.status));
}

function isTaskerOverdue(row = {}) {
    if (typeof row.is_overdue === 'boolean') return row.is_overdue;
    if (typeof row.isOverdue === 'boolean') return row.isOverdue;
    if (!row.deadline || isTaskerClosed(row)) return false;
    const deadline = new Date(row.deadline);
    return !Number.isNaN(deadline.getTime()) && deadline.getTime() < Date.now();
}

function dateOnlyKyiv(value) {
    if (!value) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(date);
    const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${map.year}-${map.month}-${map.day}`;
}

function isTaskerDoneToday(row = {}) {
    if (!TASKER_DONE_STATUSES.has(normalizeTaskStatus(row.status))) return false;
    const completedAt = row.completed_at || row.updated_at;
    if (!completedAt) return false;
    return dateOnlyKyiv(completedAt) === getKyivDateStr();
}

function matchesTaskerUserIdentity(row = {}, user, fields = []) {
    const userId = normalizeUserId(user);
    if (userId && fields.some(field => Number(row[field] || 0) === userId)) return true;
    const tokens = new Set(userNameTokens(user).map(token => String(token || '').trim().toLowerCase()).filter(Boolean));
    if (!tokens.size) return false;
    return fields.some(field => {
        const value = String(row[field] || '').trim().toLowerCase();
        return value && tokens.has(value);
    });
}

function taskerStats(tasks = []) {
    const total = tasks.length;
    const done = tasks.filter(task => TASKER_DONE_STATUSES.has(normalizeTaskStatus(task.status))).length;
    const active = tasks.filter(task => !isTaskerClosed(task)).length;
    const todo = tasks.filter(task => normalizeTaskStatus(task.status) === 'todo').length;
    const inProgress = tasks.filter(task => normalizeTaskStatus(task.status) === 'in_progress').length;
    const doneToday = tasks.filter(isTaskerDoneToday).length;
    const overdue = tasks.filter(isTaskerOverdue).length;
    return {
        total,
        active,
        todo,
        inProgress,
        done,
        doneToday,
        overdue,
        completionRate: total ? Math.round((done / total) * 100) : 0
    };
}

function normalizeTaskerStatsRow(row = {}) {
    const total = Number(row.total || 0);
    const done = Number(row.done || 0);
    return {
        total,
        active: Number(row.active || 0),
        todo: Number(row.todo || 0),
        inProgress: Number(row.in_progress || row.inProgress || 0),
        done,
        doneToday: Number(row.done_today || row.doneToday || 0),
        parentDone: Number(row.parent_done || row.parentDone || 0),
        parentDoneToday: Number(row.parent_done_today || row.parentDoneToday || 0),
        completedMetricContract: row.completed_metric_contract || 'completed_units = completed_tasks',
        overdue: Number(row.overdue || 0),
        completionRate: total ? Math.round((done / total) * 100) : 0
    };
}

function buildPersonalTaskerPayload(rows = [], user, statsOverride = null) {
    const payloadTasks = taskWidgetPayload(rows).map((task, index) => ({
        ...dashboardFocusTask(task, getKyivDateStr()),
        creatorLabel: rows[index]?.creator_name || rows[index]?.creator_username || rows[index]?.created_by || null,
        createdByUserId: rows[index]?.created_by_user_id || null,
        isOverdue: isTaskerOverdue(rows[index] || task),
        completedAt: rows[index]?.completed_at || null
    }));
    const byId = new Map(payloadTasks.map(task => [String(task.id), task]));
    const assignedRows = rows.filter(row => matchesTaskerUserIdentity(row, user, ['owner_user_id', 'assigned_to', 'owner']));
    const createdRows = rows.filter(row => matchesTaskerUserIdentity(row, user, ['created_by_user_id', 'created_by', 'creator_username', 'creator_name']));
    const assigned = assignedRows.map(row => byId.get(String(row.id))).filter(Boolean);
    const created = createdRows.map(row => byId.get(String(row.id))).filter(Boolean);
    const allStats = statsOverride || taskerStats(rows);
    return {
        scope: 'creator',
        currentUser: {
            id: normalizeUserId(user),
            username: user?.username || null,
            name: user?.name || user?.username || null
        },
        views: {
            assigned_to_me: { label: 'Мені', tasks: assigned, stats: taskerStats(assignedRows) },
            created_by_me: { label: 'Поставив', tasks: created, stats: taskerStats(createdRows) },
            all_tasks: { label: 'Всі', tasks: payloadTasks, stats: allStats }
        },
        stats: allStats,
        achievements: [
            { key: 'done_today', label: 'Готово сьогодні', value: allStats.doneToday, tone: allStats.doneToday > 0 ? 'success' : 'quiet' },
            { key: 'overdue_guard', label: allStats.overdue === 0 ? 'Без прострочки' : 'Прострочено', value: allStats.overdue, tone: allStats.overdue === 0 ? 'success' : 'warning' },
            { key: 'completion_rate', label: 'Закриття', value: `${allStats.completionRate}%`, tone: allStats.completionRate >= 70 ? 'success' : 'info' }
        ],
        meta: {
            creatorOnly: true,
            views: ['assigned_to_me', 'created_by_me', 'all_tasks'],
            dataSource: 'tasks + task visibility policy'
        }
    };
}

function addDays(dateStr, days) {
    const [year, month, day] = String(dateStr).split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day + days));
    return date.toISOString().slice(0, 10);
}

function normalizeDashboardConfigRevision(value) {
    if (value == null) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
    const text = String(value || '').trim();
    return text || null;
}

function requestedDashboardConfigBaseRevision(body = {}) {
    return normalizeDashboardConfigRevision(
        body.baseRevision
        ?? body.base_revision
        ?? body.configRevision
        ?? body.config_revision
        ?? body.serverRevision
        ?? body.server_revision
        ?? body.revision
        ?? body.updatedAt
        ?? body.updated_at
    );
}

function dashboardConfigConflictPayload(currentRaw, role, reason = 'stale_revision') {
    const currentRevision = normalizeDashboardConfigRevision(currentRaw?.server_revision || currentRaw?.serverRevision || currentRaw?.updated_at);
    return {
        success: false,
        conflict: true,
        conflictType: 'dashboard_config_revision',
        reason,
        currentRevision,
        currentConfig: currentRaw ? normalizeDashboardConfig(currentRaw, role) : null,
        error: 'Dashboard config was changed in another tab. Reload or restore your local draft before saving.'
    };
}

const BOARD_SCHEMA_VERSION = 1;
const BOARD_MAX_ITEMS = 120;
const BOARD_MAX_DRAWINGS = 500;
const BOARD_ALLOWED_TYPES = new Set(['widget', 'note', 'text', 'shape', 'frame', 'space']);
const BOARD_ALLOWED_WIDGET_DEPTHS = new Set(['live-compact', 'headline-only', 'snapshot-static']);
const BOARD_WIDGET_DEPTH_ALIASES = {
    'live-expanded': 'live-compact',
    'snapshot-card': 'snapshot-static'
};
const BOARD_ALLOWED_TOOLS = new Set(['select', 'hand', 'brush', 'highlighter', 'eraser', 'connector', 'note', 'text', 'frame', 'space', 'widget', 'line', 'arrow', 'rect', 'square', 'circle', 'round-rect', 'ellipse', 'diamond']);
const BOARD_DRAW_TOOLS = new Set(['brush', 'highlighter']);
const BOARD_ALLOWED_SHAPES = new Set(['line', 'arrow', 'rect', 'square', 'circle', 'round-rect', 'ellipse', 'diamond']);
const BOARD_ALLOWED_CONNECTOR_STYLES = new Set(['line', 'arrow', 'curve']);
const BOARD_ALLOWED_RELATION_TYPES = new Set(['idea', 'depends', 'blocks', 'feeds', 'inspires']);
const BOARD_CONTENT_TONES = new Set(['idea', 'production', 'approved', 'blocked', 'story']);
const DASHBOARD_WORKSPACE_MODE = 'workspace';
const BOARD_SNAP_MODES = new Set(['strict', 'soft', 'freeform']);
const DASHBOARD_CONFIG_PERSISTENCE = Object.freeze({
    source: 'postgres',
    table: 'dashboard_configs',
    endpoint: '/api/dashboard/config',
    boardStatePath: 'layout.boardState'
});
const DASHBOARD_CONFIG_REVISION_SQL = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const DASHBOARD_CONFIG_SELECT_SQL = `SELECT layout, widgets, theme, updated_at, ${DASHBOARD_CONFIG_REVISION_SQL} AS server_revision FROM ${DASHBOARD_CONFIG_PERSISTENCE.table} WHERE user_id = $1`;
const DASHBOARD_CONFIG_INSERT_SQL = `
            INSERT INTO ${DASHBOARD_CONFIG_PERSISTENCE.table} (user_id, layout, widgets, theme, updated_at)
            VALUES ($1, $2, $3, $4, clock_timestamp())
            ON CONFLICT (user_id) DO NOTHING
            RETURNING layout, widgets, theme, updated_at, ${DASHBOARD_CONFIG_REVISION_SQL} AS server_revision
        `;
const DASHBOARD_CONFIG_UPSERT_SQL = `
            UPDATE ${DASHBOARD_CONFIG_PERSISTENCE.table}
            SET layout = $2, widgets = $3, theme = $4, updated_at = clock_timestamp()
            WHERE user_id = $1 AND ${DASHBOARD_CONFIG_REVISION_SQL} = $5
            RETURNING layout, widgets, theme, updated_at, ${DASHBOARD_CONFIG_REVISION_SQL} AS server_revision
        `;

function parseJsonObject(value, fallback = {}) {
    if (!value) return { ...fallback };
    if (typeof value === 'object' && !Array.isArray(value)) return { ...fallback, ...value };
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return { ...fallback, ...parsed };
            }
        } catch {}
    }
    return { ...fallback };
}

function safeNumber(value, fallback, min, max) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, number));
}

function normalizeBoardTool(value) {
    return BOARD_ALLOWED_TOOLS.has(value) ? value : 'select';
}

function normalizeBoardWidgetDepth(value) {
    const depth = String(value || '').trim();
    if (BOARD_ALLOWED_WIDGET_DEPTHS.has(depth)) return depth;
    return BOARD_WIDGET_DEPTH_ALIASES[depth] || 'live-compact';
}

function normalizeBoardShape(value) {
    return BOARD_ALLOWED_SHAPES.has(value) ? value : 'rect';
}

function normalizeBoardTone(value) {
    const tone = String(value || '').trim();
    return BOARD_CONTENT_TONES.has(tone) ? tone : '';
}

function isBoardEquilateralShape(shape) {
    return shape === 'circle' || shape === 'square';
}

function normalizeBoardShapeDimensions(shape, width, height) {
    if (!isBoardEquilateralShape(shape)) return { w: width, h: height };
    const size = safeNumber(Math.max(Number(width || 0), Number(height || 0)), 150, 80, 900);
    return { w: size, h: size };
}

function normalizeBoardConnectorStyle(value) {
    return BOARD_ALLOWED_CONNECTOR_STYLES.has(value) ? value : 'arrow';
}

function normalizeBoardRelationType(value) {
    return BOARD_ALLOWED_RELATION_TYPES.has(value) ? value : 'idea';
}

function normalizeBoardSnapMode(value) {
    return BOARD_SNAP_MODES.has(value) ? value : 'freeform';
}

function sanitizeBoardStroke(stroke, index = 0) {
    if (!stroke || typeof stroke !== 'object' || !Array.isArray(stroke.points) || stroke.points.length < 2) return null;
    const tool = normalizeBoardTool(stroke.tool);
    if (!BOARD_DRAW_TOOLS.has(tool)) return null;
    const points = stroke.points
        .slice(0, 2000)
        .map(point => {
            if (!Array.isArray(point) || point.length < 2) return null;
            return [
                safeNumber(point[0], 0, -10000, 10000),
                safeNumber(point[1], 0, -10000, 10000)
            ];
        })
        .filter(Boolean);
    if (points.length < 2) return null;
    return {
        id: String(stroke.id || `stroke-${Date.now()}-${index}`).slice(0, 90),
        tool,
        color: String(stroke.color || (tool === 'highlighter' ? '#f59e0b' : '#10b981')).slice(0, 32),
        width: safeNumber(stroke.width, tool === 'highlighter' ? 12 : 2, 1, 24),
        opacity: safeNumber(stroke.opacity, tool === 'highlighter' ? 0.34 : 0.9, 0.05, 1),
        points
    };
}

function sanitizeBoardConnector(connector, index = 0) {
    if (!connector || typeof connector !== 'object') return null;
    const from = parseJsonObject(connector.from, {});
    const to = parseJsonObject(connector.to, {});
    const fromItemId = String(from.itemId || '').slice(0, 90);
    const toItemId = String(to.itemId || '').slice(0, 90);
    if (!fromItemId || !toItemId || fromItemId === toItemId) return null;
    return {
        id: String(connector.id || `conn-${Date.now()}-${index}`).slice(0, 90),
        from: {
            itemId: fromItemId,
            anchor: ['top', 'right', 'bottom', 'left'].includes(from.anchor) ? from.anchor : 'right'
        },
        to: {
            itemId: toItemId,
            anchor: ['top', 'right', 'bottom', 'left'].includes(to.anchor) ? to.anchor : 'left'
        },
        style: normalizeBoardConnectorStyle(connector.style),
        relationType: normalizeBoardRelationType(connector.relationType),
        color: String(connector.color || '#94a3b8').slice(0, 32),
        width: safeNumber(connector.width, 2, 1, 8),
        label: String(connector.label || '').slice(0, 80)
    };
}

function defaultBoardMeta(overrides = {}) {
    return {
        version: BOARD_SCHEMA_VERSION,
        enabled: true,
        lastSavedAt: null,
        dirty: false,
        privacy: 'private',
        collaboration: 'personal',
        ...overrides,
        version: BOARD_SCHEMA_VERSION,
        dirty: false,
        privacy: 'private',
        collaboration: 'personal'
    };
}

function defaultBoardState(overrides = {}) {
    return {
        schemaVersion: BOARD_SCHEMA_VERSION,
        viewport: { x: 0, y: 0, zoom: 1 },
        items: [],
        drawings: [],
        connectors: [],
        activeTool: 'select',
        preferences: {
            snapToGrid: false,
            snapMode: 'freeform',
            showGrid: true,
            showGuides: true,
            showPlanner: true,
            showMiniMap: false,
            maxLiveWidgets: 18,
            strokeColor: '#10b981',
            fillColor: 'rgba(16, 185, 129, 0.10)',
            strokeWidth: 2,
            connectorStyle: 'arrow',
            relationType: 'idea'
        },
        ...overrides
    };
}

function sanitizeBoardItem(item, role) {
    if (!item || typeof item !== 'object') return null;
    const rawType = String(item.type || item.kind || '').trim();
    const inferredType = rawType || (item.noteText || item.content || item.body || item.label ? 'note' : '');
    const type = BOARD_ALLOWED_TYPES.has(inferredType) ? inferredType : null;
    if (!type) return null;
    const id = String(item.id || '').trim().slice(0, 80);
    if (!id) return null;
    const safe = {
        id,
        type,
        x: safeNumber(item.x, 40, -10000, 10000),
        y: safeNumber(item.y, 40, -10000, 10000),
        w: safeNumber(item.w, type === 'widget' ? 320 : 220, 80, 1200),
        h: safeNumber(item.h, type === 'widget' ? 220 : 120, 60, 900),
        z: safeNumber(item.z, 1, 0, 9999),
        locked: item.locked === true,
        hidden: item.hidden === true
    };

    if (type === 'widget') {
        const widgetType = String(item.widgetType || item.widget || '').trim();
        if (!widgetType || canAccessDashboardWidget(role, widgetType, ROLE_LEVEL) === false) return null;
        safe.widgetType = widgetType;
        safe.depth = normalizeBoardWidgetDepth(item.depth);
        safe.title = String(item.title || '').slice(0, 120);
    } else {
        const legacyText = item.text ?? item.content ?? item.body ?? item.noteText ?? item.label ?? '';
        safe.text = String(legacyText || '').slice(0, 5000);
        safe.title = String(item.title || item.label || '').slice(0, 120);
        safe.color = String(item.color || '').slice(0, 40);
        safe.tone = normalizeBoardTone(item.tone);
        safe.shape = normalizeBoardShape(item.shape || 'rect');
        if (type === 'shape') {
            const dimensions = normalizeBoardShapeDimensions(safe.shape, safe.w, safe.h);
            safe.w = dimensions.w;
            safe.h = dimensions.h;
        }
        if (type === 'space') {
            safe.zoneId = String(item.zoneId || '').slice(0, 80);
            safe.zoneKind = String(item.zoneKind || 'reserved').slice(0, 40);
        }
    }

    return safe;
}

function sanitizeBoardState(input, role) {
    const source = parseJsonObject(input, {});
    const viewportSource = parseJsonObject(source.viewport, {});
    const preferencesSource = parseJsonObject(source.preferences, {});
    const items = Array.isArray(source.items)
        ? source.items.slice(0, BOARD_MAX_ITEMS).map(item => sanitizeBoardItem(item, role)).filter(Boolean)
        : [];
    const drawings = Array.isArray(source.drawings)
        ? source.drawings.slice(0, BOARD_MAX_DRAWINGS).map(sanitizeBoardStroke).filter(Boolean)
        : [];
    const itemIds = new Set(items.map(item => item.id));
    const connectors = Array.isArray(source.connectors)
        ? source.connectors.slice(0, 300).map(sanitizeBoardConnector).filter(Boolean)
            .filter(connector => itemIds.has(connector.from.itemId) && itemIds.has(connector.to.itemId))
        : [];

    return defaultBoardState({
        schemaVersion: BOARD_SCHEMA_VERSION,
        viewport: {
            x: safeNumber(viewportSource.x, 0, -10000, 10000),
            y: safeNumber(viewportSource.y, 0, -10000, 10000),
            zoom: safeNumber(viewportSource.zoom, 1, 0.25, 2)
        },
        items,
        drawings,
        connectors,
        activeTool: normalizeBoardTool(source.activeTool),
        preferences: {
            snapToGrid: normalizeBoardSnapMode(preferencesSource.snapToGrid === false ? 'freeform' : preferencesSource.snapMode || (preferencesSource.snapToGrid === true ? 'soft' : 'freeform')) !== 'freeform' && preferencesSource.snapToGrid !== false,
            snapMode: normalizeBoardSnapMode(preferencesSource.snapToGrid === false ? 'freeform' : preferencesSource.snapMode || (preferencesSource.snapToGrid === true ? 'soft' : 'freeform')),
            showGrid: preferencesSource.showGrid !== false,
            showGuides: preferencesSource.showGuides !== false,
            showPlanner: preferencesSource.showPlanner !== false,
            showMiniMap: preferencesSource.showMiniMap === true,
            maxLiveWidgets: safeNumber(preferencesSource.maxLiveWidgets, 18, 1, 24),
            strokeColor: String(preferencesSource.strokeColor || '#10b981').slice(0, 32),
            fillColor: String(preferencesSource.fillColor || 'rgba(16, 185, 129, 0.10)').slice(0, 64),
            strokeWidth: safeNumber(preferencesSource.strokeWidth, 2, 1, 12),
            connectorStyle: normalizeBoardConnectorStyle(preferencesSource.connectorStyle),
            relationType: normalizeBoardRelationType(preferencesSource.relationType)
        }
    });
}

function normalizeDashboardMode() {
    return DASHBOARD_WORKSPACE_MODE;
}

function normalizeDashboardLayoutPreferences(input) {
    const layout = { ...parseJsonObject(input, {}) };
    const validWidgetKey = key => typeof key === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(key);
    if (Object.prototype.hasOwnProperty.call(layout, 'widgetSizes')) {
        const sizes = parseJsonObject(layout.widgetSizes, {});
        const aliases = { standard: 'standard', compact: 'standard', side: 'standard', wide: 'wide', full: 'full' };
        layout.widgetSizes = Object.fromEntries(Object.entries(sizes)
            .filter(([key, size]) => validWidgetKey(key) && typeof size === 'string' && Object.prototype.hasOwnProperty.call(aliases, size))
            .map(([key, size]) => [key, aliases[size]]));
    }
    if (Object.prototype.hasOwnProperty.call(layout, 'mobileOrder')) {
        layout.mobileOrder = [...new Set((Array.isArray(layout.mobileOrder) ? layout.mobileOrder : []).filter(validWidgetKey))];
    }
    return layout;
}

function normalizeDashboardConfig(raw, role) {
    const layout = normalizeDashboardLayoutPreferences(raw?.layout);
    const mode = normalizeDashboardMode(raw?.mode || layout.mode);
    const boardMeta = defaultBoardMeta(parseJsonObject(raw?.boardMeta || layout.boardMeta, {}));
    const boardState = sanitizeBoardState(raw?.boardState || layout.boardState, role);
    const serverRevision = normalizeDashboardConfigRevision(raw?.server_revision || raw?.serverRevision || raw?.updated_at || raw?.updatedAt);
    return {
        layout: {
            ...layout,
            mode,
            boardMeta,
            boardState
        },
        widgets: Array.isArray(raw?.widgets)
            ? raw.widgets.filter(type => canAccessDashboardWidget(role, type, ROLE_LEVEL) !== false)
            : [],
        theme: raw?.theme || 'default',
        mode,
        boardMeta,
        boardState,
        serverRevision
    };
}

function buildPersistedDashboardConfig(existingRaw, body, role) {
    const existing = normalizeDashboardConfig(existingRaw || {}, role);
    const incomingLayout = body && Object.prototype.hasOwnProperty.call(body, 'layout')
        ? parseJsonObject(body.layout, {})
        : {};
    const mode = normalizeDashboardMode(body?.mode || incomingLayout.mode || existing.mode);
    const boardMeta = defaultBoardMeta({
        ...existing.boardMeta,
        ...parseJsonObject(incomingLayout.boardMeta, {}),
        ...parseJsonObject(body?.boardMeta, {}),
        lastSavedAt: body?.boardMeta?.lastSavedAt || incomingLayout.boardMeta?.lastSavedAt || new Date().toISOString()
    });
    const boardState = body && (Object.prototype.hasOwnProperty.call(body, 'boardState') || incomingLayout.boardState)
        ? sanitizeBoardState(body.boardState || incomingLayout.boardState, role)
        : existing.boardState;
    const widgets = Array.isArray(body?.widgets)
        ? body.widgets.filter(type => canAccessDashboardWidget(role, type, ROLE_LEVEL) !== false)
        : existing.widgets;
    const layout = normalizeDashboardLayoutPreferences({
        ...existing.layout,
        ...incomingLayout,
        mode,
        boardMeta,
        boardState
    });

    return {
        layout,
        widgets,
        theme: body?.theme || existing.theme || 'default',
        mode,
        boardMeta,
        boardState
    };
}

// GET /api/dashboard/config — user's dashboard configuration
function dashboardWidgetCatalog(user) {
    return dashboardSignals.buildDashboardWidgetCatalog({
        role: user?.role,
        defaultWidgetsByRole: DEFAULT_WIDGETS,
        getDefaultWidgets,
        canAccess: type => canAccessDashboardWidget(user?.role, type, ROLE_LEVEL)
    });
}

router.get('/config', async (req, res) => {
    try {
        const result = await pool.query(
            DASHBOARD_CONFIG_SELECT_SQL,
            [req.user.id]
        );
        const widgetCatalog = dashboardWidgetCatalog(req.user);

        if (result.rows.length > 0) {
            return res.json({ success: true, config: normalizeDashboardConfig(result.rows[0], req.user.role), widgetCatalog });
        }

        // Return defaults based on role (retired widgets are never defaults)
        const defaultWidgets = widgetCatalog.defaults;
        const defaultConfig = normalizeDashboardConfig({
            layout: {},
            widgets: defaultWidgets,
            theme: 'default',
            mode: DASHBOARD_WORKSPACE_MODE
        }, req.user.role);
        res.json({
            success: true,
            config: defaultConfig,
            isDefault: true,
            widgetCatalog
        });
    } catch (err) {
        log.error('Failed to get dashboard config', err);
        res.status(500).json({ error: 'Failed to load dashboard config' });
    }
});

// PUT /api/dashboard/config — save user's dashboard configuration
router.put('/config', async (req, res) => {
    try {
        const existingResult = await pool.query(
            DASHBOARD_CONFIG_SELECT_SQL,
            [req.user.id]
        );
        const existingRaw = existingResult.rows[0] || null;
        const baseRevision = requestedDashboardConfigBaseRevision(req.body || {});
        if (existingRaw) {
            const currentRevision = normalizeDashboardConfigRevision(existingRaw.server_revision || existingRaw.updated_at);
            if (!baseRevision || baseRevision !== currentRevision) {
                return res.status(409).json(dashboardConfigConflictPayload(existingRaw, req.user.role, baseRevision ? 'stale_revision' : 'missing_revision'));
            }
        } else if (baseRevision) {
            return res.status(409).json(dashboardConfigConflictPayload(null, req.user.role, 'missing_server_config'));
        }
        const sourceRaw = existingRaw || {
            layout: {},
            widgets: getDefaultWidgets(req.user.role),
            theme: 'default'
        };
        const nextConfig = buildPersistedDashboardConfig(sourceRaw, req.body || {}, req.user.role);
        const params = [req.user.id, JSON.stringify(nextConfig.layout), JSON.stringify(nextConfig.widgets), nextConfig.theme || 'default'];
        const saveResult = existingRaw
            ? await pool.query(DASHBOARD_CONFIG_UPSERT_SQL, [...params, baseRevision])
            : await pool.query(DASHBOARD_CONFIG_INSERT_SQL, params);
        if (saveResult.rows.length < 1) {
            const currentResult = await pool.query(DASHBOARD_CONFIG_SELECT_SQL, [req.user.id]);
            return res.status(409).json(dashboardConfigConflictPayload(currentResult.rows[0] || null, req.user.role, 'concurrent_write'));
        }

        res.json({ success: true, config: normalizeDashboardConfig(saveResult.rows[0], req.user.role) });
    } catch (err) {
        log.error('Failed to save dashboard config', err);
        res.status(500).json({ error: 'Failed to save dashboard config' });
    }
});

// GET /api/dashboard/widgets/:type — widget-specific data
router.get('/widgets/:type', requireDashboardWidgetRevenue, allowDashboardPublicCatalogResponse, shapeDashboardRevenue, async (req, res) => {
    try {
        const { type } = req.params;
        const widgetAccess = canAccessDashboardWidget(req.user.role, type, ROLE_LEVEL);
        if (widgetAccess === false) {
            return res.status(403).json({ error: 'Insufficient widget permissions' });
        }
        if (['my_schedule', 'staff_today'].includes(type) && !canReadStaffSchedule(req.user)) {
            return res.status(403).json({ error: 'Insufficient permissions', code: 'STAFF_SCHEDULE_READ_DENIED' });
        }
        const businessScope = dashboardBusinessScope(req, res);
        if (!businessScope) return;

        let data = {};

        if (dashboardSignals.isRetiredDashboardWidget(type)) {
            return res.json({ success: true, data: dashboardSignals.retiredWidgetPayload(type) });
        }

        switch (type) {
            case 'tasks': {
                const params = [];
                const visibility = buildTaskVisibilityScope(req.user, params, 't');
                const ownFilter = buildOwnTaskFilter(req.user, params, 't');
                const taskBusinessCondition = appendDashboardBusinessScope(params, businessScope, 't');
                const result = await pool.query(`
                    SELECT t.id, t.title, t.status, t.priority, t.deadline, t.category,
                           t.owner_user_id, t.assigned_to, t.owner, t.updated_at, t.created_at,
                           t.task_mode, t.task_kind, t.visibility, t.workflow_state, t.focus_rank,
                           ${dashboardTaskTimingSelect('t')},
                           u.name AS owner_name, u.username AS owner_username,
                           ${TASK_SUBSTITUTION_SELECT}
                    FROM tasks t
                    LEFT JOIN users u ON u.id = t.owner_user_id
                    WHERE ${dashboardActionableTaskSql('t')}
                    ${visibility}
                    ${ownFilter}
                    ${taskBusinessCondition}
                    ORDER BY
                        CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                        ${taskKpiWorkloadDateSql('t')} ASC NULLS LAST
                    LIMIT 10
                `, params);
                const tasks = taskWidgetPayload(result.rows).map(row => dashboardFocusTask(row, getKyivDateStr()));
                data = { tasks, intelligence: buildTaskOperationsSummary(tasks) };
                break;
            }

            case 'my_focus': {
                const today = getKyivDateStr();
                const params = [];
                const ownFilter = buildOwnTaskFilter(req.user, params, 't');
                const visibility = buildTaskVisibilityScope(req.user, params, 't');
                const taskBusinessCondition = appendDashboardBusinessScope(params, businessScope, 't');
                const result = await pool.query(`
                    WITH candidates AS (
                        SELECT t.id, t.title, t.status, t.priority, t.deadline, t.category, t.business_context,
                               t.owner_user_id, t.assigned_to, t.owner, t.updated_at, t.created_at,
                               t.task_mode, t.task_kind, t.visibility, t.workflow_state, t.focus_rank,
                               ${dashboardTaskTimingSelect('t')},
                               u.name AS owner_name, u.username AS owner_username,
                               ${TASK_SUBSTITUTION_SELECT},
                               ROW_NUMBER() OVER (
                                   PARTITION BY (COALESCE(t.focus_rank, 0) > 0)
                                   ORDER BY
                                       CASE WHEN (${dashboardTaskEffectiveDueSql('t')} BETWEEN NOW() AND NOW() + INTERVAL '2 hours')
                                                 OR (t.priority IN ('critical', 'urgent', 'high') AND ${taskKpiWorkloadDateSql('t')} = (NOW() AT TIME ZONE 'Europe/Kyiv')::date) THEN 0
                                            WHEN COALESCE(t.focus_rank, 0) > 0 THEN 1
                                            WHEN ${taskKpiWorkloadDateSql('t')} < (NOW() AT TIME ZONE 'Europe/Kyiv')::date THEN 3 ELSE 2 END,
                                       NULLIF(t.focus_rank, 0) ASC NULLS LAST,
                                       ${dashboardTaskEffectiveDueSql('t')} ASC NULLS LAST,
                                       t.updated_at DESC, t.id
                               ) AS preview_rank
                        FROM tasks t
                        LEFT JOIN users u ON u.id = t.owner_user_id
                        WHERE ${dashboardFocusAvailableSql('t')}
                        ${ownFilter} ${visibility} ${taskBusinessCondition}
                    )
                    SELECT * FROM candidates WHERE preview_rank <= 3
                    ORDER BY CASE WHEN COALESCE(focus_rank, 0) > 0 THEN 0 ELSE 1 END, preview_rank
                `, params);
                const countParams = [];
                const countOwn = buildOwnTaskFilter(req.user, countParams, 't');
                const countVisibility = buildTaskVisibilityScope(req.user, countParams, 't');
                countParams.push(today);
                const countTodayRef = `$${countParams.length}`;
                const countBusinessCondition = appendDashboardBusinessScope(countParams, businessScope, 't');
                const counts = await pool.query(`
                    SELECT
                        COUNT(*) FILTER (WHERE ${taskKpiCanonicalOverdueSql('t', `${countTodayRef}::date`)})::int AS overdue_count,
                        COUNT(*) FILTER (WHERE COALESCE(t.workflow_state, 'todo') = 'waiting' OR COALESCE(t.task_kind, 'action') = 'waiting')::int AS waiting_count,
                        COUNT(*) FILTER (WHERE COALESCE(t.focus_rank, 0) > 0)::int AS selected_count,
                        COUNT(*) FILTER (WHERE COALESCE(t.focus_rank, 0) <= 0)::int AS recommended_count,
                        COUNT(*)::int AS actionable_count
                    FROM tasks t
                    WHERE ${dashboardFocusAvailableSql('t')} ${countOwn} ${countVisibility} ${countBusinessCondition}
                `, countParams);
                const candidates = taskWidgetPayload(result.rows).map(row => dashboardFocusTask(row, today));
                const selectedTasks = candidates.filter(row => row.isSelectedFocus);
                const recommendedTasks = candidates.filter(row => !row.isSelectedFocus);
                data = {
                    tasks: [...selectedTasks, ...recommendedTasks].slice(0, 3),
                    selectedTasks, recommendedTasks,
                    selectedCount: Number(counts.rows[0]?.selected_count || 0),
                    recommendedCount: Number(counts.rows[0]?.recommended_count || 0),
                    actionableCount: Number(counts.rows[0]?.actionable_count || 0),
                    overdueCount: Number(counts.rows[0]?.overdue_count || 0),
                    waitingCount: Number(counts.rows[0]?.waiting_count || 0),
                    meta: { ...dashboardSourceMeta(businessScope), sourceStates: { tasks: 'ready' },
                        metricContracts: { selectedCount: 'active visible own tasks with focus_rank > 0, excluding currently snoozed tasks',
                            overdueCount: 'canonical task KPI overdue policy; effective working date, not original deadline',
                            recommendations: 'visible own actionable tasks, not user-selected focus' } }
                };
                break;
            }

            case 'bookings_today': {
                data = await dashboardSignals.buildBookingsToday(req.user, businessScope);
                break;
            }

            case 'nearest_event': {
                data = await loadNearestEventWidgetData(req.user, businessScope);
                break;
            }

            case 'my_schedule': {
                const today = getKyivDateStr();
                const params = [req.user.id, today];
                const scheduleScope = appendDashboardBusinessScope(params, businessScope, 'ss');
                if (req.query.view === 'personal-summary') {
                    const result = await pool.query(`
                        SELECT ss.date, ss.status, ss.shift_start AS start_time, ss.shift_end AS end_time, ss.note,
                               COALESCE(profession.title, employee.position) AS profession_title
                        FROM staff_schedule ss
                        JOIN employee_profiles ep ON ep.staff_id = ss.staff_id AND ep.is_active IS DISTINCT FROM false
                        JOIN staff employee ON employee.id = ss.staff_id AND employee.is_active IS DISTINCT FROM false
                        LEFT JOIN hr_professions profession ON profession.key = COALESCE(NULLIF(ss.profession_key, ''), employee.role_type)
                        WHERE ep.user_id = $1 AND ss.date::date >= $2::date ${scheduleScope}
                          AND (ss.date::date = $2::date OR ss.status IN ('working', 'remote'))
                        ORDER BY ss.date ASC
                        LIMIT 2
                    `, params);
                    data = { today, shifts: result.rows };
                    break;
                }
                const result = await pool.query(`
                    SELECT ss.date, ss.status, ss.shift_start as start_time, ss.shift_end as end_time, ss.note,
                           COALESCE((
                               SELECT jsonb_agg(jsonb_build_object(
                                   'id', hss.id,
                                   'segmentId', hss.id,
                                   'professionKey', hss.profession_key,
                                   'start', LEFT(hss.planned_start::text, 5),
                                   'end', LEFT(hss.planned_end::text, 5),
                                   'breakMinutes', hss.break_minutes,
                                   'additionalRoles', COALESCE((
                                       SELECT jsonb_agg(jsonb_build_object(
                                           'professionKey', hssr.profession_key,
                                           'compensationMode', hssr.compensation_mode,
                                           'payMultiplier', hssr.pay_multiplier,
                                           'policyVersion', hssr.policy_version,
                                           'countsAsPhysicalTime', false
                                       ) ORDER BY hssr.profession_key)
                                       FROM hr_shift_segment_roles hssr
                                       WHERE hssr.segment_id = hss.id
                                   ), '[]'::jsonb),
                                   'additionalProfessionKeys', COALESCE((
                                       SELECT jsonb_agg(hssr.profession_key ORDER BY hssr.profession_key)
                                       FROM hr_shift_segment_roles hssr
                                       WHERE hssr.segment_id = hss.id
                                   ), '[]'::jsonb),
                                   'countsAsPhysicalTime', true,
                                   'physicalTimeSource', 'segment'
                               ) ORDER BY hss.sort_order, hss.planned_start, hss.id)
                               FROM hr_shifts hs
                               JOIN hr_shift_segments hss ON hss.hr_shift_id = hs.id
                               WHERE hs.staff_id = ss.staff_id AND hs.shift_date = ss.date::date
                           ), '[]'::jsonb) AS segments
                    FROM staff_schedule ss
                    JOIN employee_profiles ep ON ep.staff_id = ss.staff_id
                    WHERE ep.user_id = $1 AND ss.date::date >= $2::date ${scheduleScope}
                    ORDER BY ss.date ASC
                    LIMIT 7
                `, params);
                data = { shifts: result.rows };
                break;
            }

            case 'team_online': {
                const rawLimit = parseInt(req.query.limit, 10);
                const limit = Math.max(5, Math.min(Number.isInteger(rawLimit) ? rawLimit : 30, 80));
                const scope = String(req.query.scope || 'online').toLowerCase();
                const includeHistory = ['history', 'all', 'shift', 'last_seen'].includes(scope);
                const onlineUserIds = (typeof getOnlineUserIds === 'function' ? getOnlineUserIds() : [])
                    .map(id => parseInt(id, 10))
                    .filter(id => Number.isInteger(id) && id > 0);
                const onlineSet = new Set(onlineUserIds.map(String));
                if (!includeHistory && onlineUserIds.length === 0) {
                    data = {
                        online: [],
                        users: [],
                        meta: {
                            scope: 'online',
                            onlineSource: 'websocket_online_users',
                            lastSeenSource: 'hidden_until_history_enabled',
                            onlineCount: 0,
                            recentlyActiveCount: 0,
                            returned: 0,
                            limit,
                            refreshable: true
                        }
                    };
                    break;
                }
                const result = await pool.query(`
                    SELECT u.id, u.username, u.name, u.role,
                           u.last_seen_at AS user_last_seen_at,
                           ep.last_activity_at AS profile_last_activity_at,
                           COALESCE(u.last_seen_at, ep.last_activity_at) AS last_seen
                    FROM users u
                    LEFT JOIN employee_profiles ep ON ep.user_id = u.id AND ep.is_active = true
                    WHERE COALESCE(u.is_active, true) = true
                    AND u.role NOT IN ('bot', 'viewer')
                    AND lower(COALESCE(u.username, '')) NOT LIKE 'openclaw%'
                    AND lower(COALESCE(u.username, '')) NOT LIKE 'open_claw%'
                    AND lower(COALESCE(u.username, '')) NOT LIKE 'open-claw%'
                    AND lower(COALESCE(u.name, '')) NOT LIKE 'openclaw%'
                    AND lower(COALESCE(u.name, '')) NOT LIKE 'open claw%'
                    AND ($3::boolean = true OR u.id = ANY($1::int[]))
                    ORDER BY
                        CASE WHEN u.id = ANY($1::int[]) THEN 0 ELSE 1 END,
                        COALESCE(u.last_seen_at, ep.last_activity_at) DESC NULLS LAST,
                        COALESCE(NULLIF(u.name, ''), u.username) ASC,
                        u.id ASC
                    LIMIT $2
                `, [onlineUserIds, limit, includeHistory]);
                const now = Date.now();
                const users = result.rows.map(row => {
                    const lastSeenDate = row.last_seen ? new Date(row.last_seen) : null;
                    const diffMs = lastSeenDate && !Number.isNaN(lastSeenDate.getTime()) ? now - lastSeenDate.getTime() : null;
                    const recentlyActive = diffMs !== null && diffMs >= 0 && diffMs <= 5 * 60 * 1000;
                    const isOnline = onlineSet.has(String(row.id));
                    return {
                        id: row.id,
                        username: row.username || null,
                        name: row.name || row.username || `User #${row.id}`,
                        role: row.role || null,
                        isOnline,
                        recentlyActive,
                        status: isOnline ? 'online' : (recentlyActive ? 'recently_active' : 'offline'),
                        lastSeen: row.last_seen || null,
                        lastSeenAt: row.last_seen || null,
                        userLastSeenAt: row.user_last_seen_at || null,
                        profileLastActivityAt: row.profile_last_activity_at || null
                    };
                });
                data = {
                    online: users,
                    users,
                    meta: {
                        scope: includeHistory ? 'history' : 'online',
                        onlineSource: 'websocket_online_users',
                        lastSeenSource: 'users.last_seen_at_or_employee_profiles.last_activity_at',
                        onlineCount: users.filter(user => user.isOnline).length,
                        recentlyActiveCount: users.filter(user => !user.isOnline && user.recentlyActive).length,
                        returned: users.length,
                        limit,
                        refreshable: true
                    }
                };
                break;
            }

            case 'quick_stats': {
                data = await dashboardSignals.buildQuickStats(req.user, businessScope);
                break;
            }

            case 'alerts': {
                // Same builder as GET /api/dashboard/alerts (D-11): one definition per signal, id links everywhere.
                data = await dashboardSignals.buildAlertCenter(req.user, businessScope);
                break;
            }

            case 'event_risk_summary': {
                data = await dashboardSignals.buildEventRiskSummary(req.user, businessScope);
                break;
            }

            case 'leads_new': {
                data = await dashboardSignals.buildLeadsNew(req.user, businessScope);
                break;
            }

            case 'funnel': {
                const queue = await buildWorkQueue({
                    pool,
                    user: req.user,
                    limit: 1,
                    replyScope: 'all',
                    replySla: 'all',
                    replyOwner: 'all',
                    replyEscalation: 'all',
                    businessScope
                });
                const warnings = Array.isArray(queue?.meta?.warnings) ? queue.meta.warnings : [];
                const funnelWarnings = warnings.filter(warning => String(warning?.source || '') === 'leads_funnel_summary');
                const funnelInsights = queue?.meta?.funnelInsights || {};
                // WorkQueue limits each SQL source independently; this is the earliest complete callback bucket, not a global preview.
                const followUps = queue?.buckets?.find(bucket => bucket.key === 'callback_due')?.items
                    || (queue?.items || []).filter(item => item.bucket === 'callback_due');
                const followUpsFailed = warnings.some(warning => warning?.source === 'lead_followups');
                data = {
                    funnelInsights,
                    followUps,
                    meta: {
                        warnings,
                        partial: funnelWarnings.length > 0 || followUpsFailed,
                        sourceStates: { funnel: funnelWarnings.length ? 'error' : 'ready', followUps: followUpsFailed ? 'error' : 'ready' },
                        sourceErrors: funnelWarnings,
                        // Transitional mirrors for the current client; remove once the widget reads the top-level fields.
                        funnelInsights,
                        followUps,
                        deprecatedFields: ['meta.funnelInsights', 'meta.followUps']
                    }
                };
                break;
            }

            case 'finance_today': {
                const finToday = getKyivDateStr();
                const meta = dashboardSourceMeta(businessScope);
                const revenueParams = [finToday];
                const revenueVisibility = getVisibleBookingScope(req.user, revenueParams, 'b');
                const revenueBusinessCondition = appendDashboardBusinessScope(revenueParams, businessScope, 'b');
                const bookingCountParams = [finToday];
                const bookingCountVisibility = getVisibleBookingScope(req.user, bookingCountParams, 'b');
                const bookingCountBusinessCondition = appendDashboardBusinessScope(bookingCountParams, businessScope, 'b');
                const expenseParams = [finToday];
                const expenseBusinessCondition = appendDashboardBusinessScope(expenseParams, businessScope, 'ft');
                const [revenue, expenses, bookingCount] = await Promise.all([
                    dashboardSource(meta, 'bookingValue', `SELECT COALESCE(SUM(b.price), 0) as total FROM bookings b WHERE ${businessBookingSql('b')} AND b.date = $1 AND b.status = 'confirmed' AND NULLIF(BTRIM(COALESCE(b.linked_to::text, '')), '') IS NULL ${revenueVisibility.sql} ${revenueBusinessCondition}`, revenueParams),
                    dashboardSource(meta, 'expenses', `SELECT COALESCE(SUM(ft.amount), 0) as total FROM finance_transactions ft WHERE ft.date = $1 AND ft.type = 'expense' ${expenseBusinessCondition}`, expenseParams),
                    dashboardSource(meta, 'bookings', `SELECT COUNT(*) as count FROM bookings b WHERE b.date = $1 AND ${dashboardSignals.bookingsTodaySql('b')} ${bookingCountVisibility.sql} ${bookingCountBusinessCondition}`, bookingCountParams)
                ]);
                data = { bookingValue: dashboardNumber(revenue, 'total'), revenue: dashboardNumber(revenue, 'total'),
                    expenses: dashboardNumber(expenses, 'total'), bookings: dashboardNumber(bookingCount, 'count'),
                    date: finToday, meta: { ...meta, notCalculated: ['profit'], metricContracts: { revenue: 'compatibility alias for bookingValue: SUM confirmed bookings.price, not payments or profit',
                        expenses: 'SUM recorded expense transactions for selected date and business', profit: 'not calculated from booking prices; field omitted' } } };
                break;
            }

            case 'announcements': {
                const result = await pool.query(`
                    SELECT id, title, text_content as content, priority, created_at, created_by as author_name
                    FROM announcements
                    WHERE status = 'active'
                    ORDER BY priority DESC, created_at DESC
                    LIMIT 5
                `);
                data = { announcements: result.rows };
                break;
            }

            case 'weather': {
                data = await getCachedData('weather', 1800, fetchWeather, { shouldCache: payload => !payload?.error });
                break;
            }

            case 'currency': {
                data = await loadCurrencyWidgetData();
                break;
            }

            case 'reports_today': {
                const repToday = getKyivDateStr();
                const meta = dashboardSourceMeta(businessScope);
                const params = [repToday];
                const businessCondition = appendDashboardBusinessScope(params, businessScope, 'r');
                const [repIncome, repExpense, repNew] = await Promise.all([
                    dashboardSource(meta, 'income', `SELECT COALESCE(SUM(r.amount), 0) as total FROM reports r WHERE (r.created_at AT TIME ZONE 'Europe/Kyiv')::date = $1::date AND r.type = 'income' ${businessCondition}`, params),
                    dashboardSource(meta, 'expense', `SELECT COALESCE(SUM(r.amount), 0) as total FROM reports r WHERE (r.created_at AT TIME ZONE 'Europe/Kyiv')::date = $1::date AND r.type = 'expense' ${businessCondition}`, params),
                    dashboardSource(meta, 'newCount', `SELECT COUNT(*) as count FROM reports r WHERE (r.created_at AT TIME ZONE 'Europe/Kyiv')::date = $1::date AND r.status = 'new' ${businessCondition}`, params)
                ]);
                data = { income: dashboardNumber(repIncome, 'total'), expense: dashboardNumber(repExpense, 'total'),
                    newCount: dashboardNumber(repNew, 'count'), date: repToday, meta };
                break;
            }

            case 'exceptions': {
                data = await dashboardSignals.buildExceptions(req.user, businessScope);
                break;
            }

            // v39.10: Staff on shift today
            case 'staff_today': {
                const today = getKyivDateStr();
                const yesterdayDate = new Date(`${today}T12:00:00Z`);
                yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
                const yesterday = yesterdayDate.toISOString().slice(0, 10);
                const shiftParams = [today, yesterday];
                const shiftScope = appendDashboardBusinessScope(shiftParams, businessScope, 'ss');
                const absenceParams = [today];
                const absenceScope = appendDashboardBusinessScope(absenceParams, businessScope, 'ss');
                const result = await pool.query(`
                    SELECT DISTINCT ON (s.id) s.id, s.name, s.department, s.position, s.color,
                           ss.shift_start, ss.shift_end, ss.status,
                           COALESCE((
                               SELECT jsonb_agg(jsonb_build_object(
                                   'id', hss.id,
                                   'segmentId', hss.id,
                                   'professionKey', hss.profession_key,
                                   'start', LEFT(hss.planned_start::text, 5),
                                   'end', LEFT(hss.planned_end::text, 5)
                               ) ORDER BY hss.sort_order, hss.planned_start, hss.id)
                               FROM hr_shifts hs_all
                               JOIN hr_shift_segments hss ON hss.hr_shift_id = hs_all.id
                               WHERE hs_all.staff_id = ss.staff_id AND hs_all.shift_date = ss.date::date
                           ), '[]'::jsonb) AS segments,
                           CASE WHEN u.last_seen_at > NOW() - INTERVAL '5 minutes' THEN true ELSE false END AS is_online
                    FROM staff_schedule ss
                    JOIN staff s ON s.id = ss.staff_id
                    LEFT JOIN employee_profiles ep ON ep.staff_id = s.id AND ep.is_active = true
                    LEFT JOIN users u ON u.id = ep.user_id
                    WHERE ss.date::date IN ($1::date, $2::date) AND s.is_active = true AND ss.status IN ('working', 'remote') ${shiftScope}
                      AND EXISTS (
                          SELECT 1
                          FROM hr_shifts hs_now
                          JOIN hr_shift_segments hss_now ON hss_now.hr_shift_id = hs_now.id
                          WHERE hs_now.staff_id = ss.staff_id
                            AND hs_now.shift_date = ss.date::date
                            AND (
                                (ss.date::date = $1::date
                                 AND hss_now.planned_end > hss_now.planned_start
                                 AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')::time >= hss_now.planned_start
                                 AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')::time < hss_now.planned_end)
                                OR
                                (ss.date::date = $1::date
                                 AND hss_now.planned_end <= hss_now.planned_start
                                 AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')::time >= hss_now.planned_start)
                                OR
                                (ss.date::date = $2::date
                                 AND hss_now.planned_end <= hss_now.planned_start
                                 AND (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Kyiv')::time < hss_now.planned_end)
                            )
                      )
                    ORDER BY s.id, ss.shift_start, s.department, s.name
                `, shiftParams);
                const absent = await pool.query(`
                    SELECT s.name, ss.status FROM staff_schedule ss
                    JOIN staff s ON s.id = ss.staff_id
                    WHERE ss.date = $1 AND s.is_active = true AND ss.status IN ('sick', 'vacation') ${absenceScope}
                    ORDER BY s.name
                `, absenceParams);
                data = { onShift: result.rows, absent: absent.rows, date: today };
                break;
            }

            // v39.10: Team tasks (for managers — all team's tasks)
            case 'team_tasks': {
                const params = [];
                const visibility = buildTaskVisibilityScope(req.user, params, 't');
                const taskBusinessCondition = appendDashboardBusinessScope(params, businessScope, 't');
                const result = await pool.query(`
                    SELECT t.id, t.title, t.assigned_to, t.owner, t.owner_user_id, t.business_context,
                           u.name AS owner_name, u.username AS owner_username,
                           t.status, t.priority, t.deadline, t.updated_at, t.created_at,
                           ${dashboardTaskTimingSelect('t')},
                           ${TASK_SUBSTITUTION_SELECT}
                    FROM tasks t
                    LEFT JOIN users u ON u.id = t.owner_user_id
                    WHERE ${dashboardActionableTaskSql('t')}
                    ${visibility}
                    ${taskBusinessCondition}
                    ORDER BY
                        CASE WHEN ${taskKpiCanonicalOverdueSql('t')} THEN 0 ELSE 1 END,
                        CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
                        t.deadline ASC NULLS LAST
                    LIMIT 15
                `, params);
                const statsParams = [];
                const statsVisibility = buildTaskVisibilityScope(req.user, statsParams, 't');
                const statsBusinessCondition = appendDashboardBusinessScope(statsParams, businessScope, 't');
                const stats = await pool.query(`
                    SELECT
                        COUNT(*) FILTER (WHERE t.status = 'todo')::int AS todo,
                        COUNT(*) FILTER (WHERE t.status = 'in_progress')::int AS in_progress,
                        COUNT(*) FILTER (WHERE ${taskKpiCanonicalOverdueSql('t')})::int AS overdue
                    FROM tasks t
                    WHERE ${dashboardActionableTaskSql('t')} ${statsVisibility} ${statsBusinessCondition}
                `, statsParams);
                const tasks = taskWidgetPayload(result.rows).map(row => dashboardFocusTask(row, getKyivDateStr()));
                data = { tasks, stats: stats.rows[0], intelligence: buildTaskOperationsSummary(tasks) };
                break;
            }

            // v39.10: HR widget — absences, leaves, birthdays, contracts
            case 'hr_overview': {
                const today = getKyivDateStr();
                const weekStr = addDays(today, 7);
                const meta = dashboardSourceMeta(businessScope);
                const staffAccess = legacyBusinessSurfaceAccess(req, 'staff');
                const absenceParams = [today];
                const absenceScope = appendDashboardBusinessScope(absenceParams, businessScope, 'ss');
                const [absences, pendingLeaves, birthdays] = await Promise.all([
                    dashboardSource(meta, 'absent', `SELECT s.name, ss.status FROM staff_schedule ss JOIN staff s ON s.id = ss.staff_id
                        WHERE ss.date = $1 AND ss.status IN ('sick','vacation') AND s.is_active = true ${absenceScope} ORDER BY s.name`, absenceParams),
                    staffAccess.available ? dashboardSource(meta, 'pendingLeaves', `SELECT lr.id, s.name, lr.type, lr.date_from, lr.date_to FROM leave_requests lr
                        JOIN staff s ON s.id = lr.staff_id WHERE lr.status = 'pending' ORDER BY lr.created_at DESC LIMIT 5`) : dashboardUnavailableSource(meta, 'pendingLeaves', staffAccess),
                    staffAccess.available ? dashboardSource(meta, 'birthdays', `SELECT name, birth_date FROM staff WHERE is_active = true AND birth_date IS NOT NULL
                        AND to_char(birth_date::date, 'MM-DD') IN (
                            SELECT to_char(day, 'MM-DD') FROM generate_series($1::date, $2::date, INTERVAL '1 day') AS day
                        ) ORDER BY to_char(birth_date::date, 'MM-DD'), name`, [today, weekStr]) : dashboardUnavailableSource(meta, 'birthdays', staffAccess)
                ]);
                data = {
                    absent: absences.rows,
                    pendingLeaves: pendingLeaves.rows,
                    birthdays: birthdays.rows,
                    meta: finalizeDashboardAvailability({ ...meta, notCalculated: ['contractsExpiring'] })
                };
                break;
            }

            // v39.10: Director P&L widget
            case 'director_pnl': {
                const today = getKyivDateStr();
                const ws = dashboardWeekStart(today);
                const monthStart = today.slice(0, 7) + '-01';
                const meta = dashboardSourceMeta(businessScope);
                async function period(from, key) {
                    const params = [from, today];
                    const visibility = getVisibleBookingScope(req.user, params, 'b');
                    const businessCondition = appendDashboardBusinessScope(params, businessScope, 'b');
                    const expenseParams = [from, today];
                    const expenseBusinessCondition = appendDashboardBusinessScope(expenseParams, businessScope, 'ft');
                    const [bookings, expenses] = await Promise.all([
                        dashboardSource(meta, `${key}BookingValue`, `SELECT COALESCE(SUM(b.price),0) AS total FROM bookings b WHERE ${businessBookingSql('b')} AND b.date::date BETWEEN $1::date AND $2::date AND b.status = 'confirmed' AND b.linked_to IS NULL ${visibility.sql} ${businessCondition}`, params),
                        dashboardSource(meta, `${key}Expenses`, `SELECT COALESCE(SUM(ft.amount),0) AS total FROM finance_transactions ft WHERE ft.date::date BETWEEN $1::date AND $2::date AND ft.type = 'expense' ${expenseBusinessCondition}`, expenseParams)
                    ]);
                    return { from, to: today, bookingValue: dashboardNumber(bookings, 'total'), revenue: dashboardNumber(bookings, 'total'),
                        expenses: dashboardNumber(expenses, 'total') };
                }
                const [week, month] = await Promise.all([period(ws, 'week'), period(monthStart, 'month')]);
                data = { week, month,
                    meta: { ...meta, notCalculated: ['profit', 'staffCount', 'dailyStaffCost'], metricContracts: { revenue: 'compatibility alias for confirmed parent booking prices; not payments',
                        expenses: 'recorded expense transactions', profit: 'not calculated; booking prices do not establish accounting profit' } } };
                break;
            }

            default:
                return res.status(400).json({ error: 'Unknown widget type' });
        }

        res.json({ success: true, data });
    } catch (err) {
        log.error(`Widget data error (${req.params.type})`, err);
        res.status(500).json({ error: 'Failed to load widget data' });
    }
});

// GET /api/dashboard/today — aggregate "today" data for quick overview
router.get('/today', shapeDashboardRevenue, async (req, res) => {
    try {
        const businessScope = dashboardBusinessScope(req, res);
        if (!businessScope) return;
        const today = getKyivDateStr();
        const taskParams = [];
        const taskVisibility = buildTaskVisibilityScope(req.user, taskParams, 't');
        const ownTaskFilter = buildOwnTaskFilter(req.user, taskParams, 't');
        const taskBusinessCondition = appendDashboardBusinessScope(taskParams, businessScope, 't');
        const bookingCountParams = [today];
        const bookingCountVisibility = getVisibleBookingScope(req.user, bookingCountParams, 'b');
        const bookingCountBusinessCondition = appendDashboardBusinessScope(bookingCountParams, businessScope, 'b');
        const revenueParams = [today];
        const revenueVisibility = getVisibleBookingScope(req.user, revenueParams, 'b');
        const revenueBusinessCondition = appendDashboardBusinessScope(revenueParams, businessScope, 'b');
        const newLeadParams = [];
        const newLeadBusinessCondition = appendDashboardBusinessScope(newLeadParams, businessScope, 'l');

        const [bookings, tasks, revenue, teamOnline, newLeads] = await Promise.all([
            pool.query(`SELECT COUNT(*) as count FROM bookings b WHERE ${businessBookingSql('b')} AND b.date = $1 AND b.status != 'cancelled' ${bookingCountVisibility.sql} ${bookingCountBusinessCondition}`, bookingCountParams),
            pool.query(`SELECT COUNT(*) as count
                        FROM tasks t
                        WHERE COALESCE(t.status, 'todo') NOT IN ('done', 'cancelled', 'archived')
                        ${taskVisibility}
                        ${ownTaskFilter}
                        ${taskBusinessCondition}`, taskParams),
            pool.query(`SELECT COALESCE(SUM(b.price), 0) as total FROM bookings b WHERE ${businessBookingSql('b')} AND b.date = $1 AND b.status = 'confirmed' ${revenueVisibility.sql} ${revenueBusinessCondition}`, revenueParams),
            pool.query("SELECT COUNT(*) as count FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id WHERE u.is_active = true AND ep.last_activity_at > NOW() - INTERVAL '5 minutes'"),
            pool.query(`SELECT COUNT(*) as count FROM leads l WHERE COALESCE(l.pipeline_stage, 'new') = 'new' AND ${SALES_LEAD_TYPE_FILTER} ${newLeadBusinessCondition}`, newLeadParams),
        ]);

        res.json({
            success: true,
            data: {
                date: today,
                bookingsToday: parseInt(bookings.rows[0].count),
                myActiveTasks: parseInt(tasks.rows[0].count),
                revenueToday: parseFloat(revenue.rows[0].total),
                teamOnline: parseInt(teamOnline.rows[0].count),
                newLeads: parseInt(newLeads.rows[0].count),
                meta: {
                    businessScope: dashboardBusinessScopeMeta(businessScope),
                    scopedCounters: ['bookingsToday', 'myActiveTasks', 'revenueToday', 'newLeads'],
                    globalCounters: ['teamOnline']
                }
            }
        });
    } catch (err) {
        log.error('Dashboard /today error', err);
        res.status(500).json({ error: 'Failed to load today data' });
    }
});

// --- Cache helpers ---
async function getCachedData(key, ttlSeconds, fetchFn, { shouldCache = () => true } = {}) {
    try {
        const cached = await pool.query(
            'SELECT data FROM dashboard_cache WHERE cache_key = $1 AND expires_at > NOW()',
            [key]
        );
        if (cached.rows.length > 0) {
            return cached.rows[0].data;
        }

        const freshData = await fetchFn();
        // A failed fetch is returned once but never cached, so the next request retries (D-15).
        if (!shouldCache(freshData)) return freshData;
        await pool.query(`
            INSERT INTO dashboard_cache (cache_key, data, expires_at)
            VALUES ($1, $2, NOW() + make_interval(secs => $3))
            ON CONFLICT (cache_key)
            DO UPDATE SET data = $2, expires_at = NOW() + make_interval(secs => $3)
        `, [key, JSON.stringify(freshData), ttlSeconds]);

        return freshData;
    } catch (err) {
        log.error(`Cache error for ${key}`, err);
        return {};
    }
}

const WEATHER_FETCH_TIMEOUT_MS = 5000;

async function fetchWeather() {
    try {
        // Kyiv weather via Open-Meteo (free, no API key)
        const resp = await fetch('https://api.open-meteo.com/v1/forecast?latitude=50.45&longitude=30.52&current=temperature_2m,weather_code,wind_speed_10m&timezone=Europe/Kyiv',
            { signal: AbortSignal.timeout(WEATHER_FETCH_TIMEOUT_MS) });
        if (!resp.ok) return { error: 'Weather API unavailable' };
        const data = await resp.json();
        const current = data.current || {};
        return {
            temperature: current.temperature_2m,
            weatherCode: current.weather_code ?? current.weathercode,
            windSpeed: current.wind_speed_10m ?? current.windspeed_10m,
            city: 'Київ',
            updatedAt: current.time || null
        };
    } catch {
        return { error: 'Weather fetch failed' };
    }
}

// --- Currency widget (sidebar picker + finance modal) ---
// Official National Bank of Ukraine feed: free, no key, one JSON list per day.
const NBU_EXCHANGE_URL = 'https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json';
const CURRENCY_WIDGET_CODES = Object.freeze(['USD', 'EUR', 'PLN', 'GBP', 'CZK']);
const CURRENCY_WIDGET_NAMES = Object.freeze({
    USD: 'Долар США',
    EUR: 'Євро',
    PLN: 'Злотий',
    GBP: 'Фунт стерлінгів',
    CZK: 'Чеська крона'
});
const CURRENCY_CACHE_KEY = 'currency';
const CURRENCY_LAST_GOOD_KEY = 'currency_last_good';
const CURRENCY_FRESH_TTL_SECONDS = 3600;
const CURRENCY_RETRY_TTL_SECONDS = 300;
const CURRENCY_LAST_GOOD_TTL_SECONDS = 7 * 24 * 3600;
const CURRENCY_FETCH_TIMEOUT_MS = 8000;
let currencyMemoryLastGood = null;

function normalizeNbuCurrencyRows(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const rates = {};
    let date = null;
    for (const code of CURRENCY_WIDGET_CODES) {
        const row = list.find(item => item && item.cc === code);
        const rate = Number(row?.rate);
        if (Number.isFinite(rate) && rate > 0) {
            rates[code] = rate;
            if (!date && typeof row.exchangedate === 'string') date = row.exchangedate;
        }
    }
    if (!Object.keys(rates).length) return null;
    return {
        usd: rates.USD || null,
        eur: rates.EUR || null,
        rates,
        codes: CURRENCY_WIDGET_CODES.filter(code => rates[code]),
        names: { ...CURRENCY_WIDGET_NAMES },
        base: 'UAH',
        source: 'НБУ',
        date,
        fetchedAt: new Date().toISOString(),
        stale: false
    };
}

async function fetchCurrency({ fetchImpl = fetch, timeoutMs = CURRENCY_FETCH_TIMEOUT_MS } = {}) {
    try {
        const resp = await fetchImpl(NBU_EXCHANGE_URL, { signal: AbortSignal.timeout(timeoutMs) });
        if (!resp.ok) return { error: 'Currency API unavailable' };
        const normalized = normalizeNbuCurrencyRows(await resp.json());
        return normalized || { error: 'Currency API returned no rates' };
    } catch {
        return { error: 'Currency fetch failed' };
    }
}

function hasCurrencyRates(data) {
    return Boolean(data && !data.error && data.rates && Object.keys(data.rates).length);
}

async function readCurrencyCache(db, key) {
    const result = await db.query(
        'SELECT data FROM dashboard_cache WHERE cache_key = $1 AND expires_at > NOW()',
        [key]
    );
    return result.rows[0]?.data || null;
}

async function writeCurrencyCache(db, key, data, ttlSeconds) {
    await db.query(`
        INSERT INTO dashboard_cache (cache_key, data, expires_at)
        VALUES ($1, $2, NOW() + make_interval(secs => $3))
        ON CONFLICT (cache_key)
        DO UPDATE SET data = $2, expires_at = NOW() + make_interval(secs => $3)
    `, [key, JSON.stringify(data), ttlSeconds]);
}

// Never caches a failed NBU answer as if it were a rate list. On failure the
// widget gets the last good list marked stale, and NBU is retried in 5 minutes.
async function loadCurrencyWidgetData({ db = pool, fetchRates = fetchCurrency } = {}) {
    try {
        const cached = await readCurrencyCache(db, CURRENCY_CACHE_KEY);
        if (hasCurrencyRates(cached)) return cached;
    } catch (err) {
        log.warn('Currency cache read failed', { code: err.code });
    }

    const fresh = await fetchRates();
    if (hasCurrencyRates(fresh)) {
        currencyMemoryLastGood = fresh;
        try {
            await writeCurrencyCache(db, CURRENCY_CACHE_KEY, fresh, CURRENCY_FRESH_TTL_SECONDS);
            await writeCurrencyCache(db, CURRENCY_LAST_GOOD_KEY, fresh, CURRENCY_LAST_GOOD_TTL_SECONDS);
        } catch (err) {
            log.warn('Currency cache write failed', { code: err.code });
        }
        return fresh;
    }

    let lastGood = null;
    try {
        lastGood = await readCurrencyCache(db, CURRENCY_LAST_GOOD_KEY);
    } catch (err) {
        log.warn('Currency fallback read failed', { code: err.code });
    }
    if (!hasCurrencyRates(lastGood)) lastGood = currencyMemoryLastGood;
    if (hasCurrencyRates(lastGood)) {
        const staleData = { ...lastGood, stale: true };
        try {
            await writeCurrencyCache(db, CURRENCY_CACHE_KEY, staleData, CURRENCY_RETRY_TTL_SECONDS);
        } catch {}
        return staleData;
    }
    return { error: fresh?.error || 'Currency fetch failed', rates: {}, codes: [], base: 'UAH', source: 'НБУ' };
}

function resetCurrencyMemoryForTest() {
    currencyMemoryLastGood = null;
}

// GET /api/dashboard/alerts — standalone endpoint for alert bell
router.get('/alerts', async (req, res) => {
    try {
        const businessScope = dashboardBusinessScope(req, res);
        if (!businessScope) return;
        const center = await dashboardSignals.buildAlertCenter(req.user, businessScope);
        res.json({ success: true, ...center });
    } catch (err) {
        log.error('Alert center error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

module.exports = router;
module.exports.__currencyTest = {
    CURRENCY_WIDGET_CODES,
    NBU_EXCHANGE_URL,
    fetchCurrency,
    loadCurrencyWidgetData,
    normalizeNbuCurrencyRows,
    resetCurrencyMemoryForTest
};
module.exports.__boardTest = {
    buildPersistedDashboardConfig,
    buildEventRiskSummary: dashboardSignals.buildEventRiskSummary,
    dashboardActiveBookingStatusSql,
    dashboardKyivClock,
    dashboardKyivDateOffset,
    dashboardWeekStart,
    dashboardFocusTask,
    loadNearestEventWidgetData,
    normalizeNearestEventPayload,
    normalizeDashboardConfig,
    persistenceContract: DASHBOARD_CONFIG_PERSISTENCE,
    sanitizeBoardState,
    getCachedData,
    fetchWeather
};
