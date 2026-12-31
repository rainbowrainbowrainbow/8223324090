/**
 * tasks-page.js — Task Board v10.0 (Tasker + Kleshnya)
 * Views: Today, Week, My Tasks, Kanban, Templates
 * Features: task_type (human/bot), owner, deadline, escalation
 */

// ==========================================
// CONSTANTS
// ==========================================

const TASK_CATEGORY_TREE = {
    event: { icon: '', label: 'Івенти', color: '#E65100' },
    purchase: { icon: '', label: 'Закупівлі', color: '#2E7D32' },
    orders: {
        icon: '', label: 'Замовлення', color: '#DC2626',
        children: {
            kitchen: { label: 'Кухня', color: '#EA580C' },
            confectionery: { label: 'Кондитерка', color: '#C026D3' },
            cakes: { label: 'Торти', color: '#A21CAF', parent: 'confectionery' },
            cake_decor: { label: 'Прикраси', color: '#7C3AED', parent: 'confectionery' }
        }
    },
    admin: { icon: '', label: 'Адмін', color: '#1565C0' },
    trampoline: { icon: '', label: 'Батути', color: '#7B1FA2' },
    personal: { icon: '', label: 'Особисті', color: '#455A64' },
    improvement: { icon: '', label: 'Покращення', color: '#0891B2' },
    checklist: {
        icon: '', label: 'Чек-листи', color: '#C026D3',
        children: {
            hall_prep: { label: 'Підготовка залу', color: '#7C3AED' },
            kitchen: { label: 'Кухня', color: '#EA580C' },
            cakes: { label: 'Торт', color: '#A21CAF' },
            cake_decor: { label: 'Прикраси', color: '#6D28D9' },
            purchase: { label: 'Закупка', color: '#2E7D32' }
        }
    },
    operational: { icon: '', label: 'Операційні', color: '#16A34A' },
    maintenance: { icon: '', label: 'Технічні', color: '#64748B' }
};
const CAT_LABELS = TASK_CATEGORY_TREE;
const TOP_LEVEL_ORDER = ['event', 'purchase', 'orders', 'admin', 'trampoline', 'improvement', 'checklist'];
const SUBCATEGORY_RAILS = window.TaskUiShared.SUBCATEGORY_RAILS;
const CHECKLIST_TEMPLATE_BY_SUBCATEGORY = {
    hall_prep: 'hall_prep_base',
    kitchen: 'kitchen_base',
    cakes: 'cake_base',
    cake_decor: 'cake_decor_base',
    purchase: 'purchase_base'
};
const PACK_STATUS_LABELS = window.TaskUiShared.PACK_STATUS_LABELS;
const WORKFLOW_LABELS = window.TaskUiShared.WORKFLOW_LABELS;

const STATUS_CYCLE = { todo: 'in_progress', in_progress: 'done', done: 'todo' };
const STATUS_ICONS = { todo: '', in_progress: '', done: '' };
const STATUS_LABELS = window.TaskUiShared?.STATUS_LABELS || { todo: 'До виконання', in_progress: 'В роботі', done: 'Готово' };
const KANBAN_STATUSES = ['todo', 'in_progress', 'done'];
const PRIORITY_ICONS = window.TaskUiShared?.PRIORITY_ICONS || { urgent: '🔥', high: '', normal: '', low: '' };
const TASK_PRIORITY_OPTIONS = window.TaskUiShared?.TASK_PRIORITY_OPTIONS || [
    { value: 'urgent', label: 'Терміново' },
    { value: 'high', label: 'Високий' },
    { value: 'normal', label: 'Звичайний' },
    { value: 'low', label: 'Низький' }
];
const TASK_PRIORITY_VALUES = window.TaskUiShared?.TASK_PRIORITY_VALUES || TASK_PRIORITY_OPTIONS.map(item => item.value);

function normalizeTaskPriorityValue(value = 'normal') {
    if (window.TaskUiShared?.normalizeTaskPriority) {
        return window.TaskUiShared.normalizeTaskPriority(value);
    }
    const normalized = String(value || 'normal').toLowerCase().trim();
    if (normalized === 'critical') return 'urgent';
    if (normalized === 'medium') return 'normal';
    return TASK_PRIORITY_VALUES.includes(normalized) ? normalized : 'normal';
}

function setTaskPrioritySelectVisual(select, priority = 'normal') {
    if (!select) return normalizeTaskPriorityValue(priority);
    if (window.TaskUiShared?.applyPriorityClasses) {
        return window.TaskUiShared.applyPriorityClasses(select, priority, {
            selectClassPrefix: 'task-priority-select--'
        });
    }
    const normalized = normalizeTaskPriorityValue(priority);
    TASK_PRIORITY_VALUES.forEach(value => select.classList.remove(`task-priority-select--${value}`));
    select.classList.add(`task-priority-select--${normalized}`);
    select.value = normalized;
    return normalized;
}

function setTaskPrioritySelectBusy(select, busy) {
    if (!select) return;
    select.disabled = Boolean(busy);
    select.setAttribute('aria-busy', busy ? 'true' : 'false');
}

function taskMutationFailure(payload = {}, response = null, fallback = 'Не вдалося оновити задачу') {
    if (window.TaskUiShared?.taskMutationFailure) {
        return window.TaskUiShared.taskMutationFailure(payload, response, fallback);
    }
    return {
        success: false,
        error: window.CrmApiErrors?.format?.(payload, fallback) || payload.error || payload.message || fallback,
        offline: Boolean(payload.offline),
        status: response?.status || payload.status || null,
        requestId: payload.requestId || payload.request_id || null
    };
}

function taskMutationOfflineFailure(error, fallback = 'Немає звʼязку з сервером. Перевірте інтернет і спробуйте ще раз.') {
    if (window.TaskUiShared?.taskOfflineFailure) {
        return window.TaskUiShared.taskOfflineFailure(error, fallback);
    }
    return {
        success: false,
        error: fallback,
        offline: true,
        status: null,
        requestId: null,
        details: error?.message ? { message: error.message } : null
    };
}

function normalizeTaskMutationResult(result, fallback = 'Не вдалося оновити задачу') {
    if (window.TaskUiShared?.normalizeTaskMutationResult) {
        return window.TaskUiShared.normalizeTaskMutationResult(result, fallback);
    }
    if (result?.success) return result;
    if (result && result.success === false) return taskMutationFailure(result, null, fallback);
    return taskMutationOfflineFailure(null, fallback);
}

function applyTaskPriorityVisualState(taskId, priority = 'normal') {
    const id = Number(taskId || 0);
    const normalized = normalizeTaskPriorityValue(priority);
    if (!id) return normalized;
    document.querySelectorAll(`.task-card[data-task-id="${id}"]`).forEach(card => {
        if (window.TaskUiShared?.applyPriorityClasses) {
            window.TaskUiShared.applyPriorityClasses(card, normalized, {
                priorityClassPrefix: 'priority-',
                dataAttribute: 'priority'
            });
            window.TaskUiShared.applyPriorityClasses(card.querySelector('[data-task-priority-select]'), normalized, {
                selectClassPrefix: 'task-priority-select--'
            });
        } else {
            TASK_PRIORITY_VALUES.forEach(value => card.classList.remove(`priority-${value}`));
            card.classList.add(`priority-${normalized}`);
            card.dataset.priority = normalized;
            setTaskPrioritySelectVisual(card.querySelector('[data-task-priority-select]'), normalized);
        }
    });
    return normalized;
}

const TASK_SOUND_THEME_OPTIONS = [
    { value: 'subtle', label: 'Мʼякий' },
    { value: 'classic', label: 'Класичний' },
    { value: 'rock', label: 'Рок' }
];
const PATTERN_LABELS = { daily: 'Щоденно', weekdays: 'Будні', weekly: 'Щотижня (пн)', custom: 'Обрані дні' };
const TASK_SCHEDULE_SLOTS = window.TaskUiShared.TASK_SCHEDULE_SLOTS;
const MAYSTERNYA_TASK_BUSINESS_CONTEXT = 'maysternya_doli';
const MAYSTERNYA_TASK_CATEGORY_ORDER = ['operational', 'admin', 'improvement', 'maintenance'];
const MAYSTERNYA_TASK_PRESETS = Object.freeze({
    callback: {
        label: 'Передзвонити',
        title: 'Передзвонити клієнту Майстерні',
        priority: 'high',
        deadlineTime: '10:00',
        filterTerms: ['передзвон', 'дзвінок', 'callback', 'call']
    },
    write: {
        label: 'Написати',
        title: 'Написати клієнту Майстерні',
        priority: 'high',
        deadlineTime: '16:00',
        filterTerms: ['написати', 'повідомлення', 'whatsapp', 'telegram', 'write']
    },
    payment: {
        label: 'Оплата',
        title: 'Нагадати оплату консультації',
        priority: 'normal',
        deadlineTime: '11:00',
        filterTerms: ['оплат', 'платіж', 'payment']
    },
    post_session: {
        label: 'Після сесії',
        title: 'Follow-up після сесії Майстерні',
        priority: 'normal',
        deadlineTime: '12:00',
        filterTerms: ['після сесії', 'після консультації', 'post_session', 'post session']
    }
});
const MAYSTERNYA_TASK_PRESET_ORDER = ['callback', 'write', 'payment', 'post_session'];
const TASK_KIND_LABELS = window.TaskUiShared.TASK_KIND_LABELS;

const TASK_CENTER_MODE_CONFIG = Object.freeze({
    overview: Object.freeze({ label: 'Огляд', defaultView: 'inbox', description: 'Вхідні, сьогодні та винятки' }),
    team: Object.freeze({ label: 'Задачі команди', defaultView: 'team', description: 'Відповідальні та очікування' }),
    planning: Object.freeze({ label: 'Планування', defaultView: 'next', description: 'Наступні дні, відкладення та канбан' }),
    library: Object.freeze({ label: 'Бібліотека', defaultView: 'templates', description: 'Шаблони, рутини та архів' })
});
const TASK_CENTER_MODE_VALUES = Object.freeze(Object.keys(TASK_CENTER_MODE_CONFIG));
const TASK_CENTER_LEGACY_VIEW_MAP = Object.freeze({
    inbox: Object.freeze({ mode: 'overview', filter: 'inbox' }),
    today: Object.freeze({ mode: 'overview', filter: 'today' }),
    my: Object.freeze({ mode: 'overview', filter: 'my' }),
    done_today: Object.freeze({ mode: 'overview', filter: 'done_today' }),
    waiting: Object.freeze({ mode: 'team', filter: 'waiting' }),
    team: Object.freeze({ mode: 'team', filter: 'team' }),
    capacity: Object.freeze({ mode: 'team', filter: 'capacity' }),
    next: Object.freeze({ mode: 'planning', filter: 'next' }),
    week: Object.freeze({ mode: 'planning', filter: 'week' }),
    deferred: Object.freeze({ mode: 'planning', filter: 'deferred' }),
    board: Object.freeze({ mode: 'planning', filter: 'board' }),
    routines: Object.freeze({ mode: 'library', filter: 'routines' }),
    templates: Object.freeze({ mode: 'library', filter: 'templates' }),
    archive: Object.freeze({ mode: 'library', filter: 'archive' })
});
// Retired views: old links and saved views open the main view that replaced them.
// `status` always applies; `defaults` only fill filters the link did not set itself.
const TASK_CENTER_TODAY_ALIAS = Object.freeze({
    mode: 'team', queue: 'team', defaults: () => ({ dateFrom: getTodayStr(), dateTo: getTodayStr() })
});
const TASK_CENTER_MERGED_VIEWS = Object.freeze({
    today: TASK_CENTER_TODAY_ALIAS,
    focus: TASK_CENTER_TODAY_ALIAS,
    my: Object.freeze({ mode: 'team', queue: 'team', mine: true }),
    done_today: Object.freeze({ mode: 'team', queue: 'team', status: 'done' }),
    waiting: Object.freeze({ mode: 'team', queue: 'team', status: 'waiting' }),
    week: Object.freeze({ mode: 'planning', queue: 'next' })
});
const TASK_CENTER_LEGACY_VIEWS = Object.freeze(Object.keys(TASK_CENTER_LEGACY_VIEW_MAP)
    .filter(view => !TASK_CENTER_MERGED_VIEWS[view]));

function normalizeTaskCenterMode(value = 'overview') {
    const mode = String(value || '').trim().toLowerCase();
    return TASK_CENTER_MODE_VALUES.includes(mode) ? mode : 'overview';
}

function taskCenterModeForView(view = 'inbox') {
    return TASK_CENTER_LEGACY_VIEW_MAP[String(view || '').trim()]?.mode || 'overview';
}

function resolveTaskCenterRoute(params = new URLSearchParams()) {
    const requestedMode = String(params.get('mode') || '').trim().toLowerCase();
    const requestedView = String(params.get('view') || '').trim().toLowerCase();
    const explicitMode = TASK_CENTER_MODE_VALUES.includes(requestedMode) ? requestedMode : '';
    const legacy = TASK_CENTER_LEGACY_VIEW_MAP[requestedView] || null;
    const merged = Object.hasOwn(TASK_CENTER_MERGED_VIEWS, requestedView) ? TASK_CENTER_MERGED_VIEWS[requestedView] : null;
    if (merged && (!explicitMode || [legacy?.mode, merged.mode].includes(explicitMode))) {
        return Object.freeze({ mode: merged.mode, view: requestedView, legacy: !explicitMode });
    }
    const mode = explicitMode || legacy?.mode || 'team';
    const view = legacy && (!explicitMode || legacy.mode === mode)
        ? requestedView
        : TASK_CENTER_MODE_CONFIG[mode].defaultView;
    return Object.freeze({ mode, view, legacy: Boolean(legacy && !explicitMode) });
}

let currentView = 'team';
let currentTaskMode = 'team';
let currentCategory = 'all';
let currentSubcategory = 'all';
const TASK_SCOPE_FILTERS = ['all', 'work', 'personal', 'private', 'waiting', 'idea'];
let currentScopeFilter = 'all';
let assistantTaskFilter = '';
let allTasks = [];
let taskLoadSeq = 0;
let taskPagination = { page: 0, limit: 100, total: 0, hasMore: false, loadingMore: false, view: 'inbox' };
let taskArchiveSystemMode = 'hide';
let taskOverviewProjection = null;
let taskOverviewLoading = false;
let taskOverviewError = null;
let taskTeamControlProjection = null;
let taskTeamControlLoading = false;
let taskTeamControlError = null;
let taskTeamControlRange = null;
let taskTeamControlOptions = { scope: '', owners: new Map(), departments: new Set() };
const TASK_CENTER_URL_STATUSES = Object.freeze(['todo', 'in_progress', 'waiting', 'scheduled', 'done', 'archived', 'cancelled']);
const TASK_CENTER_URL_PRIORITIES = Object.freeze(['urgent', 'high', 'normal', 'low']);
const TASK_CENTER_URL_SOURCES = Object.freeze(['manual', 'booking', 'lead', 'customer', 'event', 'order', 'hr', 'finance', 'automation']);
// Statuses each view can really return; anything else would always give an empty list.
const TASK_CENTER_ACTIVE_STATUSES = Object.freeze(['todo', 'in_progress', 'waiting', 'scheduled']);
const TASK_CENTER_VIEW_STATUSES = Object.freeze({
    board: Object.freeze([...TASK_CENTER_ACTIVE_STATUSES, 'done']),
    team: Object.freeze([...TASK_CENTER_ACTIVE_STATUSES, 'done']),
    archive: Object.freeze(['archived', 'done'])
});
const TASK_CENTER_SCOPES = Object.freeze(['all', 'work', 'personal', 'private', 'waiting', 'idea']);
let _assigneeList = [];
let _assigneeLoadFailed = false;
let taskPlanningUnscheduledLimit = 50;
let taskCenterQueryState = { mode: 'overview', queue: 'inbox', ownerUserId: '', dateFrom: '', dateTo: '', status: [], priority: [], category: '', scope: 'all', source: '', search: '', bookingOverdue: false, personalOverdue: false, teamOverdue: false };
// Lists opened from a number on the dashboard: what the number means, and what is left without this filter.
const TASK_DASHBOARD_FILTERS = Object.freeze({
    personalOverdue: Object.freeze({ title: 'Мої прострочені задачі', reason: 'лише твої задачі, строк яких минув', all: { mine: true } }),
    teamOverdue: Object.freeze({ title: 'Прострочені задачі команди', reason: 'лише задачі, строк яких минув' }),
    bookingOverdue: Object.freeze({ title: 'Прострочена підготовка подій', reason: 'лише прострочена підготовка до бронювань' })
});
let taskDashboardFilterTotal = { loadSeq: -1, total: null };
let taskSavedViews = [];
let taskSavedViewsRevision = 0;
let taskCenterSavedViewSaving = false;
let taskCenterSearchTimer = null;

function taskCenterDateParam(value = '') {
    const date = String(value || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
}

function taskCenterListParam(value, allowed = []) {
    const values = String(value || '').split(',').map(item => item.trim()).filter(item => allowed.includes(item));
    return [...new Set(values)];
}

function normalizeTaskCenterQueryState(input = {}) {
    const requestedQueue = String(input.queue || input.view || '').trim();
    const merged = Object.hasOwn(TASK_CENTER_MERGED_VIEWS, requestedQueue) ? TASK_CENTER_MERGED_VIEWS[requestedQueue] : null;
    const mergedDefaults = merged?.defaults?.() || {};
    const mode = merged?.mode || normalizeTaskCenterMode(input.mode || currentTaskMode || 'overview');
    const queue = merged?.queue || (TASK_CENTER_LEGACY_VIEWS.includes(requestedQueue)
        ? requestedQueue
        : TASK_CENTER_MODE_CONFIG[mode].defaultView);
    const owner = String((input.ownerUserId ?? input.owner) || '');
    const ownerUserId = /^\d+$/.test(owner) && Number(owner) > 0 && Number(owner) <= 2147483647
        ? String(Number(owner)) : '';
    const requestedFrom = taskCenterDateParam(input.dateFrom ?? input.from);
    const requestedTo = taskCenterDateParam(input.dateTo ?? input.to);
    const ownDates = Boolean(requestedFrom || requestedTo);
    const dateFrom = ownDates ? requestedFrom : mergedDefaults.dateFrom || '';
    const dateTo = ownDates ? requestedTo : mergedDefaults.dateTo || '';
    const category = String(input.category || '').trim().toLowerCase().slice(0, 48);
    return {
        mode,
        queue,
        mine: queue === 'team' && (merged?.mine === true || input.mine === true)
            && input.bookingOverdue !== true && input.personalOverdue !== true && input.teamOverdue !== true,
        ownerUserId,
        dateFrom,
        dateTo: dateFrom && dateTo && dateTo < dateFrom ? dateFrom : dateTo,
        status: taskCenterListParam(merged?.status || input.status, TASK_CENTER_URL_STATUSES),
        priority: taskCenterListParam(input.priority, TASK_CENTER_URL_PRIORITIES),
        department: String(input.department || '').trim().slice(0, 120),
        teamTasks: input.teamTasks === true && Boolean(ownerUserId) && ['capacity', 'next'].includes(queue),
        category: category === 'personal' ? '' : category,
        scope: TASK_SCOPE_FILTERS.includes(input.scope) ? input.scope : category === 'personal' ? 'personal' : 'all',
        source: TASK_CENTER_URL_SOURCES.includes(String(input.source || '').trim().toLowerCase())
            ? String(input.source).trim().toLowerCase()
            : '',
        search: String(input.search ?? input.q ?? '').trim().slice(0, 120),
        overdue: input.overdue === true,
        unassigned: input.unassigned === true,
        automatic: input.automatic === true,
        bookingOverdue: input.bookingOverdue === true,
        personalOverdue: input.personalOverdue === true && input.bookingOverdue !== true,
        teamOverdue: input.teamOverdue === true && input.personalOverdue !== true && input.bookingOverdue !== true
    };
}

function taskDashboardFilter(state = taskCenterQueryState) {
    return TASK_DASHBOARD_FILTERS[Object.keys(TASK_DASHBOARD_FILTERS).find(key => state[key])] || null;
}

// Only the filter from the dashboard goes away; the business and the person's own filters stay.
function withoutTaskDashboardFilter(state = taskCenterQueryState) {
    return normalizeTaskCenterQueryState({
        ...state, bookingOverdue: false, personalOverdue: false, teamOverdue: false, ...taskDashboardFilter(state)?.all
    });
}

function taskCenterQueryStateFromUrl(params = new URLSearchParams(window.location.search)) {
    const route = resolveTaskCenterRoute(params);
    return normalizeTaskCenterQueryState({
        mode: route.mode,
        queue: params.get('queue') || route.view,
        ownerUserId: params.get('owner'),
        dateFrom: params.get('from'),
        dateTo: params.get('to'),
        status: params.get('status'),
        department: params.get('department'),
        teamTasks: params.get('team_tasks') === '1',
        priority: params.get('priority'),
        category: params.get('category'),
        scope: params.get('scope'),
        source: params.get('source'),
        search: params.get('search') || params.get('q'),
        overdue: params.get('overdue_work') === '1',
        unassigned: params.get('unassigned') === '1',
        automatic: params.get('automatic') === '1',
        bookingOverdue: params.get('source_type') === 'booking' && params.get('overdue') === '1',
        personalOverdue: params.get('dashboardFilter') === 'my-overdue',
        teamOverdue: params.get('dashboardFilter') === 'team-overdue'
    });
}

// Both links and saved views already support the "my" queue.
function taskCenterStoredState({ mine, ...state }) {
    return mine ? { ...state, queue: 'my' } : state;
}

function taskCenterUrlForState(state = taskCenterQueryState) {
    const normalized = taskCenterStoredState(normalizeTaskCenterQueryState(state));
    const url = new URL(window.location.href);
    ['view', 'queue', 'owner', 'from', 'to', 'status', 'department', 'team_tasks', 'priority', 'category', 'scope', 'source', 'source_type', 'overdue', 'overdue_work', 'unassigned', 'automatic', 'dashboardFilter', 'search', 'q'].forEach(key => url.searchParams.delete(key));
    url.searchParams.set('mode', normalized.mode);
    url.searchParams.set('queue', normalized.queue);
    if (normalized.teamTasks && taskBusinessScope().mode === 'single') {
        url.searchParams.delete('business_context');
        url.searchParams.set('businessContext', taskBusinessContext());
    }
    if (normalized.ownerUserId) url.searchParams.set('owner', normalized.ownerUserId);
    if (normalized.dateFrom) url.searchParams.set('from', normalized.dateFrom);
    if (normalized.dateTo) url.searchParams.set('to', normalized.dateTo);
    if (normalized.status.length) url.searchParams.set('status', normalized.status.join(','));
    if (normalized.department) url.searchParams.set('department', normalized.department);
    if (normalized.teamTasks) url.searchParams.set('team_tasks', '1');
    if (normalized.priority.length) url.searchParams.set('priority', normalized.priority.join(','));
    if (normalized.category) url.searchParams.set('category', normalized.category);
    if (normalized.scope !== 'all') url.searchParams.set('scope', normalized.scope);
    if (normalized.source) url.searchParams.set('source', normalized.source);
    if (normalized.search) url.searchParams.set('search', normalized.search);
    if (normalized.overdue) url.searchParams.set('overdue_work', '1');
    if (normalized.unassigned) url.searchParams.set('unassigned', '1');
    if (normalized.automatic) url.searchParams.set('automatic', '1');
    if (normalized.bookingOverdue) {
        url.searchParams.set('source_type', 'booking');
        url.searchParams.set('overdue', '1');
    }
    if (normalized.personalOverdue) url.searchParams.set('dashboardFilter', 'my-overdue');
    if (normalized.teamOverdue) url.searchParams.set('dashboardFilter', 'team-overdue');
    return url;
}

function syncTaskCenterUrl({ replace = false } = {}) {
    if (typeof window === 'undefined' || !window.history) return;
    const url = taskCenterUrlForState(taskCenterQueryState);
    const method = replace ? 'replaceState' : 'pushState';
    window.history[method]({ taskCenterQueryState }, '', url);
}

function applyTaskCenterQueryState(state = {}, { syncShell = true, preserveSubcategory = false } = {}) {
    taskCenterQueryState = normalizeTaskCenterQueryState(state);
    currentTaskMode = taskCenterQueryState.mode;
    currentView = taskCenterQueryState.queue;
    currentCategory = taskCenterQueryState.category || 'all';
    currentScopeFilter = taskCenterQueryState.scope;
    if (!taskCenterQueryState.overdue) assistantTaskFilter = '';
    if (!preserveSubcategory) currentSubcategory = 'all';
    if (syncShell) {
        setBoardView(currentView, currentTaskMode);
        syncTaskCenterShell();
        renderCategoryFilters();
        renderSubcategoryFilters();
        renderTaskCenterQueryControls();
        syncTaskScopeFilters();
    }
}

function updateTaskCenterQueryState(patch = {}, options = {}) {
    applyTaskCenterQueryState({ ...taskCenterQueryState, ...patch }, { preserveSubcategory: options.preserveSubcategory });
    syncTaskCenterUrl({ replace: options.replace === true });
    if (options.reload !== false) void loadAllTasks();
}
let userPermissions = null; // v20.9.16: loaded from /api/tasks/permissions
let taskCapabilities = {};
let taskPermissionsLoaded = false;

function taskCapabilityDecision(capability, fallbackAllowed = false) {
    if (!taskPermissionsLoaded) {
        return {
            allowed: false,
            reasonCode: 'TASK_PERMISSIONS_LOADING'
        };
    }
    const decision = taskCapabilities?.[capability];
    if (typeof decision?.allowed === 'boolean') return decision;
    return {
        allowed: fallbackAllowed === true,
        reasonCode: fallbackAllowed === true ? null : 'TASK_ACTION_FORBIDDEN'
    };
}

function taskCapabilityAllowed(capability, fallbackAllowed = false) {
    return taskCapabilityDecision(capability, fallbackAllowed).allowed === true;
}

function taskPermissionReasonLabel(reasonCode) {
    const labels = {
        TASK_ACTION_FORBIDDEN: '\u0414\u0456\u044f \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0430 \u0434\u043b\u044f \u0432\u0430\u0448\u043e\u0457 \u0440\u043e\u043b\u0456.',
        TASK_CREATE_FORBIDDEN: '\u0421\u0442\u0432\u043e\u0440\u0435\u043d\u043d\u044f \u0437\u0430\u0434\u0430\u0447 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0435 \u0434\u043b\u044f \u0432\u0430\u0448\u043e\u0457 \u0440\u043e\u043b\u0456.',
        TASK_DELETE_FORBIDDEN: '\u0412\u0438\u0434\u0430\u043b\u0435\u043d\u043d\u044f \u0437\u0430\u0434\u0430\u0447 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0435 \u0434\u043b\u044f \u0432\u0430\u0448\u043e\u0457 \u0440\u043e\u043b\u0456.',
        TASK_REVIEW_FORBIDDEN: '\u041e\u0446\u0456\u043d\u044e\u0432\u0430\u043d\u043d\u044f \u0437\u0430\u0434\u0430\u0447\u0456 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0435 \u0434\u043b\u044f \u0432\u0430\u0448\u043e\u0457 \u0440\u043e\u043b\u0456.',
        TASK_PERMISSIONS_LOADING: '\u041f\u0440\u0430\u0432\u0430 \u0434\u043e\u0441\u0442\u0443\u043f\u0443 \u0449\u0435 \u0437\u0430\u0432\u0430\u043d\u0442\u0430\u0436\u0443\u044e\u0442\u044c\u0441\u044f.',
        TASK_REVIEW_REQUIRES_DONE: '\u041e\u0446\u0456\u043d\u0438\u0442\u0438 \u043c\u043e\u0436\u043d\u0430 \u043b\u0438\u0448\u0435 \u0432\u0438\u043a\u043e\u043d\u0430\u043d\u0443 \u0437\u0430\u0434\u0430\u0447\u0443.',
        TASK_MUTATION_FORBIDDEN: '\u0417\u043c\u0456\u043d\u044e\u0432\u0430\u0442\u0438 \u0446\u044e \u0437\u0430\u0434\u0430\u0447\u0443 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u043e.',
        TASK_REASSIGN_FORBIDDEN: '\u0417\u043c\u0456\u043d\u0430 \u0432\u0438\u043a\u043e\u043d\u0430\u0432\u0446\u044f \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0430.',
        TASK_RESCHEDULE_FORBIDDEN: '\u041f\u0435\u0440\u0435\u043f\u043b\u0430\u043d\u0443\u0432\u0430\u043d\u043d\u044f \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0435 \u0434\u043b\u044f \u0446\u0456\u0454\u0457 \u0437\u0430\u0434\u0430\u0447\u0456.',
        TASK_ALREADY_TERMINAL: '\u0417\u0430\u0434\u0430\u0447\u0430 \u0432\u0436\u0435 \u0432 \u0442\u0435\u0440\u043c\u0456\u043d\u0430\u043b\u044c\u043d\u043e\u043c\u0443 \u0441\u0442\u0430\u043d\u0456.',
        TASK_OBSERVERS_FORBIDDEN: '\u041a\u0435\u0440\u0443\u0432\u0430\u0442\u0438 \u0441\u043f\u043e\u0441\u0442\u0435\u0440\u0456\u0433\u0430\u0447\u0430\u043c\u0438 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u043e.'
    };
    return labels[reasonCode] || labels.TASK_ACTION_FORBIDDEN;
}

function taskCapabilityReason(capability, fallbackAllowed = false) {
    return taskPermissionReasonLabel(taskCapabilityDecision(capability, fallbackAllowed).reasonCode);
}

let pageCurrentUser = null;
let currentTaskBusinessContext = 'event_genix';
let currentMaysternyaTaskFilter = 'all';
let quickScheduleSlot = 'morning';
let kanbanDragState = null;
let lastKanbanDragEndedAt = 0;
let kanbanSavingTaskIds = new Set();
let taskSoundPreferences = { enabled: true, volume: 0.4, theme: 'subtle' };

function notifyTaskWidgetsChanged(detail = {}) {
    const payload = { source: 'tasks_page', ...detail };
    if (window.TaskUiShared?.TaskMutationSync?.emit) return window.TaskUiShared.TaskMutationSync.emit(payload);
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return null;
    window.dispatchEvent(new CustomEvent('crm:tasks-updated', { detail: payload }));
    return payload;
}

function normalizeTaskSoundPreferences(input = {}) {
    const volume = Math.max(0, Math.min(1, Number(input.task_sound_volume ?? input.taskSoundVolume ?? input.volume ?? 0.4) || 0));
    const theme = String(input.task_sound_theme ?? input.taskSoundTheme ?? input.theme ?? 'subtle').trim();
    return {
        enabled: input.task_sound_enabled !== undefined ? Boolean(input.task_sound_enabled)
            : input.taskSoundEnabled !== undefined ? Boolean(input.taskSoundEnabled)
                : input.enabled !== undefined ? Boolean(input.enabled)
                    : true,
        volume,
        theme: TASK_SOUND_THEME_OPTIONS.some(item => item.value === theme) ? theme : 'subtle'
    };
}

function applyTaskSoundPreferences(preferences = {}) {
    taskSoundPreferences = normalizeTaskSoundPreferences(preferences);
    window.SoundEngine?.configureTask?.(taskSoundPreferences);
    renderTaskSoundControls();
}

function renderTaskSoundControls() {
    const host = document.getElementById('taskSoundControls');
    if (!host) return;
    const prefs = normalizeTaskSoundPreferences(taskSoundPreferences);
    host.innerHTML = `
        <label class="task-sound-toggle">
            <input type="checkbox" data-task-sound-toggle ${prefs.enabled ? 'checked' : ''}>
            <span>Звук задач</span>
        </label>
        <label class="task-sound-field">
            <span>Гучність</span>
            <input type="range" min="0" max="1" step="0.05" value="${prefs.volume}" data-task-sound-volume>
        </label>
        <label class="task-sound-field">
            <span>Тема</span>
            <select data-task-sound-theme>
                ${TASK_SOUND_THEME_OPTIONS.map(theme => `<option value="${theme.value}" ${theme.value === prefs.theme ? 'selected' : ''}>${escapeHtml(theme.label)}</option>`).join('')}
            </select>
        </label>
        <button type="button" data-task-sound-test>Тест</button>
    `;
}

async function saveTaskSoundPreferences(patch = {}) {
    taskSoundPreferences = normalizeTaskSoundPreferences({ ...taskSoundPreferences, ...patch });
    window.SoundEngine?.configureTask?.(taskSoundPreferences);
    renderTaskSoundControls();
    const result = await apiPatchTaskPreferences({
        task_sound_enabled: taskSoundPreferences.enabled,
        task_sound_volume: taskSoundPreferences.volume,
        task_sound_theme: taskSoundPreferences.theme
    });
    if (result?.preferences) {
        taskSoundPreferences = normalizeTaskSoundPreferences(result.preferences);
        window.SoundEngine?.configureTask?.(taskSoundPreferences);
        renderTaskSoundControls();
    } else if (result && result.success === false) {
        showNotification(result.error || 'Не вдалося зберегти звук задач', 'error');
    }
}

function setupTaskSoundControls() {
    const host = document.getElementById('taskSoundControls');
    if (!host || host.dataset.bound === 'true') return;
    host.dataset.bound = 'true';
    host.addEventListener('change', event => {
        if (event.target.matches('[data-task-sound-toggle]')) {
            saveTaskSoundPreferences({ enabled: event.target.checked });
        }
        if (event.target.matches('[data-task-sound-theme]')) {
            saveTaskSoundPreferences({ theme: event.target.value });
        }
    });
    host.addEventListener('input', event => {
        if (event.target.matches('[data-task-sound-volume]')) {
            taskSoundPreferences = normalizeTaskSoundPreferences({ ...taskSoundPreferences, volume: event.target.value });
            window.SoundEngine?.configureTask?.(taskSoundPreferences);
        }
    });
    host.addEventListener('change', event => {
        if (event.target.matches('[data-task-sound-volume]')) {
            saveTaskSoundPreferences({ volume: event.target.value });
        }
    });
    host.addEventListener('click', event => {
        const button = event.target.closest('[data-task-sound-test]');
        if (!button) return;
        event.preventDefault();
        window.SoundEngine?.preview?.('task-complete');
    });
}

// ==========================================
// UTILITIES
// ==========================================


function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function taskBusinessContext() {
    return window.CrmBusinessContext?.normalize?.(currentTaskBusinessContext)
        || currentTaskBusinessContext
        || 'event_genix';
}

function taskBusinessScope() {
    return window.CrmBusinessContext?.scope?.() || {
        mode: 'single',
        activeContext: taskBusinessContext(),
        selectedContexts: [taskBusinessContext()],
        readOnly: false,
        canWrite: true
    };
}

function isMaysternyaTaskContext() {
    const scope = taskBusinessScope();
    return scope.mode === 'single' && taskBusinessContext() === MAYSTERNYA_TASK_BUSINESS_CONTEXT;
}

function taskBusinessReadOnlyMessage(actionLabel = 'змінювати задачі') {
    return window.CrmBusinessContext?.readOnlyMessage?.(taskBusinessScope(), actionLabel)
        || 'Оберіть один бізнес, щоб змінювати задачі.';
}

function guardTaskWrite(actionLabel = 'змінювати задачі') {
    if (window.CrmBusinessContext?.guardWrite) {
        return window.CrmBusinessContext.guardWrite(actionLabel, taskBusinessScope());
    }
    const readOnly = taskBusinessScope().readOnly === true || taskBusinessScope().canWrite === false;
    if (!readOnly) return true;
    if (typeof showNotification === 'function') showNotification(taskBusinessReadOnlyMessage(actionLabel), 'warning');
    return false;
}

function taskApiUrl(url) {
    const text = String(url || '');
    if (!/\/api\/(?:tasks|task-templates|banquet-deposits)\b/.test(text)) return url;
    return window.CrmBusinessContext?.apiUrl
        ? window.CrmBusinessContext.apiUrl(url, taskBusinessContext())
        : url;
}

function taskPayload(payload = {}) {
    return window.CrmBusinessContext?.payload
        ? window.CrmBusinessContext.payload(payload, taskBusinessContext())
        : { ...(payload || {}), businessContext: taskBusinessContext() };
}

function taskScopedJsonBody(body) {
    if (body === undefined || body === null) return body;
    if (typeof FormData !== 'undefined' && body instanceof FormData) return body;
    if (typeof body === 'string') {
        const text = body.trim();
        if (!text) return body;
        try {
            return JSON.stringify(taskPayload(JSON.parse(text)));
        } catch {
            return body;
        }
    }
    if (typeof body === 'object') return JSON.stringify(taskPayload(body));
    return body;
}

function taskBlockedApiResponse(actionLabel = 'змінювати задачі') {
    return {
        ok: false,
        status: 403,
        json: async () => ({
            success: false,
            code: 'business_scope_read_only',
            error: taskBusinessReadOnlyMessage(actionLabel)
        })
    };
}

function taskApiFetch(url, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !guardTaskWrite('змінювати задачі')) {
        return Promise.resolve(taskBlockedApiResponse());
    }
    const request = { ...options };
    if (request.body !== undefined && method !== 'GET') request.body = taskScopedJsonBody(request.body);
    return fetch(taskApiUrl(url), request);
}

function taskApiFetchWithAuth(url, options = {}) {
    const method = String(options.method || 'GET').toUpperCase();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !guardTaskWrite('змінювати задачі')) {
        return Promise.resolve(taskBlockedApiResponse());
    }
    const request = { ...options };
    if (request.body !== undefined && method !== 'GET') request.body = taskScopedJsonBody(request.body);
    const fetchWithAuth = typeof apiFetchWithAuthRetry === 'function' ? apiFetchWithAuthRetry : fetch;
    return fetchWithAuth(taskApiUrl(url), request);
}

function getCategoryConfig(category) {
    const config = TASK_CATEGORY_TREE[category] || TASK_CATEGORY_TREE.admin;
    if (!isMaysternyaTaskContext()) return config;
    const maysternyaLabels = {
        operational: 'Follow-up',
        event: 'Сесії',
        orders: 'Запити',
        trampoline: 'Ресурси',
        checklist: 'Чек-листи',
        admin: 'Адмін',
        personal: 'Особисті',
        improvement: 'Покращення',
        maintenance: 'Технічні'
    };
    return maysternyaLabels[category] ? { ...config, label: maysternyaLabels[category] } : config;
}

function getSubcategoryConfig(category, subcategory) {
    return TASK_CATEGORY_TREE[category]?.children?.[subcategory] || null;
}

function supportsSubcategory(category) {
    return category === 'orders' || category === 'checklist';
}

function getSubcategoryItems(category) {
    return SUBCATEGORY_RAILS[category] || [];
}

function getTaxonomyLabel(category, subcategory) {
    const catInfo = getCategoryConfig(category);
    const subInfo = getSubcategoryConfig(category, subcategory);
    return subInfo ? `${catInfo.label} / ${subInfo.label}` : catInfo.label;
}

function getTopLevelTaskCategoryOrder() {
    if (!isMaysternyaTaskContext()) return TOP_LEVEL_ORDER;
    return MAYSTERNYA_TASK_CATEGORY_ORDER;
}

function setTextWithDefault(selector, enabled, nextText) {
    const el = document.querySelector(selector);
    if (!el) return;
    if (el.dataset.defaultText === undefined) el.dataset.defaultText = el.textContent || '';
    el.textContent = enabled ? nextText : el.dataset.defaultText;
}

function ensureSelectOption(select, value, label) {
    if (!select || !value) return null;
    let option = Array.from(select.options || []).find(item => item.value === value);
    if (!option) {
        option = document.createElement('option');
        option.value = value;
        select.appendChild(option);
    }
    if (option.dataset.defaultText === undefined) option.dataset.defaultText = option.textContent || label;
    option.textContent = label;
    return option;
}

function syncSelectOptionText(selectId, value, enabled, nextText) {
    const select = document.getElementById(selectId);
    if (!select) return;
    const option = Array.from(select.options || []).find(item => item.value === value);
    if (!option) return;
    if (option.dataset.defaultText === undefined) option.dataset.defaultText = option.textContent || '';
    option.textContent = enabled ? nextText : option.dataset.defaultText;
}

function getTaskKindLabel(kind) {
    if (isMaysternyaTaskContext() && kind === 'followup') return 'Follow-up';
    return TASK_KIND_LABELS[kind] || kind;
}

function maysternyaTaskSearchText(task = {}) {
    return [
        task.title,
        task.description,
        task.source_type || task.sourceType,
        task.source_module || task.sourceModule,
        task.source_entity_type || task.sourceEntityType,
        task.source_surface || task.sourceSurface
    ].filter(Boolean).join(' ').toLowerCase();
}

function isMaysternyaFollowUpTask(task = {}) {
    const source = String(task.source_type || task.sourceType || '').toLowerCase();
    const module = String(task.source_module || task.sourceModule || '').toLowerCase();
    return taskKind(task) === 'followup'
        || (task.category || '') === 'operational'
        || source.includes('maysternya')
        || module.includes('maysternya')
        || (source.includes('lead') && module.includes('tasks'));
}

function matchesMaysternyaTaskFilter(task = {}) {
    if (!isMaysternyaTaskContext() || currentMaysternyaTaskFilter === 'all') return true;
    if (currentMaysternyaTaskFilter === 'followup') return isMaysternyaFollowUpTask(task);
    const preset = MAYSTERNYA_TASK_PRESETS[currentMaysternyaTaskFilter];
    if (!preset) return true;
    const text = maysternyaTaskSearchText(task);
    return isMaysternyaFollowUpTask(task) && preset.filterTerms.some(term => text.includes(term));
}

function countMaysternyaPresetTasks(key) {
    return allTasks.filter(task => {
        if (!isActiveTask(task)) return false;
        if (key === 'all') return true;
        if (key === 'followup') return isMaysternyaFollowUpTask(task);
        const preset = MAYSTERNYA_TASK_PRESETS[key];
        if (!preset) return false;
        const text = maysternyaTaskSearchText(task);
        return isMaysternyaFollowUpTask(task) && preset.filterTerms.some(term => text.includes(term));
    }).length;
}

function renderMaysternyaTaskOpsBar() {
    const host = document.getElementById('maysternyaTaskOpsBar');
    if (!host) return;
    const enabled = isMaysternyaTaskContext();
    host.hidden = !enabled;
    if (!enabled) {
        host.innerHTML = '';
        return;
    }
    const filterButtons = [
        { key: 'all', label: 'Усі' },
        { key: 'followup', label: 'Follow-up' },
        ...MAYSTERNYA_TASK_PRESET_ORDER.map(key => ({ key, label: MAYSTERNYA_TASK_PRESETS[key].label }))
    ].map(item => {
        const active = currentMaysternyaTaskFilter === item.key;
        const count = countMaysternyaPresetTasks(item.key);
        return `<button type="button" class="maysternya-task-chip ${active ? 'active' : ''}" data-maysternya-task-filter="${escapeHtml(item.key)}" aria-pressed="${active ? 'true' : 'false'}">${escapeHtml(item.label)} <span>${count}</span></button>`;
    }).join('');
    const presetButtons = MAYSTERNYA_TASK_PRESET_ORDER.map(key => {
        const preset = MAYSTERNYA_TASK_PRESETS[key];
        return `<button type="button" class="maysternya-task-preset" data-maysternya-task-preset="${escapeHtml(key)}">+ ${escapeHtml(preset.label)}</button>`;
    }).join('');
    host.innerHTML = `
        <div class="maysternya-task-filter-row" role="group" aria-label="Зріз follow-up Майстерні">${filterButtons}</div>
        <div class="maysternya-task-preset-row" role="group" aria-label="Швидкі follow-up задачі Майстерні">${presetButtons}</div>
    `;
}

function setupMaysternyaTaskOpsBar() {
    const host = document.getElementById('maysternyaTaskOpsBar');
    if (!host || host.dataset.bound === 'true') return;
    host.dataset.bound = 'true';
    host.addEventListener('click', event => {
        const filter = event.target.closest('[data-maysternya-task-filter]');
        if (filter) {
            setMaysternyaTaskFilter(filter.dataset.maysternyaTaskFilter || 'all');
            return;
        }
        const preset = event.target.closest('[data-maysternya-task-preset]');
        if (preset) openMaysternyaTaskPreset(preset.dataset.maysternyaTaskPreset || '');
    });
}

function setMaysternyaTaskFilter(filter = 'all') {
    const next = filter === 'followup' || filter === 'all' || MAYSTERNYA_TASK_PRESETS[filter] ? filter : 'all';
    currentMaysternyaTaskFilter = next;
    renderMaysternyaTaskOpsBar();
    renderBoard();
}

function openMaysternyaTaskPreset(key) {
    const preset = MAYSTERNYA_TASK_PRESETS[key];
    if (!preset) return;
    window.location.assign(window.TaskLinks.createUrl({
        businessContext: taskBusinessContext(), title: preset.title,
        category: 'operational', kind: 'followup', priority: preset.priority,
        time: preset.deadlineTime
    }));
}

function syncMaysternyaTaskUi() {
    const enabled = isMaysternyaTaskContext();
    document.body?.classList.toggle('tasks-business-maysternya', enabled);
    setTextWithDefault('.tasks-filter-summary strong', enabled, 'Задачі Майстерні');
    setTextWithDefault('.tasks-filter-summary span', enabled, 'follow-up, оплата і післясесійні дії');
    setTextWithDefault('.task-composer-kicker', enabled, 'Швидко додати follow-up');
    setTextWithDefault('#addTaskBtn', enabled, 'Створити follow-up');
    setTextWithDefault('[data-summary-view="my"] span', enabled, 'Мої follow-up');
    setTextWithDefault('[data-summary-view="waiting"] span', enabled, 'Очікують');
    const categorySelect = document.getElementById('taskCategory');
    ensureSelectOption(categorySelect, 'operational', enabled ? 'Follow-up' : 'Операційні');
    ensureSelectOption(categorySelect, 'maintenance', 'Технічні');
    syncSelectOptionText('taskCategory', 'event', enabled, 'Сесії');
    syncSelectOptionText('taskCategory', 'orders', enabled, 'Запити');
    syncSelectOptionText('taskCategory', 'trampoline', enabled, 'Ресурси');
    syncSelectOptionText('taskKind', 'followup', enabled, 'Follow-up');
    if (enabled && categorySelect && !document.getElementById('taskTitle')?.value.trim() && categorySelect.value === 'admin') {
        categorySelect.value = 'operational';
    }
    if (!enabled) currentMaysternyaTaskFilter = 'all';
    renderMaysternyaTaskOpsBar();
}

function initTaskBusinessContext(user) {
    const api = window.CrmBusinessContext;
    currentTaskBusinessContext = api?.initPage?.({
        pageId: 'system',
        user,
        onChange: async ({ current }) => {
            currentTaskBusinessContext = current;
            window.clearTimeout(taskCenterSearchTimer);
            taskCenterSearchTimer = null;
            currentMaysternyaTaskFilter = 'all';
            currentCategory = 'all';
            currentSubcategory = 'all';
            syncMaysternyaTaskUi();
            renderCategoryFilters();
            renderSubcategoryFilters();
            syncTaskScopeFilters();
            taskTeamControlProjection = null;
            updateTaskCenterQueryState({ ownerUserId: '', department: '', teamTasks: false }, { replace: true, reload: false });
            const loading = loadAllTasks({ fatal: false });
            await _loadAssigneeDropdown();
            renderTaskCenterQueryControls();
            await loading;
        }
    }) || 'event_genix';
    syncMaysternyaTaskUi();
}

function renderSubcategoryOptions(category, selected = '') {
    if (!supportsSubcategory(category)) return '<option value="">Без підкатегорії</option>';
    const options = getSubcategoryItems(category)
        .filter(item => item.id !== 'all')
        .map(item => `<option value="${item.id}" ${selected === item.id ? 'selected' : ''}>${escapeHtml(item.label)}</option>`);
    return '<option value="">Без підкатегорії</option>' + options.join('');
}

function selectedSubcategoryFor(category, selectId) {
    if (!supportsSubcategory(category)) return null;
    return document.getElementById(selectId)?.value || null;
}

function syncSubcategorySelect(categoryId, subcategoryId, selected) {
    const category = document.getElementById(categoryId)?.value || 'admin';
    const sub = document.getElementById(subcategoryId);
    if (!sub) return;
    const previous = selected === undefined ? sub.value : selected;
    sub.innerHTML = renderSubcategoryOptions(category, previous);
    const show = supportsSubcategory(category);
    sub.classList.toggle('hidden', !show);
    sub.style.display = show ? '' : 'none';
    const group = sub.closest('.task-composer-group');
    if (group) group.hidden = !show;
    if (!show) sub.value = '';
}

function normalizeChecklistTemplateKey(category, subcategory) {
    if (category !== 'checklist') return null;
    return CHECKLIST_TEMPLATE_BY_SUBCATEGORY[subcategory] || null;
}

function getPackStatusLabel(status) {
    return PACK_STATUS_LABELS[status] || status || '';
}

function getTodayStr() {
    return window.TaskUiShared.taskDateKey(new Date().toISOString());
}

// Calendar arithmetic starts from the Kyiv day, not from the clock of the device.
function shiftDateText(dateText, days = 0) {
    const d = new Date(`${dateText}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + Number(days || 0));
    return d.toISOString().slice(0, 10);
}

function getDateOffsetStr(days = 0) {
    return shiftDateText(getTodayStr(), days);
}

function reschedulePayloadForDate(taskId, dateText) {
    return window.TaskUiShared.taskReschedulePayload(allTasks.find(item => Number(item.id) === Number(taskId)), dateText);
}

function getWeekRange() {
    const today = getTodayStr();
    const day = new Date(`${today}T12:00:00Z`).getUTCDay() || 7; // Mon=1, Sun=7
    return { from: shiftDateText(today, 1 - day), to: shiftDateText(today, 7 - day) };
}

function formatDateShort(dateStr) {
    if (!dateStr) return '';
    const [y, m, d] = dateStr.split('-');
    const days = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
    const dt = new Date(parseInt(y), parseInt(m) - 1, parseInt(d));
    return `${d}.${m} ${days[dt.getDay()]}`;
}

function scheduleSlotConfig(slotKey) {
    return TASK_SCHEDULE_SLOTS.find(slot => slot.key === slotKey) || null;
}

function taskScheduleStart(task = {}) {
    return window.TaskUiShared?.taskScheduledStart?.(task)
        || task.scheduledStartAt || task.scheduled_start_at || task.schedule?.startAt || null;
}

function taskScheduleStatus(task = {}) {
    return window.TaskUiShared?.taskScheduleStatus?.(task)
        || task.scheduleStatus || task.schedule_status || task.schedule?.status || (taskScheduleStart(task) ? 'scheduled' : 'unscheduled');
}

function taskScheduleSlot(task = {}) {
    return window.TaskUiShared?.taskScheduleSlot?.(task)
        || task.scheduleSlot || task.schedule_slot || task.schedule?.slot || null;
}

function taskScheduleDate(task = {}) {
    const raw = taskScheduleStart(task) || task.date || task.deadline || '';
    return String(raw || '').slice(0, 10);
}

function formatScheduleRange(task = {}) {
    const start = taskScheduleStart(task);
    const status = taskScheduleStatus(task);
    const slot = scheduleSlotConfig(taskScheduleSlot(task));
    if (status === 'proposal') return `${slot?.icon || '📌'} ${slot?.label || 'Пропозиція'} · потребує підтвердження`;
    if (status === 'missed') return `${slot?.icon || '⚠️'} слот пропущено`;
    if (!start) return '';
    const date = new Date(start);
    if (Number.isNaN(date.getTime())) return '';
    const day = date.toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit' });
    const time = date.toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' });
    return `${slot?.icon || '🕒'} ${day} ${time}`;
}

function renderScheduleBadge(task = {}) {
    const label = formatScheduleRange(task);
    if (!label) return '';
    const status = taskScheduleStatus(task);
    const tone = status === 'proposal' ? ' is-proposal' : (status === 'missed' ? ' is-missed' : '');
    return `<span class="task-card-schedule${tone}" title="Запланований час">${escapeHtml(label)}</span>`;
}

function schedulePayloadFor(date, slot, durationMinutes) {
    return {
        schedule: {
            date: date || getTodayStr(),
            slot: slot || quickScheduleSlot || 'morning',
            durationMinutes: Math.max(5, parseInt(durationMinutes, 10) || 30)
        },
        sourceSurface: 'task_page'
    };
}

function getTasksCurrentUser() {
    if (typeof AppState !== 'undefined' && AppState.currentUser) return AppState.currentUser;
    return pageCurrentUser;
}

function currentUserId() {
    const user = getTasksCurrentUser();
    const parsed = Number(user?.id || user?.userId || 0);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function taskOwnerUserId(task = {}) {
    if (window.TaskUiShared?.taskOwnerUserId) return window.TaskUiShared.taskOwnerUserId(task);
    const parsed = Number(task.ownerUserId || task.owner_user_id || 0);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function isTaskOwnedByCurrentUser(task = {}) {
    const ownerId = taskOwnerUserId(task);
    if (ownerId) return ownerId === currentUserId();
    return false;
}

function taskTextValue(value) {
    if (value === undefined || value === null) return '';
    if (typeof value === 'object') {
        return value.label || value.name || value.username || value.title || value.actionId || value.id || '';
    }
    return String(value).trim();
}

function taskIdentityValue(value) {
    return taskTextValue(value).toLowerCase().trim();
}

function currentUserIdentityValues() {
    const user = getTasksCurrentUser() || {};
    return new Set([
        user.username,
        user.name,
        user.displayName,
        user.id,
        user.userId
    ].map(taskIdentityValue).filter(Boolean));
}

function getTaskCreatedByLabel(task = {}) {
    return taskTextValue(task.createdBy || task.created_by || task.createdByName || task.created_by_name);
}

function taskCreatedByUserId(task = {}) {
    const parsed = Number(task.createdByUserId || task.created_by_user_id || 0);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function isTaskCreatedByCurrentUser(task = {}) {
    const creatorId = taskCreatedByUserId(task);
    if (creatorId) return creatorId === currentUserId();
    const createdBy = taskIdentityValue(getTaskCreatedByLabel(task));
    return !!createdBy && currentUserIdentityValues().has(createdBy);
}

function isTaskDelegatedByCurrentUser(task = {}) {
    return isTaskCreatedByCurrentUser(task) && !isTaskOwnedByCurrentUser(task) && !!getTaskOwnerLabel(task);
}

function isTaskInMyWorkspace(task = {}) {
    return isTaskOwnedByCurrentUser(task) || task.viewerIsCoAssignee === true || task.viewer_is_co_assignee === true || isTaskCreatedByCurrentUser(task);
}

function isSelfCreatedPersonalTask(task = {}) {
    return isTaskOwnedByCurrentUser(task)
        && isTaskCreatedByCurrentUser(task)
        && taskMode(task) === 'personal';
}

function taskWorkspaceDisplayRank(task = {}) {
    if (isSelfCreatedPersonalTask(task)) return 0;
    if (isTaskOwnedByCurrentUser(task) && !isTaskCreatedByCurrentUser(task)) return 1;
    if (isTaskDelegatedByCurrentUser(task)) return 2;
    if (isTaskOwnedByCurrentUser(task) && isTaskCreatedByCurrentUser(task)) return 3;
    return 4;
}

function getTaskOwnerLabel(task = {}) {
    if (window.TaskUiShared?.taskOwnerLabel) return window.TaskUiShared.taskOwnerLabel(task) || '';
    return taskTextValue(task.ownerLabel || task.owner_label || task.assigned_to || task.owner);
}

// «Написати» beside the person who does the task (js/chat-write.js).
function taskOwnerWriteHtml(task = {}) {
    return window.ChatWrite?.slotHtml({ userId: taskOwnerUserId(task), name: getTaskOwnerLabel(task) }) || '';
}

function getTaskAssignmentView(task = {}) {
    const ownerLabel = getTaskOwnerLabel(task);
    const createdBy = getTaskCreatedByLabel(task);
    const ownedByMe = isTaskOwnedByCurrentUser(task);
    const createdByMe = isTaskCreatedByCurrentUser(task);
    const hasTypedOwner = !!taskOwnerUserId(task);
    if (task.viewerIsCoAssignee === true || task.viewer_is_co_assignee === true) {
        if (createdByMe && ownerLabel) {
            return { tone: 'delegated', label: `Я поставив · Співвиконавець · Відповідальний: ${ownerLabel}`,
                title: 'Ви створили задачу й берете участь у її виконанні' };
        }
        return { tone: 'incoming', label: 'Співвиконавець', title: 'Ви призначені співвиконавцем цієї задачі' };
    }
    if (isSelfCreatedPersonalTask(task)) {
        return {
            tone: 'self-personal',
            label: 'Моя особиста',
            title: 'Особиста задача, створена вами для себе; показується зверху в змішаних списках'
        };
    }
    if (ownedByMe && createdByMe) {
        return {
            tone: 'self',
            label: 'Собі',
            title: 'Ви створили цю задачу для себе'
        };
    }
    if (createdByMe && ownerLabel) {
        return {
            tone: 'delegated',
            label: `Я поставив: ${ownerLabel}`,
            title: 'Задача створена вами для іншої людини'
        };
    }
    if (ownedByMe) {
        return {
            tone: 'incoming',
            label: createdBy ? `Мені від ${createdBy}` : 'Мені',
            title: 'Задача призначена вам'
        };
    }
    if (ownerLabel) {
        return {
            tone: hasTypedOwner ? 'assigned' : 'legacy',
            label: `Для: ${ownerLabel}`,
            title: hasTypedOwner ? 'Призначена відповідальному' : 'Старий текстовий відповідальний без typed owner'
        };
    }
    return {
        tone: 'none',
        label: 'Без відповідального',
        title: 'У задачі немає відповідального'
    };
}

function formatTaskIntelLabel(value) {
    const raw = taskTextValue(value);
    if (!raw) return '';
    const normalized = raw.toLowerCase();
    const labels = {
        action_today: 'на сьогодні',
        action_overdue: 'прострочено',
        action_waiting: 'очікує',
        suggested: 'підказка',
        high: 'високий ризик',
        medium: 'середній ризик',
        low: 'низький ризик'
    };
    return labels[normalized] || raw.replace(/_/g, ' ');
}

function renderTaskIntelligence(task = {}) {
    const intel = task.intelligence || {};
    const pieces = [];
    const priorityBand = formatTaskIntelLabel(intel.priorityBand);
    const recommendedAction = formatTaskIntelLabel(intel.recommendedAction);
    if (priorityBand) pieces.push(`<span class="task-intel-badge task-intel-${escapeHtml(taskTextValue(intel.priorityBand))}">${escapeHtml(priorityBand)}</span>`);
    if (recommendedAction) pieces.push(`<span class="task-intel-badge">${escapeHtml(recommendedAction)}</span>`);
    return pieces.join('');
}

function taskCreatedTime(task = {}) {
    const raw = task.created_at || task.createdAt || task.created || '';
    const parsed = raw ? Date.parse(raw) : NaN;
    if (!Number.isNaN(parsed)) return parsed;
    const id = Number(task.id || 0);
    return Number.isFinite(id) ? id : 0;
}

function compareTasksForDisplay(a = {}, b = {}) {
    const aDone = a.status === 'done';
    const bDone = b.status === 'done';
    if (aDone !== bDone) return aDone ? 1 : -1;
    if (aDone && bDone) {
        const completedDiff = new Date(taskCompletedAt(b) || b.updated_at || b.created_at || 0) - new Date(taskCompletedAt(a) || a.updated_at || a.created_at || 0);
        if (completedDiff) return completedDiff;
    }
    const rankDiff = taskWorkspaceDisplayRank(a) - taskWorkspaceDisplayRank(b);
    if (rankDiff) return rankDiff;
    const aOrder = a.scheduleSort?.order;
    const bOrder = b.scheduleSort?.order;
    if (Array.isArray(aOrder) && Array.isArray(bOrder)) {
        for (let i = 0; i < Math.max(aOrder.length, bOrder.length); i += 1) {
            const av = aOrder[i] ?? '';
            const bv = bOrder[i] ?? '';
            if (av < bv) return -1;
            if (av > bv) return 1;
        }
    }
    const createdDiff = taskCreatedTime(b) - taskCreatedTime(a);
    if (createdDiff) return createdDiff;
    return String(a.title || '').localeCompare(String(b.title || ''), 'uk');
}

function sortTasksForDisplay(tasks = []) {
    return [...tasks].sort(compareTasksForDisplay);
}

function setTaskCenterToolsOpen(isOpen) {
    const controls = document.getElementById('taskCenterLegacyControls');
    const toggle = document.getElementById('taskCenterToolsToggle');
    if (controls) controls.hidden = !isOpen;
    if (toggle) toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
}

function syncTaskCenterShell() {
    const mode = normalizeTaskCenterMode(currentTaskMode);
    const shell = document.getElementById('taskCenterShell');
    const context = document.getElementById('taskCenterBusinessContext');
    if (shell) shell.dataset.taskMode = mode;
    if (context) {
        const businessContext = taskBusinessContext();
        const business = window.CrmBusinessContext?.options?.(pageCurrentUser)?.find(item => (item.id || item.key) === businessContext);
        context.textContent = business?.label || businessContext;
    }
}

function setBoardView(view = 'inbox', mode = taskCenterModeForView(view)) {
    currentView = TASK_CENTER_LEGACY_VIEWS.includes(view) ? view : 'inbox';
    currentTaskMode = normalizeTaskCenterMode(mode);
    document.querySelectorAll('.board-tab[data-view]').forEach(tab => {
        const selected = tab.dataset.view === currentView;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-pressed', String(selected));
    });
    syncTaskCenterShell();
}

function setupTaskCenterShell() {
    document.getElementById('taskCenterToolsToggle')?.addEventListener('click', () => {
        const controls = document.getElementById('taskCenterLegacyControls');
        setTaskCenterToolsOpen(Boolean(controls?.hidden));
    });
    syncTaskCenterShell();
}
function taskCenterOwnerOptions() {
    const owners = [...(_assigneeList || [])];
    // The active owner may be missing from the assignable list; never show «Усі виконавці» for a filtered page.
    const selectedId = Number(taskCenterQueryState.ownerUserId || 0);
    if (selectedId && !owners.some(owner => Number(owner?.id || owner?.userId || 0) === selectedId)) {
        owners.unshift({ ...(selectedId === currentUserId() ? getTasksCurrentUser() : {}), id: selectedId });
    }
    return [`<option value="">${_assigneeLoadFailed ? 'Усі виконавці (список не завантажено)' : 'Усі виконавці'}</option>`, ...owners.map(owner => {
        const id = Number(owner?.id || owner?.userId || 0);
        if (!Number.isInteger(id) || id <= 0) return '';
        const label = window.TaskUiShared.taskPersonLabel(owner);
        return `<option value="${id}" ${String(id) === taskCenterQueryState.ownerUserId ? 'selected' : ''}>${escapeHtml(label)}</option>`;
    })].join('');
}

function taskCenterSelectOptions(values, labels, emptyLabel) {
    return [`<option value="">${escapeHtml(emptyLabel)}</option>`, ...values.map(value =>
        `<option value="${value}">${escapeHtml(labels[value] || value)}</option>`
    )].join('');
}

// Shown on the phone button so a collapsed filter never narrows the list unnoticed.
function countTaskCenterFilters(state) {
    return [state.mine, state.overdue, state.unassigned, state.automatic, state.ownerUserId, state.dateFrom, state.dateTo,
        state.status.length, state.priority.length, state.category, state.source,
        state.scope && state.scope !== 'all', state.bookingOverdue, state.personalOverdue, state.teamOverdue].filter(Boolean).length;
}

function renderTaskCenterQueryControls() {
    const shell = document.getElementById('taskCenterShell');
    if (!shell) return;
    let host = document.getElementById('taskCenterQueryControls');
    if (!host) {
        host = document.createElement('section');
        host.id = 'taskCenterQueryControls';
        host.className = 'task-center-query-controls';
        host.setAttribute('aria-label', '\u0424\u0456\u043b\u044c\u0442\u0440\u0438 \u0442\u0430 \u0437\u0431\u0435\u0440\u0435\u0436\u0435\u043d\u0456 \u0432\u0438\u0433\u043b\u044f\u0434\u0438 \u0437\u0430\u0434\u0430\u0447');
        shell.appendChild(host);
    }
    const state = taskCenterQueryState;
    const drilldownLabel = taskDashboardFilter(state)?.title || '';
    const drilldownActive = Boolean(drilldownLabel);
    const categoryOptions = [`<option value="">\u0423\u0441\u0456 \u043a\u0430\u0442\u0435\u0433\u043e\u0440\u0456\u0457</option>`, ...getTopLevelTaskCategoryOrder().map(category =>
        `<option value="${escapeHtml(category)}" ${state.category === category ? 'selected' : ''}>${escapeHtml(getCategoryConfig(category).label)}</option>`
    )].join('');
    const modeOptions = TASK_CENTER_SCOPES.map(scope =>
        `<option value="${scope}" ${scope === state.scope ? 'selected' : ''}>${scope === 'all' ? 'Усі' : getTaskScopeLabel(scope)}</option>`
    ).join('');
    const savedOptions = [`<option value="">\u0417\u0431\u0435\u0440\u0435\u0436\u0435\u043d\u0456 \u0432\u0438\u0433\u043b\u044f\u0434\u0438</option>`, ...taskSavedViews.map(view =>
        `<option value="${escapeHtml(view.id)}">${escapeHtml(view.name)}</option>`
    )].join('');
    const quickFilters = [['mine', 'Мої й делеговані'], ['overdue', 'Прострочені'], ['unassigned', 'Без відповідального'], ['automatic', 'Автоматичні']];
    const defaultQuery = normalizeTaskCenterQueryState({ mode: state.mode, queue: state.queue });
    const allSelected = JSON.stringify(state) === JSON.stringify(defaultQuery);
    if (!host.dataset.bound) {
        host.innerHTML = `<div class="task-center-query-row">
        <label><span>Пошук</span><input type="search" data-task-center-query="search" value="${escapeHtml(state.search)}" placeholder="Назва, ID, виконавець або CRM-контекст"></label>
        <button type="button" class="btn-secondary task-center-phone-filters" data-task-phone-filters aria-expanded="false">Фільтри</button>
    </div><div class="task-center-quick-filters">
        <button type="button" class="btn-secondary" data-task-quick-filter="all" aria-pressed="${allSelected}">Усі</button>
        ${quickFilters.map(([key, label]) => `<button type="button" class="btn-secondary" data-task-quick-filter="${key}" aria-pressed="${state[key]}">${label}</button>`).join('')}
        <label>Виконавець <select data-task-center-query="ownerUserId"></select></label>
    </div><details><summary>Додаткові фільтри</summary><div class="task-center-query-row" data-task-dashboard-filter-row hidden><button type="button" class="btn-secondary" data-task-clear-dashboard-overdue></button></div><div class="task-center-query-row">
        <label><span>\u0412\u0456\u0434</span><input type="date" data-task-center-query="dateFrom" value="${state.dateFrom}"></label>
        <label><span>\u0414\u043e</span><input type="date" data-task-center-query="dateTo" value="${state.dateTo}"></label>
        <label><span>\u0421\u0442\u0430\u0442\u0443\u0441</span><select data-task-center-query="status"></select></label>
        <label><span>\u041f\u0440\u0456\u043e\u0440\u0438\u0442\u0435\u0442</span><select data-task-center-query="priority"></select></label>
        <label><span>\u041a\u0430\u0442\u0435\u0433\u043e\u0440\u0456\u044f</span><select data-task-center-query="category"></select></label>
        <label><span>Режим задачі</span><select data-task-center-query="scope"></select></label>
        <label><span>\u0414\u0436\u0435\u0440\u0435\u043b\u043e</span><select data-task-center-query="source"></select></label>
    </div><div class="task-center-saved-views-row">
        <select data-task-saved-view aria-label="Збережені вигляди"></select>
        <button type="button" class="btn-secondary" data-task-save-view>\u0417\u0431\u0435\u0440\u0435\u0433\u0442\u0438 \u0432\u0438\u0433\u043b\u044f\u0434</button>
        <button type="button" class="btn-secondary" data-task-delete-saved-view disabled>\u0412\u0438\u0434\u0430\u043b\u0438\u0442\u0438</button>
    </div></details>`;
    }
    const setOptions = (select, options, value) => {
        if (select.dataset.options !== options) {
            select.innerHTML = options;
            select.dataset.options = options;
        }
        if (select.value !== value) select.value = value;
    };
    const field = key => host.querySelector(`[data-task-center-query="${key}"]`);
    setOptions(field('ownerUserId'), taskCenterOwnerOptions(), state.ownerUserId);
    setOptions(field('category'), categoryOptions, state.category);
    setOptions(field('scope'), modeOptions, TASK_CENTER_SCOPES.includes(state.scope) ? state.scope : 'all');
    const allLabel = 'Усі';
    const statusLabels = { todo: 'До виконання', in_progress: 'У роботі', waiting: 'В очікуванні', scheduled: 'Заплановано',
        done: 'Виконано', archived: 'Архів', cancelled: 'Скасовано' };
    const priorityLabels = { low: 'Низький', normal: 'Звичайний', high: 'Високий', urgent: 'Терміновий' };
    const sourceLabels = { manual: 'Вручну', booking: 'Бронювання', lead: 'Лід', customer: 'Клієнт', event: 'Подія',
        hr: 'Персонал', order: 'Замовлення', finance: 'Фінанси', automation: 'Автоматизація' };
    const viewStatuses = TASK_CENTER_VIEW_STATUSES[currentView] || TASK_CENTER_ACTIVE_STATUSES;
    const statusOptions = TASK_CENTER_URL_STATUSES.filter(value => viewStatuses.includes(value) || state.status.includes(value));
    setOptions(field('status'), taskCenterSelectOptions(statusOptions, statusLabels, allLabel), state.status[0] || '');
    setOptions(field('priority'), taskCenterSelectOptions(TASK_CENTER_URL_PRIORITIES, priorityLabels, allLabel), state.priority[0] || '');
    setOptions(field('source'), taskCenterSelectOptions(TASK_CENTER_URL_SOURCES, sourceLabels, allLabel), state.source);
    for (const [key, value] of Object.entries({ dateFrom: state.dateFrom, dateTo: state.dateTo, search: state.search })) {
        if (field(key).value !== value && !(key === 'search' && taskCenterSearchTimer)) field(key).value = value;
    }
    for (const [key, active] of [['all', allSelected], ...quickFilters.map(([key]) => [key, state[key]])]) {
        host.querySelector(`[data-task-quick-filter="${key}"]`).setAttribute('aria-pressed', String(active));
    }
    host.querySelector('[data-task-quick-filter="mine"]').hidden = state.queue !== 'team' || drilldownActive;
    const activeFilters = countTaskCenterFilters(state);
    const phoneFilters = host.querySelector('[data-task-phone-filters]');
    phoneFilters.textContent = activeFilters ? `Фільтри · ${activeFilters}` : 'Фільтри';
    phoneFilters.classList.toggle('has-active-filters', activeFilters > 0);
    const dashboardFilter = host.querySelector('[data-task-clear-dashboard-overdue]');
    dashboardFilter.parentElement.hidden = !drilldownActive;
    dashboardFilter.textContent = drilldownLabel + ' ×';
    dashboardFilter.setAttribute('aria-label', 'Прибрати фільтр — ' + drilldownLabel);
    const savedView = host.querySelector('[data-task-saved-view]');
    const selectedView = taskSavedViews.find(view => view.id === savedView.value);
    setOptions(savedView, savedOptions, selectedView?.id || '');
    const remove = host.querySelector('[data-task-delete-saved-view]');
    remove.disabled = !selectedView;
    remove.dataset.taskSavedViewId = selectedView?.id || '';
    const save = host.querySelector('[data-task-save-view]');
    save.disabled = taskCenterSavedViewSaving || drilldownActive;
    save.setAttribute('aria-busy', String(taskCenterSavedViewSaving));
    save.title = drilldownActive ? 'Для збереженого вигляду приберіть фільтр прострочених задач.' : '';
    if (host.dataset.bound === 'true') return;
    host.dataset.bound = 'true';
    host.addEventListener('input', event => {
        if (event.target?.dataset?.taskCenterQuery !== 'search') return;
        window.clearTimeout(taskCenterSearchTimer);
        taskCenterSearchTimer = window.setTimeout(() => {
            taskCenterSearchTimer = null;
            updateTaskCenterQueryState({ search: event.target.value || '' }, { replace: true });
        }, 250);
    });
    host.addEventListener('change', event => {
        const field = event.target?.dataset?.taskCenterQuery;
        if (field === 'search') return; // The input handler owns search updates, including when the field loses focus.
        if (field) {
            const value = event.target.value || '';
            if (field === 'scope') setTaskScopeFilter(value);
            else updateTaskCenterQueryState((field === 'status' || field === 'priority') ? { [field]: value ? [value] : [] } : { [field]: value });
            return;
        }
        const view = taskSavedViews.find(item => item.id === event.target?.value);
        if (event.target?.matches('[data-task-saved-view]') && view?.state) updateTaskCenterQueryState(normalizeTaskCenterQueryState(view.state));
        const remove = host.querySelector('[data-task-delete-saved-view]');
        if (remove) { remove.disabled = !view; remove.dataset.taskSavedViewId = view?.id || ''; }
    });
    host.addEventListener('click', event => {
        const phoneToggle = event.target.closest('[data-task-phone-filters]');
        if (phoneToggle) {
            const open = host.classList.toggle('is-phone-filters-open');
            phoneToggle.setAttribute('aria-expanded', String(open));
            return;
        }
        const quickFilter = event.target.closest('[data-task-quick-filter]')?.dataset.taskQuickFilter;
        if (quickFilter === 'all') {
            const { mode, queue } = taskCenterQueryState;
            window.clearTimeout(taskCenterSearchTimer);
            taskCenterSearchTimer = null;
            updateTaskCenterQueryState(normalizeTaskCenterQueryState({ mode, queue }));
        } else if (quickFilter) updateTaskCenterQueryState({ [quickFilter]: !taskCenterQueryState[quickFilter] });
        if (event.target.closest('[data-task-clear-dashboard-overdue]')) updateTaskCenterQueryState(withoutTaskDashboardFilter());
        if (event.target.closest('[data-task-save-view]')) void saveCurrentTaskCenterView();
        const remove = event.target.closest('[data-task-delete-saved-view]');
        if (remove?.dataset.taskSavedViewId) void deleteTaskCenterSavedView(remove.dataset.taskSavedViewId);
    });
}

async function persistTaskSavedViews(nextViews) {
    if (taskCenterSavedViewSaving) return null;
    taskCenterSavedViewSaving = true;
    renderTaskCenterQueryControls();
    try {
        const result = await apiPatchTaskPreferences({ savedTaskViews: nextViews, savedTaskViewsRevision: taskSavedViewsRevision });
        if (!result?.success) {
            if (result?.code === 'TASK_SAVED_VIEWS_CONFLICT' && result.preferences) {
                taskSavedViews = result.preferences.savedTaskViews || [];
                taskSavedViewsRevision = Number(result.preferences.savedTaskViewsRevision || 0);
            }
            showNotification(result?.error || '\u041d\u0435 \u0432\u0434\u0430\u043b\u043e\u0441\u044f \u0437\u0431\u0435\u0440\u0435\u0433\u0442\u0438 \u0432\u0438\u0433\u043b\u044f\u0434.', 'error');
            return null;
        }
        taskSavedViews = result.preferences?.savedTaskViews || [];
        taskSavedViewsRevision = Number(result.preferences?.savedTaskViewsRevision || 0);
        return result;
    } finally {
        taskCenterSavedViewSaving = false;
        renderTaskCenterQueryControls();
    }
}

async function saveCurrentTaskCenterView() {
    if (taskCenterSavedViewSaving || taskDashboardFilter()) return;
    if (typeof formModal !== 'function') {
        showNotification('\u0424\u043e\u0440\u043c\u0430 \u0437\u0431\u0435\u0440\u0435\u0436\u0435\u043d\u043d\u044f \u0432\u0438\u0433\u043b\u044f\u0434\u0443 \u0442\u0438\u043c\u0447\u0430\u0441\u043e\u0432\u043e \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0430.', 'error');
        return;
    }
    const values = await formModal('\u0417\u0431\u0435\u0440\u0435\u0433\u0442\u0438 \u0432\u0438\u0433\u043b\u044f\u0434 \u0437\u0430\u0434\u0430\u0447', [
        {
            key: 'name',
            label: '\u041d\u0430\u0437\u0432\u0430 \u0432\u0438\u0433\u043b\u044f\u0434\u0443',
            type: 'text',
            required: true,
            placeholder: '\u041d\u0430\u043f\u0440\u0438\u043a\u043b\u0430\u0434: \u041c\u043e\u0457 \u043f\u0440\u043e\u0441\u0442\u0440\u043e\u0447\u0435\u043d\u0456'
        }
    ], {
        okText: '\u0417\u0431\u0435\u0440\u0435\u0433\u0442\u0438',
        cancelText: '\u0421\u043a\u0430\u0441\u0443\u0432\u0430\u0442\u0438'
    });
    const name = String(values?.name || '').trim();
    const id = window.crypto?.randomUUID?.();
    if (!name || !id) return;
    if (await persistTaskSavedViews([...taskSavedViews, { id, name, state: taskCenterStoredState(taskCenterQueryState) }])) {
        showNotification('\u0412\u0438\u0433\u043b\u044f\u0434 \u0437\u0431\u0435\u0440\u0435\u0436\u0435\u043d\u043e.', 'success');
    }
}
async function deleteTaskCenterSavedView(viewId) {
    const view = taskSavedViews.find(item => item.id === viewId);
    if (!view || !await confirmModal(`\u0412\u0438\u0434\u0430\u043b\u0438\u0442\u0438 \u0432\u0438\u0433\u043b\u044f\u0434 \"${view.name}\"?`, { type: 'danger', okText: '\u0412\u0438\u0434\u0430\u043b\u0438\u0442\u0438', cancelText: '\u0421\u043a\u0430\u0441\u0443\u0432\u0430\u0442\u0438' })) return;
    if (await persistTaskSavedViews(taskSavedViews.filter(item => item.id !== viewId))) showNotification('\u0417\u0431\u0435\u0440\u0435\u0436\u0435\u043d\u0438\u0439 \u0432\u0438\u0433\u043b\u044f\u0434 \u0432\u0438\u0434\u0430\u043b\u0435\u043d\u043e.', 'success');
}
function syncTaskScopeFilters() {
    document.querySelectorAll('[data-scope]').forEach(chip => {
        const active = chip.dataset.scope === currentScopeFilter;
        chip.classList.toggle('active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

function setTaskScopeFilter(scope = 'all') {
    if (scope !== currentScopeFilter) updateTaskCenterQueryState({ scope }, { preserveSubcategory: true });
}

async function createParkScheduleTaskFromCenter(event) {
    const button = event.currentTarget;
    button.disabled = true;
    try {
        const response = await taskApiFetchWithAuth(API_BASE + '/tasks/park-schedule/owners', { headers: getAuthHeaders(false) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Не вдалося завантажити відповідальних.');
        if (!data.owners?.length) throw new Error('Для графіків Парку немає доступних відповідальних.');
        const selectedGroup = values => data.owners.find(owner => String(owner.id) === values.ownerUserId);
        const values = await formModal('Задача на графік', [
            {
                key: 'ownerUserId', label: 'Відповідальні за графік', type: 'select', required: true,
                options: [{ value: '', label: 'Оберіть відповідальних' }, ...data.owners.map(owner => ({
                    value: String(owner.id), label: owner.name + ' · ' + owner.label
                }))]
            },
            {
                key: 'participants', type: 'dynamicNote',
                visibleWhen: values => selectedGroup(values)?.names?.length > 1,
                render: values => selectedGroup(values)?.names?.join('\n') || ''
            },
            { key: 'from', label: 'Початок періоду', type: 'date', required: true, hint: 'Оберіть 1 або 16 число.' }
        ], {
            className: 'task-schedule-create-dialog',
            okText: 'Створити задачу', cancelText: 'Скасувати',
            validate: ({ from }) => /-(01|16)$/.test(from) ? null : {
                key: 'from', message: 'Початок періоду має припадати на 1 або 16 число.'
            }
        });
        if (!values) return;
        const result = await taskApiFetchWithAuth(API_BASE + '/tasks/park-schedule', {
            method: 'POST', headers: getAuthHeaders(), body: JSON.stringify(values)
        });
        const created = await result.json();
        if (!result.ok || !created.success) throw new Error(created.error || 'Не вдалося створити задачу.');
        openTaskDetail(created.task.id);
    } catch (error) {
        showNotification(error.message || 'Не вдалося створити задачу на графік.', 'error');
    } finally {
        button.disabled = false;
    }
}

function syncTaskSurfaceVisibility(view = currentView) {
    const isTemplates = view === 'templates';
    const filterShell = document.getElementById('tasksFilterShell');
    if (filterShell) filterShell.hidden = isTemplates || view === 'team' || !supportsSubcategory(currentCategory);
    const catFilters = document.getElementById('catFilters');
    const operationsSummary = document.getElementById('operationsSummary');
    const boardContent = document.getElementById('boardContent');
    const templatesSection = document.getElementById('templatesSection');
    const subcatFilters = document.getElementById('subcatFilters');
    const scopeFilters = document.getElementById('taskScopeFilters');
    const canCreate = taskCapabilityAllowed('create', userPermissions?.canCreateTasks !== false);
    // Category and scope are chosen in «Додаткові фільтри»; only subcategories live here.
    if (catFilters) catFilters.hidden = true;
    if (subcatFilters) subcatFilters.hidden = isTemplates;
    if (scopeFilters) scopeFilters.hidden = true;
    const createLink = document.getElementById('taskCenterCreateLink');
    if (createLink) {
        const scope = taskBusinessScope();
        createLink.hidden = !canCreate || scope.readOnly || scope.canWrite === false;
        createLink.href = window.TaskLinks.createUrl({ businessContext: taskBusinessContext() });
        const scheduleButton = document.getElementById('taskCenterCreateSchedule');
        if (scheduleButton) scheduleButton.hidden = createLink.hidden || taskBusinessContext() !== 'event_genix';
        const scheduleRuleButton = document.getElementById('taskCenterScheduleRule');
        if (scheduleRuleButton) {
            scheduleRuleButton.hidden = taskBusinessContext() !== 'event_genix' || scope.readOnly || scope.canWrite === false
                || typeof window.canUseAction !== 'function' || !window.canUseAction('hr.schedule.supervise');
        }
        void syncRoundSettingsLink();
    }
    if (operationsSummary) operationsSummary.hidden = isTemplates || !supportsSubcategory(currentCategory);
    if (boardContent) boardContent.hidden = isTemplates;
    if (templatesSection) {
        templatesSection.hidden = !isTemplates;
        templatesSection.style.display = '';
    }
}

function applyTaskViewShell(view = currentView) {
    syncTaskSurfaceVisibility(view);
}

function activateTaskView(view = 'inbox', { mode = taskCenterModeForView(view), skipUrl = false } = {}) {
    const nextView = TASK_CENTER_LEGACY_VIEWS.includes(view) ? view : 'inbox';
    assistantTaskFilter = '';
    taskCenterQueryState = { ...taskCenterQueryState, bookingOverdue: false, personalOverdue: false, teamOverdue: false, teamTasks: false };
    setBoardView(nextView, mode);
    taskCenterQueryState = normalizeTaskCenterQueryState({ ...taskCenterQueryState, mode: currentTaskMode, queue: nextView });
    if (!skipUrl) syncTaskCenterUrl();
    renderTaskCenterQueryControls();
    applyTaskViewShell(nextView);
    updateTaskExplainability();
    if (nextView === 'templates') void loadTemplates();
    else void loadAllTasks();
}
function openTaskDetail(taskId, options = {}) {
    const task = allTasks.find(item => Number(item.id) === Number(taskId));
    return window.TaskDetailDrawer.open(taskId, {
        ...options,
        businessContext: task?.businessContext || taskBusinessContext(),
        returnTo: window.location.pathname + window.location.search
    });
}
window.openTaskDetail = openTaskDetail;

function openTaskDeepLink() {
    const destination = window.TaskLinks.legacyDestination(window.location.href, window.location.origin);
    if (!destination) return false;
    window.location.replace(destination);
    return true;
}

function setupTaskFilterToggle() {
    const phone = window.matchMedia?.('(max-width: 760px)');
    if (phone) {
        placeTaskScheduleRuleButton(phone.matches);
        phone.addEventListener?.('change', event => placeTaskScheduleRuleButton(event.matches));
    }
    const shell = document.getElementById('tasksFilterShell');
    const toggle = document.getElementById('tasksFilterToggle');
    if (!shell || !toggle || toggle.dataset.taskFilterToggleBound === 'true') return;
    toggle.dataset.taskFilterToggleBound = 'true';
    const sync = expanded => {
        shell.classList.toggle('is-secondary-collapsed', !expanded);
        toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        toggle.textContent = expanded ? 'Згорнути підкатегорії' : 'Підкатегорії';
    };
    sync(!shell.classList.contains('is-secondary-collapsed'));
    toggle.addEventListener('click', () => {
        sync(shell.classList.contains('is-secondary-collapsed'));
    });
}

function bootStep(label, extra) {
    if (extra !== undefined) console.info(`[tasks:boot] ${label}`, extra);
    else console.info(`[tasks:boot] ${label}`);
}

function renderTasksFatalError(err) {
    if (typeof renderStandaloneFatalError === 'function') {
        renderStandaloneFatalError({
            moduleName: 'tasks',
            containerId: 'boardContent',
            title: 'Не вдалося відкрити модуль задач',
            message: 'Сторінка завантажилась, але один із кроків ініціалізації впав.',
            error: err
        });
        return;
    }
    const board = document.getElementById('boardContent');
    if (board) {
        board.innerHTML = `
            <div class="page-fatal-error" role="alert">
                <h3>Не вдалося відкрити модуль задач</h3>
                <p>Сторінка завантажилась, але один із кроків ініціалізації впав.</p>
                <pre>${escapeHtml(err?.message || 'Unknown error')}</pre>
            </div>
        `;
    }
}

// ==========================================
// PAGE INIT
// ==========================================

async function initPage() {
    if (typeof initDarkMode === 'function') initDarkMode();
    bootStep('auth:start');

    let user;
    try {
        user = await apiVerifyToken();
    } catch (err) {
        if (typeof handleTransientAuthSessionBootstrap === 'function'
            && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload(), containerId: 'boardContent' })) {
            return;
        }
        bootStep('auth:runtime-failed', { message: err?.message || String(err) });
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        if (typeof handleStandaloneInitError === 'function') {
            handleStandaloneInitError('tasks', err, renderTasksFatalError);
        } else {
            console.error('[tasks:init] auth runtime failure', err);
            renderTasksFatalError(err);
        }
        return;
    }
    if (!user) {
        if (typeof handleTransientAuthSessionBootstrap === 'function'
            && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload(), containerId: 'boardContent' })) {
            return;
        }
        window.location.href = '/';
        return;
    }

    bootStep('auth:ok', { role: user.role, username: user.username });
    try {
        pageCurrentUser = user;
        if (typeof AppState !== 'undefined') AppState.currentUser = user;
        if (typeof hydrateBusinessOperatingProfile === 'function') await hydrateBusinessOperatingProfile(user);
        if (!await requireActionPermissions(user)) return;
        const userEl = document.getElementById('currentUser');
        if (userEl) userEl.textContent = user.name;
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        else if (typeof Sidebar !== 'undefined' && Sidebar.initUserCard) Sidebar.initUserCard();
        bootStep('shell:ready');
        initTaskBusinessContext(user);
        window.BookingTaskRules?.init({ user, getBusinessContext: taskBusinessContext, getBusinessScope: taskBusinessScope });
        bootStep('business-context:ready', { businessContext: taskBusinessContext() });
        if (openTaskDeepLink()) return;
        const params = new URLSearchParams(window.location.search);
        const requestedView = String(params.get('view') || '').trim().toLowerCase();
        const requestedMode = String(params.get('mode') || '').trim().toLowerCase();
        applyTaskCenterQueryState(taskCenterQueryStateFromUrl(params), { syncShell: false });
        assistantTaskFilter = normalizeAssistantTaskFilter(params.get('assistantFilter'));
        if (assistantTaskFilter === 'overdue') {
            const target = requestedView || requestedMode ? {} : { mode: 'team', queue: 'team' };
            applyTaskCenterQueryState({ ...taskCenterQueryState, ...target, overdue: true }, { syncShell: false });
        }
        await _loadAssigneeDropdown();
        bootStep('owners:loaded', { count: _assigneeList.length });
        setupTaskCenterShell();
        document.getElementById('taskCenterCreateSchedule')?.addEventListener('click', createParkScheduleTaskFromCenter);
        window.ParkScheduleRule?.init({
            fetch: taskApiFetchWithAuth, apiBase: API_BASE, headers: getAuthHeaders,
            notify: (message, type) => showNotification(message, type)
        });
        setupTaskGovernanceMenu();
        setupTaskSoundControls();
        renderTaskCenterQueryControls();
        setupTaskActionDelegation();
        setupTaskFilterToggle();
        setupMaysternyaTaskOpsBar();

        if (typeof bindLogoutButton === 'function') bindLogoutButton();

        // Board tab switching
        document.querySelectorAll('.board-tab[data-view]').forEach(tab => {
            tab.addEventListener('click', () => {
                activateTaskView(tab.dataset.view || 'inbox');
            });
        });

        renderCategoryFilters();
        renderSubcategoryFilters();
        syncTaskScopeFilters();
        document.getElementById('taskScopeFilters')?.addEventListener('click', (e) => {
            const chip = e.target.closest('[data-scope]');
            if (!chip) return;
            setTaskScopeFilter(chip.dataset.scope || 'all');
        });
        document.getElementById('catFilters')?.addEventListener('click', (e) => {
            const chip = e.target.closest('.cat-chip');
            if (!chip) return;
            updateTaskCenterQueryState({ category: (chip.dataset.cat || 'all') === 'all' ? '' : (chip.dataset.cat || '') });
            syncTaskSurfaceVisibility();        });
        document.getElementById('subcatFilters')?.addEventListener('click', (e) => {
            const chip = e.target.closest('.subcat-chip');
            if (!chip) return;
            currentSubcategory = chip.dataset.subcat || 'all';
            renderSubcategoryFilters();
            renderBoard();
        });
        document.addEventListener('click', (e) => {
            const clear = e.target.closest('[data-explain-clear^="tasks"]');
            if (!clear) return;
            e.preventDefault();
            if (clear.dataset.explainClear === 'tasks-dashboard') updateTaskCenterQueryState(withoutTaskDashboardFilter());
            else resetTaskFilters();
        });

        // Templates
        document.getElementById('addTemplateBtn')?.addEventListener('click', addTemplate);
        document.getElementById('cancelTemplateEditBtn')?.addEventListener('click', () => setTemplateEdit(null));
        document.getElementById('retryTemplatesBtn')?.addEventListener('click', loadTemplates);
        document.getElementById('templatesList')?.addEventListener('click', handleTemplateAction);
        document.getElementById('tplCategory')?.addEventListener('change', () => syncSubcategorySelect('tplCategory', 'tplSubcategory'));
        document.getElementById('tplPattern')?.addEventListener('change', (e) => {
            document.getElementById('tplDays').style.display = e.target.value === 'custom' ? '' : 'none';
        });
        syncSubcategorySelect('tplCategory', 'tplSubcategory');
        templateBaseline = taskTemplateFormState();

        // v20.9.16: Load permissions and apply UI restrictions
        const permsResult = await apiGetTaskPermissions();
        if (permsResult && permsResult.permissions) {
            userPermissions = { ...permsResult.permissions, capabilities: permsResult.capabilities || {} };
            taskCapabilities = permsResult.capabilities || {};
            taskPermissionsLoaded = true;
            applyPermissionsUI(userPermissions);
        }
        const preferencesResult = await apiGetTaskPreferences();
        if (preferencesResult?.preferences) {
            applyTaskSoundPreferences(preferencesResult.preferences);
            taskSavedViews = preferencesResult.preferences.savedTaskViews || [];
            taskSavedViewsRevision = Number(preferencesResult.preferences.savedTaskViewsRevision || 0);
        } else renderTaskSoundControls();
        renderTaskCenterQueryControls();
        setBoardView(currentView, currentTaskMode);
        applyTaskViewShell(currentView);
        bootStep('permissions:loaded', { hasPermissions: Boolean(userPermissions) });

        await loadAllTasks();
        if (currentView === 'templates') await loadTemplates();
        bootStep('tasks:loaded', { count: Array.isArray(allTasks) ? allTasks.length : 0 });
        bootStep('render:done');
    } catch (err) {
        if (err?.bootstrapStage && handleTransientAuthSessionBootstrap({ error: err, retry: () => window.location.reload(), containerId: 'main-content' })) return;
        bootStep('runtime:failed', { message: err?.message || String(err) });
        if (typeof handleStandaloneInitError === 'function') {
            handleStandaloneInitError('tasks', err, renderTasksFatalError);
        } else {
            console.error('[tasks:init] runtime failure', err);
            renderTasksFatalError(err);
        }
    }
}

// v20.9.16: Hide/show UI elements based on role permissions
function applyPermissionsUI(perms) {
    const canCreate = taskCapabilityAllowed('create', perms?.canCreateTasks !== false);
    const templatesTab = document.querySelector('[data-view="templates"]');
    if (templatesTab) {
        templatesTab.hidden = !canCreate;
        templatesTab.style.display = canCreate ? '' : 'none';
    }
    syncTaskSurfaceVisibility();
    updateBulkSelection();
}

// ==========================================
// API WRAPPERS
// ==========================================

async function apiGetTasks(filters = {}) {
    try {
        const params = new URLSearchParams();
        Object.entries(filters).forEach(([k, v]) => { if (v) params.set(k, v); });
        const qs = params.toString() ? `?${params}` : '';
        const response = await taskApiFetch(`${API_BASE}/tasks${qs}`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return [];
        if (!response.ok) throw new Error('API error');
        return await response.json();
    } catch (err) {
        console.error('API getTasks error:', err);
        return [];
    }
}

// Mass actions are limited by the server (creator, admin, manager); everyone else works one task at a time.
const taskActionLocks = new Set();
const bulkSelectedTaskIds = new Set();
let silentTaskRefreshTimer = null;

function canUseBulkTaskSelection() {
    return userPermissions?.canBulkManageTasks === true;
}

// v33.3: Bulk task actions
async function apiBulkTasks(ids, action, extra = {}) {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/bulk`, {
            method: 'POST', headers: getAuthHeaders(),
            body: JSON.stringify({ ids, action, ...extra })
        });
        if (handleAuthError(response)) return null;
        const payload = await response.json().catch(() => ({}));
        return { ...payload, success: payload.success === true && response.ok, httpStatus: response.status };
    } catch (err) {
        console.error('API bulkTasks error:', err);
        return { success: false, offline: true, httpStatus: 0, error: 'Немає звʼязку з сервером. Перевірте інтернет і спробуйте ще раз.' };
    }
}

async function apiPatchTaskStatus(id, status) {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/${id}/status`, {
            method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify({ status })
        });
        if (handleAuthError(response)) return taskMutationFailure({}, response, 'Сесію завершено. Увійдіть знову.');
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            return taskMutationFailure(payload, response, `status update failed (${response.status})`);
        }
        return payload?.success === false
            ? taskMutationFailure(payload, response, 'status update failed')
            : { success: true, ...payload };
    } catch (err) {
        console.error('API patchTaskStatus error:', err);
        return taskMutationOfflineFailure(err, 'Не вдалося змінити статус задачі. Перевірте зʼєднання і спробуйте ще раз.');
    }
}

async function apiGetTasksPage({ view = currentView, page = 1, limit = 100, signal, state = taskCenterQueryState } = {}) {
    const params = new URLSearchParams({
        pagination: '1',
        view: String(view || 'inbox'),
        page: String(Math.max(1, Number(page) || 1)),
        limit: String(Math.max(1, Math.min(500, Number(limit) || 100)))
    });
    if (state.bookingOverdue || state.personalOverdue || state.teamOverdue) {
        params.set('view', 'board');
        params.set('include_duplicates', '1');
    } else if (state.mine && view === 'team') {
        // The personal API includes authored tasks. The legacy "my" view excludes completed work.
        params.delete('view');
        params.set('mine', '1');
    }
    if (state.bookingOverdue) {
        params.set('source_type', 'booking');
        params.set('overdue', '1');
    }
    if (state.personalOverdue) params.set('dashboardFilter', 'my-overdue');
    if (state.teamOverdue) params.set('dashboardFilter', 'team-overdue');
    if (state.ownerUserId) params.set('owner_user_id', state.ownerUserId);
    if (state.overdue) params.set('overdue_work', '1');
    if (state.unassigned) params.set('unassigned', '1');
    if (state.automatic) params.set('automatic', '1');
    if (state.dateFrom) params.set('date_from', state.dateFrom);
    if (state.dateTo) params.set('date_to', state.dateTo);
    if (state.status.length) params.set('status', state.status.join(','));
    if (state.priority.length) params.set('priority', state.priority.join(','));
    if (state.category) params.set('category', state.category);
    if (state.scope === 'personal' || state.scope === 'work') params.set('task_class', state.scope);
    else if (state.scope && state.scope !== 'all') params.set('scope', state.scope);
    if (state.source) params.set('source', state.source);
    if (state.search) params.set('search', state.search);
    if (String(view || '') === 'archive') params.set('archive_system', taskArchiveSystemMode);
    const response = await taskApiFetch(`${API_BASE}/tasks?${params}`, { headers: getAuthHeaders(false), signal });
    if (handleAuthError(response)) throw new Error('Unauthorized');
    if (!response?.ok) throw new Error(`Tasks API error: ${response?.status || 'offline'}`);
    const payload = await response.json();
    if (!payload?.success || !Array.isArray(payload.tasks) || !payload.pagination) {
        throw new Error('/api/tasks pagination contract is invalid');
    }
    return payload;
}
async function apiGetTaskOverview() {
    const response = await taskApiFetch(`${API_BASE}/tasks/overview`, { headers: getAuthHeaders(false) });
    if (handleAuthError(response)) throw new Error('Unauthorized');
    if (!response?.ok) throw new Error(`Task overview API error: ${response?.status || 'offline'}`);
    const payload = await response.json();
    if (!payload?.success || !payload.counts || !Array.isArray(payload.queue) || !payload.meta?.paginationIndependent) {
        throw new Error('/api/tasks/overview contract is invalid');
    }
    return payload;
}
async function apiGetTaskTeamControl(filters = {}) {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
        if (value !== undefined && value !== null && String(value).trim() !== '') params.set(key, String(value));
    });
    const { scope, category, priority, source, search, automatic, unassigned, overdue } = taskCenterQueryState;
    params.set('mode', currentTaskMode);
    for (const [key, value] of Object.entries({ category, priority: priority.join(','), source, search })) {
        if (value) params.set(key, value);
    }
    if (automatic) params.set('automatic', '1');
    if (unassigned) params.set('unassigned', '1');
    if (overdue) params.set('overdue_work', '1');
    if (scope === 'personal' || scope === 'work') params.set('task_class', scope);
    else if (scope && scope !== 'all') params.set('scope', scope);
    const response = await taskApiFetch(`${API_BASE}/tasks/team-control?${params}`, { headers: getAuthHeaders(false) });
    if (handleAuthError(response)) throw new Error('Unauthorized');
    if (!response?.ok) throw new Error(`Task team control API error: ${response?.status || 'offline'}`);
    const payload = await response.json();
    if (!payload?.success || !Array.isArray(payload.owners) || !Array.isArray(payload.dates) || !payload.meta?.paginationIndependent) {
        throw new Error('/api/tasks/team-control contract is invalid');
    }
    return payload;
}
async function apiPatchTaskPriority(id, priority) {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/${id}/priority`, {
            method: 'PATCH',
            headers: getAuthHeaders(),
            body: JSON.stringify({ priority, sourceSurface: 'tasks_page' })
        });
        if (handleAuthError(response)) return taskMutationFailure({}, response, 'Сесію завершено. Увійдіть знову.');
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            return taskMutationFailure(payload, response, `priority update failed (${response.status})`);
        }
        return payload?.success === false
            ? taskMutationFailure(payload, response, 'priority update failed')
            : { success: true, ...payload };
    } catch (err) {
        console.error('API patchTaskPriority error:', err);
        return taskMutationOfflineFailure(err, 'Не вдалося змінити пріоритет задачі. Перевірте зʼєднання і спробуйте ще раз.');
    }
}

// One way to read a mutation answer: a refusal always carries text for the person.
async function readTaskMutation(response, fallback) {
    if (handleAuthError(response)) return taskMutationFailure({}, response, 'Сесію завершено. Увійдіть знову.');
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.success === false) return taskMutationFailure(payload || {}, response, fallback);
    return { ...payload, success: true };
}

async function apiGetTaskDedupReport() {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/dedup-report`, { headers: getAuthHeaders(false) });
        return await readTaskMutation(response, 'Не вдалося перевірити дублікати');
    } catch (err) {
        console.error('API getTaskDedupReport error:', err);
        return taskMutationOfflineFailure(err, 'Не вдалося перевірити дублікати. Перевірте зʼєднання і спробуйте ще раз.');
    }
}

async function apiCleanupTaskDuplicates(dryRun = false) {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/dedup-cleanup`, {
            method: 'POST', headers: getAuthHeaders(), body: JSON.stringify({ dryRun })
        });
        return await readTaskMutation(response, 'Не вдалося перевірити дублікати');
    } catch (err) {
        console.error('API cleanupTaskDuplicates error:', err);
        return taskMutationOfflineFailure(err, 'Не вдалося перевірити дублікати. Перевірте зʼєднання і спробуйте ще раз.');
    }
}

async function apiSnoozeTask(id, minutes = 60) {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/${id}/snooze`, {
            method: 'POST', headers: getAuthHeaders(), body: JSON.stringify({ minutes })
        });
        return await readTaskMutation(response, 'Не вдалося відкласти задачу');
    } catch (err) {
        console.error('API snoozeTask error:', err);
        return taskMutationOfflineFailure(err, 'Не вдалося відкласти задачу. Перевірте зʼєднання і спробуйте ще раз.');
    }
}

async function apiDeleteTask(id) {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/${id}`, {
            method: 'DELETE', headers: getAuthHeaders(false)
        });
        return await readTaskMutation(response, 'Не вдалося видалити задачу');
    } catch (err) {
        console.error('API deleteTask error:', err);
        return taskMutationOfflineFailure(err, 'Не вдалося видалити задачу. Перевірте зʼєднання і спробуйте ще раз.');
    }
}

async function apiGetTemplates() {
    const response = await taskApiFetch(`${API_BASE}/task-templates`, { headers: getAuthHeaders(false) });
    if (handleAuthError(response) || !response.ok) throw new Error('Не вдалося завантажити шаблони.');
    const templates = await response.json();
    if (!Array.isArray(templates) || templates.some(template => !Number.isInteger(template?.id) || typeof template.title !== 'string')) {
        throw new Error('Сервер повернув некоректний список шаблонів.');
    }
    return templates;
}

async function apiSaveTemplate(data, id = null) {
    try {
        const response = await taskApiFetch(`${API_BASE}/task-templates${id ? '/' + id : ''}`, {
            method: id ? 'PUT' : 'POST', headers: getAuthHeaders(), body: JSON.stringify(data)
        });
        return await readTaskMutation(response, 'Не вдалося зберегти шаблон');
    } catch (err) {
        console.error('API saveTemplate error:', err);
        return taskMutationOfflineFailure(err, 'Не вдалося зберегти шаблон. Перевірте зʼєднання і спробуйте ще раз.');
    }
}

async function apiDeleteTemplate(id) {
    try {
        const response = await taskApiFetch(`${API_BASE}/task-templates/${id}`, {
            method: 'DELETE', headers: getAuthHeaders(false)
        });
        return await readTaskMutation(response, 'Не вдалося видалити шаблон');
    } catch (err) {
        console.error('API deleteTemplate error:', err);
        return taskMutationOfflineFailure(err, 'Не вдалося видалити шаблон. Перевірте зʼєднання і спробуйте ще раз.');
    }
}

// v20.9.16: Permissions API
async function apiGetTaskPermissions() {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/permissions`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return null;
        if (!response.ok) return null;
        return await response.json();
    } catch (err) { console.error('API getTaskPermissions error:', err); return null; }
}

async function apiGetTaskPreferences() {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/preferences`, { headers: getAuthHeaders(false) });
        if (handleAuthError(response)) return null;
        if (!response.ok) return null;
        return await response.json();
    } catch (err) { console.error('API getTaskPreferences error:', err); return null; }
}

async function apiPatchTaskPreferences(data = {}) {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/preferences`, {
            method: 'PATCH',
            headers: getAuthHeaders(),
            body: JSON.stringify(data)
        });
        if (handleAuthError(response)) return null;
        return await response.json();
    } catch (err) { console.error('API patchTaskPreferences error:', err); return null; }
}

async function apiGetTaskOwners() {
    const response = await taskApiFetch(`${API_BASE}/tasks/owners`, { headers: getAuthHeaders(false) });
    if (handleAuthError(response) || !response.ok) throw new Error('Не вдалося завантажити список виконавців.');
    const data = await response.json();
    if (!Array.isArray(data?.users)) throw new Error('Сервер повернув некоректний список виконавців.');
    return data.users;
}

async function apiCompleteTask(taskId, options = {}) {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/${taskId}/complete`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ sourceSurface: options.sourceSurface || 'task_page', reportId: options.reportId || undefined })
        });
        if (handleAuthError(response)) return null;
        const payload = await response.json();
        return payload && typeof payload === 'object' ? { ...payload, httpStatus: response.status } : payload;
    } catch (err) { console.error('API completeTask error:', err); return null; }
}

async function apiRescheduleTask(taskId, deadline) {
    try {
        const payload = deadline && typeof deadline === 'object'
            ? { ...deadline, sourceSurface: deadline.sourceSurface || 'task_page' }
            : { deadline, sourceSurface: 'task_page' };
        const response = await taskApiFetch(`${API_BASE}/tasks/${taskId}/reschedule`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify(payload)
        });
        if (handleAuthError(response)) return null;
        return await response.json();
    } catch (err) { console.error('API rescheduleTask error:', err); return null; }
}

async function apiScheduleTask(taskId, payload) {
    try {
        const response = await taskApiFetch(`${API_BASE}/tasks/${taskId}/schedule`, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({ ...payload, sourceSurface: payload?.sourceSurface || 'task_page' })
        });
        if (handleAuthError(response)) return null;
        return await response.json();
    } catch (err) { console.error('API scheduleTask error:', err); return null; }
}

// ==========================================
// LOAD & RENDER
// ==========================================

function renderTaskTaxonomyChips(host, items, chipClass, attribute, selected) {
    const markup = items.map(({ id, label }) =>
        `<button type="button" class="${chipClass}" ${attribute}="${escapeHtml(id)}">${escapeHtml(label)}</button>`).join('');
    if (host.dataset.options !== markup) {
        host.innerHTML = markup;
        host.dataset.options = markup;
    }
    for (const chip of host.children) {
        const active = chip.getAttribute(attribute) === selected;
        chip.classList.toggle('active', active);
        chip.setAttribute('aria-pressed', String(active));
    }
}

function renderCategoryFilters() {
    const host = document.getElementById('catFilters');
    if (!host) return;
    const items = [{ id: 'all', label: 'Всі' }, ...getTopLevelTaskCategoryOrder()
        .map(id => ({ id, label: getCategoryConfig(id).label }))];
    renderTaskTaxonomyChips(host, items, 'cat-chip', 'data-cat', currentCategory);
}

function renderSubcategoryFilters() {
    const host = document.getElementById('subcatFilters');
    if (!host) return;
    if (!supportsSubcategory(currentCategory)) {
        host.classList.add('hidden');
        host.hidden = true;
        return;
    }
    const items = getSubcategoryItems(currentCategory);
    host.classList.remove('hidden');
    host.hidden = false;
    renderTaskTaxonomyChips(host, items, 'subcat-chip', 'data-subcat', currentSubcategory);
}

// These settings are rare, so on a phone they wait under «Інструменти».
function placeTaskScheduleRuleButton(phone) {
    const buttons = ['taskCenterRoundSettings', 'taskCenterScheduleRule'].map(id => document.getElementById(id)).filter(Boolean);
    const tools = document.getElementById('taskCenterLegacyControls');
    const actions = document.querySelector('.task-center-create-actions');
    if (!tools || !actions) return;
    for (const button of buttons) {
        if (phone) tools.prepend(button);
        else actions.insertBefore(button, document.getElementById('taskCenterCreateLink'));
    }
}

let roundAccess = null;

// Location rounds are tested by one person, so the server says who sees the link. Only settings managers ask.
async function syncRoundSettingsLink() {
    const link = document.getElementById('taskCenterRoundSettings');
    if (!link) return;
    const possible = taskBusinessContext() === 'event_genix'
        && typeof window.canUseAction === 'function' && window.canUseAction('manage_settings');
    if (possible && !roundAccess) {
        roundAccess = taskApiFetch(`${API_BASE}/location-rounds/access`, { headers: getAuthHeaders(false) })
            .then(async response => response.ok && (await response.json()).allowed === true)
            .catch(() => { roundAccess = null; return false; });
    }
    const allowed = possible && await roundAccess;
    link.hidden = !allowed || taskBusinessContext() !== 'event_genix';
}

function taskOverviewModeActive(state = taskCenterQueryState, view = currentView) {
    return view === 'inbox' && state.scope === 'all'
        && !state.automatic && !state.unassigned && !state.overdue && !state.ownerUserId
        && !state.search && !state.dateFrom && !state.dateTo && !state.source && !state.category
        && !state.status.length && !state.priority.length;
}

async function loadTaskOverview(options = {}) {
    const { fatal = false } = options;
    const loadSeq = ++taskLoadSeq;
    const board = document.getElementById('boardContent');
    taskOverviewLoading = true;
    taskOverviewError = null;
    if (board) renderBoard();
    try {
        const payload = await apiGetTaskOverview();
        if (loadSeq !== taskLoadSeq) return;
        taskOverviewProjection = payload;
        allTasks = payload.queue.map(item => item.task).filter(Boolean);
        taskPagination = { page: 1, limit: allTasks.length, total: Number(payload.meta?.exceptionTotal || 0), hasMore: Boolean(payload.meta?.hasMore), loadingMore: false, view: 'overview' };
        taskOverviewLoading = false;
        void retryAssigneeDropdown();
        renderBoard();
    } catch (err) {
        if (loadSeq !== taskLoadSeq) return;
        console.error('loadTaskOverview error:', err);
        taskOverviewLoading = false;
        taskOverviewError = err;
        if (fatal) throw err;
        renderBoard();
    }
}
function taskTeamControlModeActive() {
    return currentView === 'capacity' || (currentView === 'next' && currentTaskMode === 'planning');
}

function normalizeTaskTeamControlFilters() {
    const { dateFrom, dateTo, ownerUserId, department, status } = taskCenterQueryState;
    const from = dateFrom || getTodayStr();
    const defaultToDate = new Date(`${from}T12:00:00Z`);
    defaultToDate.setUTCDate(defaultToDate.getUTCDate() + 6);
    const defaultTo = defaultToDate.toISOString().slice(0, 10);
    const to = dateTo || defaultTo;
    return { from, to: to < from ? from : to, ownerUserId, department, status: status.join(',') };
}

async function loadTaskTeamControl(options = {}) {
    const { fatal = false } = options;
    const loadSeq = ++taskLoadSeq;
    taskTeamControlLoading = true;
    taskTeamControlError = null;
    taskTeamControlRange = null;
    renderBoard();
    try {
        const filters = normalizeTaskTeamControlFilters();
        const payload = await apiGetTaskTeamControl(filters);
        if (loadSeq !== taskLoadSeq) return;
        taskTeamControlRange = { from: payload.meta?.from || filters.from, to: payload.meta?.to || filters.to };
        updateTaskTeamControlOptions(payload.owners);
        taskTeamControlProjection = payload;
        allTasks = payload.owners.flatMap(owner => owner.tasks || []).map(item => item.task).filter(Boolean);
        taskPagination = { page: 1, limit: allTasks.length, total: allTasks.length, hasMore: false, loadingMore: false, view: currentTaskMode };
        taskTeamControlLoading = false;
        void retryAssigneeDropdown();
        renderBoard();
    } catch (err) {
        if (loadSeq !== taskLoadSeq) return;
        console.error('loadTaskTeamControl error:', err);
        taskTeamControlLoading = false;
        taskTeamControlError = err;
        if (fatal) throw err;
        renderBoard();
    }
}
async function loadAllTasks(options = {}) {
    if (!options.silent) window.EmptyStart?.clear();
    const { fatal = false, append = false, silent = false } = options;
    const dashboardOverdue = typeof taskCenterQueryState !== 'undefined'
        && (taskCenterQueryState.bookingOverdue || taskCenterQueryState.personalOverdue || taskCenterQueryState.teamOverdue);
    if (!append && !dashboardOverdue && taskOverviewModeActive()) return loadTaskOverview({ fatal });
    if (!append && !dashboardOverdue && taskTeamControlModeActive()) return loadTaskTeamControl({ fatal });
    if (!append) {
        window.__taskCenterRequestAbortController?.abort();
        window.__taskCenterRequestAbortController = typeof AbortController === 'function' ? new AbortController() : null;
    }
    const requestSignal = window.__taskCenterRequestAbortController?.signal;
    const loadSeq = ++taskLoadSeq;
    const board = document.getElementById('boardContent');
    if (board && !append && !silent) board.innerHTML = '<div class="loading-spinner">Завантаження задач…</div>';
    if (append) {
        taskPagination = { ...taskPagination, loadingMore: true };
        renderTaskPagination(board);
    }
    // The filter can be cleared while the list is still loading, and also when it has failed.
    if (dashboardOverdue && !append && !silent) updateTaskExplainability();
    try {
        const targetPage = append ? Math.max(1, Number(taskPagination.nextPage) || Number(taskPagination.page || 0) + 1) : 1;
        const requestKey = taskListRequestKey();
        const limit = append ? taskPagination.limit || 100 : taskReloadLimit(requestKey);
        const payload = await apiGetTasksPage({ view: currentView, page: targetPage, limit, signal: requestSignal });
        if (loadSeq !== taskLoadSeq) return;
        const incoming = payload.tasks;
        allTasks = append
            ? [...allTasks, ...incoming.filter(task => !allTasks.some(current => Number(current.id) === Number(task.id)))]
            : incoming;
        taskPagination = { ...payload.pagination, loadingMore: false, view: currentView, requestKey };
        if (typeof retryAssigneeDropdown === 'function') void retryAssigneeDropdown();
        if (silent) renderBoardKeepingScroll(); else renderBoard();
        window.EmptyStart?.render(document.querySelector('.task-center-navigation'),
            currentView === 'team' && requestKey === taskListRequestKey()
            && taskPagination.total === 0 && allTasks.length === 0
            && !taskCenterQueryState.search && !countTaskCenterFilters(taskCenterQueryState));
    } catch (err) {
        if (loadSeq !== taskLoadSeq) return;
        window.EmptyStart?.clear();
        console.error('loadAllTasks error:', err);
        if (fatal) throw err;
        showNotification('Помилка завантаження задач', 'error');
        taskPagination = { ...taskPagination, loadingMore: false };
        if (silent) return;
        if (board) board.innerHTML = '<div class="empty-state">Не вдалося завантажити задачі. <button type="button" class="btn-secondary" data-task-retry>Повторити</button></div>';
    }
}

function taskListRequestKey() {
    return JSON.stringify([
        currentView,
        typeof taskCenterQueryState === 'undefined' ? null : taskCenterQueryState,
        typeof taskArchiveSystemMode === 'undefined' ? null : taskArchiveSystemMode
    ]);
}

// Reloading the same list keeps the pages the person has already opened.
function taskReloadLimit(requestKey) {
    if (taskPagination?.requestKey !== requestKey) return 100;
    return Math.min(500, Math.max(100, Math.ceil(allTasks.length / 100) * 100));
}

function renderBoardKeepingScroll() {
    const board = document.getElementById('boardContent');
    const pageY = window.scrollY;
    const boardTop = board ? board.scrollTop : 0;
    renderBoard();
    if (board) board.scrollTop = boardTop;
    if (window.scrollY !== pageY) window.scrollTo(window.scrollX, pageY);
    taskActionLocks.forEach(id => setTaskCardBusy(id, true));
    updateBulkSelection();
}

// Quiet reconciliation with the server after in-place updates; never shows a spinner.
function scheduleSilentTaskRefresh(delay = 900) {
    window.clearTimeout(silentTaskRefreshTimer);
    silentTaskRefreshTimer = window.setTimeout(() => {
        if (taskActionLocks.size) { scheduleSilentTaskRefresh(delay); return; }
        loadAllTasks({ silent: true });
    }, delay);
}

function renderTaskPagination(container) {
    if (!container || currentView === 'templates') return;
    const { total = 0, hasMore = false, loadingMore = false } = taskPagination || {};
    if (!hasMore && total <= allTasks.length) return;
    const label = loadingMore ? 'Завантаження…' : `Завантажити ще (${allTasks.length} з ${total})`;
    const html = `
        <div class="task-pagination" aria-live="polite">
            <button type="button" class="btn-secondary" data-task-load-more ${loadingMore ? 'disabled aria-disabled="true"' : ''}>${label}</button>
        </div>`;
    const existing = container.querySelector(':scope > .task-pagination');
    if (existing) existing.outerHTML = html;
    else container.insertAdjacentHTML('beforeend', html);
}

function filterByTaxonomy(tasks) {
    let filtered = tasks;
    if (currentCategory !== 'all') {
        if (currentCategory === 'checklist') {
            filtered = filtered.filter(t => (t.category || 'admin') === 'checklist' || taskKind(t) === 'checklist');
        } else {
            filtered = filtered.filter(t => (t.category || 'admin') === currentCategory);
        }
    }
    if (supportsSubcategory(currentCategory) && currentSubcategory !== 'all') {
        if (currentCategory === 'orders' && currentSubcategory === 'confectionery') {
            filtered = filtered.filter(t => ['confectionery', 'cakes', 'cake_decor'].includes(t.subcategory));
        } else {
            filtered = filtered.filter(t => (t.subcategory || null) === currentSubcategory);
        }
    }
    return filtered;
}

function filterByCategory(tasks) {
    return applyTaskScopeFilter(filterByTaxonomy(tasks)).filter(matchesMaysternyaTaskFilter);
}

function normalizeAssistantTaskFilter(value) {
    return String(value || '').trim().toLowerCase() === 'overdue' ? 'overdue' : '';
}

function isOverdueTask(task = {}) {
    if (!isActiveTask(task)) return false;
    if (isDeferredTask(task)) return false;
    const dueDate = taskDueDate(task);
    const today = getTodayStr();
    if (dueDate && dueDate < today) return true;
    return false;
}

function applyAssistantTaskFilter(tasks = []) {
    if (assistantTaskFilter === 'overdue') return tasks.filter(isOverdueTask);
    return tasks;
}

function getCategoryLabel(cat = currentCategory) {
    if (cat === 'all') return 'Всі категорії';
    return getCategoryConfig(cat)?.label || cat;
}

function getSubcategoryLabel(cat = currentCategory, subcat = currentSubcategory) {
    if (!supportsSubcategory(cat) || subcat === 'all') return '';
    return getSubcategoryConfig(cat, subcat)?.label || subcat;
}

function getViewLabel(view = currentView) {
    const labels = {
        inbox: 'Інбокс',
        next: 'Наступні',
        deferred: 'Відкладено',
        team: 'Командні',
        capacity: 'Навантаження',
        board: 'Канбан',
        routines: 'Рутини',
        archive: 'Архів',
        templates: 'Шаблони'
    };
    return labels[view] || view;
}

function taskMode(t = {}) { return window.TaskModePolicy.effectiveTaskMode(t); }
function taskKind(t = {}) { return window.TaskUiShared?.taskKind?.(t) || t.taskKind || t.task_kind || 'action'; }
function taskVisibility(t = {}) { return window.TaskUiShared?.taskVisibility?.(t) || t.visibility || (taskMode(t) === 'private' ? 'private' : 'team'); }
function taskWorkflow(t = {}) { return window.TaskUiShared?.taskWorkflow?.(t) || t.workflowState || t.workflow_state || (t.status === 'done' ? 'done' : 'todo'); }
function taskDueDate(t = {}) { return window.TaskUiShared?.taskDueDate?.(t) || (taskScheduleStart(t) || t.snoozedUntil || t.snoozed_until || t.date || t.deadline || t.remindAt || t.remind_at || '').slice(0, 10); }
function isActiveTask(t) { return window.TaskUiShared?.taskIsActive?.(t) ?? !['done', 'archived', 'cancelled'].includes(t.status); }
function taskSnoozedUntil(t = {}) { return window.TaskUiShared?.taskSnoozedUntil?.(t) || t.snoozedUntil || t.snoozed_until || ''; }
function isDeferredTask(t = {}) {
    if (window.TaskUiShared?.taskIsDeferred) return window.TaskUiShared.taskIsDeferred(t);
    const raw = taskSnoozedUntil(t);
    if (!raw) return false;
    const date = new Date(raw);
    return !Number.isNaN(date.getTime()) && date > new Date();
}
function isWaitingTask(t) { return window.TaskUiShared?.taskIsWaiting?.(t) ?? (taskWorkflow(t) === 'waiting' || taskKind(t) === 'waiting'); }
function isPrivateTask(t) { return window.TaskUiShared?.taskIsPrivate?.(t) ?? (taskVisibility(t) === 'private' || taskMode(t) === 'private'); }
function isTeamTask(t) { return taskVisibility(t) === 'team' && taskMode(t) === 'work'; }
function isInboxTask(t) { return isActiveTask(t) && !isDeferredTask(t) && (taskWorkflow(t) === 'inbox' || (!t.date && !t.deadline && !taskScheduleStart(t))); }
function isRoutineTask(t) { return taskKind(t) === 'routine' || t.type === 'recurring'; }
function isIdeaTask(t) { return taskKind(t) === 'idea'; }
function taskCompletedAt(t = {}) { return t.completedAt || t.completed_at || null; }
function formatTaskCompletedTime(t = {}) {
    const raw = taskCompletedAt(t);
    if (!raw) return '';
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
}
function isCompletedToday(t = {}) {
    const raw = taskCompletedAt(t);
    if (t.status !== 'done' || !raw) return false;
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return false;
    const kyivDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(date);
    return kyivDate === getTodayStr();
}
function taskModeBadge(t) {
    const mode = taskMode(t);
    const label = { work: 'Робоча', personal: 'Особиста', private: 'Приватна', system: 'Системна' }[mode] || mode;
    return `<span class="task-os-badge mode-${escapeHtml(mode)}">${escapeHtml(label)}</span>`;
}

function taskKindBadge(t) {
    const kind = taskKind(t);
    const label = {
        action: 'Дія',
        reminder: 'Нагадування',
        followup: 'Дотиск',
        deep_work: 'Глибока робота',
        checklist: 'Чеклист',
        routine: 'Рутина',
        waiting: 'Чекаю',
        idea: 'Ідея',
        decision: 'Рішення'
    }[kind] || kind;
    const displayLabel = getTaskKindLabel(kind) || label;
    return `<span class="task-os-badge kind-${escapeHtml(kind)}">${escapeHtml(displayLabel)}</span>`;
}

function renderTaskDeferredBadge(task = {}) {
    const raw = taskSnoozedUntil(task);
    if (!raw) return '';
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return '';
    const label = date.toLocaleString('uk-UA', {
        timeZone: 'Europe/Kyiv',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
    return `<span class="task-deferred-badge">Відкладено до ${escapeHtml(label)}</span>`;
}

function getVisibilityNote() {
    const visibility = userPermissions?.taskVisibility;
    const notes = [];
    if (visibility === 'own') notes.push('Показано тільки задачі, призначені вам');
    if (visibility === 'department') notes.push('Показано ваші задачі та задачі відділу');
    if (!taskCapabilityAllowed('create', userPermissions?.canCreateTasks !== false)) notes.push(taskCapabilityReason('create', false));
    return notes.join('; ');
}

function taskEmptyState(view, unfilteredCount = 0, columnLabel = '') {
    const hasCategory = currentCategory !== 'all';
    const hasSubcategory = supportsSubcategory(currentCategory) && currentSubcategory !== 'all';
    const category = hasSubcategory ? `${getCategoryLabel()} / ${getSubcategoryLabel()}` : getCategoryLabel();
    let title = columnLabel ? `Порожньо: ${columnLabel}` : 'Немає задач';
    let message = `У зрізі "${getViewLabel(view)}" немає задач.`;
    let clearAction = '';

    if (hasCategory && unfilteredCount > 0) {
        title = `Немає задач у категорії "${category}"`;
        message = `У зрізі "${getViewLabel(view)}" є задачі, але поточна категорія їх приховала.`;
        clearAction = 'tasks';
    } else if (hasCategory) {
        message = `У зрізі "${getViewLabel(view)}" зараз немає задач; активна категорія: "${category}".`;
        clearAction = 'tasks';
    }

    const visibilityNote = getVisibilityNote();
    if (visibilityNote) message += ` ${visibilityNote}.`;

    if (window.Explainability) {
        return Explainability.renderEmptyState({
            icon: '☑',
            title,
            message,
            clearAction,
            clearLabel: 'Показати всі задачі'
        });
    }

    return `<div class="empty-state">${escapeHtml(title)}<br><small>${escapeHtml(message)}</small></div>`;
}

// «2 із 14 · Фільтр із дашборду · причина · Показати всі»
function renderTaskDashboardFilter(filter) {
    const loaded = taskPagination.requestKey === taskListRequestKey();
    const shown = loaded ? Number(taskPagination.total || 0) : null;
    if (loaded && taskDashboardFilterTotal.loadSeq !== taskLoadSeq) void loadTaskDashboardFilterTotal();
    const total = taskDashboardFilterTotal.loadSeq === taskLoadSeq ? taskDashboardFilterTotal.total : null;
    const count = shown === null ? '' : total !== null && total >= shown ? `${shown} із ${total} · ` : `${shown} · `;
    return Explainability.renderFilterSummary([{ value: filter.reason }], {
        label: `${count}Фільтр із дашборду`,
        clearAction: 'tasks-dashboard',
        clearLabel: 'Показати всі'
    });
}

// How many tasks the same list has without the filter. Not known (an overview, a failure): the strip shows only its own count.
async function loadTaskDashboardFilterTotal() {
    const loadSeq = taskLoadSeq;
    taskDashboardFilterTotal = { loadSeq, total: null };
    const all = withoutTaskDashboardFilter();
    const planning = all.queue === 'capacity' || (all.queue === 'next' && all.mode === 'planning');
    if (planning || taskOverviewModeActive(all, all.queue)) return;
    try {
        const { pagination } = await apiGetTasksPage({ view: all.queue, limit: 1, state: all });
        if (taskDashboardFilterTotal.loadSeq !== loadSeq) return;
        taskDashboardFilterTotal.total = Number(pagination.total);
        updateTaskExplainability();
    } catch (err) {
        console.warn('Dashboard filter total was not loaded', err);
    }
}

function updateTaskExplainability() {
    const dashboardFilter = taskDashboardFilter();
    if (window.Explainability) Explainability.setRegion('taskDashboardFilter', dashboardFilter ? renderTaskDashboardFilter(dashboardFilter) : '');
    const filters = [];
    const visibilityNote = getVisibilityNote();
    const canReset = currentCategory !== 'all' || currentSubcategory !== 'all' || currentView !== 'inbox' || currentScopeFilter !== 'all';
    filters.push({ label: 'Вигляд', value: getViewLabel() });
    if (currentScopeFilter !== 'all') filters.push({ label: 'Тип', value: getTaskScopeLabel() });
    if (currentCategory !== 'all') filters.push({ label: 'Категорія', value: getCategoryLabel() });
    if (supportsSubcategory(currentCategory) && currentSubcategory !== 'all') filters.push({ label: 'Підкатегорія', value: getSubcategoryLabel() });

    const html = window.Explainability
        ? Explainability.renderFilterSummary(filters, {
            label: 'Зріз задач',
            note: visibilityNote,
            clearAction: canReset ? 'tasks' : '',
            clearLabel: 'Скинути зріз'
        })
        : '';
    if (window.Explainability) Explainability.setRegion('taskExplainability', html);
}

function resetTaskFilters() {
    applyTaskCenterQueryState({ mode: 'overview', queue: 'inbox' });
    syncTaskCenterUrl();
    void loadAllTasks();
}

function setupTaskGovernanceMenu() {
    const toggle = document.getElementById('tasksGovernanceToggle');
    const panel = document.getElementById('tasksGovernancePanel');
    if (!toggle || !panel) return;

    toggle.addEventListener('click', (event) => {
        event.stopPropagation();
        const isOpen = !panel.classList.contains('hidden');
        panel.classList.toggle('hidden', isOpen);
        toggle.setAttribute('aria-expanded', isOpen ? 'false' : 'true');
    });

    panel.querySelectorAll('[data-task-governance-view]').forEach(button => {
        button.addEventListener('click', () => {
            activateTaskView(button.dataset.taskGovernanceView);
            panel.classList.add('hidden');
            toggle.setAttribute('aria-expanded', 'false');
        });
    });

    panel.querySelectorAll('[data-task-governance-bulk]').forEach(button => {
        button.addEventListener('click', async () => {
            const action = button.dataset.taskGovernanceBulk;
            if (!getSelectedTaskIds().length) {
                showNotification('Спершу виберіть задачі чекбоксами', 'warning');
                return;
            }
            await bulkAction(action);
        });
    });

    document.getElementById('taskDedupReportBtn')?.addEventListener('click', async () => {
        const result = await apiGetTaskDedupReport();
        if (!result?.success) {
            showNotification('Не вдалося перевірити дублікати', 'error');
            return;
        }
        const groups = result.groups || [];
        const duplicateTotal = groups.reduce((sum, group) => sum + Number(group.duplicate_count || group.duplicateCount || 0), 0);
        showNotification(groups.length ? `Знайдено ${duplicateTotal} активних дублів у ${groups.length} групах. Звичайний список показує основні рядки.` : 'Активних дублів не знайдено', groups.length ? 'warning' : 'success');
    });

    document.getElementById('taskDedupCleanupBtn')?.addEventListener('click', async () => {
        const dryRun = await apiCleanupTaskDuplicates(true);
        if (!dryRun?.success) {
            showNotification(dryRun?.error || 'Не вдалося перевірити дублікати', 'error');
            return;
        }
        const victims = Number(dryRun?.victims || 0);
        if (!victims) {
            showNotification('Очищення не потрібне: активних дублів немає', 'success');
            return;
        }
        if (!await confirmModal(`Архівувати ${victims} активних дублів без видалення історії?`, { type: 'warning', okText: 'Архівувати' })) return;
        const result = await apiCleanupTaskDuplicates();
        if (!result?.success) {
            showNotification('Очищення дублів не виконано', 'error');
            return;
        }
        showNotification(`Архівовано дублів: ${result.archived || 0}`, 'success');
        await loadAllTasks();
    });

    document.addEventListener('click', (event) => {
        if (panel.classList.contains('hidden')) return;
        if (panel.contains(event.target) || toggle.contains(event.target)) return;
        panel.classList.add('hidden');
        toggle.setAttribute('aria-expanded', 'false');
    });
}

function getTasksAssistantViewBase(view = currentView) {
    const today = getTodayStr();
    const week = getWeekRange();
    const active = allTasks.filter(isActiveTask);
    const activeNotDeferred = active.filter(t => !isDeferredTask(t));
    switch (view) {
        case 'next':
            return activeNotDeferred.filter(t => {
                const due = taskDueDate(t);
                return due && due > today && due <= week.to;
            });
        case 'deferred':
            return active.filter(isDeferredTask);
        case 'team':
            // The list shows exactly what the server returned for the chosen filters.
            return allTasks.slice();
        case 'board':
            return allTasks.filter(t => t.status !== 'archived' && t.status !== 'cancelled');
        case 'routines':
            return active.filter(isRoutineTask);
        case 'archive':
            return allTasks.filter(isTaskInArchive);
        case 'inbox':
        default:
            return active.filter(isInboxTask);
    }
}

function isTaskInArchive(task) {
    return task.status === 'archived' || (task.status === 'done'
        && (task.sourceModule || task.source_module) === 'booking_task_rules'
        && Boolean(task.archivedAt || task.archived_at));
}

function getTasksAssistantCounts() {
    const today = getTodayStr();
    const week = getWeekRange();
    const nearDeadlineLimit = getDateOffsetStr(2);
    const active = filterByCategory(allTasks.filter(isActiveTask));
    const activeNotDeferred = active.filter(t => !isDeferredTask(t));
    const deferredTasks = active.filter(isDeferredTask);
    const doneToday = filterByCategory(allTasks.filter(isCompletedToday));
    const currentViewBase = filterByCategory(getTasksAssistantViewBase(currentView));
    const currentViewFiltered = applyAssistantTaskFilter(currentViewBase);
    const nextTasks = activeNotDeferred.filter(t => {
        const due = taskDueDate(t);
        return due && due > today && due <= week.to;
    });
    const todayTasks = activeNotDeferred.filter(t => {
        const due = taskDueDate(t);
        return due === today;
    });
    return {
        loaded: allTasks.length,
        active: active.length,
        inbox: active.filter(isInboxTask).length,
        today: todayTasks.length,
        week: activeNotDeferred.filter(t => {
            const due = taskDueDate(t);
            return due >= week.from && due <= week.to;
        }).length,
        next: nextTasks.length,
        deferred: deferredTasks.length,
        waiting: active.filter(isWaitingTask).length,
        team: active.filter(isTeamTask).length,
        my: active.filter(isTaskInMyWorkspace).length,
        doneToday: doneToday.length,
        archive: filterByCategory(allTasks.filter(isTaskInArchive)).length,
        currentView: currentViewBase.length,
        currentVisible: currentViewFiltered.length,
        assistantFilteredOut: Math.max(0, currentViewBase.length - currentViewFiltered.length),
        overdue: active.filter(isOverdueTask).length,
        nearDeadline: activeNotDeferred.filter(t => {
            const due = taskDueDate(t);
            return due && due >= today && due <= nearDeadlineLimit;
        }).length,
        missingOwner: active.filter(t => !taskOwnerUserId(t) && !getTaskOwnerLabel(t)).length
    };
}

function taskCreatedAtValue(task = {}) {
    return task.createdAt || task.created_at || task.updatedAt || task.updated_at || '';
}

function sortTasksNewestFirst(tasks = []) {
    return tasks.slice().sort((a, b) => {
        const bTime = new Date(taskCreatedAtValue(b) || 0).getTime();
        const aTime = new Date(taskCreatedAtValue(a) || 0).getTime();
        return (Number.isNaN(bTime) ? 0 : bTime) - (Number.isNaN(aTime) ? 0 : aTime);
    });
}

function mapAssistantTaskItem(task = {}) {
    const assignment = getTaskAssignmentView(task);
    return {
        id: task.id,
        title: taskTextValue(task.title),
        status: task.status || '',
        workflowState: taskWorkflow(task),
        category: task.category || 'admin',
        subcategory: task.subcategory || '',
        date: task.date || '',
        deadline: task.deadline || task.remindAt || task.remind_at || '',
        scheduledStartAt: taskScheduleStart(task) || '',
        scheduleSlot: taskScheduleSlot(task) || '',
        scheduleStatus: taskScheduleStatus(task),
        ownerUserId: taskOwnerUserId(task),
        ownerLabel: getTaskOwnerLabel(task),
        createdBy: getTaskCreatedByLabel(task),
        createdAt: taskCreatedAtValue(task),
        assignmentLabel: assignment.label,
        isMine: isTaskOwnedByCurrentUser(task),
        isSelfCreatedPersonal: isSelfCreatedPersonalTask(task),
        isDelegatedByMe: isTaskDelegatedByCurrentUser(task),
        isOverdue: isOverdueTask(task)
    };
}

function getTasksAssistantSnapshot() {
    const currentViewBase = filterByCategory(getTasksAssistantViewBase(currentView));
    const currentViewTasks = sortTasksForDisplay(applyAssistantTaskFilter(currentViewBase));
    const activeScopedTasks = filterByCategory(allTasks.filter(isActiveTask));
    const recentTasks = sortTasksNewestFirst(activeScopedTasks).slice(0, 8);
    const myTasks = sortTasksForDisplay(activeScopedTasks.filter(isTaskOwnedByCurrentUser)).slice(0, 8);
    const delegatedByMeTasks = sortTasksNewestFirst(activeScopedTasks.filter(isTaskDelegatedByCurrentUser)).slice(0, 8);
    return {
        source: 'TasksPage.getAssistantSnapshot',
        loaded: Array.isArray(allTasks),
        currentView,
        currentViewLabel: getViewLabel(currentView),
        currentCategory,
        currentCategoryLabel: getCategoryLabel(currentCategory),
        currentSubcategory,
        currentSubcategoryLabel: getSubcategoryLabel(currentCategory, currentSubcategory),
        assistantFilter: taskCenterQueryState.overdue ? 'overdue' : assistantTaskFilter || '',
        counts: getTasksAssistantCounts(),
        topTasks: currentViewTasks.slice(0, 8).map(mapAssistantTaskItem),
        recentTasks: recentTasks.map(mapAssistantTaskItem),
        myTasks: myTasks.map(mapAssistantTaskItem),
        delegatedByMeTasks: delegatedByMeTasks.map(mapAssistantTaskItem)
    };
}

function renderOperationsSummary() {
    const host = document.getElementById('operationsSummary');
    if (!host) return;
    if (!supportsSubcategory(currentCategory)) {
        host.classList.add('hidden');
        host.innerHTML = '';
        return;
    }
    const visible = filterByTaxonomy(allTasks).filter(t => (t.category === 'orders' || t.category === 'checklist' || t.packId || t.pack_id) && isActiveTask(t));
    const packMap = new Map();
    let blocked = 0;
    let overdue = 0;
    const now = new Date();
    visible.forEach(task => {
        const packId = task.packId || task.pack_id || `task-${task.id}`;
        if (!packMap.has(packId)) {
            packMap.set(packId, {
                status: task.packStatus || task.pack_status || 'draft',
                readyToday: false
            });
        }
        if (Number(task.openDependencyCount || task.open_dependency_count || 0) > 0) blocked++;
        if (window.TaskUiShared.taskActiveUntil(task) ? isOverdueTask(task) : task.deadline && new Date(task.deadline) < now) overdue++;
        const due = taskDueDate(task);
        if ((task.packStatus || task.pack_status) === 'ready' && (!due || due <= getTodayStr())) {
            packMap.get(packId).readyToday = true;
        }
    });
    const stats = { draft: 0, inProduction: 0, ready: 0, blocked, overdue };
    packMap.forEach(pack => {
        if (pack.status === 'draft') stats.draft++;
        if (pack.status === 'in_production') stats.inProduction++;
        if (pack.status === 'ready' || pack.readyToday) stats.ready++;
    });
    host.classList.remove('hidden');
    host.hidden = false;
    host.innerHTML = `
        <div class="operations-summary-item"><span>${stats.draft}</span><small>Чернетки</small></div>
        <div class="operations-summary-item"><span>${stats.inProduction}</span><small>У виробництві</small></div>
        <div class="operations-summary-item"><span>${stats.ready}</span><small>Готові сьогодні</small></div>
        <div class="operations-summary-item ${stats.blocked ? 'is-hot' : ''}"><span>${stats.blocked}</span><small>Заблоковано</small></div>
        <div class="operations-summary-item ${stats.overdue ? 'is-hot' : ''}"><span>${stats.overdue}</span><small>Протерміновано</small></div>
    `;
}

function renderBoard() {
    const container = document.getElementById('boardContent');
    syncTaskSurfaceVisibility();
    updateTaskExplainability();
    renderMaysternyaTaskOpsBar();
    renderOperationsSummary();
    const dashboardFilter = taskDashboardFilter();
    if (dashboardFilter) {
        const tasks = sortTasksForDisplay(filterByCategory(allTasks));
        container.innerHTML = `<h2>${dashboardFilter.title} · ${Number(taskPagination.total || 0)}</h2>${tasks.length
            ? tasks.map(task => renderTaskCard(task)).join('')
            : '<div class="empty-state">Немає доступних задач за цими умовами.</div>'}`;
        renderTaskPagination(container);
        return;
    }
    if (taskOverviewModeActive()) {
        renderTaskOverview(container);
        return;
    }
    if (taskTeamControlModeActive()) {
        renderTaskTeamControl(container);
        return;
    }

    switch (currentView) {
        case 'inbox': renderSimpleTaskView(container, 'inbox', t => isInboxTask(t), 'Інбокс чистий. Нові задачі без контексту зʼявлятимуться тут.'); break;
        case 'next': renderSimpleTaskView(container, 'next', t => {
            const today = getTodayStr();
            const week = getWeekRange();
            const due = taskDueDate(t);
            return isActiveTask(t) && !isDeferredTask(t) && due && due > today && due <= week.to;
        }, 'На найближчі дні нічого не заплановано.'); break;
        case 'deferred': renderSimpleTaskView(container, 'deferred', t => isActiveTask(t) && isDeferredTask(t), 'Відкладених задач немає.'); break;
        case 'team': renderCompactTeamList(container); break;
        case 'board': renderKanbanView(container); break;
        case 'routines': renderSimpleTaskView(container, 'routines', t => isActiveTask(t) && isRoutineTask(t), 'Рутини поки не налаштовані.'); break;
        case 'archive': renderArchiveView(container); break;
        default: renderSimpleTaskView(container, 'inbox', t => isInboxTask(t), 'Інбокс чистий.');
    }
    renderTaskPagination(container);
}

function renderCompactTeamList(container) {
    const tasks = allTasks;
    const heading = taskCenterQueryState.mine ? 'Мої й делеговані задачі' : 'Задачі команди';
    container.innerHTML = `<h2 class="task-team-heading">${heading} <span aria-live="polite">· ${taskPagination.total || 0}</span></h2>
        ${tasks.length ? `<div class="task-team-list">${tasks.map(renderCompactTeamRow).join('')}</div>`
            : '<p class="empty-state">Немає доступних задач за цими умовами.</p>'}`;
}

function renderCompactTeamRow(task) {
    const id = Number(task.id);
    const due = taskDueDate(task);
    const days = window.TaskUiShared.daysBetweenTaskDates(due, getTodayStr());
    const active = isActiveTask(task);
    const overdue = active && days > 0 && !isDeferredTask(task);
    const completedAt = task.status === 'done' ? new Date(taskCompletedAt(task) || NaN) : null;
    const completedLabel = completedAt && !Number.isNaN(completedAt.getTime())
        ? completedAt.toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
    const time = window.TaskUiShared.taskExplicitTime(task);
    const status = WORKFLOW_LABELS[taskWorkflow(task)] || STATUS_LABELS[task.status] || 'До виконання';
    const ai = window.TaskUiShared?.isAiTask?.(task);
    const context = { booking: 'Бронювання', recurring: 'Рутина', lead: 'Лід', order: 'Замовлення',
        customer: 'Клієнт', operation_pack: 'Операційний пакет', chat: 'Чат', attendance: 'Табель' }[task.source_type];
    const source = ai ? 'AI-чернетка' : task.is_automatic
        ? ['Автоматична', context].filter(Boolean).join(' · ') : context || 'Вручну';
    const blocked = task.isBlocked || Number(task.open_dependency_count) > 0;
    const permission = task.actionPermissions || {};
    const owner = getTaskOwnerLabel(task);
    const authorIsCoAssignee = isTaskCreatedByCurrentUser(task) && (task.viewerIsCoAssignee === true || task.viewer_is_co_assignee === true);
    const extraAssignees = Number(task.additional_assignee_count) || 0;
    const assignedShift = (task.controlMeta || task.control_meta)?.shiftAssignment;
    return `<article class="task-team-row" data-task-id="${id}" data-task-status="${escapeHtml(task.status)}">
        <button type="button" class="task-team-title" data-task-action="open-detail" data-task-id="${id}">${escapeHtml(task.title)}</button>
        <span class="task-team-owner">${escapeHtml(owner || 'Без відповідального')}${extraAssignees ? ' · +' + extraAssignees : ''}${taskOwnerWriteHtml(task)}
            ${authorIsCoAssignee ? '<small>Я поставив · Співвиконавець</small>' : isTaskDelegatedByCurrentUser(task) ? '<small>Я доручив</small>' : ''}
            ${assignedShift?.label && assignedShift?.date ? `<small>${escapeHtml(assignedShift.label)} · ${escapeHtml(formatDateShort(assignedShift.date))}</small>` : ''}</span>
        <span class="task-team-due">${due ? `<time datetime="${due}">${escapeHtml(formatDateShort(due))}${time ? ` · ${escapeHtml(time)}` : ''}</time>` : 'Без дати'}
            ${overdue ? `<small>Прострочено: ${days} дн.</small>` : ''}</span>
        <span class="task-team-status">${escapeHtml(status)}${completedLabel ? ` <small>${escapeHtml(completedLabel)}</small>` : ''}</span>
        <span class="task-team-source">${escapeHtml(source)}</span>
        <div class="task-team-actions">
            ${active && permission.canChangeStatus && !blocked ? `<button type="button" class="btn-secondary" data-task-action="status" data-next-status="done" data-task-id="${id}">Виконати</button>` : ''}
            ${permission.canMutate || permission.canReschedule ? renderTaskRowMoreAction(id) : ''}
        </div>
        ${active && blocked ? `<p class="task-team-blocked">Заблоковано. ${escapeHtml(task.blockedByTitles || task.blocked_by_titles || 'Спочатку виконайте попередню задачу.')}</p>` : ''}
    </article>`;
}

function renderTaskOverview(container) {
    if (!container) return;
    if (taskOverviewLoading) {
        container.innerHTML = '<div class="loading-spinner" role="status">Завантаження огляду…</div>';
        return;
    }
    if (taskOverviewError || !taskOverviewProjection) {
        container.innerHTML = '<div class="empty-state"><span role="status">Не вдалося завантажити огляд.</span> <button type="button" class="btn-secondary" data-task-retry>Повторити</button></div>';
        return;
    }
    const counts = taskOverviewProjection.counts || {};
    const queue = Array.isArray(taskOverviewProjection.queue) ? taskOverviewProjection.queue : [];
    const countItems = [
        ['overdue', 'Прострочено'], ['urgent', 'Термінові'], ['blocked', 'Заблоковано'],
        ['unassigned', 'Без відповідального'], ['stale', 'Без руху'], ['due_today', 'Термін сьогодні']
    ];
    const countHtml = `<ul class="task-overview-counts" aria-label="Стан активних задач">${countItems.map(([code, label]) => `<li class="task-overview-count" data-exception="${code}"><strong>${Number(counts[code] || 0)}</strong> ${escapeHtml(label)}</li>`).join('')}</ul>`;
    const meta = taskOverviewProjection.meta || {};
    if (!queue.length) {
        container.innerHTML = `<section class="task-overview" aria-live="polite"><header class="task-overview-header"><div><h2>${Number(meta.activeTotal) === 0 ? 'Активних задач немає' : 'Винятків, що потребують рішення, немає'}</h2><p>Перевірено ${Number(meta.activeTotal || 0)} активних задач.</p></div></header>${countHtml}</section>`;
        return;
    }
    const queueHtml = queue.map(item => {
        const reasons = Array.isArray(item.reasons) ? item.reasons : [];
        const reasonHtml = reasons.map(entry => {
            const duration = Number.isFinite(Number(entry.riskDays)) && Number(entry.riskDays) > 0
                ? ` · ${Number(entry.riskDays)} дн.`
                : '';
            return `<span class="task-overview-reason" data-exception="${escapeHtml(entry.code)}">${escapeHtml(entry.label)}${duration}</span>`;
        }).join('');
        const task = item.task || {};
        const taskId = Number(task.id || 0);
        const due = task.schedule?.date || task.scheduledDate || task.date || task.deadline || 'Без дати';
        const owner = getTaskOwnerLabel(task) || 'Не призначено';
        return `<article class="task-overview-item"><div class="task-overview-item-head"><div class="task-overview-reasons">${reasonHtml}</div><span class="task-overview-action">Рекомендована дія: ${escapeHtml(item.recommendedAction || '')}</span></div><div class="task-card task-work-row" data-task-open="true" data-task-id="${taskId}" tabindex="0" role="button" aria-label="Відкрити задачу: ${escapeHtml(task.title || 'Без назви')}"><div class="task-card-title">${escapeHtml(task.title || 'Без назви')}</div><div class="task-card-meta"><span>${escapeHtml(owner)}</span><span>${escapeHtml(String(due).slice(0, 10))}</span></div><div class="task-card-actions task-row-actions"><button type="button" class="task-row-primary" data-task-action="open-detail" data-task-id="${taskId}">Відкрити деталі</button></div></div></article>`;
    }).join('');
    const more = meta.hasMore ? `<p class="task-overview-more">Показано ${Number(meta.returned || queue.length)} з ${Number(meta.exceptionTotal || queue.length)} задач. Звузьте контекст або відкрийте деталі потрібної задачі.</p>` : '';
    container.innerHTML = `<section class="task-overview" aria-live="polite"><header class="task-overview-header"><div><p class="task-overview-eyebrow">Операційний огляд</p><h2>Черга винятків</h2><p>Причина та рекомендована дія показані для кожної задачі. Перевірено ${Number(meta.activeTotal || 0)} активних задач, а не лише показані нижче.</p></div></header>${countHtml}<div class="task-overview-queue">${queueHtml}</div>${more}</section>`;
}
function taskTeamDepartmentLabel(value) {
    return Object.hasOwn(DEPARTMENT_NAMES, value) ? DEPARTMENT_NAMES[value] : value;
}

function taskTeamControlMetric(label, value, tone = '') {
    return `<span class="task-team-metric ${tone ? `is-${tone}` : ''}"><strong>${Number(value || 0)}</strong>${escapeHtml(label)}</span>`;
}

function updateTaskTeamControlOptions(owners) {
    const scope = JSON.stringify(taskBusinessScope().selectedContexts);
    if (taskTeamControlOptions.scope !== scope) {
        taskTeamControlOptions = { scope, owners: new Map(), departments: new Set() };
    }
    for (const owner of owners) {
        if (owner.ownerUserId) taskTeamControlOptions.owners.set(String(owner.ownerUserId), owner.ownerLabel);
        if (owner.department) taskTeamControlOptions.departments.add(owner.department);
    }
}

function setTaskTeamOptions(select, entries, selected) {
    const options = new Map(entries);
    if (selected && !options.has(selected)) options.set(selected, 'Вибраний фільтр');
    const markup = Array.from(options, ([value, label]) =>
        `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`).join('');
    if (select.dataset.options !== markup) {
        select.innerHTML = markup;
        select.dataset.options = markup;
    }
    if (select.value !== selected) select.value = selected;
}

function renderTaskTeamControl(container) {
    if (!container.querySelector('[data-task-team-results]')) {
        container.innerHTML = `<section class="task-team-control">
            <header><h2 tabindex="-1" data-task-team-heading></h2><p data-task-team-capacity-note></p></header>
            <search class="task-team-filters" aria-label="Фільтри командного контролю">
                <label>Від <input type="date" data-task-team-filter="from"></label>
                <label>До <input type="date" data-task-team-filter="to"></label>
                <label>Відповідальний <select data-task-team-filter="ownerUserId"></select></label>
                <label hidden>Відділ <select data-task-team-filter="department"></select></label>
                <label>Статус <select data-task-team-filter="status"></select></label>
            </search>
            <p data-task-team-status role="status"></p>
            <div data-task-team-results></div>
        </section>`;
    }
    const field = key => container.querySelector(`[data-task-team-filter="${key}"]`);
    const heading = container.querySelector('[data-task-team-heading]');
    const note = container.querySelector('[data-task-team-capacity-note]');
    const status = container.querySelector('[data-task-team-status]');
    const results = container.querySelector('[data-task-team-results]');
    const filters = normalizeTaskTeamControlFilters();
    const { from, to } = taskTeamControlRange || filters;
    const planning = currentTaskMode === 'planning';
    const drilling = taskCenterQueryState.teamTasks;
    const projection = taskTeamControlProjection;
    const meta = projection?.meta || {};
    updateTaskTeamControlOptions([]);
    const { owners, departments } = taskTeamControlOptions;
    heading.textContent = drilling ? `Активні задачі · ${owners.get(filters.ownerUserId) || 'Відповідальний'}`
        : planning ? 'Планування навантаження' : 'Контроль команди';
    note.textContent = !projection || drilling ? '' : meta.capacityAvailable
        ? 'Місткість розрахована за доступними змінами. Навантаження враховує задачі з оцінкою часу.'
        : 'Показано відоме навантаження. Місткість невідома, бо HR-графік недоступний.';
    for (const [key, value] of Object.entries({ from, to })) {
        if (field(key).value !== value) field(key).value = value;
    }
    setTaskTeamOptions(field('ownerUserId'), [['', 'Усі'], ...owners], filters.ownerUserId);
    setTaskTeamOptions(field('department'), [['', 'Усі'], ...Array.from(departments, value => [value, taskTeamDepartmentLabel(value)])], filters.department);
    field('department').closest('label').hidden = !meta.capacityAvailable && !filters.department;
    setTaskTeamOptions(field('status'), [
        ['', 'Активні'], ['todo', 'До виконання'], ['in_progress', 'У роботі'],
        ['waiting', 'Чекаю'], ['scheduled', 'Заплановані']
    ], filters.status);
    results.setAttribute('aria-busy', String(taskTeamControlLoading));
    if (taskTeamControlLoading) {
        status.textContent = 'Завантаження командного контролю…';
        results.innerHTML = '';
        return;
    }
    if (taskTeamControlError || !projection) {
        status.textContent = 'Не вдалося завантажити командний контроль.';
        results.innerHTML = '<button type="button" class="btn-secondary" data-task-retry>Повторити</button>';
        return;
    }
    status.textContent = projection.owners.length ? '' : 'За вибраними фільтрами немає активних задач.';
    if (drilling) {
        const tasks = projection.owners.flatMap(owner => owner.tasks || []);
        if (tasks.length) status.textContent = `Активні задачі · ${tasks.length}`;
        results.innerHTML = `<button type="button" class="btn-secondary" data-task-team-close>До ${planning ? 'планування' : 'контролю команди'}</button>
            <div class="task-team-list task-team-drilldown">${tasks.map(({ task }) => renderCompactTeamRow(task)).join('')}</div>`;
        return;
    }
    if (!projection.owners.length) {
        results.innerHTML = '';
        return;
    }
    if (planning) {
        const header = projection.dates.map(date => `<th scope="col">${escapeHtml(formatDateShort(date))}</th>`).join('');
        const rows = projection.owners.map(owner => {
            const cells = owner.days.map(day => {
                const capacity = day.capacity?.status === 'available'
                    ? `Місткість: ${day.capacity.minutes} хв`
                    : 'Місткість невідома';
                const overload = Number(day.overloadMinutes || 0) > 0 ? `<b>+${day.overloadMinutes} хв</b>` : '';
                const scheduled = day.scheduledTasks.length
                    ? day.scheduledTasks.map(item => `<button type="button" data-task-action="open-detail" data-task-id="${item.task.id}">${escapeHtml(item.task.title || 'Без назви')}</button>`).join('')
                    : '<span>—</span>';
                return `<td class="${Number(day.overloadMinutes || 0) > 0 ? 'is-overload' : ''}"><small>${escapeHtml(capacity)}</small><strong>Навантаження: ${day.scheduledEffortMinutes} хв</strong>${overload}<div class="task-planning-day-tasks">${scheduled}</div></td>`;
            }).join('');
            return `<tr><th scope="row"><strong>${escapeHtml(owner.ownerLabel)}</strong><small>${owner.metrics.knownEffortMinutes} хв оціненого часу · ${owner.metrics.unknownEffortTasks} без оцінки</small><button type="button" class="btn-secondary" data-task-team-owner-open="${owner.ownerUserId || ''}" ${owner.ownerUserId ? '' : 'disabled'}>Показати задачі</button></th>${cells}</tr>`;
        }).join('');
        const unscheduledItems = projection.unscheduled || [];
        const unscheduledShown = Math.min(unscheduledItems.length, taskPlanningUnscheduledLimit);
        const unscheduled = unscheduledItems.slice(0, unscheduledShown).map(item => {
            const task = item.task || {};
            const canSchedule = task.drawer?.actions?.reschedule !== false;
            const minutes = item.facts?.effortMinutes;
            const estimate = minutes == null ? 'Без оцінки часу' : `${minutes} хв`;
            return `<article class="task-planning-unscheduled" data-team-plan-task="${task.id}"><div><strong>${escapeHtml(task.title || 'Без назви')}</strong><small>${escapeHtml(item.ownerLabel || 'Не призначено')} · ${escapeHtml(estimate)}</small></div><label><span>Дата</span><input type="date" value="${escapeHtml(meta.from || getTodayStr())}" data-task-team-plan-date="${task.id}"></label><label><span>Слот</span><select data-task-team-plan-slot="${task.id}"><option value="morning">Ранок</option><option value="midday">День</option><option value="afternoon">Після обіду</option><option value="evening">Вечір</option></select></label><button type="button" class="btn-secondary" data-task-team-schedule="${task.id}" ${canSchedule ? '' : 'disabled'}>Запланувати</button><button type="button" class="btn-secondary" data-task-action="open-detail" data-task-id="${task.id}">Деталі</button></article>`;
        }).join('') || '<div class="empty-state">Усі доступні задачі вже мають слот або немає доступних задач.</div>';
        results.innerHTML = `<div class="task-planning-table-wrap" tabindex="0" role="region" aria-label="Графік навантаження"><table class="task-planning-table"><thead><tr><th scope="col">Відповідальний</th>${header}</tr></thead><tbody>${rows}</tbody></table></div><section class="task-planning-unscheduled-list"><h3>Без слоту${unscheduledItems.length ? ` · показано ${unscheduledShown} з ${unscheduledItems.length}` : ''}</h3>${unscheduled}${unscheduledShown < unscheduledItems.length ? '<button type="button" class="btn-secondary" data-task-unscheduled-more>Показати ще</button>' : ''}</section>`;
        return;
    }
    const cards = projection.owners.map(owner => {
        const m = owner.metrics;
        const capacity = owner.days.some(day => day.overloadMinutes !== null)
            ? `${owner.overloadDays ? `Перевантажено днів: ${owner.overloadDays}` : 'Перевантаження не виявлено'}`
            : 'Місткість невідома';
        return `<article class="task-team-owner-card"><header><div><h3>${escapeHtml(owner.ownerLabel)}</h3><p>${escapeHtml(taskTeamDepartmentLabel(owner.department) || 'Відділ недоступний')}</p></div><button type="button" class="btn-secondary" data-task-team-owner-open="${owner.ownerUserId || ''}" ${owner.ownerUserId ? '' : 'disabled'}>Показати задачі</button></header><div class="task-team-metrics">${taskTeamControlMetric('активні', m.active)}${taskTeamControlMetric('прострочені', m.overdue, 'danger')}${taskTeamControlMetric('термінові', m.urgent, 'danger')}${taskTeamControlMetric('заблоковані', m.blocked, 'danger')}${taskTeamControlMetric('до 3 днів', m.dueSoon)}${taskTeamControlMetric('без дати', m.noDate)}${taskTeamControlMetric('оцінений час, хв', m.knownEffortMinutes)}${taskTeamControlMetric('без оцінки', m.unknownEffortTasks)}</div><p class="task-team-capacity">${escapeHtml(capacity)} · у слотах: ${m.scheduledEffortMinutes} хв · без слоту: ${m.unscheduledTasks}</p></article>`;
    }).join('');
    results.innerHTML = `<div class="task-team-owner-grid">${cards}</div>`;
}

async function scheduleTaskFromTeamControl(button) {
    const taskId = Number(button.dataset.taskTeamSchedule || 0);
    if (!taskId || !guardTaskWrite('планувати задачі')) return;
    const date = document.querySelector(`[data-task-team-plan-date="${taskId}"]`)?.value || getTodayStr();
    const slot = document.querySelector(`[data-task-team-plan-slot="${taskId}"]`)?.value || 'morning';
    const item = taskTeamControlProjection?.unscheduled?.find(entry => Number(entry.task?.id) === taskId);
    const durationMinutes = Number(item?.facts?.effortMinutes) || 30;
    const previous = taskTeamControlProjection;
    taskTeamControlProjection = {
        ...previous,
        unscheduled: (previous?.unscheduled || []).filter(entry => Number(entry.task?.id) !== taskId)
    };
    button.disabled = true;
    renderBoard();
    const result = await apiScheduleTask(taskId, { schedule: { date, slot, durationMinutes }, sourceSurface: 'task_page' });
    if (!result?.success) {
        taskTeamControlProjection = previous;
        renderBoard();
        showNotification(result?.error || 'Не вдалося запланувати задачу; зміни відкочено', 'error');
        return;
    }
    showNotification((result.proposals || []).length ? 'Слот зайнятий: збережено пропозицію часу' : 'Задачу заплановано', (result.proposals || []).length ? 'info' : 'success');
    await loadTaskTeamControl();
}
function renderSimpleTaskView(container, view, predicate, emptyText) {
    const baseTasks = allTasks.filter(predicate);
    const tasks = sortTasksForDisplay(applyAssistantTaskFilter(filterByCategory(baseTasks)));
    if (!tasks.length) {
        container.innerHTML = taskEmptyState(view, baseTasks.length) || `<div class="empty-state">${escapeHtml(emptyText)}</div>`;
        return;
    }
    container.innerHTML = tasks.map(t => renderTaskCard(t)).join('');
}

// ==========================================
// VIEW: KANBAN
// ==========================================

function renderKanbanColumn(status, label, tasks, baseCount) {
    const cards = tasks.length
        ? tasks.map(t => renderTaskCard(t)).join('')
        : taskEmptyState('board', baseCount, label);
    return `
            <div class="kanban-col" data-kanban-status="${escapeHtml(status)}" aria-label="${escapeHtml(label)}">
                <div class="kanban-col-header">
                    ${escapeHtml(label)} <span class="kanban-col-count">${tasks.length}</span>
                </div>
                <div class="kanban-drop-zone" data-kanban-status="${escapeHtml(status)}">
                    ${cards}
                </div>
            </div>`;
}

function renderKanbanView(container) {
    const baseTasks = allTasks.filter(t => t.status !== 'archived' && t.status !== 'cancelled');
    let tasks = applyAssistantTaskFilter(filterByCategory(baseTasks));

    const todo = sortTasksForDisplay(tasks.filter(t => t.status === 'todo'));
    const inProgress = sortTasksForDisplay(tasks.filter(t => t.status === 'in_progress'));
    const done = sortTasksForDisplay(tasks.filter(t => t.status === 'done'));

    container.innerHTML = `
        <div class="kanban">
            ${renderKanbanColumn('todo', 'До виконання', todo, baseTasks.filter(t => t.status === 'todo').length)}
            ${renderKanbanColumn('in_progress', 'В роботі', inProgress, baseTasks.filter(t => t.status === 'in_progress').length)}
            ${renderKanbanColumn('done', 'Готово', done, baseTasks.filter(t => t.status === 'done').length)}
        </div>`;
}

// ==========================================
// VIEW: ARCHIVE (v40.5)
// ==========================================
function renderArchiveView(container) {
    const baseArchived = allTasks.filter(isTaskInArchive);
    const archived = filterByCategory(baseArchived);
    const total = Number(taskPagination?.total || archived.length || 0);
    const modeLabels = {
        hide: 'Робочий архів',
        only: 'Системний архів',
        include: 'Увесь архів'
    };
    const modeDescriptions = {
        hide: 'Задачі, які архівували люди. Те, що система прибрала автоматично, тут приховано.',
        only: 'Задачі, які система створила або прибрала в архів автоматично. Вони збережені для перевірки й не змішуються з робочим архівом.',
        include: 'Об’єднаний перегляд робочого та системного архіву для повної перевірки історії.'
    };
    const modeCountLabels = {
        hide: 'поточний робочий архів',
        only: 'поточний системний архів',
        include: 'поточний увесь архів'
    };
    const archiveControls = `
        <div class="task-archive-controls" aria-label="Режими архіву задач">
            <div class="task-archive-summary">
                <span class="task-archive-summary-icon" aria-hidden="true">📦</span>
                <div>
                    <strong>${escapeHtml(modeLabels[taskArchiveSystemMode] || modeLabels.hide)}: ${total}</strong>
                    <p>${escapeHtml(modeDescriptions[taskArchiveSystemMode] || modeDescriptions.hide)}</p>
                </div>
            </div>
            <div class="task-archive-mode-help" role="note">
                <span><b>Робочий архів</b> — задачі, які архівували люди.</span>
                <span><b>Системний архів</b> — створені або прибрані системою автоматично.</span>
                <span><b>Увесь архів</b> — обидва разом.</span>
            </div>
            <div class="task-archive-mode-buttons" role="group" aria-label="Перемкнути режим архіву">
                ${['hide','only','include'].map(mode => {
                    const isActive = taskArchiveSystemMode === mode;
                    return `
                    <button type="button"
                            class="btn-secondary task-archive-mode-button"
                            data-task-archive-system-mode="${mode}"
                            aria-pressed="${isActive ? 'true' : 'false'}"
                            ${isActive ? 'disabled aria-disabled="true"' : ''}>
                        <span>${escapeHtml(modeLabels[mode])}</span>
                        ${isActive ? `<small>${total} · ${escapeHtml(modeCountLabels[mode])}</small>` : ''}
                    </button>
                `;
                }).join('')}
            </div>
        </div>`;
    if (!archived.length) {
        container.innerHTML = archiveControls + taskEmptyState('archive', total);
        return;
    }
    container.innerHTML = archiveControls +
        archived.map(t => {
            const bookingReasons = {
                booking_rule_expired: 'Строк минув без підтвердження',
                booking_rule_missed: 'Пропущено створення',
                booking_rule_confirmation_unknown: 'Потрібна звірка часу підтвердження',
                booking_rule_late_confirmation: 'Підтверджено після події',
                booking_rule_merged: 'Об’єднано з іншою задачею',
                booking_rule_completed: 'Підготовку підтверджено',
                booking_rule_cancelled: 'Бронювання скасовано',
                booking_rule_no_longer_applies: 'Умови правила змінилися'
            };
            const archiveReason = t.archiveReason || t.archive_reason;
            const operational = (t.sourceModule || t.source_module) === 'booking_task_rules' || archiveReason === 'booking_rule_merged';
            const reviewed = (t.controlMeta || t.control_meta)?.bookingRule?.review;
            const reason = bookingReasons[archiveReason] || (archiveReason === 'auto_expired' ? 'Прострочена' : ['auto_duplicate', 'auto_duplicate_v2'].includes(archiveReason) ? 'Дублікат' : archiveReason || 'Архів');
            const readyAt = operational && t.deadline ? new Date(t.deadline) : null;
            const readiness = readyAt && Number.isFinite(readyAt.getTime())
                ? readyAt.toLocaleString('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' }) : '';
            const archiveClass = operational && t.status !== 'done' ? 'task-card task-archive-exception' : 'task-card status-done';
            return `<div class="${archiveClass}" data-task-id="${t.id}">
                <div class="task-card-title">${escapeHtml(t.title)}</div>
                <div class="task-card-meta">
                    <span class="${operational ? 'task-archive-outcome' : ''}">📦 ${escapeHtml(reason)}</span>
                    ${archiveReason === 'booking_rule_merged' && t.duplicateOfTaskId ? `<span>Основна задача №${escapeHtml(t.duplicateOfTaskId)}</span>` : ''}
                    ${readiness ? `<span>Готовність · ${escapeHtml(readiness)}</span>` : ''}
                    ${archiveReason === 'booking_rule_expired' ? `<span>${reviewed ? 'Перевірено' : 'Потребує перевірки'}</span>` : ''}
                    ${t.date ? `<span>${formatDateShort(t.date)}</span>` : ''}
                    ${t.archived_at ? `<span>Архів: ${new Date(t.archived_at).toLocaleDateString('uk-UA')}</span>` : ''}
                </div>
                <div class="task-card-actions">
                    ${operational
                        ? `<button class="btn-status" data-task-action="open-detail" data-task-id="${t.id}">Відкрити результат</button>`
                        : `<button class="btn-status" data-task-action="restore" data-task-id="${t.id}" style="background:var(--primary);color:#fff">🔄 Відновити</button>`}
                </div>
            </div>`;
        }).join('');
}

async function restoreTask(taskId) {
    const id = Number(taskId);
    // The bulk restore action is the only server path that may reopen an archived task.
    const result = await apiBulkTasks([id], 'restore');
    const item = (result?.results || []).find(entry => Number(entry.id) === id);
    if (result?.success && item?.ok) {
        showNotification('Задачу відновлено', 'success');
        await loadAllTasks();
        return;
    }
    showNotification(item?.error || result?.error || 'Не вдалося відновити задачу', 'error');
}

// ==========================================
// HEALTH BADGE (v40.5)
// ==========================================
function getHealthBadge(score) {
    if (score === undefined || score === null) return '';
    if (score > 70) return '';
    if (score > 40) return '<span style="color:#f97316;font-size:10px;margin-left:4px" title="Потребує уваги">⚠️</span>';
    if (score > 0) return '<span style="color:#ef4444;font-size:10px;margin-left:4px" title="Критично">🔴</span>';
    return '<span style="color:#6b7280;font-size:10px;margin-left:4px" title="Архівована">📦</span>';
}

// ==========================================
// TASK CARD
// ==========================================

function taskControlMeta(task = {}) {
    const value = task.controlMeta || task.control_meta || {};
    if (!value) return {};
    if (typeof value === 'object') return value;
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function taskAllowsReschedule(task = {}) {
    const meta = taskControlMeta(task);
    const explicitFalse = value => value === false || value === 'false' || value === '0' || value === 0 || value === 'off' || value === 'no';
    return !explicitFalse(task.canReschedule)
        && !explicitFalse(task.allowReschedule)
        && !explicitFalse(meta.canReschedule)
        && !explicitFalse(meta.allowReschedule)
        && !explicitFalse(meta.rescheduleAllowed);
}

function renderTaskRescheduleMenu(taskId) {
    const id = Number(taskId || 0);
    if (!id) return '';
    const options = [
        ['tomorrow', 'Завтра'],
        ['day_after', 'Післязавтра'],
        ['custom', 'Обрати дату']
    ];
    return `<div class="task-reschedule-menu" role="menu" hidden>
        ${options.map(([option, label]) => `<button type="button" role="menuitem" data-task-action="reschedule-overdue" data-task-id="${id}" data-reschedule-option="${option}">${escapeHtml(label)}</button>`).join('')}
    </div>`;
}

function renderTaskDeadlineBadge(task = {}) {
    const period = window.TaskUiShared.taskPeriodLabel(task);
    if (period) return `<span class="task-card-deadline ${isOverdueTask(task) ? 'deadline-overdue' : 'deadline-ok'}">${escapeHtml(period)}</span>`;
    if (!task.deadline) return '';
    const dl = new Date(task.deadline);
    if (Number.isNaN(dl.getTime())) return '';
    const now = new Date();
    const diffMin = (dl - now) / (1000 * 60);
    let dlClass = 'deadline-ok';
    if (diffMin < 0) dlClass = 'deadline-overdue';
    else if (diffMin < 60) dlClass = 'deadline-soon';
    const taskId = Number(task.id || 0);
    const canReschedule = taskAllowsReschedule(task);
    if (diffMin < 0 && taskId) {
        const dlDate = dl.toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric' });
        return `<span class="task-overdue-wrap">
            <button type="button" class="task-card-deadline ${dlClass} task-overdue-trigger" data-task-action="reschedule-overdue-menu" data-task-id="${taskId}" aria-haspopup="menu" aria-expanded="false" ${canReschedule ? '' : 'disabled'} title="${canReschedule ? 'Перенести прострочену задачу' : 'Перенесення вимкнено для цієї задачі'}">Прострочено · ${escapeHtml(dlDate)}</button>
            ${canReschedule ? renderTaskRescheduleMenu(taskId) : ''}
        </span>`;
    }
    const dlTime = dl.toLocaleTimeString('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' });
    const dlDate = dl.toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit' });
    return `<span class="task-card-deadline ${dlClass}">${dlDate} ${dlTime}</span>`;
}

function renderTaskRowMoreAction(taskId = 0) {
    const id = Number(taskId || 0);
    if (!id) return '';
    return `<button type="button" class="task-row-more" data-task-action="more" data-task-id="${id}" aria-haspopup="dialog" aria-label="Більше дій">...</button>`;
}

function taskHasFixedSchedule(task = {}) {
    return Boolean(taskScheduleStart(task) || task.scheduledStartAt || task.scheduled_start_at || task.schedule?.startAt);
}

async function apiPutTaskPartial(taskId, patch = {}) {
    const id = Number(taskId || 0);
    if (!id) return { success: false, error: 'Invalid task id' };
    const task = allTasks.find(item => Number(item.id) === id) || {};
    const body = {
        title: task.title || 'Без назви',
        ...(task.version !== undefined ? { version: task.version } : {}),
        ...patch
    };
    const response = await taskApiFetchWithAuth(`/api/tasks/${id}`, {
        method: 'PUT',
        headers: getAuthHeaders(),
        body: JSON.stringify(body)
    }).catch(() => null);
    if (!response) return { success: false, error: 'Task update failed' };
    if (handleAuthError(response)) return null;
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return { success: false, error: payload.error || payload.message || `Task update failed (${response.status})` };
    return payload;
}

function taskRowMoveTargets(task = {}) {
    const taskId = Number(task.id || 0);
    const canReschedule = taskAllowsReschedule(task) && taskId > 0;
    const hasFixedSchedule = taskHasFixedSchedule(task);
    const today = getTodayStr();
    const taskDate = taskScheduleDate(task);
    return [
        { id: 'today', label: 'Сьогодні', detail: 'перенести в поточний день', enabled: canReschedule && taskDate !== today },
        { id: 'tomorrow', label: 'Завтра', detail: 'перепланувати дедлайн', enabled: canReschedule },
        { id: 'snooze_hour', label: 'Відкласти... +1 год', detail: 'через наявний snooze', enabled: canReschedule },
        { id: 'snooze_custom', label: 'Відкласти... інша дата', detail: 'обрати дату вручну', enabled: canReschedule },
        { id: 'no_date', label: 'Без дати', detail: hasFixedSchedule ? 'недоступно для задачі зі слотом' : 'прибрати дату і дедлайн', enabled: canReschedule && !hasFixedSchedule },
        { id: 'waiting', label: 'Чекаю', detail: 'перевести в очікування', enabled: !isWaitingTask(task) },
        { id: 'open', label: 'Відкрити деталі', detail: 'повна форма задачі', enabled: true }
    ];
}

function renderTaskRowMenuItems(task = {}) {
    const taskId = Number(task.id || 0);
    if (currentView === 'team') {
        return window.TaskUI?.renderMenuItems([
            ...(task.actionPermissions?.canReschedule ? [{ label: 'Перенести', attrs: { 'data-task-action': 'move-target', 'data-task-move-target': 'snooze_custom', 'data-task-id': taskId } }] : []),
            ...(task.actionPermissions?.canMutate ? [{ label: 'Редагувати', attrs: { 'data-task-action': 'edit-detail', 'data-task-id': taskId } }] : [])
        ]) || '';
    }
    const moveItems = taskRowMoveTargets(task).map(target => ({
        label: target.label,
        detail: target.detail,
        disabled: target.enabled === false,
        tone: target.id === 'today' ? 'primary' : '',
        attrs: {
            'data-task-action': target.id === 'open' ? 'open-detail' : 'move-target',
            'data-task-move-target': target.id,
            'data-task-id': taskId
        }
    }));
    const scheduleItems = TASK_SCHEDULE_SLOTS.map(slot => ({
        label: `Запланувати: ${slot.label}`,
        detail: 'швидкий слот дня',
        attrs: {
            'data-task-action': 'schedule',
            'data-task-id': taskId,
            'data-schedule-slot-action': slot.key
        }
    }));
    const priorityItems = TASK_PRIORITY_OPTIONS.map(item => ({
        label: `Пріоритет: ${item.label}`,
        detail: 'оновити без відкриття деталей',
        attrs: {
            'data-task-action': 'priority-menu',
            'data-task-id': taskId,
            'data-priority': item.value
        }
    }));
    const deleteDecision = taskCapabilityDecision('delete', userPermissions?.canDeleteTasks === true);
    const destructiveItems = [{
        label: '\u0412\u0438\u0434\u0430\u043b\u0438\u0442\u0438 \u0437\u0430\u0434\u0430\u0447\u0443',
        detail: deleteDecision.allowed ? '\u043d\u0435\u0437\u0432\u043e\u0440\u043e\u0442\u043d\u0430 \u0434\u0456\u044f' : taskPermissionReasonLabel(deleteDecision.reasonCode),
        tone: 'danger',
        disabled: !deleteDecision.allowed,
        attrs: { 'data-task-action': 'delete', 'data-task-id': taskId }
    }];
    return window.TaskUI?.renderMenuItems([
        ...moveItems,
        ...scheduleItems,
        ...priorityItems,
        ...destructiveItems
    ]) || '';
}

function openTaskRowActionMenu(button) {
    const taskId = Number(button?.dataset?.taskId || 0);
    const task = allTasks.find(item => Number(item.id) === taskId) || {};
    if (!taskId || !window.TaskUI?.openActionMenu) {
        if (taskId) openTaskDetail(taskId);
        return;
    }
    const root = window.TaskUI.openActionMenu(button, renderTaskRowMenuItems(task), { title: 'Дії задачі' });
    root?.querySelectorAll('[data-task-action]').forEach(actionButton => {
        actionButton.addEventListener('click', async event => {
            event.preventDefault();
            event.stopPropagation();
            window.TaskUI?.closeActionMenu?.();
            await handleTaskActionButton(actionButton);
        });
    });
}

function renderTaskCard(task) {
    const priority = normalizeTaskPriorityValue(task.priority);
    const t = { ...task, priority };
    const cat = t.category || 'admin';
    const catInfo = getCategoryConfig(cat);
    const subInfo = getSubcategoryConfig(cat, t.subcategory);
    const taxoLabel = subInfo ? `${catInfo.label} / ${subInfo.label}` : catInfo.label;
    const nextStatus = STATUS_CYCLE[t.status] || 'todo';
    const nextLabel = STATUS_LABELS[nextStatus];
    const priorityIcon = PRIORITY_ICONS[t.priority] || '';

    const btnClass = nextStatus === 'done' ? 'btn-done' :
                     nextStatus === 'in_progress' ? 'btn-progress' : '';

    // v10.0: Task type badge
    const taskType = t.task_type || 'human';
    const typeBadge = `<span class="badge-type badge-${taskType}">${taskType === 'bot' ? 'Бот' : 'Людина'}</span>`;
    const reminderBadge = (t.remindAt || t.remind_at || t.snoozedUntil || t.snoozed_until)
        ? '<span class="task-os-badge reminder">Нагадування</span>'
        : '';
    const packStatus = t.packStatus || t.pack_status || '';
    const packBadge = packStatus ? `<span class="task-os-badge pack-status">${escapeHtml(getPackStatusLabel(packStatus))}</span>` : '';
    const blockedCount = Number(t.openDependencyCount || t.open_dependency_count || 0);
    const blockedTitles = t.blockedByTitles || t.blocked_by_titles || '';
    const blockedBadge = blockedCount ? `<span class="task-os-badge blocked" title="Чекає завершення: ${escapeHtml(blockedTitles)}">Блокерів: ${blockedCount}</span>` : '';
    const ownerRole = t.ownerRole || t.owner_role || '';
    const ownerRoleBadge = ownerRole ? `<span class="task-os-badge owner-role">${escapeHtml(ownerRole)}</span>` : '';
    const controlMode = t.controlMode || t.control_mode || 'normal';
    const criticalReason = t.criticalReason || t.critical_reason || '';
    const controlBadge = controlMode === 'special_control'
        ? `<span class="task-os-badge special-control" title="${escapeHtml(criticalReason || 'Особливий контроль')}">Особливий контроль</span>`
        : '';

    // v10.0: Deadline display
    const deadlineHtml = renderTaskDeadlineBadge(t);

    // v10.0: Escalation indicator
    const escLevel = t.escalation_level || 0;
    const escHtml = escLevel > 0 ? `<span class="escalation-dot escalation-${escLevel}" title="Ескалація: рівень ${escLevel}"></span>` : '';

    const assignment = getTaskAssignmentView(t);
    const ownerHtml = `<span class="task-assignment-badge task-assignment-${escapeHtml(assignment.tone)}" title="${escapeHtml(assignment.title)}"><span class="task-assignment-dot" aria-hidden="true"></span>${escapeHtml(assignment.label)}</span>${taskOwnerWriteHtml(t)}`;
    const selfPersonal = isSelfCreatedPersonalTask(t);
    const selfPersonalAttrs = selfPersonal ? ' data-self-personal="true"' : '';
    const intelHtml = renderTaskIntelligence(t);
    const completedTime = formatTaskCompletedTime(t);
    const completedHtml = t.status === 'done'
        ? `<span class="task-completed-badge">Виконано${completedTime ? ` · ${escapeHtml(completedTime)}` : ''}</span>`
        : '';
    const deferred = isDeferredTask(t);
    const deferredHtml = renderTaskDeferredBadge(t);
    const isKanbanCard = currentView === 'board' && KANBAN_STATUSES.includes(t.status);
    const isKanbanSaving = kanbanSavingTaskIds.has(Number(t.id));
    const isAiCreated = window.TaskUiShared?.isAiTask?.(t) === true;
    const aiCreatedMarker = isAiCreated ? '<span class="task-ai-created-marker" aria-label="Створено з допомогою AI">✨ AI</span>' : '';
    const kanbanAttrs = isKanbanCard
        ? ` draggable="true" data-kanban-card="true" data-status="${escapeHtml(t.status)}" aria-grabbed="false"`
        : ` data-status="${escapeHtml(t.status || '')}"`;

    return `
    <div class="task-card ${isKanbanCard ? '' : 'task-work-row'} cat-${cat} priority-${t.priority} ${t.status === 'done' ? 'status-done' : ''} ${blockedCount ? 'is-blocked' : ''} ${selfPersonal ? 'is-self-personal' : ''} ${isKanbanSaving ? 'is-kanban-saving' : ''} ${isAiCreated ? 'is-ai-created' : ''}" data-task-open="true" role="button" tabindex="0" data-task-id="${t.id}" data-priority="${escapeHtml(t.priority || 'normal')}" data-subcategory="${escapeHtml(t.subcategory || '')}" data-pack-id="${escapeHtml(t.packId || t.pack_id || '')}"${isAiCreated ? ' data-ai-created="true" aria-label="Задача створена з допомогою AI"' : ''}${selfPersonalAttrs}${kanbanAttrs}>
        ${canUseBulkTaskSelection() ? `<label class="task-checkbox-wrap">
            <input type="checkbox" class="task-bulk-cb" data-id="${t.id}" aria-label="Вибрати задачу"${bulkSelectedTaskIds.has(Number(t.id)) ? ' checked' : ''}>
        </label>` : '<span class="task-checkbox-wrap" aria-hidden="true"></span>'}
        <div class="task-card-title">${aiCreatedMarker}${escHtml}${priorityIcon ? priorityIcon + ' ' : ''}${escapeHtml(t.title)}${getHealthBadge(t.health_score)}</div>
        <div class="task-card-meta">
            ${t.viewerRoles?.length ? `<span>${escapeHtml(window.TaskUiShared.taskViewerRoleLabel(t))}</span>` : ''}
            ${typeBadge}
            ${taskModeBadge(t)}
            ${taskKindBadge(t)}
            ${reminderBadge}
            ${packBadge}
            ${blockedBadge}
            ${ownerRoleBadge}
            ${controlBadge}
            ${renderTaskSubstitution(t)}
            <span>${catInfo.icon} ${escapeHtml(taxoLabel)}</span>
            ${t.date ? `<span>${formatDateShort(t.date)}</span>` : ''}
            ${renderScheduleBadge(t)}
            ${deadlineHtml}
            ${deferredHtml}
            ${ownerHtml}
            ${completedHtml}
            ${intelHtml}
            ${t.type === 'recurring' ? '<span class="badge badge-normal">Повтор</span>' : ''}
            ${t.type === 'afisha' ? '<span class="badge badge-normal">Афіша</span>' : ''}
        </div>
        <div class="task-card-actions task-row-actions">
            <button class="task-row-primary ${btnClass}" data-task-action="status" data-task-id="${t.id}" data-next-status="${nextStatus}">${STATUS_ICONS[nextStatus]} ${nextLabel}</button>
            ${renderTaskRowMoreAction(t.id)}
        </div>
    </div>`;
}

// ==========================================
// TASK ACTIONS
// ==========================================

function getTaskScopeLabel(scope = currentScopeFilter) {
    const labels = {
        all: 'Всі мої',
        work: 'Робочі',
        personal: 'Особисті',
        private: 'Приватні',
        waiting: 'Чекаю',
        idea: 'Ідеї'
    };
    return labels[scope] || labels.all;
}

function taskMatchesScopeFilter(task = {}, scope = currentScopeFilter) {
    switch (scope) {
        case 'work':
            return !window.TaskModePolicy.isPersonalTask(task);
        case 'personal':
            return window.TaskModePolicy.isPersonalTask(task);
        case 'private':
            return isPrivateTask(task);
        case 'waiting':
            return isWaitingTask(task);
        case 'idea':
            return isIdeaTask(task);
        case 'all':
        default:
            return true;
    }
}

function applyTaskScopeFilter(tasks = []) {
    if (currentScopeFilter === 'all') return tasks;
    return tasks.filter(task => taskMatchesScopeFilter(task));
}

async function _loadAssigneeDropdown() {
    try {
        _assigneeList = (await apiGetTaskOwners()).sort((a, b) => String(a.label || '').localeCompare(String(b.label || ''), 'uk'));
        _assigneeLoadFailed = false;
    } catch (err) {
        console.error('API getTaskOwners error:', err);
        // Tell once; every later list reload retries quietly until the names arrive.
        if (!_assigneeLoadFailed) showNotification('Не вдалося завантажити список виконавців. Спробуємо ще раз при наступному оновленні списку.', 'error');
        _assigneeLoadFailed = true;
    }
}

async function retryAssigneeDropdown() {
    if (!_assigneeLoadFailed) return;
    await _loadAssigneeDropdown();
    if (!_assigneeLoadFailed) renderTaskCenterQueryControls();
}

function setTaskActionBusy(button, busy) {
    if (!button) return;
    button.disabled = busy;
    button.setAttribute('aria-busy', busy ? 'true' : 'false');
}

async function runTaskAction(button, action) {
    if (!button || button.disabled) return;
    setTaskActionBusy(button, true);
    try {
        await action();
    } finally {
        if (button.isConnected) setTaskActionBusy(button, false);
    }
}

function closeTaskRescheduleMenus(exceptWrap = null) {
    document.querySelectorAll('.task-overdue-wrap.is-open').forEach(wrap => {
        if (exceptWrap && wrap === exceptWrap) return;
        wrap.classList.remove('is-open');
        wrap.querySelectorAll('.task-overdue-trigger[aria-expanded="true"]').forEach(btn => btn.setAttribute('aria-expanded', 'false'));
        wrap.querySelectorAll('.task-reschedule-menu').forEach(menu => { menu.hidden = true; });
    });
}

function toggleTaskRescheduleMenu(button) {
    const wrap = button.closest('.task-overdue-wrap');
    const menu = wrap?.querySelector('.task-reschedule-menu');
    if (!wrap || !menu) return;
    const willOpen = menu.hidden;
    closeTaskRescheduleMenus(wrap);
    wrap.classList.toggle('is-open', willOpen);
    menu.hidden = !willOpen;
    button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen) menu.querySelector('button:not(:disabled)')?.focus();
}

async function rescheduleOverdueTask(taskId, option = 'tomorrow') {
    const id = Number(taskId || 0);
    if (!id) return;
    let dateText = '';
    if (option === 'day_after') {
        dateText = getDateOffsetStr(2);
    } else if (option === 'custom') {
        dateText = typeof promptModal === 'function'
            ? await promptModal('Нова дата для задачі:', { inputType: 'date', defaultValue: getDateOffsetStr(1) })
            : null;
    } else {
        dateText = getDateOffsetStr(1);
    }
    if (!dateText) return;
    const result = await apiRescheduleTask(id, {
        ...reschedulePayloadForDate(id, dateText),
        sourceSurface: 'task_page_overdue_badge'
    });
    if (result?.success) {
        closeTaskRescheduleMenus();
        showNotification(`Задачу перенесено на ${dateText}`, 'success');
        await loadAllTasks();
        return;
    }
    showNotification(result?.error || 'Не вдалося перенести задачу', 'error');
}

async function moveDeferredTaskToToday(taskId) {
    const id = Number(taskId || 0);
    if (!id) return;
    const result = await apiRescheduleTask(id, {
        ...reschedulePayloadForDate(id, getTodayStr()),
        sourceSurface: 'task_page_deferred_return'
    });
    if (result?.success) {
        showNotification('Задачу повернено на сьогодні', 'success');
        await loadAllTasks();
        return;
    }
    showNotification(result?.error || 'Не вдалося повернути задачу', 'error');
}

async function executeTaskMoveTarget(taskId, target) {
    const id = Number(taskId || 0);
    if (!id) return;
    if (target === 'today') {
        await moveDeferredTaskToToday(id);
        return;
    }
    if (target === 'tomorrow') {
        await rescheduleOverdueTask(id, 'tomorrow');
        return;
    }
    if (target === 'snooze_hour') {
        await snoozeTaskQuick(id, 60);
        return;
    }
    if (target === 'snooze_custom') {
        await rescheduleOverdueTask(id, 'custom');
        return;
    }
    if (target === 'waiting') {
        await markTaskWaiting(id);
        return;
    }
    if (target === 'no_date') {
        const result = await apiPutTaskPartial(id, {
            date: null,
            deadline: null,
            remind_at: null,
            snoozed_until: null,
            workflow_state: 'inbox'
        });
        if (result?.success) {
            notifyTaskWidgetsChanged({ action: 'task_no_date', taskId: id });
            showNotification('Дату задачі прибрано', 'success');
            await loadAllTasks();
            return;
        }
        showNotification(result?.error || 'Не вдалося прибрати дату задачі', 'error');
    }
}

async function handleTaskActionButton(button) {
    const taskId = Number(button.dataset.taskId || 0);
    const action = button.dataset.taskAction || '';
    if (!taskId || !action) return;
    if (action === 'more') {
        openTaskRowActionMenu(button);
        return;
    }
    if (action === 'open-detail' || action === 'edit-detail') {
        openTaskDetail(taskId, { mode: action === 'edit-detail' ? 'edit' : '' });
        return;
    }
    if (action === 'reschedule-overdue-menu') {
        toggleTaskRescheduleMenu(button);
        return;
    }
    await runTaskAction(button, async () => {
        if (action === 'status') await cycleStatus(taskId, button.dataset.nextStatus || 'done');
        if (action === 'move-target') await executeTaskMoveTarget(taskId, button.dataset.taskMoveTarget || '');
        if (action === 'waiting') await markTaskWaiting(taskId);
        if (action === 'schedule') await quickScheduleTask(taskId, button.dataset.scheduleSlotAction || quickScheduleSlot);
        if (action === 'snooze') await snoozeTaskQuick(taskId, Number(button.dataset.minutes || 60));
        if (action === 'move-today') await moveDeferredTaskToToday(taskId);
        if (action === 'reschedule-overdue') await rescheduleOverdueTask(taskId, button.dataset.rescheduleOption || 'tomorrow');
        if (action === 'priority-menu') {
            const priority = normalizeTaskPriorityValue(button.dataset.priority);
            const result = await apiPatchTaskPriority(taskId, priority);
            const mutation = normalizeTaskMutationResult(result, 'Не вдалося змінити пріоритет');
            if (mutation.success) {
                allTasks = allTasks.map(item => Number(item.id) === taskId ? { ...item, ...(result.task || {}), priority } : item);
                applyTaskPriorityVisualState(taskId, priority);
                notifyTaskWidgetsChanged({ action: 'task_priority', taskId, priority });
                showNotification('Пріоритет оновлено', 'success');
                await loadAllTasks();
            } else {
                showNotification(mutation.error, 'error');
            }
        }
        if (action === 'delete') await deleteTask(taskId);
        if (action === 'restore') await restoreTask(taskId);
    });
}

function clearKanbanDropTargets(board = document.getElementById('boardContent')) {
    if (!board) return;
    board.querySelectorAll('.kanban-col.is-drop-target, .kanban-col.is-drop-invalid').forEach(col => {
        col.classList.remove('is-drop-target', 'is-drop-invalid');
    });
}

function getKanbanDropColumn(target, board) {
    const col = target?.closest?.('.kanban-col[data-kanban-status], .kanban-drop-zone[data-kanban-status]');
    if (!col || !board?.contains(col)) return null;
    return col.closest('.kanban-col[data-kanban-status]') || col;
}

function setKanbanDraggingCard(card, dragging) {
    if (!card) return;
    card.classList.toggle('is-dragging', Boolean(dragging));
    card.setAttribute('aria-grabbed', dragging ? 'true' : 'false');
    document.body.classList.toggle('tasks-kanban-dragging', Boolean(dragging));
}

function workflowForKanbanStatus(status) {
    if (status === 'done') return 'done';
    if (status === 'in_progress') return 'in_progress';
    return 'todo';
}

function taskSnapshotForRollback(task) {
    return task ? { ...task } : null;
}

function applyKanbanTaskStatus(taskId, status, persistedTask = null) {
    allTasks = allTasks.map(task => {
        if (Number(task.id) !== Number(taskId)) return task;
        const workflow = workflowForKanbanStatus(status);
        const base = persistedTask ? { ...task, ...persistedTask } : { ...task };
        return {
            ...base,
            status,
            workflow_state: workflow,
            workflowState: workflow,
            completed_at: status === 'done' ? (base.completed_at || base.completedAt || new Date().toISOString()) : null,
            completedAt: status === 'done' ? (base.completedAt || base.completed_at || new Date().toISOString()) : null
        };
    });
}

function restoreKanbanTaskSnapshot(snapshot) {
    if (!snapshot) return;
    allTasks = allTasks.map(task => Number(task.id) === Number(snapshot.id) ? snapshot : task);
}

async function moveTaskBetweenKanbanColumns(taskId, targetStatus) {
    if (!KANBAN_STATUSES.includes(targetStatus)) return;
    const task = allTasks.find(t => Number(t.id) === Number(taskId));
    if (!task) return;
    const sourceStatus = task.status || 'todo';
    if (sourceStatus === targetStatus) {
        showNotification('Задача вже в цій колонці', 'info');
        return;
    }

    const rollbackSnapshot = taskSnapshotForRollback(task);
    kanbanSavingTaskIds.add(Number(taskId));
    applyKanbanTaskStatus(taskId, targetStatus);
    renderBoard();

    const result = await apiPatchTaskStatus(taskId, targetStatus);
    kanbanSavingTaskIds.delete(Number(taskId));
    const mutation = normalizeTaskMutationResult(result, 'Не вдалося зберегти переміщення. Задачу повернуто назад.');

    if (mutation.success) {
        if (result.task) applyKanbanTaskStatus(taskId, result.task.status || targetStatus, result.task);
        showNotification(`Задачу переміщено: ${STATUS_LABELS[targetStatus] || targetStatus}`, 'success');
        await loadAllTasks();
        return;
    }

    restoreKanbanTaskSnapshot(rollbackSnapshot);
    renderBoard();
    showNotification(mutation.error || 'Не вдалося зберегти переміщення. Задачу повернуто назад.', 'error');
}

function setupTaskKanbanDragAndDrop(board) {
    if (!board || board.dataset.taskKanbanDndBound === 'true') return;
    board.dataset.taskKanbanDndBound = 'true';

    board.addEventListener('dragstart', (event) => {
        if (currentView !== 'board') return;
        if (event.target.closest('button, a, input, select, textarea, label, [data-task-action]')) {
            event.preventDefault();
            return;
        }
        const card = event.target.closest('.task-card[data-kanban-card="true"]');
        if (!card || !board.contains(card)) return;
        const taskId = Number(card.dataset.taskId || 0);
        const sourceStatus = card.dataset.status || '';
        if (!taskId || !KANBAN_STATUSES.includes(sourceStatus)) {
            event.preventDefault();
            return;
        }
        kanbanDragState = { taskId, sourceStatus };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(taskId));
        event.dataTransfer.setData('application/x-eventgenix-task', JSON.stringify(kanbanDragState));
        setKanbanDraggingCard(card, true);
    });

    board.addEventListener('dragover', (event) => {
        if (currentView !== 'board' || !kanbanDragState) return;
        const col = getKanbanDropColumn(event.target, board);
        if (!col) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        clearKanbanDropTargets(board);
        const targetStatus = col.dataset.kanbanStatus || '';
        col.classList.add(KANBAN_STATUSES.includes(targetStatus) ? 'is-drop-target' : 'is-drop-invalid');
    });

    board.addEventListener('dragleave', (event) => {
        const col = getKanbanDropColumn(event.target, board);
        if (!col || col.contains(event.relatedTarget)) return;
        col.classList.remove('is-drop-target', 'is-drop-invalid');
    });

    board.addEventListener('drop', async (event) => {
        if (currentView !== 'board' || !kanbanDragState) return;
        const col = getKanbanDropColumn(event.target, board);
        if (!col) return;
        event.preventDefault();
        const targetStatus = col.dataset.kanbanStatus || '';
        const taskId = Number(event.dataTransfer.getData('text/plain') || kanbanDragState.taskId || 0);
        clearKanbanDropTargets(board);
        lastKanbanDragEndedAt = Date.now();
        kanbanDragState = null;
        document.body.classList.remove('tasks-kanban-dragging');
        await moveTaskBetweenKanbanColumns(taskId, targetStatus);
    });

    board.addEventListener('dragend', (event) => {
        const card = event.target.closest('.task-card[data-kanban-card="true"]');
        setKanbanDraggingCard(card, false);
        clearKanbanDropTargets(board);
        kanbanDragState = null;
        lastKanbanDragEndedAt = Date.now();
    });
}

function setupTaskActionDelegation() {
    const board = document.getElementById('boardContent');
    if (!board || board.dataset.taskActionDelegationBound === 'true') return;
    board.dataset.taskActionDelegationBound = 'true';
    setupTaskKanbanDragAndDrop(board);
    if (!document.body.dataset.taskRescheduleMenuBound) {
        document.body.dataset.taskRescheduleMenuBound = 'true';
        document.addEventListener('click', event => {
            if (!event.target.closest('.task-overdue-wrap')) closeTaskRescheduleMenus();
        });
        document.addEventListener('keydown', event => {
            const wrap = event.target.closest?.('.task-overdue-wrap.is-open');
            if (!wrap) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                wrap.querySelector('.task-overdue-trigger')?.focus();
                closeTaskRescheduleMenus();
                return;
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            const items = [...wrap.querySelectorAll('.task-reschedule-menu button:not(:disabled)')];
            if (!items.length) return;
            event.preventDefault();
            const index = items.indexOf(event.target);
            const last = items.length - 1;
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
                : event.key === 'ArrowDown' ? (index + 1) % items.length
                : index <= 0 ? last : index - 1;
            items[next].focus();
        });
        document.addEventListener('focusin', event => {
            closeTaskRescheduleMenus(event.target.closest?.('.task-overdue-wrap'));
        });
    }

    board.addEventListener('click', async (event) => {
        if (Date.now() - lastKanbanDragEndedAt < 300) {
            event.preventDefault();
            return;
        }
        const scheduleButton = event.target.closest('[data-task-team-schedule]');
        if (scheduleButton && board.contains(scheduleButton)) {
            event.preventDefault();
            await scheduleTaskFromTeamControl(scheduleButton);
            return;
        }
        const ownerButton = event.target.closest('[data-task-team-owner-open]');
        if (ownerButton && board.contains(ownerButton)) {
            updateTaskCenterQueryState({
                ownerUserId: ownerButton.dataset.taskTeamOwnerOpen,
                teamTasks: true,
                dateFrom: taskTeamControlRange?.from,
                dateTo: taskTeamControlRange?.to
            });
            board.querySelector('[data-task-team-heading]')?.focus();
            return;
        }        const closeTeamTasks = event.target.closest('[data-task-team-close]');
        if (closeTeamTasks && board.contains(closeTeamTasks)) {
            updateTaskCenterQueryState({ teamTasks: false });
            board.querySelector('[data-task-team-heading]')?.focus();
            return;
        }
        if (event.target.closest('[data-task-unscheduled-more]')) {
            taskPlanningUnscheduledLimit += 50;
            renderBoard();
            return;
        }
        const retryButton = event.target.closest('[data-task-retry]');
        if (retryButton && board.contains(retryButton)) {
            event.preventDefault();
            if (retryButton === document.activeElement) board.querySelector('[data-task-team-heading]')?.focus();
            await loadAllTasks();
            return;
        }
        const loadMoreButton = event.target.closest('[data-task-load-more]');
        if (loadMoreButton && board.contains(loadMoreButton)) {
            event.preventDefault();
            if (!taskPagination.loadingMore && taskPagination.hasMore) await loadAllTasks({ append: true });
            return;
        }
        const archiveSystemButton = event.target.closest('[data-task-archive-system-mode]');
        if (archiveSystemButton && board.contains(archiveSystemButton)) {
            event.preventDefault();
            const nextMode = String(archiveSystemButton.dataset.taskArchiveSystemMode || 'hide');
            taskArchiveSystemMode = ['hide', 'only', 'include'].includes(nextMode) ? nextMode : 'hide';
            await loadAllTasks();
            return;
        }
        const actionButton = event.target.closest('[data-task-action]');
        if (actionButton && board.contains(actionButton)) {
            event.preventDefault();
            event.stopPropagation();
            await handleTaskActionButton(actionButton);
            return;
        }
        if (event.target.closest('button, a, input, select, textarea, label')) return;
        const card = event.target.closest('[data-task-open="true"]');
        if (!card || !board.contains(card)) return;
        const taskId = Number(card.dataset.taskId || 0);
        if (taskId) openTaskDetail(taskId);
    });

    board.addEventListener('keydown', (event) => {
        if (!['Enter', ' '].includes(event.key)) return;
        if (event.target.closest('button, a, input, select, textarea')) return;
        const card = event.target.closest('[data-task-open="true"]');
        if (!card || !board.contains(card)) return;
        event.preventDefault();
        const taskId = Number(card.dataset.taskId || 0);
        if (taskId) openTaskDetail(taskId);
    });

    board.addEventListener('change', async (event) => {
        const teamFilter = event.target.closest('[data-task-team-filter]');
        if (teamFilter && board.contains(teamFilter)) {
            const field = teamFilter.dataset.taskTeamFilter;
            const key = { from: 'dateFrom', to: 'dateTo' }[field] || field;
            const value = teamFilter.value;
            updateTaskCenterQueryState({
                [key]: field === 'status' ? (value ? [value] : []) : value,
                ...(field === 'ownerUserId' && !value ? { teamTasks: false } : {})
            });
            return;
        }
        if (event.target.matches('[data-task-priority-select]')) {
            event.stopPropagation();
            await updateTaskPriorityQuick(event.target);
            return;
        }
        if (!event.target.matches('.task-bulk-cb')) return;
        const checkedId = Number(event.target.dataset.id);
        if (event.target.checked) bulkSelectedTaskIds.add(checkedId); else bulkSelectedTaskIds.delete(checkedId);
        updateBulkSelection();
    });
}

function setTaskCardBusy(taskId, busy) {
    document.querySelectorAll(`.task-card[data-task-id="${Number(taskId)}"]`).forEach(card => {
        card.classList.toggle('is-action-busy', busy);
        if (busy) card.setAttribute('aria-busy', 'true'); else card.removeAttribute('aria-busy');
        card.querySelectorAll('[data-task-action]').forEach(button => {
            if (busy) { button.dataset.lockedByAction = button.disabled ? 'kept' : 'set'; button.disabled = true; }
            else if (button.dataset.lockedByAction === 'set') button.disabled = false;
            if (!busy) delete button.dataset.lockedByAction;
        });
    });
}

function applyLocalTaskStatus(taskId, newStatus, serverTask = null) {
    const id = Number(taskId);
    allTasks = allTasks.map(item => Number(item.id) === id
        ? { ...item, ...(serverTask || {}), status: newStatus, workflow_state: newStatus, workflowState: newStatus }
        : item);
}

async function cycleStatus(taskId, newStatus) {
    const id = Number(taskId);
    if (taskActionLocks.has(id)) return;
    const currentTask = allTasks.find(t => Number(t.id) === id) || {};
    if (newStatus === 'done' && window.TaskUiShared.taskBanquetDepositRef(currentTask)) {
        openBanquetDepositTaskForCompletion(taskId);
        return;
    }
    taskActionLocks.add(id);
    setTaskCardBusy(id, true);
    try {
        const result = newStatus === 'done'
            ? await apiCompleteTask(taskId)
            : await apiPatchTaskStatus(taskId, newStatus);
        const mutation = normalizeTaskMutationResult(result, 'Помилка зміни статусу');
        // A second tap or a stale card: the task is already closed, so the goal is reached.
        const alreadyDone = newStatus === 'done' && result?.code === 'TASK_NOT_ACTIVE';
        if (mutation.success || alreadyDone) {
            if (newStatus === 'done' && !alreadyDone) window.SoundEngine?.playTask?.('task-complete');
            applyLocalTaskStatus(taskId, newStatus, mutation.success ? (result?.task || null) : null);
            notifyTaskWidgetsChanged({ action: 'task_status', taskId, status: newStatus });
            taskActionLocks.delete(id);
            renderBoardKeepingScroll();
            scheduleSilentTaskRefresh();
        } else {
            showNotification(mutation.error || 'Помилка зміни статусу', 'error');
        }
    } finally {
        taskActionLocks.delete(id);
        setTaskCardBusy(id, false);
    }
}

async function updateTaskPriorityQuick(select) {
    const taskId = Number(select.dataset.taskId || 0);
    const priority = normalizeTaskPriorityValue(select.value);
    const task = allTasks.find(t => Number(t.id) === taskId);
    const previous = normalizeTaskPriorityValue(task?.priority);
    setTaskPrioritySelectBusy(select, true);
    const result = await apiPatchTaskPriority(taskId, priority);
    setTaskPrioritySelectBusy(select, false);
    const mutation = normalizeTaskMutationResult(result, 'Не вдалося змінити пріоритет');
    if (mutation.success) {
        allTasks = allTasks.map(item => Number(item.id) === taskId ? { ...item, ...(result.task || {}), priority } : item);
        applyTaskPriorityVisualState(taskId, priority);
        showNotification('Пріоритет оновлено', 'success');
        notifyTaskWidgetsChanged({ action: 'task_priority', taskId, priority });
        renderBoard();
        return;
    }
    applyTaskPriorityVisualState(taskId, previous);
    setTaskPrioritySelectVisual(select, previous);
    showNotification(mutation.error || 'Не вдалося змінити пріоритет', 'error');
}

async function snoozeTaskQuick(event, taskId, minutes) {
    if (event && typeof event === 'object') {
        event.preventDefault?.();
        event.stopPropagation?.();
    } else {
        minutes = taskId;
        taskId = event;
    }
    const result = await apiSnoozeTask(taskId, minutes);
    if (result?.success) {
        await loadAllTasks();
        if (typeof showNotification === 'function') showNotification('Задачу відкладено', 'success');
        return;
    }
    showNotification(result?.error || 'Не вдалося відкласти задачу', 'error');
}

async function quickScheduleTask(event, taskId, slot) {
    if (event && typeof event === 'object') {
        event.preventDefault?.();
        event.stopPropagation?.();
    } else {
        slot = taskId;
        taskId = event;
    }
    const task = allTasks.find(t => Number(t.id) === Number(taskId)) || {};
    const date = taskScheduleDate(task) || getTodayStr();
    const duration = task.effortMinutes || task.effort_minutes || 30;
    const result = await apiScheduleTask(taskId, schedulePayloadFor(date, slot, duration));
    if (result?.success) {
        const proposal = (result.proposals || []).length || result.task?.scheduleStatus === 'proposal';
        showNotification(proposal ? 'Слот зайнятий: збережено пропозицію часу' : 'Задачу заплановано', proposal ? 'info' : 'success');
        await loadAllTasks();
        return;
    }
    showNotification(result?.error || 'Не вдалося запланувати задачу', 'error');
}
window.quickScheduleTask = quickScheduleTask;

async function markTaskWaiting(event, taskId) {
    if (event && typeof event === 'object') {
        event.preventDefault?.();
        event.stopPropagation?.();
    } else {
        taskId = event;
    }
    const task = allTasks.find(t => Number(t.id) === Number(taskId));
    if (!task) return;
    const response = await taskApiFetchWithAuth(`/api/tasks/${taskId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            title: task.title,
            version: task.version,
            workflow_state: 'waiting',
            task_kind: taskKind(task) === 'action' ? 'waiting' : taskKind(task)
        })
    }).catch(() => null);
    const result = response
        ? await readTaskMutation(response, 'Не вдалося перенести задачу у «Чекаю»')
        : taskMutationOfflineFailure(null, 'Немає звʼязку з сервером. Перевірте інтернет і спробуйте ще раз.');
    if (result.success) {
        await loadAllTasks();
        if (typeof showNotification === 'function') showNotification('Перенесено у “Чекаю”', 'success');
        return;
    }
    showNotification(result.error, 'error');
}

async function deleteTask(eventOrTaskId, maybeTaskId) {
    let taskId = eventOrTaskId;
    if (eventOrTaskId && typeof eventOrTaskId === 'object') {
        eventOrTaskId.preventDefault?.();
        eventOrTaskId.stopPropagation?.();
        taskId = maybeTaskId;
    }
    if (!taskCapabilityAllowed('delete', userPermissions?.canDeleteTasks === true)) {
        showNotification(taskCapabilityReason('delete', false), 'error');
        return;
    }
    clearBulkSelection();
    if (!await confirmModal('Видалити цю задачу?', { type: 'danger', okText: 'Видалити' })) return;
    const result = await apiDeleteTask(taskId);
    if (result && result.success) {
        allTasks = allTasks.filter(t => t.id !== taskId);
        renderBoard();
        showNotification('Задачу видалено', 'success');
    } else {
        showNotification(result?.error || 'Не вдалося видалити задачу', 'error');
    }
}

// ==========================================
// TEMPLATES
// ==========================================

let listedTemplates = [];
let editingTemplate = null;
let templateBaseline = '';

function taskTemplateFormState() {
    return JSON.stringify(['Title', 'Pattern', 'Days', 'Category', 'Subcategory', 'Priority', 'AssignedTo']
        .map(key => document.getElementById('tpl' + key)?.value ?? ''));
}

// Expose only the dirty flag to navigation, never the contents of the draft.
function hasUnsavedTaskTemplate() {
    return Boolean(templateBaseline && document.getElementById('tplTitle')
        && taskTemplateFormState() !== templateBaseline);
}
let templateLoadId = 0;

async function loadTemplates() {
    const grid = document.getElementById('templatesList');
    const status = document.getElementById('templatesStatus');
    const retry = document.getElementById('retryTemplatesBtn');
    const loadId = ++templateLoadId;
    grid.setAttribute('aria-busy', 'true');
    status.hidden = false;
    status.textContent = 'Завантажуємо шаблони…';
    retry.hidden = true;
    try {
        const templates = await apiGetTemplates();
        if (loadId !== templateLoadId) return;
        listedTemplates = templates;
        renderTemplates(templates);
        status.hidden = true;
    } catch (error) {
        if (loadId !== templateLoadId) return;
        listedTemplates = [];
        grid.replaceChildren();
        status.textContent = error.message.startsWith('Сервер повернув') ? error.message : 'Не вдалося завантажити шаблони.';
        retry.hidden = false;
    } finally {
        if (loadId === templateLoadId) grid.setAttribute('aria-busy', 'false');
    }
}

function renderTemplates(templates) {
    const grid = document.getElementById('templatesList');

    if (templates.length === 0) {
        grid.innerHTML = '<div class="empty-state">Немає шаблонів. Додайте перший!</div>';
        return;
    }

    grid.innerHTML = templates.map(t => {
        const pattern = escapeHtml(PATTERN_LABELS[t.recurrencePattern] || t.recurrencePattern || '');
        const days = t.recurrenceDays ? ` (${escapeHtml(t.recurrenceDays)})` : '';
        const taxoLabel = getTaxonomyLabel(t.category || 'admin', t.subcategory);

        return `
        <div class="task-card cat-${escapeHtml(t.category || 'admin')}">
            <div class="task-card-title">${escapeHtml(t.title)}</div>
            <div class="task-card-meta">
                <span>${escapeHtml(taxoLabel)}</span>
                ${t.defaultTaskKind === 'checklist' ? '<span class="task-os-badge checklist">Чеклист</span>' : ''}
                <span>${pattern}${days}</span>
                ${t.assignedTo ? `<span>${escapeHtml(t.assignedTo)}</span>` : ''}
                <span class="badge ${t.isActive ? 'badge-done' : 'badge-normal'}">${t.isActive ? 'Активний' : 'Пауза'}</span>
            </div>
            ${t.canManage === false ? '<div class="task-card-meta"><span>Змінює автор або керівник</span></div>' : `<div class="task-card-actions">
                <button type="button" class="btn-secondary" data-template-action="edit" data-id="${t.id}">Редагувати</button>
                <button type="button" class="btn-secondary" data-template-action="toggle" data-id="${t.id}">${t.isActive ? 'Призупинити' : 'Увімкнути'}</button>
                <button type="button" class="btn-delete" data-template-action="delete" data-id="${t.id}">Видалити</button>
            </div>`}
        </div>`;
    }).join('');
}

function setTemplateEdit(template, focus = true) {
    editingTemplate = template;
    const field = key => document.getElementById('tpl' + key);
    field('Title').value = template?.title || '';
    field('Pattern').value = template?.recurrencePattern || 'daily';
    field('Days').value = template?.recurrenceDays || '';
    field('Days').style.display = field('Pattern').value === 'custom' ? '' : 'none';
    field('Priority').value = template?.priority || 'normal';
    field('AssignedTo').value = template?.assignedTo || '';
    field('Category').value = template?.category || 'admin';
    syncSubcategorySelect('tplCategory', 'tplSubcategory', template?.subcategory);
    templateBaseline = taskTemplateFormState();
    document.getElementById('addTemplateBtn').textContent = template ? 'Зберегти зміни' : '+ Шаблон';
    document.getElementById('cancelTemplateEditBtn').hidden = !template;
    if (focus) field('Title').focus();
}

async function handleTemplateAction(event) {
    const button = event.target.closest('[data-template-action]');
    const template = listedTemplates.find(entry => entry.id === Number(button?.dataset.id));
    if (!template) return;
    if (button.dataset.templateAction === 'edit') return setTemplateEdit(template);
    button.disabled = true;
    try {
        if (button.dataset.templateAction === 'delete') return await deleteTemplate(template.id);
        const result = await apiSaveTemplate({ ...template, isActive: !template.isActive }, template.id);
        if (!result?.success) {
            showNotification(result?.error || 'Не вдалося змінити стан шаблону', 'error');
            return;
        }
        if (editingTemplate?.id === template.id) editingTemplate = result.template;
        showNotification(result.template.isActive ? 'Шаблон увімкнено' : 'Шаблон призупинено', 'success');
        await loadTemplates();
        document.querySelector(`[data-template-action="toggle"][data-id="${template.id}"]`)?.focus();
    } finally {
        button.disabled = false;
    }
}

async function addTemplate() {
    const title = document.getElementById('tplTitle')?.value.trim();
    if (!title) {
        showNotification('Введіть назву шаблону', 'error');
        return;
    }

    const recurrencePattern = document.getElementById('tplPattern')?.value;
    const recurrenceDays = document.getElementById('tplDays')?.value.trim() || null;
    const priority = document.getElementById('tplPriority')?.value;
    const assignedTo = document.getElementById('tplAssignedTo')?.value.trim() || null;
    const category = document.getElementById('tplCategory')?.value || 'admin';
    const subcategory = selectedSubcategoryFor(category, 'tplSubcategory');

    if (recurrencePattern === 'custom' && !recurrenceDays) {
        showNotification('Вкажіть дні для кастомного розкладу', 'error');
        return;
    }

    const savedTemplate = editingTemplate;
    const submit = document.getElementById('addTemplateBtn');
    submit.disabled = true;
    const result = await apiSaveTemplate({
        ...savedTemplate,
        title,
        recurrencePattern,
        recurrenceDays,
        priority,
        assignedTo,
        category,
        subcategory,
        defaultTaskKind: savedTemplate && savedTemplate.category === category ? savedTemplate.defaultTaskKind : category === 'checklist' ? 'checklist' : 'action',
        checklistTemplateKey: normalizeChecklistTemplateKey(category, subcategory)
    }, savedTemplate?.id);
    submit.disabled = false;
    if (result && result.success) {
        setTemplateEdit(null);
        showNotification(savedTemplate ? 'Зміни шаблону збережено' : 'Шаблон додано', 'success');
        await loadTemplates();
    } else {
        showNotification(result?.error || 'Не вдалося зберегти шаблон', 'error');
    }
}

async function deleteTemplate(templateId) {
    if (!await confirmModal('Видалити цей шаблон?', { type: 'danger', okText: 'Видалити' })) return;
    const result = await apiDeleteTemplate(templateId);
    if (result && result.success) {
        if (editingTemplate?.id === templateId) setTemplateEdit(null);
        showNotification('Шаблон видалено', 'success');
        await loadTemplates();
    } else {
        showNotification(result?.error || 'Не вдалося видалити шаблон', 'error');
    }
}

// ==========================================
// v33.4: BULK SELECTION
// ==========================================

function getSelectedTaskIds() {
    if (!canUseBulkTaskSelection()) return [];
    const known = new Set(allTasks.map(task => Number(task.id)));
    return Array.from(bulkSelectedTaskIds).filter(id => known.has(id));
}

function updateBulkSelection() {
    const ids = getSelectedTaskIds();
    const toolbar = document.getElementById('bulkToolbar');
    document.querySelectorAll('[data-task-governance-bulk]').forEach(button => { button.hidden = !canUseBulkTaskSelection(); button.style.display = canUseBulkTaskSelection() ? '' : 'none'; });
    if (!toolbar) return;
    if (ids.length > 0) {
        toolbar.style.display = 'flex';
        document.getElementById('bulkCount').textContent = ids.length + ' обрано';
    } else {
        toolbar.style.display = 'none';
    }
}
window.updateBulkSelection = updateBulkSelection;

function describeBulkFailures(results = []) {
    const failed = results.filter(item => item && item.ok === false);
    const titleOf = id => {
        const task = allTasks.find(t => Number(t.id) === Number(id));
        return task?.title ? `«${String(task.title).slice(0, 40)}»` : `№${id}`;
    };
    const shown = failed.slice(0, 3).map(item => `${titleOf(item.id)}: ${item.error || 'не вдалося'}`);
    if (failed.length > shown.length) shown.push(`ще ${failed.length - shown.length}`);
    return shown.join('; ');
}

let bulkActionInFlight = false;
async function bulkAction(action) {
    if (!canUseBulkTaskSelection() || bulkActionInFlight) return;
    const ids = getSelectedTaskIds();
    if (!ids.length) return;
    const labels = { done: 'Виконати', archive: 'Архівувати', restore: 'Відновити' };
    if (!await confirmModal(`${labels[action] || action} ${ids.length} задач?`, { type: 'danger' })) return;
    bulkActionInFlight = true;
    try {
        const result = await apiBulkTasks(ids, action);
        const results = Array.isArray(result?.results) ? result.results : [];
        const okIds = results.filter(item => item.ok).map(item => Number(item.id));
        okIds.forEach(id => bulkSelectedTaskIds.delete(id));
        if (result && result.success) {
            const done = Number.isFinite(Number(result.affected)) ? okIds.length || Number(result.affected) : ids.length;
            const failures = describeBulkFailures(results);
            if (failures) {
                showNotification(`Виконано ${done} з ${ids.length}. Не вдалося: ${failures}`, 'warning');
            } else {
                showNotification(`${labels[action] || action}: ${done} з ${ids.length}`, 'success');
                clearBulkSelection();
            }
        } else {
            const failures = describeBulkFailures(results);
            const reason = failures ? `Виконано 0 з ${ids.length}. Не вдалося: ${failures}` : (result?.error || 'Не вдалося виконати масову дію');
            showNotification(reason, 'error');
        }
        updateBulkSelection();
        await loadAllTasks({ silent: true });
    } finally {
        bulkActionInFlight = false;
    }
}
window.bulkAction = bulkAction;

function clearBulkSelection() {
    bulkSelectedTaskIds.clear();
    document.querySelectorAll('.task-bulk-cb:checked').forEach(cb => { cb.checked = false; });
    updateBulkSelection();
}
window.clearBulkSelection = clearBulkSelection;

// ==========================================
// START
// ==========================================

function openBanquetDepositTaskForCompletion(taskId) {
    showNotification('Спочатку підтвердіть завдаток у задачі', 'warning');
    openTaskDetail(taskId);
}

function renderTaskSubstitution(task) {
    const { id, state } = task.substitution || {};
    if (!id || !['active', 'completed'].includes(state)) return '';
    const label = state === 'active' ? 'погоджено' : 'завершено';
    return `<span data-task-substitution>Підміна №${escapeHtml(id)} · ${label}</span>`;
}

window.TasksPage = {
    ...(window.TasksPage || {}),
    getAssistantSnapshot: getTasksAssistantSnapshot
};

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    let externalTaskRefreshTimer = null;
    window.addEventListener('popstate', () => {
        if (openTaskDeepLink()) return;
        window.clearTimeout(taskCenterSearchTimer);
        taskCenterSearchTimer = null;
        const state = taskCenterQueryStateFromUrl(new URLSearchParams(window.location.search));
        applyTaskCenterQueryState(state);
        applyTaskViewShell(currentView);
        if (currentView === 'templates') void loadTemplates();
        else void loadAllTasks({ fatal: false });
    });
    window.addEventListener('crm:tasks-updated', (event) => {
        const detail = event?.detail || {};
        const localOrigin = window.TaskUiShared?.TaskMutationSync?.originId?.();
        if (detail.originId ? detail.originId === localOrigin : detail.source === 'tasks_page') return;
        window.clearTimeout(externalTaskRefreshTimer);
        externalTaskRefreshTimer = window.setTimeout(() => {
            loadAllTasks({ fatal: false }).catch(error => {
                console.warn('Tasks page external refresh failed', error);
            });
        }, 300);
    });
    window.addEventListener('task-ai-draft-bundle-committed', (event) => {
        const taskIds = Array.isArray(event?.detail?.taskIds) ? event.detail.taskIds : [];
        taskIds.forEach(taskId => notifyTaskWidgetsChanged({ action: 'create', taskId }));
        loadAllTasks({ fatal: false }).catch(error => {
            console.warn('Tasks page AI bundle refresh failed', error);
        });
    });
}

document.addEventListener('DOMContentLoaded', initPage);
