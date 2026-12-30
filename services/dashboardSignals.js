'use strict';
/**
 * services/dashboardSignals.js — one honest "attention" model for the dashboard.
 *
 * The alert bell (GET /api/dashboard/alerts) and the dashboard widgets `alerts`, `exceptions`,
 * `event_risk_summary` and `quick_stats` share the definitions below, so the same signal is
 * counted the same way everywhere (audit D-10, D-11, D-13, D-17, D-18).
 */
const { taskUrl } = require('../js/task-links');
const { getKyivDateStr } = require('./booking');
const { buildTaskVisibilityScope, normalizeUserId, taskOwnerState } = require('./taskPolicy');
const { deriveTaskIntelligence } = require('./taskIntelligence');
const { getVisibleBookingScope } = require('./bookingVisibility');
const { cleaningTaskMatchesBookingSql } = require('./bookingCleaningTask');
const { businessBookingSql } = require('./financeQaReadScope');
const { pushBusinessScopeCondition } = require('./businessContext');
const { qaLeadSql } = require('./leadBoardFilters');
const { TASK_ACTION_TYPES } = require('./taskActionHistory');
const { BOOKING_OUTCOME_REVIEW_REASONS } = require('./taskDetailContract');
const {
    taskKpiActiveWorkSql,
    taskKpiCanonicalOverdueSql,
    taskKpiEligibleSql,
    taskKpiWorkloadDateSql
} = require('./taskPerformancePolicy');
const { createLogger } = require('../utils/logger');

const log = createLogger('DashboardSignals');

const COLD_LEAD_HOURS = 48;
const STALE_LEAD_DAYS = 14;
const PREP_WINDOW_DAYS = 2;
const LATE_UNCONFIRMED_MINUTES = 120;
const DETRACTOR_WINDOW_DAYS = 7;
const ATTENTION_CACHE_TTL_MS = 60 * 1000;
const ATTENTION_CACHE_MAX_ENTRIES = 500;
const SALES_LEAD_TYPE_FILTER_SQL = "COALESCE(l.lead_type, 'quality') = 'quality'";

// Human-readable contracts, returned in widget meta and pinned by tests.
const SIGNAL_DEFINITIONS = Object.freeze({
    bookingsToday: 'visible parent bookings (no linked_to) on the Kyiv date with an active status; empty status counts as confirmed; finance QA rows excluded',
    unconfirmedBooking: 'visible parent booking (no linked_to) with status preliminary on the Kyiv date; finance QA rows excluded',
    overdueTask: 'canonical task KPI overdue policy: active, KPI-eligible, not snoozed, working day before Kyiv today',
    activeTask: 'visible KPI-eligible task with status to-do or in progress («Задачі в роботі» = до виконання + в роботі); done, cancelled and archived excluded',
    coldLead: `quality lead on stage «Нові» with no contact (last_contact_at, else created_at) for ${COLD_LEAD_HOURS} hours or more`,
    staleLead: `quality lead on stage «Нові» created ${STALE_LEAD_DAYS} days ago or earlier`,
    overduePrep: `canonically overdue task linked to a visible active booking dated from Kyiv today to today+${PREP_WINDOW_DAYS}`,
    lowStock: 'active warehouse stock item at or below its minimum quantity'
});

const RETIRED_DASHBOARD_WIDGETS = Object.freeze([
    'content_pipeline',
    'account_stats',
    'operations',
    'catalogs',
    'task_health',
    'personal_tasker',
    'week_bookings',
    // Announcements come personally in the chat («CRM»), owner decision 2026-12-29.
    'announcements'
]);
const RETIRED_DASHBOARD_WIDGET_SET = new Set(RETIRED_DASHBOARD_WIDGETS);

const WIDGET_SIZES = Object.freeze(['standard', 'wide', 'full']);

// Server-owned widget registry (D-18). Access thresholds stay in config/roles.js.
const DASHBOARD_WIDGET_REGISTRY = Object.freeze([
    { type: 'quick_stats', icon: '📊', title: 'Швидка статистика', defaultSize: 'full' },
    { type: 'my_focus', icon: '🎯', title: 'Мій фокус', defaultSize: 'wide' },
    { type: 'tasks', icon: '📋', title: 'Мої задачі', defaultSize: 'standard' },
    { type: 'team_tasks', icon: '📝', title: 'Задачі команди', defaultSize: 'standard' },
    { type: 'nearest_event', icon: '🎬', title: 'Найближча подія', defaultSize: 'standard' },
    { type: 'bookings_today', icon: '📅', title: 'Бронювання сьогодні', defaultSize: 'standard' },
    // D-38 / D-39: read existing APIs as is (js/dashboard-widgets/day.js, afisha.js).
    { type: 'day_timeline', icon: '🗓', title: 'День', defaultSize: 'wide' },
    { type: 'afisha_today', icon: '🎪', title: 'Афіша сьогодні', defaultSize: 'standard' },
    { type: 'my_schedule', icon: '🕐', title: 'Мій графік', defaultSize: 'standard' },
    { type: 'team_online', icon: '👥', title: 'Команда онлайн', defaultSize: 'standard' },
    { type: 'staff_today', icon: '👷', title: 'Хто на зміні', defaultSize: 'standard' },
    // Reads the HR journal as is (js/dashboard-widgets/people.js). Presence in the CRM and the plan of shifts are other cards.
    { type: 'attendance_today', icon: '🕘', title: 'Прихід на роботу', defaultSize: 'standard' },
    { type: 'alerts', icon: '🔔', title: 'Сповіщення', defaultSize: 'standard' },
    { type: 'event_risk_summary', icon: '⚠️', title: 'Ризики подій', defaultSize: 'standard' },
    { type: 'exceptions', icon: '🚨', title: 'Що потребує уваги', defaultSize: 'standard' },
    { type: 'leads_new', icon: '🔥', title: 'Ліди на етапі «Нові»', defaultSize: 'standard' },
    { type: 'funnel', icon: '◈', title: 'Воронка', defaultSize: 'standard' },
    { type: 'finance_today', icon: '💰', title: 'Фінанси сьогодні', defaultSize: 'standard' },
    { type: 'director_pnl', icon: '💹', title: 'Вартість бронювань', defaultSize: 'standard' },
    { type: 'reports_today', icon: '📋', title: 'Звіти сьогодні', defaultSize: 'standard' },
    { type: 'hr_overview', icon: '🏥', title: 'HR дайджест', defaultSize: 'standard' },
    { type: 'announcements', icon: '📢', title: 'Оголошення', defaultSize: 'standard' },
    { type: 'weather', icon: '🌤', title: 'Погода', defaultSize: 'standard' },
    { type: 'currency', icon: '💱', title: 'Курси валют', defaultSize: 'standard' },
    { type: 'personal_tasker', icon: '✅', title: 'Особисті задачі', defaultSize: 'wide' },
    { type: 'week_bookings', icon: '📆', title: 'Бронювання на тиждень', defaultSize: 'standard' },
    { type: 'task_health', icon: '🧭', title: 'Стан задач', defaultSize: 'standard' },
    { type: 'catalogs', icon: '📚', title: 'Авто-каталоги', defaultSize: 'standard' },
    { type: 'account_stats', icon: '🔗', title: 'Акаунти CRM', defaultSize: 'standard' },
    { type: 'content_pipeline', icon: '🎨', title: 'Контент-пайплайн', defaultSize: 'standard' },
    { type: 'operations', icon: '⚙️', title: 'Операції', defaultSize: 'standard' }
].map(entry => Object.freeze({
    ...entry,
    sizes: WIDGET_SIZES,
    retired: RETIRED_DASHBOARD_WIDGET_SET.has(entry.type)
})));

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

// Resolved per call so tests that swap the db module see the current pool.
function db() {
    return require('../db').pool;
}

function scopeSql(params, businessScope, alias) {
    return businessScope ? `AND ${pushBusinessScopeCondition(params, businessScope, alias)}` : '';
}

function activeContext(businessScope) {
    return businessScope?.activeContext || 'event_genix';
}

function businessScopeMeta(scope = {}) {
    const selectedContexts = Array.isArray(scope?.selectedContexts) && scope.selectedContexts.length
        ? scope.selectedContexts
        : [scope?.activeContext || 'event_genix'];
    return {
        mode: scope?.mode || 'single',
        activeContext: scope?.activeContext || selectedContexts[0] || 'event_genix',
        selectedContexts,
        readOnly: scope?.readOnly === true,
        canWrite: scope?.canWrite !== false
    };
}

function kyivDateOf(date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function addDays(dateStr, days) {
    const date = new Date(`${dateStr}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

// --- Canonical hrefs -------------------------------------------------------------------------

function bookingTimelineHref(id, date, businessScope) {
    const params = new URLSearchParams();
    if (date) params.set('date', String(date).slice(0, 10));
    if (id != null) params.set('highlight', String(id));
    params.set('businessContext', activeContext(businessScope));
    return `/?${params.toString()}`;
}

function bookingSummaryHref(id, businessScope) {
    const params = new URLSearchParams({
        id: String(id),
        businessContext: activeContext(businessScope),
        return: '/dashboard'
    });
    return `/booking-summary.html?${params.toString()}`;
}

function leadHref(id) {
    return `/sales-funnel?lead=${encodeURIComponent(String(id))}`;
}

function leadStageHref(stage, businessScope) {
    return `/sales-funnel?stage=${encodeURIComponent(stage)}&businessContext=${encodeURIComponent(activeContext(businessScope))}`;
}

// --- Canonical SQL fragments -----------------------------------------------------------------

function parentBookingSql(alias = 'b') {
    return `NULLIF(BTRIM(COALESCE(${alias}.linked_to::text, '')), '') IS NULL`;
}

function activeBookingStatusSql(alias = 'b') {
    return `LOWER(COALESCE(NULLIF(BTRIM(${alias}.status), ''), 'confirmed')) != 'cancelled'`;
}

function bookingDateSql(alias = 'b') {
    return `LEFT(COALESCE(${alias}.date::text, ''), 10)`;
}

function bookingsTodaySql(alias = 'b') {
    return `${activeBookingStatusSql(alias)} AND ${parentBookingSql(alias)} AND ${businessBookingSql(alias)}`;
}

function unconfirmedBookingSql(alias = 'b') {
    return `LOWER(BTRIM(COALESCE(${alias}.status, ''))) = 'preliminary' AND ${parentBookingSql(alias)} AND ${businessBookingSql(alias)}`;
}

function activeTaskSql(alias = 't') {
    return `${taskKpiActiveWorkSql(alias)} AND ${taskKpiEligibleSql(alias)}
        AND LOWER(COALESCE(${alias}.status, 'todo')) IN ('todo', 'in_progress')`;
}

function overdueTaskSql(alias = 't', todaySql) {
    return todaySql ? taskKpiCanonicalOverdueSql(alias, todaySql) : taskKpiCanonicalOverdueSql(alias);
}

function coldLeadSql(alias = 'l') {
    return `COALESCE(${alias}.pipeline_stage, 'new') = 'new'
        AND ${alias}.archived_at IS NULL
        AND COALESCE(NULLIF(${alias}.lead_type, ''), 'quality') = 'quality'
        AND NOT ${qaLeadSql(alias)}
        AND COALESCE(${alias}.last_contact_at, ${alias}.created_at) < NOW() - INTERVAL '${COLD_LEAD_HOURS} hours'`;
}

function bookingStartsWithinSql(alias, minutes) {
    const start = `CASE
        WHEN LEFT(BTRIM(COALESCE(${alias}.time::text, '')), 5) ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        THEN EXTRACT(HOUR FROM LEFT(BTRIM(${alias}.time::text), 5)::time)::int * 60
           + EXTRACT(MINUTE FROM LEFT(BTRIM(${alias}.time::text), 5)::time)::int
        ELSE NULL END`;
    return `(${start})
        - EXTRACT(HOUR FROM NOW() AT TIME ZONE 'Europe/Kyiv')::int * 60
        - EXTRACT(MINUTE FROM NOW() AT TIME ZONE 'Europe/Kyiv')::int
        BETWEEN 0 AND ${Number(minutes)}`;
}

function bookingStartMinutesSql(alias) {
    return `CASE
        WHEN LEFT(BTRIM(COALESCE(${alias}.time::text, '')), 5) ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        THEN EXTRACT(HOUR FROM LEFT(BTRIM(${alias}.time::text), 5)::time)::int * 60
           + EXTRACT(MINUTE FROM LEFT(BTRIM(${alias}.time::text), 5)::time)::int
        ELSE NULL END`;
}

const BOOKING_LINE_UNASSIGNED_SQL = "(NULLIF(BTRIM(COALESCE(b.line_id::text, '')), '') IS NULL OR BTRIM(b.line_id::text) = '0')";

// --- Source bookkeeping ----------------------------------------------------------------------

function sourceMeta(businessScope) {
    return { sourceStates: {}, warnings: [], partial: false, businessScope: businessScopeMeta(businessScope) };
}

async function source(meta, name, sql, params = []) {
    try {
        const result = await db().query(sql, params);
        meta.sourceStates[name] = 'ready';
        return result;
    } catch (err) {
        log.warn(`Dashboard signal source unavailable: ${name}`, { code: err.code || 'source_error' });
        meta.sourceStates[name] = 'error';
        meta.warnings.push({ source: name, code: 'source_unavailable', message: 'Не вдалося отримати дані джерела' });
        meta.partial = true;
        return { rows: [], unavailable: true };
    }
}

function totalCount(result) {
    if (result?.unavailable) return null;
    return Number(result?.rows?.[0]?.total_count || 0);
}

function countValue(result, field = 'count') {
    if (result?.unavailable) return null;
    const value = result?.rows?.[0]?.[field];
    return value == null ? 0 : Number(value);
}

// --- Per-scope cache (D-10) ------------------------------------------------------------------

const attentionCache = new Map();

function attentionScopeKey(kind, user, businessScope, today) {
    const contexts = businessScopeMeta(businessScope).selectedContexts.slice().sort().join(',');
    const userKey = normalizeUserId(user) || user?.id || user?.username || 'anonymous';
    return [kind, userKey, user?.role || '', businessScope?.mode || 'single', contexts, today].join('|');
}

async function cachedAttention(key, loader, now = Date.now()) {
    const hit = attentionCache.get(key);
    if (hit && hit.expiresAt > now) return hit.value;
    const value = await loader();
    // A partial answer is not cached, so a transient source failure does not stick for a minute.
    if (!value?.meta?.partial) {
        if (attentionCache.size >= ATTENTION_CACHE_MAX_ENTRIES) {
            const oldest = attentionCache.keys().next().value;
            attentionCache.delete(oldest);
        }
        attentionCache.set(key, { value, expiresAt: now + ATTENTION_CACHE_TTL_MS });
    }
    return value;
}

function resetDashboardSignalsCacheForTest() {
    attentionCache.clear();
}

// --- Task payload for alert items ------------------------------------------------------------

function alertTaskPayload(row = {}) {
    const ownerLabel = row.owner_name || row.owner_username || row.assigned_to || row.owner || null;
    const ownerState = taskOwnerState(row);
    return {
        ownerLabel,
        ownerState,
        intelligence: deriveTaskIntelligence({ ...row, owner_label: ownerLabel, ownerState })
    };
}

// --- Alert center (bell + `alerts` widget) ---------------------------------------------------

async function buildUrgentTaskAlerts(user, businessScope, limit = 5) {
    const params = [];
    const visibility = buildTaskVisibilityScope(user, params, 't');
    const businessCondition = scopeSql(params, businessScope, 't');
    const movementParam = params.push(URGENT_TASK_MOVEMENT_ACTION_TYPES);
    const limitParam = params.push(Math.max(1, Math.min(parseInt(limit, 10) || 5, 20)));
    const result = await db().query(
        `SELECT t.id, t.title, t.deadline, t.priority, t.status, t.owner_user_id, t.business_context,
                t.assigned_to, t.owner, t.updated_at, t.created_at, t.snoozed_until,
                t.next_notification_at, t.escalate_after,
                u.name AS owner_name, u.username AS owner_username
         FROM tasks t
         LEFT JOIN users u ON u.id = t.owner_user_id
         WHERE t.priority = 'urgent'
           AND COALESCE(t.status, 'todo') NOT IN ('done','cancelled','archived')
           AND (t.snoozed_until IS NULL OR t.snoozed_until <= NOW())
           AND COALESCE(
                t.next_notification_at,
                t.escalate_after,
                t.updated_at + INTERVAL '90 minutes',
                t.created_at + INTERVAL '90 minutes'
           ) <= NOW()
           AND NOT EXISTS (
                SELECT 1
                FROM task_action_history tah
                WHERE tah.task_id = t.id
                  AND tah.action_type = ANY($${movementParam}::text[])
                  AND tah.created_at >= COALESCE(
                        t.next_notification_at,
                        t.escalate_after,
                        t.updated_at + INTERVAL '90 minutes',
                        t.created_at + INTERVAL '90 minutes'
                  )
           )
           ${visibility}
           ${businessCondition}
         ORDER BY COALESCE(t.next_notification_at, t.escalate_after, t.updated_at, t.created_at) ASC, t.id ASC
         LIMIT $${limitParam}`,
        params
    );
    return result.rows.map(row => {
        const task = alertTaskPayload(row);
        return {
            id: `urgent_task_${row.id}`,
            type: 'urgent_task',
            level: 'critical',
            icon: '🔥',
            title: `Термінова без руху: "${(row.title || '').slice(0, 48)}"`,
            message: 'Потрібен час виконання або перенесення, щоб задача не висіла без руху.',
            link: taskUrl(row.id, row),
            href: taskUrl(row.id, row),
            taskId: row.id,
            owner: task.ownerLabel || null,
            ownerState: task.ownerState || 'unassigned',
            intelligence: task.intelligence || null,
            action: {
                label: 'Вказати час',
                commitment: true,
                commitmentQuestion: `Коли візьмете термінову задачу "${row.title || row.id}" в роботу?`
            }
        };
    });
}

async function buildAlertCenter(user, businessScope, options = {}) {
    const today = options.today || getKyivDateStr();
    const pool = db();
    const { listHrPersonalReminders } = require('./hrPersonalReminders');
    const { listControlCompletions } = require('./taskControlCompletionInbox');
    const { getOmniAccountAlertsAsync } = require('./omni-accounts');
    // One broken source must not hide the others: each failure is recorded and the rest is still shown.
    const signalMeta = sourceMeta(businessScope);
    const guarded = async (name, load, fallback) => {
        try {
            const value = await load();
            signalMeta.sourceStates[name] = 'ready';
            return value;
        } catch (error) {
            log.warn(`Alert center source unavailable: ${name}`, { code: error.code });
            signalMeta.sourceStates[name] = 'error';
            signalMeta.warnings.push({ source: name, code: 'source_unavailable', message: 'Не вдалося отримати дані джерела' });
            signalMeta.partial = true;
            return fallback;
        }
    };

    const hrReminders = await guarded('hr_reminders', () => listHrPersonalReminders(pool, user, businessScope, today), []);
    const overdueParams = [today];
    const overdueVisibility = buildTaskVisibilityScope(user, overdueParams, 't');
    const overdueBusinessCondition = scopeSql(overdueParams, businessScope, 't');
    const reviewParams = [String(normalizeUserId(user) || ''), BOOKING_OUTCOME_REVIEW_REASONS];
    const reviewVisibility = buildTaskVisibilityScope(user, reviewParams, 't');
    const reviewBusinessCondition = scopeSql(reviewParams, businessScope, 't');
    const unconfirmedParams = [today];
    const unconfirmedVisibility = getVisibleBookingScope(user, unconfirmedParams, 'b');
    const unconfirmedBusinessCondition = scopeSql(unconfirmedParams, businessScope, 'b');
    const lowStockParams = [];
    const lowStockBusinessCondition = scopeSql(lowStockParams, businessScope, 'ws');
    const coldLeadParams = [];
    const coldLeadBusinessCondition = scopeSql(coldLeadParams, businessScope, 'l');
    const shiftParams = [today];
    const shiftVisibility = getVisibleBookingScope(user, shiftParams, 'b');
    const openShiftBusinessCondition = scopeSql(shiftParams, businessScope, 'cs');
    const shiftBookingBusinessCondition = scopeSql(shiftParams, businessScope, 'b');

    const [urgentAlerts, overdue, unconfirmed, lowStock, coldLeads, shiftCheck, controlCompletions, bookingReview] = await Promise.all([
        guarded('urgent_tasks', () => buildUrgentTaskAlerts(user, businessScope, 5), []),
        source(signalMeta, 'overdue_tasks', `SELECT t.id, t.title, t.deadline, t.priority, t.status, t.owner_user_id, t.business_context,
                           t.assigned_to, t.owner, t.updated_at, t.created_at,
                           u.name AS owner_name, u.username AS owner_username,
                           ${taskKpiWorkloadDateSql('t')}::text AS effective_date,
                           COUNT(*) OVER()::int AS total_count
                    FROM tasks t
                    LEFT JOIN users u ON u.id = t.owner_user_id
                    WHERE ${overdueTaskSql('t', '$1::date')}
                      ${overdueVisibility}
                      ${overdueBusinessCondition}
                    ORDER BY ${taskKpiWorkloadDateSql('t')} ASC NULLS LAST, t.id
                    LIMIT 5`, overdueParams),
        source(signalMeta, 'unconfirmed_bookings', `SELECT b.id, b.label, b.time, b.date, COUNT(*) OVER()::int AS total_count
                    FROM bookings b
                    WHERE ${bookingDateSql('b')} = $1 AND ${unconfirmedBookingSql('b')}
                      ${unconfirmedVisibility.sql} ${unconfirmedBusinessCondition}
                    ORDER BY b.time LIMIT 5`, unconfirmedParams),
        source(signalMeta, 'low_stock', `SELECT ws.id, ws.name, ws.quantity, ws.min_quantity, ws.unit, COUNT(*) OVER()::int AS total_count
                    FROM warehouse_stock ws
                    WHERE ws.quantity <= ws.min_quantity AND ws.is_active = true ${lowStockBusinessCondition}
                    ORDER BY ws.name LIMIT 3`, lowStockParams),
        source(signalMeta, 'cold_leads', `SELECT COUNT(*)::int AS c FROM leads l WHERE ${coldLeadSql('l')} ${coldLeadBusinessCondition}`, coldLeadParams),
        source(signalMeta, 'cash_shift', `SELECT (SELECT COUNT(*) FROM cash_register_shifts cs WHERE cs.finance_qa_run_id IS NULL AND cs.status='open' ${openShiftBusinessCondition}) AS open_shifts,
                           (SELECT COUNT(*) FROM bookings b WHERE ${businessBookingSql('b')} AND b.date=$1 AND b.status='confirmed' ${shiftVisibility.sql} ${shiftBookingBusinessCondition}) AS today_bk`, shiftParams),
        guarded('control_completions', () => listControlCompletions(pool, user, businessScope), { alerts: [], unread: null, nextCursor: null }),
        source(signalMeta, 'booking_task_review', `SELECT t.id, t.title, t.business_context, t.archive_reason
                    FROM tasks t
                    WHERE t.source_module = 'booking_task_rules'
                      AND t.control_meta #>> '{bookingRule,reviewUserId}' = $1
                      AND ((t.owner_user_id IS NULL AND t.archived_at IS NULL AND t.status IN ('todo','in_progress'))
                        OR (t.archive_reason = ANY($2::text[]) AND t.archived_at >= NOW() - INTERVAL '7 days'
                            AND t.control_meta #>> '{bookingRule,review,outcome}' IS NULL))
                      ${reviewVisibility} ${reviewBusinessCondition}
                    ORDER BY t.updated_at DESC NULLS LAST, t.id DESC LIMIT 15`, reviewParams)
    ]);

    const alerts = [];
    alerts.push(...hrReminders, ...urgentAlerts, ...(controlCompletions.alerts || []));
    bookingReview.rows.forEach(task => {
        const title = task.archive_reason ? 'Перевірити підготовку після події' : 'Призначити відповідального';
        alerts.push({ id: `booking_task_review_${task.id}`, type: 'booking_task_review', level: 'warning', icon: '📋',
            title: `${title} · ${task.title}`, taskId: task.id, link: taskUrl(task.id, task), href: taskUrl(task.id, task) });
    });
    overdue.rows.forEach(t => {
        const task = alertTaskPayload(t);
        alerts.push({ id: `overdue_${t.id}`, type: 'overdue_task', level: 'warning', icon: '⚠️',
            title: `Прострочена: "${(t.title || '').slice(0, 40)}"`,
            link: taskUrl(t.id, t), href: taskUrl(t.id, t), taskId: t.id,
            owner: task.ownerLabel || null,
            ownerState: task.ownerState || 'unassigned',
            intelligence: task.intelligence || null,
            action: { label: '📋 Відкрити задачу', prompt: `Задача прострочена: "${t.title}". Що робимо?` }
        });
    });
    unconfirmed.rows.forEach(b => {
        const href = bookingTimelineHref(b.id, today, businessScope);
        alerts.push({ id: `unconfirmed_${b.id}`, type: 'unconfirmed_booking', level: 'info', icon: '📋',
            title: `Непідтверджене: ${(b.time || '').slice(0, 5)} ${b.label || ''}`,
            link: href, href, summaryHref: bookingSummaryHref(b.id, businessScope), bookingId: b.id, date: today,
            action: { label: '✅ Підтвердити', prompt: `Бронювання ${b.id} очікує підтвердження.` }
        });
    });
    lowStock.rows.forEach(s => {
        alerts.push({ id: `stock_${s.id ?? s.name}`, type: 'low_stock', level: 'warning', icon: '📦',
            title: `Мало: ${s.name} (${s.quantity} ${s.unit})`,
            link: '/warehouse#procurement', href: '/warehouse#procurement', stockItem: s.name, stockItemId: s.id ?? null,
            action: { label: '📋 Замовити', prompt: `Замовити ${s.name} (залишок: ${s.quantity}/${s.min_quantity} ${s.unit})`, assignRole: 'manager' }
        });
    });
    const coldCount = coldLeads.unavailable ? null : Number(coldLeads.rows[0]?.c || 0);
    if (coldCount > 0) {
        const href = leadStageHref('new', businessScope);
        alerts.push({ id: 'cold_leads', type: 'cold_leads', level: 'warning', icon: '🥶',
            title: `${coldCount} лідів без відповіді >${COLD_LEAD_HOURS}год`, link: href, href, count: coldCount,
            action: { label: '📋 Обдзвін', prompt: `${coldCount} лідів без відповіді >${COLD_LEAD_HOURS}год. Обдзвонити.`, assignRole: 'manager' }
        });
    }
    const openShifts = Number(shiftCheck.rows[0]?.open_shifts || 0);
    const todayBookings = Number(shiftCheck.rows[0]?.today_bk || 0);
    if (openShifts === 0 && todayBookings > 0) {
        alerts.push({ id: 'no_shift', type: 'cash_shift', level: 'critical', icon: '🔴',
            title: `Каса не відкрита! (${todayBookings} броні)`, link: '/finance', href: '/finance',
            action: { label: '💰 Відкрити касу', prompt: 'Каса не відкрита — відкрити.', assignRole: 'admin' }
        });
    }
    alerts.push(...await guarded('omni_account_alerts', () => getOmniAccountAlertsAsync(), []));
    // Lists are capped (5 tasks, 5 bookings, 3 stock rows); the total also counts what is not listed.
    const hidden = [overdue, unconfirmed, lowStock]
        .reduce((sum, result) => sum + Math.max(0, (totalCount(result) || 0) - result.rows.length), 0);

    return {
        alerts,
        count: alerts.length,
        total: alerts.length + hidden,
        counts: {
            overdueTasks: totalCount(overdue),
            unconfirmedBookings: totalCount(unconfirmed),
            lowStockItems: totalCount(lowStock),
            coldLeads: coldCount
        },
        controlCompletions: { unread: controlCompletions.unread ?? null, nextCursor: controlCompletions.nextCursor ?? null },
        meta: {
            ...signalMeta,
            date: today,
            timeZone: 'Europe/Kyiv',
            scopedSignals: ['urgent_tasks', 'overdue_tasks', 'unconfirmed_bookings', 'low_stock', 'cold_leads', 'cash_shift',
                'control_completions', 'booking_task_review'],
            globalSignals: ['omni_account_alerts'],
            definitions: {
                overdueTasks: SIGNAL_DEFINITIONS.overdueTask,
                unconfirmedBookings: SIGNAL_DEFINITIONS.unconfirmedBooking,
                coldLeads: SIGNAL_DEFINITIONS.coldLead,
                lowStockItems: SIGNAL_DEFINITIONS.lowStock
            }
        }
    };
}

// --- Shared booking/task signal queries ------------------------------------------------------

function roomConflictsQuery(user, businessScope, today) {
    const params = [today];
    const first = getVisibleBookingScope(user, params, 'b1');
    const second = getVisibleBookingScope(user, params, 'b2');
    const firstScope = scopeSql(params, businessScope, 'b1');
    const secondScope = scopeSql(params, businessScope, 'b2');
    return {
        sql: `
        SELECT b1.id AS booking1, b2.id AS booking2, b1.room, b1.time AS time1, b2.time AS time2,
               COUNT(*) OVER()::int AS total_count
        FROM bookings b1
        JOIN bookings b2 ON b1.room = b2.room AND b1.date = b2.date AND b1.id < b2.id
        WHERE b1.date = $1 AND ${activeBookingStatusSql('b1')} AND ${activeBookingStatusSql('b2')}
          AND NULLIF(BTRIM(b1.room), '') IS NOT NULL
          AND ${parentBookingSql('b1')} AND ${parentBookingSql('b2')}
          ${first.sql} ${second.sql} ${firstScope} ${secondScope}
          AND (${bookingStartMinutesSql('b1')}) < (${bookingStartMinutesSql('b2')}) + GREATEST(COALESCE(b2.duration, 120), 1)
          AND (${bookingStartMinutesSql('b2')}) < (${bookingStartMinutesSql('b1')}) + GREATEST(COALESCE(b1.duration, 120), 1)
        ORDER BY b1.time, b1.id, b2.id LIMIT 5`,
        params
    };
}

function unconfirmedQuery(user, businessScope, date, { lateOnly = false } = {}) {
    const params = [date];
    const visibility = getVisibleBookingScope(user, params, 'b');
    const business = scopeSql(params, businessScope, 'b');
    return {
        sql: `
        SELECT b.id, b.label, b.time, b.room, COUNT(*) OVER()::int AS total_count
        FROM bookings b
        WHERE ${bookingDateSql('b')} = $1 AND ${unconfirmedBookingSql('b')}
          ${lateOnly ? `AND ${bookingStartsWithinSql('b', LATE_UNCONFIRMED_MINUTES)}` : ''}
          ${visibility.sql} ${business}
        ORDER BY b.time, b.id LIMIT 5`,
        params,
        visibility
    };
}

function noAnimatorQuery(user, businessScope, today) {
    const params = [today];
    const visibility = getVisibleBookingScope(user, params, 'b');
    const business = scopeSql(params, businessScope, 'b');
    return {
        sql: `
        SELECT b.id, b.label, b.time, b.program_name, b.room, COUNT(*) OVER()::int AS total_count
        FROM bookings b
        WHERE ${bookingDateSql('b')} = $1 AND ${activeBookingStatusSql('b')}
          AND ${BOOKING_LINE_UNASSIGNED_SQL}
          ${visibility.sql} ${business}
        ORDER BY b.time, b.id LIMIT 5`,
        params
    };
}

function overduePrepQuery(user, businessScope, today) {
    const until = addDays(today, PREP_WINDOW_DAYS);
    const params = [today, until];
    const taskVisibility = buildTaskVisibilityScope(user, params, 't');
    const taskBusiness = scopeSql(params, businessScope, 't');
    const bookingVisibility = getVisibleBookingScope(user, params, 'b');
    const bookingBusiness = scopeSql(params, businessScope, 'b');
    return {
        sql: `
        SELECT t.id, t.title, t.deadline, t.source_id AS booking_id, b.date AS booking_date, t.business_context,
               COUNT(*) OVER()::int AS total_count
        FROM tasks t
        JOIN bookings b ON t.source_type = 'booking' AND t.source_id = b.id::text
        WHERE ${overdueTaskSql('t', '$1::date')}
          AND ${activeBookingStatusSql('b')}
          AND ${bookingDateSql('b')} BETWEEN $1::text AND $2::text
          ${taskVisibility}
          ${taskBusiness}
          ${bookingVisibility.sql} ${bookingBusiness}
        ORDER BY ${bookingDateSql('b')} ASC, t.deadline ASC NULLS LAST, t.id LIMIT 5`,
        params,
        window: { from: today, to: until }
    };
}

// --- exceptions (D-10) -----------------------------------------------------------------------

async function loadExceptions(user, businessScope, today) {
    const meta = sourceMeta(businessScope);
    const yesterday = addDays(today, -1);
    const conflicts = roomConflictsQuery(user, businessScope, today);
    const noAnimator = noAnimatorQuery(user, businessScope, today);
    const prep = overduePrepQuery(user, businessScope, today);
    const late = unconfirmedQuery(user, businessScope, today, { lateOnly: true });
    const detractorParams = [];
    const detractorVisibility = getVisibleBookingScope(user, detractorParams, 'b');
    const detractorBusiness = scopeSql(detractorParams, businessScope, 'b');
    const cleaningParams = [yesterday, today];
    const cleaningVisibility = getVisibleBookingScope(user, cleaningParams, 'b');
    const cleaningBusiness = scopeSql(cleaningParams, businessScope, 'b');

    const [conflictsQ, noAnimatorQ, overduePrep, detractors, cleaningSLA, unconfirmedLate] = await Promise.all([
        source(meta, 'roomConflicts', conflicts.sql, conflicts.params),
        source(meta, 'noAnimator', noAnimator.sql, noAnimator.params),
        source(meta, 'overduePrep', prep.sql, prep.params),
        source(meta, 'detractors', `
            SELECT er.id, er.booking_id, er.rating, er.customer_name, er.created_at, COUNT(*) OVER()::int AS total_count
            FROM event_reviews er
            JOIN bookings b ON b.id = er.booking_id
            WHERE er.rating <= 2 AND er.created_at > NOW() - INTERVAL '${DETRACTOR_WINDOW_DAYS} days'
              AND (er.follow_up_status IS NULL OR er.follow_up_status = 'none')
              ${detractorVisibility.sql} ${detractorBusiness}
            ORDER BY er.created_at DESC LIMIT 5
        `, detractorParams),
        // Bounded to bookings of yesterday and today: the booking filter runs before the lateral lookups.
        source(meta, 'cleaningSLA', `
            SELECT visible.*, COUNT(*) OVER()::int AS total_count
            FROM (
                SELECT DISTINCT ON ((ct.task_id IS NOT NULL), ct.id)
                       ct.id, ct.task_id, b.id AS booking_id, b.business_context, b.date AS booking_date,
                       COALESCE(b.room, ct.room) AS room, ct.sla_minutes, ct.sla_at
                FROM bookings b
                LEFT JOIN LATERAL (
                    SELECT t.id, t.status, t.sla_minutes, t.deadline, t.archived_at
                    FROM tasks t WHERE ${cleaningTaskMatchesBookingSql('t', 'b')}
                    ORDER BY t.id DESC LIMIT 1
                ) active ON TRUE
                JOIN LATERAL (
                    SELECT active.id, active.id AS task_id, NULL::text AS room, active.status, active.sla_minutes,
                           active.deadline AT TIME ZONE 'UTC' AS sla_at, active.archived_at
                    WHERE active.id IS NOT NULL
                    UNION ALL
                    SELECT legacy.id, NULL AS task_id, legacy.room, legacy.status, legacy.sla_minutes,
                           legacy.scheduled_at + legacy.sla_minutes * INTERVAL '1 minute', NULL
                    FROM cleaning_tasks legacy WHERE legacy.booking_id = b.id AND active.id IS NULL
                ) ct ON TRUE
                WHERE ${bookingDateSql('b')} BETWEEN $1 AND $2
                  AND ct.status IN ('pending','todo','in_progress') AND ct.archived_at IS NULL
                  AND ${activeBookingStatusSql('b')} AND ct.sla_at < NOW()
                  ${cleaningVisibility.sql} ${cleaningBusiness}
                ORDER BY (ct.task_id IS NOT NULL), ct.id, b.id
            ) visible
            ORDER BY visible.sla_at, visible.id LIMIT 5
        `, cleaningParams),
        source(meta, 'unconfirmedLate', late.sql, late.params)
    ]);

    const exceptions = [];
    conflictsQ.rows.forEach(c => {
        const href = bookingTimelineHref(c.booking1, today, businessScope);
        exceptions.push({
            id: `conflict_${c.booking1}_${c.booking2}`, type: 'conflict', level: 'critical', icon: '💥',
            title: `Конфлікт кімнати ${c.room}: ${(c.time1 || '').slice(0, 5)} vs ${(c.time2 || '').slice(0, 5)}`,
            link: href, href, summaryHref: bookingSummaryHref(c.booking1, businessScope),
            bookingId: c.booking1, bookingIds: [c.booking1, c.booking2], date: today,
            action: { label: 'Вирішити', prompt: `Конфлікт: бронювання ${c.booking1} і ${c.booking2} в кімнаті ${c.room}` }
        });
    });
    noAnimatorQ.rows.forEach(b => {
        const href = bookingTimelineHref(b.id, today, businessScope);
        exceptions.push({
            id: `no_animator_${b.id}`, type: 'no_animator', level: 'warning', icon: '🎭',
            title: `Без аніматора: ${(b.time || '').slice(0, 5)} ${b.label || b.program_name || ''}`.trim(),
            link: href, href, summaryHref: bookingSummaryHref(b.id, businessScope), bookingId: b.id, date: today,
            action: { label: 'Призначити', prompt: `Бронювання ${b.id} без аніматора` }
        });
    });
    overduePrep.rows.forEach(t => {
        const href = taskUrl(t.id, { businessContext: t.business_context || activeContext(businessScope) });
        exceptions.push({
            id: `prep_overdue_${t.id}`, type: 'prep_overdue', level: 'warning', icon: '⏰',
            title: `Прострочена підготовка: ${(t.title || '').slice(0, 40)}`,
            link: href, href, taskId: t.id, bookingId: t.booking_id || null,
            date: t.booking_date ? String(t.booking_date).slice(0, 10) : null,
            action: { label: 'Виконати', prompt: `Задача підготовки ${t.id} прострочена` }
        });
    });
    detractors.rows.forEach(r => {
        const href = bookingSummaryHref(r.booking_id, businessScope);
        exceptions.push({
            id: `detractor_${r.id}`, type: 'detractor', level: 'warning', icon: '😞',
            title: `Незадоволений: ${r.customer_name || 'Клієнт'} (${r.rating}/5)`,
            link: href, href, bookingId: r.booking_id, reviewId: r.id,
            action: { label: 'Зателефонувати', prompt: `Клієнт ${r.customer_name || ''} поставив ${r.rating}/5.`.trim() }
        });
    });
    cleaningSLA.rows.forEach(c => {
        const href = c.task_id ? taskUrl(c.task_id, c) : bookingSummaryHref(c.booking_id, businessScope);
        exceptions.push({
            id: c.task_id ? `cleaning_task_sla_${c.task_id}` : `cleaning_sla_${c.id}`,
            type: 'cleaning_sla', level: 'info', icon: '🧹',
            title: `Прибирання прострочено: ${c.room || ''}`.trim(),
            link: href, href, taskId: c.task_id || null, bookingId: c.booking_id || null,
            action: { label: 'Перевірити', prompt: `Прибирання кімнати ${c.room || ''} перевищило SLA ${c.sla_minutes} хв` }
        });
    });
    unconfirmedLate.rows.forEach(b => {
        const href = bookingTimelineHref(b.id, today, businessScope);
        exceptions.push({
            id: `late_unconfirmed_${b.id}`, type: 'late_unconfirmed', level: 'critical', icon: '🔴',
            title: `Не підтверджено за <2год: ${(b.time || '').slice(0, 5)} ${b.label || ''}`,
            link: href, href, summaryHref: bookingSummaryHref(b.id, businessScope), bookingId: b.id, date: today,
            action: { label: 'Підтвердити', prompt: `Бронювання ${b.id} не підтверджене, початок менш ніж за 2 години!` }
        });
    });

    const categoryResults = { conflicts: conflictsQ, noAnimator: noAnimatorQ, overduePrep, detractors, cleaningSLA, unconfirmedLate };
    const categories = Object.fromEntries(Object.entries(categoryResults).map(([key, result]) => [key, totalCount(result)]));
    return {
        exceptions,
        count: meta.partial ? null : Object.values(categories).reduce((sum, value) => sum + Number(value || 0), 0),
        categories,
        windows: {
            conflicts: { from: today, to: today, label: 'сьогодні' },
            noAnimator: { from: today, to: today, label: 'сьогодні' },
            overduePrep: { from: prep.window.from, to: prep.window.to, label: `сьогодні і ${PREP_WINDOW_DAYS} дні вперед` },
            detractors: { days: DETRACTOR_WINDOW_DAYS, label: `останні ${DETRACTOR_WINDOW_DAYS} днів` },
            cleaningSLA: { from: yesterday, to: today, label: 'вчора і сьогодні' },
            unconfirmedLate: { from: today, to: today, minutes: LATE_UNCONFIRMED_MINUTES, label: 'старт протягом 2 годин' }
        },
        date: today,
        meta: {
            ...meta,
            timeZone: 'Europe/Kyiv',
            cacheTtlSeconds: ATTENTION_CACHE_TTL_MS / 1000,
            cleaningSource: 'booking-linked cleaning tasks with visible active booking',
            definitions: { overduePrep: SIGNAL_DEFINITIONS.overduePrep, unconfirmedLate: SIGNAL_DEFINITIONS.unconfirmedBooking }
        }
    };
}

async function buildExceptions(user, businessScope, options = {}) {
    const today = options.today || getKyivDateStr();
    if (options.cache === false) return loadExceptions(user, businessScope, today);
    return cachedAttention(attentionScopeKey('exceptions', user, businessScope, today),
        () => loadExceptions(user, businessScope, today));
}

// --- event_risk_summary ----------------------------------------------------------------------

async function buildEventRiskSummary(user, businessScope = null, options = {}) {
    const today = options.today || getKyivDateStr();
    const tomorrow = addDays(today, 1);
    const meta = sourceMeta(businessScope);
    const todayQ = unconfirmedQuery(user, businessScope, today);
    const tomorrowQ = unconfirmedQuery(user, businessScope, tomorrow);
    const lateQ = unconfirmedQuery(user, businessScope, today, { lateOnly: true });
    const prepQ = overduePrepQuery(user, businessScope, today);
    const resourceQ = noAnimatorQuery(user, businessScope, today);
    const conflictsQ = roomConflictsQuery(user, businessScope, today);

    const [todayUnconfirmed, tomorrowUnconfirmed, latePreliminary, bookingLinkedOverduePrep, resourceWarnings, conflicts] = await Promise.all([
        source(meta, 'todayUnconfirmed', todayQ.sql, todayQ.params),
        source(meta, 'tomorrowUnconfirmed', tomorrowQ.sql, tomorrowQ.params),
        source(meta, 'latePreliminary', lateQ.sql, lateQ.params),
        source(meta, 'bookingLinkedOverduePrep', prepQ.sql, prepQ.params),
        source(meta, 'resourceWarnings', resourceQ.sql, resourceQ.params),
        source(meta, 'roomConflicts', conflictsQ.sql, conflictsQ.params)
    ]);

    const summary = {
        todayUnconfirmed: totalCount(todayUnconfirmed),
        tomorrowUnconfirmed: totalCount(tomorrowUnconfirmed),
        latePreliminary: totalCount(latePreliminary),
        bookingLinkedOverduePrep: totalCount(bookingLinkedOverduePrep),
        resourceWarnings: totalCount(resourceWarnings),
        roomConflicts: totalCount(conflicts)
    };
    const ctx = encodeURIComponent(activeContext(businessScope));
    const firstId = result => result?.rows?.[0]?.id ?? result?.rows?.[0]?.booking1 ?? null;
    const timeline = (date, result) => bookingTimelineHref(firstId(result), date, businessScope);

    return {
        eventRiskSummary: summary,
        cards: [
            { key: 'today_unconfirmed', label: 'Непідтверджені сьогодні', count: summary.todayUnconfirmed, kind: 'needs_confirmation', href: timeline(today, todayUnconfirmed), bookingIds: todayUnconfirmed.rows.map(row => row.id), why: 'Попередні бронювання сьогодні' },
            { key: 'tomorrow_unconfirmed', label: 'Непідтверджені завтра', count: summary.tomorrowUnconfirmed, kind: 'needs_confirmation', href: timeline(tomorrow, tomorrowUnconfirmed), bookingIds: tomorrowUnconfirmed.rows.map(row => row.id), why: 'Попередні бронювання завтра' },
            { key: 'late_preliminary', label: 'Попередні бронювання скоро стартують', count: summary.latePreliminary, kind: 'late_preliminary', href: timeline(today, latePreliminary), bookingIds: latePreliminary.rows.map(row => row.id), why: 'Попередні бронювання з початком протягом двох годин' },
            { key: 'booking_linked_overdue_prep', label: 'Прострочена підготовка бронювань', count: summary.bookingLinkedOverduePrep, kind: 'booking_linked_overdue_prep', href: `/tasks?source_type=booking&overdue=1&businessContext=${ctx}`, taskIds: bookingLinkedOverduePrep.rows.map(row => row.id), why: `Канонічно прострочені задачі бронювань із датою від сьогодні до +${PREP_WINDOW_DAYS} днів` },
            { key: 'resource_warnings', label: 'Ресурси не призначені сьогодні', count: summary.resourceWarnings, kind: 'resource_warning', href: timeline(today, resourceWarnings), bookingIds: resourceWarnings.rows.map(row => row.id), why: 'Бронювання сьогодні без призначеного виконавця' },
            { key: 'room_conflicts', label: 'Конфлікти кімнат сьогодні', count: summary.roomConflicts, kind: 'room_conflict', href: timeline(today, conflicts), bookingIds: conflicts.rows.flatMap(row => [row.booking1, row.booking2]), why: 'Перетин часу двох доступних бронювань однієї кімнати' }
        ],
        meta: {
            ...meta,
            date: today,
            timeZone: 'Europe/Kyiv',
            globalScore: false,
            visibleScopeOnly: true,
            bookingVisibilityBoundary: 'canonical object-level booking visibility scope',
            bookingVisibilityScopeSource: todayQ.visibility.scopeSource,
            bookingVisibilityClassification: todayQ.visibility.classification,
            bookingVisibilityReason: todayQ.visibility.reason,
            denialSemantics: 'hidden bookings are absent from dashboard event-risk counts',
            missingDurableScopes: ['team', 'line', 'location'],
            prepSource: 'tasks.source_type=booking AND tasks.source_id=bookings.id',
            prepWindow: prepQ.window,
            definitions: {
                todayUnconfirmed: SIGNAL_DEFINITIONS.unconfirmedBooking,
                bookingLinkedOverduePrep: SIGNAL_DEFINITIONS.overduePrep
            },
            eventSoonSemantics: 'Подія, що скоро почнеться, є сигналом для перевірки часу, а не оцінкою готовності бронювання'
        }
    };
}

// --- quick_stats -----------------------------------------------------------------------------

async function buildQuickStats(user, businessScope, options = {}) {
    const today = options.today || getKyivDateStr();
    const meta = sourceMeta(businessScope);
    const bookingParams = [today];
    const bookingVisibility = getVisibleBookingScope(user, bookingParams, 'b');
    const bookingBusiness = scopeSql(bookingParams, businessScope, 'b');
    const taskParams = [today];
    const taskVisibility = buildTaskVisibilityScope(user, taskParams, 't');
    const taskBusiness = scopeSql(taskParams, businessScope, 't');
    const unconfirmed = unconfirmedQuery(user, businessScope, today);
    const lowStockParams = [];
    const lowStockBusiness = scopeSql(lowStockParams, businessScope, 'ws');
    const coldParams = [];
    const coldBusiness = scopeSql(coldParams, businessScope, 'l');

    const [bookings, tasks, unconfirmedQ, lowStock, coldLeads] = await Promise.all([
        source(meta, 'bookings', `
            SELECT COUNT(*)::int AS count,
                   COALESCE(SUM(b.price) FILTER (WHERE LOWER(COALESCE(NULLIF(BTRIM(b.status), ''), 'confirmed')) = 'confirmed'), 0) AS revenue
            FROM bookings b
            WHERE ${bookingDateSql('b')} = $1 AND ${bookingsTodaySql('b')}
              ${bookingVisibility.sql} ${bookingBusiness}
        `, bookingParams),
        source(meta, 'tasks', `
            SELECT COUNT(*) FILTER (WHERE ${activeTaskSql('t')})::int AS active,
                   COUNT(*) FILTER (WHERE ${activeTaskSql('t')} AND LOWER(COALESCE(t.status, 'todo')) = 'todo')::int AS todo,
                   COUNT(*) FILTER (WHERE ${activeTaskSql('t')} AND LOWER(t.status) = 'in_progress')::int AS in_progress,
                   COUNT(*) FILTER (WHERE ${overdueTaskSql('t', '$1::date')})::int AS overdue
            FROM tasks t
            WHERE ${taskKpiActiveWorkSql('t')} ${taskVisibility} ${taskBusiness}
        `, taskParams),
        source(meta, 'unconfirmedBookings', unconfirmed.sql, unconfirmed.params),
        source(meta, 'lowStock', `SELECT COUNT(*)::int AS count FROM warehouse_stock ws WHERE ws.quantity <= ws.min_quantity AND ws.is_active = true ${lowStockBusiness}`, lowStockParams),
        source(meta, 'coldLeads', `SELECT COUNT(*)::int AS count FROM leads l WHERE ${coldLeadSql('l')} ${coldBusiness}`, coldParams)
    ]);

    const overdueTasks = countValue(tasks, 'overdue');
    const unconfirmedBookings = totalCount(unconfirmedQ);
    const lowStockItems = countValue(lowStock);
    const coldLeadCount = countValue(coldLeads);
    const attentionParts = [overdueTasks, unconfirmedBookings, lowStockItems, coldLeadCount];
    const ctx = encodeURIComponent(activeContext(businessScope));
    return {
        bookingsToday: countValue(bookings),
        activeTasks: countValue(tasks, 'active'),
        activeTaskBreakdown: { todo: countValue(tasks, 'todo'), inProgress: countValue(tasks, 'in_progress') },
        revenueToday: countValue(bookings, 'revenue'),
        needsAttention: attentionParts.some(value => value == null) ? null : attentionParts.reduce((sum, value) => sum + value, 0),
        overdueTasks,
        unconfirmedBookings,
        lowStockItems,
        coldLeads: coldLeadCount,
        links: {
            bookingsToday: `/?date=${today}&businessContext=${ctx}`,
            activeTasks: `/tasks?businessContext=${ctx}`,
            overdueTasks: `/tasks?overdue=1&businessContext=${ctx}`,
            unconfirmedBookings: bookingTimelineHref(unconfirmedQ.rows?.[0]?.id ?? null, today, businessScope),
            lowStockItems: '/warehouse#procurement',
            coldLeads: leadStageHref('new', businessScope)
        },
        unconfirmedBookingIds: (unconfirmedQ.rows || []).map(row => row.id),
        meta: {
            ...meta,
            period: { key: 'today', date: today, timezone: 'Europe/Kyiv' },
            metricContracts: {
                bookingsToday: SIGNAL_DEFINITIONS.bookingsToday,
                activeTasks: SIGNAL_DEFINITIONS.activeTask,
                revenueToday: 'SUM(bookings.price) for visible confirmed parent bookings on the Kyiv date; not payments or profit',
                overdueTasks: SIGNAL_DEFINITIONS.overdueTask,
                unconfirmedBookings: SIGNAL_DEFINITIONS.unconfirmedBooking,
                lowStockItems: SIGNAL_DEFINITIONS.lowStock,
                coldLeads: SIGNAL_DEFINITIONS.coldLead,
                needsAttention: 'sum of separate warning counters; not a score'
            },
            scopedCounters: ['bookingsToday', 'activeTasks', 'revenueToday', 'overdueTasks', 'unconfirmedBookings', 'lowStockItems', 'coldLeads'],
            globalCounters: []
        }
    };
}

// --- leads_new (D-17) ------------------------------------------------------------------------

function leadAgeBucket(row = {}, now = new Date()) {
    const created = row.created_at ? new Date(row.created_at) : null;
    if (!created || Number.isNaN(created.getTime())) return 'unknown';
    const contacted = row.last_contact_at ? new Date(row.last_contact_at) : null;
    const lastTouch = contacted && !Number.isNaN(contacted.getTime()) && contacted > created ? contacted : created;
    const ageMs = now.getTime() - created.getTime();
    if (ageMs >= STALE_LEAD_DAYS * 24 * 3600 * 1000) return 'stale';
    if (now.getTime() - lastTouch.getTime() >= COLD_LEAD_HOURS * 3600 * 1000) return 'cold';
    if (kyivDateOf(created) === kyivDateOf(now)) return 'today';
    return 'fresh';
}

const LEAD_AGE_BUCKET_LABELS = Object.freeze({
    today: 'сьогодні',
    fresh: 'до 48 год',
    cold: '48 год+ без відповіді',
    stale: 'застарілі',
    unknown: 'без дати'
});

async function buildLeadsNew(user, businessScope, options = {}) {
    const now = options.now || new Date();
    const params = [];
    const business = scopeSql(params, businessScope, 'l');
    const result = await db().query(`
        SELECT l.id, l.client_name AS name, l.source, l.source_channel, l.status,
               l.created_at, l.last_contact_at,
               COUNT(*) OVER()::int AS total_count,
               COUNT(*) FILTER (WHERE ${coldLeadSql('l')}) OVER()::int AS cold_count,
               COUNT(*) FILTER (WHERE l.created_at <= NOW() - INTERVAL '${STALE_LEAD_DAYS} days') OVER()::int AS stale_count
        FROM leads l
        WHERE COALESCE(l.pipeline_stage, 'new') = 'new'
          AND l.archived_at IS NULL
          AND ${SALES_LEAD_TYPE_FILTER_SQL}
          ${business}
        ORDER BY l.created_at DESC
        LIMIT 8
    `, params);
    // No phone in the payload: the row links to the lead card, which applies its own access rules.
    const leads = result.rows.map(row => {
        const ageBucket = leadAgeBucket(row, now);
        return {
            id: row.id,
            name: row.name || null,
            source: row.source || null,
            sourceChannel: row.source_channel || row.source || null,
            status: row.status || null,
            created_at: row.created_at,
            last_contact_at: row.last_contact_at || null,
            ageBucket,
            ageLabel: LEAD_AGE_BUCKET_LABELS[ageBucket],
            href: leadHref(row.id)
        };
    });
    const first = result.rows[0] || {};
    return {
        leads,
        total: Number(first.total_count || 0),
        coldCount: Number(first.cold_count || 0),
        staleCount: Number(first.stale_count || 0),
        label: 'Ліди на етапі «Нові»',
        href: leadStageHref('new', businessScope),
        meta: {
            businessScope: businessScopeMeta(businessScope),
            scopedCounters: ['leads'],
            ageBuckets: LEAD_AGE_BUCKET_LABELS,
            definitions: { coldLead: SIGNAL_DEFINITIONS.coldLead, staleLead: SIGNAL_DEFINITIONS.staleLead },
            personalData: 'phone omitted; open the lead card for contact details'
        }
    };
}

// --- bookings_today (D-13) -------------------------------------------------------------------

async function buildBookingsToday(user, businessScope, options = {}) {
    const today = options.today || getKyivDateStr();
    const params = [today];
    const visibility = getVisibleBookingScope(user, params, 'b');
    const business = scopeSql(params, businessScope, 'b');
    const result = await db().query(`
        SELECT b.id, b.label AS client_name, b.program_name AS program,
               b.time AS start_time, b.duration, b.line_id, b.linked_to, b.room, b.status, b.category,
               b.kids_count AS children_count,
               b.banquet_guests, b.banquet_adults, b.banquet_tables, b.banquet_menu
        FROM bookings b
        WHERE ${bookingDateSql('b')} = $1 AND ${bookingsTodaySql('b')}
        ${visibility.sql} ${business}
        ORDER BY b.time ASC, b.id ASC
    `, params);
    const bookings = result.rows.map(row => ({
        ...row,
        href: bookingTimelineHref(row.id, today, businessScope),
        summaryHref: bookingSummaryHref(row.id, businessScope)
    }));
    return {
        bookings,
        count: bookings.length,
        date: today,
        href: `/?date=${today}&businessContext=${encodeURIComponent(activeContext(businessScope))}`,
        meta: {
            visibleScopeOnly: true,
            scopeSource: visibility.scopeSource,
            timeZone: 'Europe/Kyiv',
            metricContracts: { bookings: SIGNAL_DEFINITIONS.bookingsToday }
        }
    };
}

// --- Retired widgets and the /config catalog (D-05, D-18) -------------------------------------

function isRetiredDashboardWidget(type) {
    return RETIRED_DASHBOARD_WIDGET_SET.has(type);
}

function retiredWidgetPayload(type) {
    return {
        retired: true,
        widgetType: type,
        message: 'Цей віджет прибрано з дашборда.',
        meta: { state: 'retired', availability: 'retired' }
    };
}

function withoutRetired(widgets = []) {
    return (Array.isArray(widgets) ? widgets : []).filter(type => !isRetiredDashboardWidget(type));
}

function buildDashboardWidgetCatalog({ role, defaultWidgetsByRole = {}, getDefaultWidgets, canAccess } = {}) {
    const registry = DASHBOARD_WIDGET_REGISTRY.map(entry => ({
        ...entry,
        sizes: [...entry.sizes],
        available: entry.retired ? false : (typeof canAccess === 'function' ? canAccess(entry.type) !== false : true)
    }));
    const roleDefaults = Object.fromEntries(Object.entries(defaultWidgetsByRole)
        .map(([key, widgets]) => [key, withoutRetired(widgets)]));
    const defaults = withoutRetired(typeof getDefaultWidgets === 'function' ? getDefaultWidgets(role) : roleDefaults[role] || roleDefaults._default || []);
    const availableTypes = new Set(registry.filter(entry => entry.available).map(entry => entry.type));
    // Defaults never offer a widget the server would answer with 403 (AC-24 rights).
    const accessibleDefaults = defaults.filter(type => availableTypes.has(type));
    return { registry, roleDefaults, defaults: accessibleDefaults, retired: [...RETIRED_DASHBOARD_WIDGETS] };
}

module.exports = {
    COLD_LEAD_HOURS,
    STALE_LEAD_DAYS,
    PREP_WINDOW_DAYS,
    ATTENTION_CACHE_TTL_MS,
    SIGNAL_DEFINITIONS,
    RETIRED_DASHBOARD_WIDGETS,
    DASHBOARD_WIDGET_REGISTRY,
    LEAD_AGE_BUCKET_LABELS,
    activeTaskSql,
    bookingSummaryHref,
    bookingTimelineHref,
    bookingsTodaySql,
    buildAlertCenter,
    buildBookingsToday,
    buildDashboardWidgetCatalog,
    buildEventRiskSummary,
    buildExceptions,
    buildLeadsNew,
    buildQuickStats,
    buildUrgentTaskAlerts,
    coldLeadSql,
    isRetiredDashboardWidget,
    leadAgeBucket,
    leadHref,
    overdueTaskSql,
    resetDashboardSignalsCacheForTest,
    retiredWidgetPayload,
    unconfirmedBookingSql,
    withoutRetired
};
