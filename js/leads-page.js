/**
 * leads-page.js — Sales Funnel page (v29.1.0)
 * Lead types, pipeline stages, kanban and the lead workspace
 */

// One dictionary of names (js/lead-dictionary.js, L-13): labels only, stored keys stay as they are.
const LEAD_DICTIONARY = window.LeadDictionary;
const STATUS_MAP = Object.fromEntries(LEAD_DICTIONARY.STATUSES.map(item => [item.key, { label: item.label, cls: item.key }]));

const LEAD_TYPE_MAP = Object.fromEntries(LEAD_DICTIONARY.LEAD_TYPES.map(item => [item.key, { label: item.label, cls: item.cls }]));
const LEAD_UNRATED = LEAD_DICTIONARY.LEAD_UNRATED;

// EG-L10: what people see as the type. "Не оцінено" is never sent back as a lead_type.
function leadShownType(type, unrated) {
    const key = LEAD_TYPE_MAP[type] ? type : 'quality';
    return key === 'quality' && unrated === true ? LEAD_UNRATED.key : key;
}

function leadShownTypeMeta(key) {
    return key === LEAD_UNRATED.key ? LEAD_UNRATED : LEAD_TYPE_MAP[key];
}
const LEAD_WORKSPACE_CHILD_SOURCE_ORDER = Object.freeze([
    'customer.children',
    'lead.celebrants',
    'customer.childName'
]);
const LEAD_WORKSPACE_NOTES_CONTRACT = Object.freeze({
    mergePolicy: 'render_as_separate_sections',
    leadNotesPath: 'lead.notes',
    customerNotesPath: 'customer.notes',
    childNotePaths: Object.freeze([
        'customer.children[].note',
        'lead.celebrants[].notes'
    ])
});
const ACTIVE_KANBAN_LEAD_TYPES = new Set(['quality']);
const LEAD_TYPE_WORKFLOW_MESSAGES = {
    spam: 'Спам закрито і прибрано з активної воронки',
    informational: 'Інформаційний запит додано до розсилки й закрито з активної воронки',
    low_quality: 'Неякісний лід закрито з активної воронки',
    quality: 'Лід повернуто до типу “Якісний”'
};
const LEAD_TYPE_REASON_OPTIONS = {
    spam: ['Дубль', 'Бот/реклама', 'Некоректний контакт', 'Не наш запит', 'Інше'],
    low_quality: ['Немає бюджету', 'Не підходить дата', 'Не наш формат', 'Не відповідає', 'Дубль', 'Інше'],
    informational: ['Попросив ціни', 'Попросив програму', 'На майбутнє', 'Без дати', 'Інше']
};
const LEAD_TYPE_REASON_TITLES = {
    spam: 'Причина: Спам',
    low_quality: 'Причина: Неякісний',
    informational: 'Причина: Інформаційний'
};
const DEFAULT_LEAD_QUEUE = 'active';
const LEAD_QUEUE_SUMMARY_ORDER = ['active', 'unrated', 'collaboration', 'informational', 'screened', 'spam', 'all'];
const LEAD_QUEUE_FILTERS = {
    active: {
        label: 'Активні',
        leadType: 'quality',
        emptyTitle: 'Черга “Активні” порожня',
        emptyMessage: 'У цій черзі мають бути якісні ліди, з якими менеджер працює у продажах.'
    },
    unrated: {
        label: 'Не оцінені',
        leadType: 'unrated',
        emptyTitle: 'Черга “Не оцінені” порожня',
        emptyMessage: 'Тут будуть нові ліди, яким ще не вибрали тип. Вони також входять у чергу “Активні”.'
    },
    collaboration: {
        label: 'Співпраця',
        leadType: 'collaboration',
        emptyTitle: 'Черга “Співпраця” порожня',
        emptyMessage: 'Тут будуть звернення партнерів, підрядників або запити на спільні активності.'
    },
    informational: {
        label: 'Інформаційні',
        leadType: 'informational',
        emptyTitle: 'Черга “Інформаційні” порожня',
        emptyMessage: 'Тут будуть контакти, які просили ціни, програму або інформацію на майбутнє.'
    },
    screened: {
        label: 'Відсіяні',
        leadType: 'low_quality',
        emptyTitle: 'Черга “Відсіяні” порожня',
        emptyMessage: 'Тут будуть неякісні ліди: без бюджету, не наш формат, не відповідають або не підходить дата.'
    },
    spam: {
        label: 'Спам',
        leadType: 'spam',
        emptyTitle: 'Черга “Спам” порожня',
        emptyMessage: 'Тут будуть дублікати, бот-реклама, некоректні контакти та нецільові запити.'
    },
    all: {
        label: 'Усі',
        leadType: '',
        emptyTitle: 'Лідів ще немає',
        emptyMessage: 'Ця черга показує всі типи лідів разом.'
    }
};

const QUALITY_CATEGORIES = {
    birthday:   'День народження',
    graduation: 'Випускний',
    trip:       'Виїзд',
    corporate:  'Корпоратив'
};

const PIPELINE_STAGES = LEAD_DICTIONARY.STAGES;

const WIP_LIMIT = 10;
const LEAD_CUSTOMER_FALLBACK_LIMIT = 5;
const LEAD_GUEST_NOTE_PREFIX = 'Гості на бажану дату:';

const LOSS_REASONS = [
    'Вибрали конкурента',
    'Дорого',
    'Не відповідає',
    'Не підходить дата',
    'Інше'
];

const LEAD_VIEW_MODES = new Set(['table', 'kanban']);
let currentView = 'table'; // table | kanban
let currentFilter = '';
let currentTypeFilter = '';
let currentLeadQueue = DEFAULT_LEAD_QUEUE;
let currentDateFilter = '';
let currentPipelineStage = '';
let currentLeadAttentionFilter = '';
let currentLeadLifecycleFilter = '';
let currentBusinessContext = 'event_genix';
let leadsData = [];
let leadStatsData = null;
let leadLoadSeq = 0;
const LEAD_TABLE_PAGE_SIZE = 100;
const LEAD_KANBAN_PAGE_SIZE = 100;
let leadPagination = { total: 0, limit: LEAD_TABLE_PAGE_SIZE, offset: 0, nextOffset: 0, hasMore: false, loadingMore: false };
let leadKanbanPagination = {};
let leadCustomerSearchMatches = [];
let leadCustomerSearchQuery = '';
let pipelineData = {};
let usersData = [];
let modalInitialState = '';
const leadSecondaryInitialState = new Map();
const LEAD_SECONDARY_MODAL_FIELDS = {
    lostReasonModal: ['lostReasonSelect', 'lostReasonNotes']
};
const LEAD_BULK_MAX_SELECTION = 200;
let leadFinishedCountsFailed = false;
let leadWorkspaceSaving = false;
let leadSaveInFlight = false;
let leadEditorSession = null;
let leadEditorRequestSeq = 0;
let workspaceLeadId = null;
let workspaceRequestSeq = 0;
let workspaceEventsBound = false;
let currentWorkspaceData = null;
const LEAD_WORKSPACE_TABS = ['overview', 'details', 'communications', 'history'];
let currentWorkspaceTab = 'overview';
let workspaceReturnFocus = null;
const leadCustomerCreationPending = new Set();
let leadCustomerLinkState = {
    leadId: null,
    customers: [],
    searchSeq: 0,
    searchTimer: null
};
let leadConversationLinkState = {
    leadId: null,
    workspaceSeq: 0,
    options: [],
    searchTimer: null,
    searchSeq: 0,
    actionInFlight: false,
    modal: null
};
let kanbanDragState = null;
const pendingLeadStageMoves = new Set();
let kanbanLeadTypeMenuEventsBound = false;
let kanbanLeadTypeTriggerOpenedAt = 0;
let kanbanLeadTypeTriggerOpenedLeadId = 0;
let activeKanbanLeadTypePopover = null;
let kanbanBookingConversionMenuEventsBound = false;
let kanbanBookingConversionTriggerOpenedAt = 0;
let kanbanBookingConversionTriggerOpenedLeadId = 0;
let activeKanbanBookingConversionPopover = null;
let leadTypeReasonRequest = null;
let leadCreateStageReasonRequest = null;
let leadBulkLostReasonRequest = null;
let activeLeadCreateHandoffRequest = null;

const LEAD_CREATE_ACTION_PARAM = 'action';
const LEAD_CREATE_STAGE_PARAM = 'createStage';
const LEAD_CREATE_ORIGIN_PARAM = 'origin';
const LEAD_CREATE_HANDOFF_PARAM = 'handoff';
const LEAD_CREATE_CUSTOMER_PARAMS = ['customerId', 'customer_id', 'selectedCustomerId'];
const LEAD_BOOKING_CREATE_ORIGIN = 'booking';
const MAYSTERNYA_LEAD_TASK_PRESETS = {
    callback: {
        title: lead => `Передзвонити: ${lead.clientName || lead.client_name || 'клієнт Майстерні'}`,
        description: leadId => `Дотиск Майстерні з заявки #${leadId}: передзвонити клієнту.`,
        label: 'Передзвонити',
        priority: 'high',
        icon: '📞',
        offsetDays: 1,
        hour: 10
    },
    write: {
        title: lead => `Написати клієнту: ${lead.clientName || lead.client_name || 'клієнт Майстерні'}`,
        description: leadId => `Дотиск Майстерні з заявки #${leadId}: написати клієнту в доступний канал.`,
        label: 'Написати',
        priority: 'high',
        icon: '💬',
        offsetDays: 0,
        hour: 16
    },
    payment: {
        title: lead => `Нагадати оплату: ${lead.clientName || lead.client_name || 'клієнт Майстерні'}`,
        description: leadId => `Дотиск Майстерні з заявки #${leadId}: нагадати про оплату або підтвердження запису.`,
        label: 'Оплата',
        priority: 'normal',
        icon: '₴',
        offsetDays: 1,
        hour: 11
    },
    post_session: {
        title: lead => `Дотиск після сесії: ${lead.clientName || lead.client_name || 'клієнт Майстерні'}`,
        description: leadId => `Дотиск Майстерні з заявки #${leadId}: написати після консультації, зафіксувати результат і наступний крок.`,
        label: 'Після сесії',
        priority: 'normal',
        icon: '✓',
        offsetDays: 2,
        hour: 12
    }
};

// Auth helpers
let leadAuthRedirectHandled = false;

async function resolveLeadAuthenticatedUser() {
    leadAuthRedirectHandled = false;
    if (typeof apiHasStoredAuthSession !== 'function'
        || typeof apiVerifyToken !== 'function'
        || typeof hydrateActionPermissions !== 'function') {
        throw new Error('Shared authentication runtime is unavailable');
    }
    if (!apiHasStoredAuthSession()) return null;
    const user = await apiVerifyToken();
    if (!user) {
        const authFailure = typeof getApiAuthSessionFailure === 'function'
            ? getApiAuthSessionFailure()
            : null;
        if (typeof isApiAuthSessionFailureTransient === 'function'
            && isApiAuthSessionFailureTransient(authFailure)) {
            const error = new Error('Не вдалося тимчасово підтвердити сесію');
            error.code = 'auth_session_transient';
            error.authFailure = authFailure;
            throw error;
        }
        return null;
    }
    if (typeof hydrateBusinessOperatingProfile === 'function') {
        await hydrateBusinessOperatingProfile(user);
    }
    const permissions = await hydrateActionPermissions(user);
    if (!permissions) throw new Error('Не вдалося завантажити права доступу');
    if (typeof AppState !== 'undefined') AppState.currentUser = user;
    window.WorkingRole?.hydrate?.();
    if (typeof enforceCurrentPageAccess === 'function' && !enforceCurrentPageAccess(user)) {
        leadAuthRedirectHandled = true;
        return null;
    }
    return user;
}

function showLeadBootstrapError(error = null) {
    const authFailure = typeof getApiAuthSessionFailure === 'function'
        ? getApiAuthSessionFailure()
        : error?.authFailure;
    const terminalAuthFailure = error?.code === 'auth_session_terminal'
        || (typeof isApiAuthSessionFailureTerminal === 'function'
            && isApiAuthSessionFailureTerminal(authFailure));
    if (terminalAuthFailure) return;
    normalizeLeadCanonicalRoute();
    const message = 'Не вдалося завантажити права доступу. Оновіть сторінку або спробуйте ще раз.';
    if (typeof showAuthenticatedPageShell === 'function') {
        showAuthenticatedPageShell({ markRuntimeReady: false });
    }
    else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
    if (error?.code === 'auth_session_transient' && typeof renderAuthSessionBootstrapError === 'function') {
        renderAuthSessionBootstrapError({
            containerId: 'main-content',
            failure: error.authFailure || authFailure,
            retry: () => window.location.reload()
        });
        return;
    }
    if (typeof renderPermissionBootstrapError === 'function') {
        renderPermissionBootstrapError({
            containerId: 'main-content',
            retry: () => window.location.reload()
        });
    } else {
        const tbody = document.getElementById('leadsTableBody');
        if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="empty-state">${message}</td></tr>`;
        if (typeof showNotification === 'function') showNotification(message, 'error');
    }
}

function leadBusinessContext() {
    return window.CrmBusinessContext?.normalize?.(currentBusinessContext) || currentBusinessContext || 'event_genix';
}

function leadApiUrl(url) {
    if (!/^\/api\/(leads|customers)\b/.test(String(url))) return url;
    return window.CrmBusinessContext?.apiUrl
        ? window.CrmBusinessContext.apiUrl(url, leadBusinessContext())
        : url;
}

function leadOmniApiUrl(url) {
    return window.CrmBusinessContext?.apiUrl
        ? window.CrmBusinessContext.apiUrl(url, leadBusinessContext())
        : url;
}

function leadPayload(payload = {}) {
    return window.CrmBusinessContext?.payload
        ? window.CrmBusinessContext.payload(payload, leadBusinessContext())
        : { ...(payload || {}), businessContext: leadBusinessContext() };
}

function leadSourceKey(lead = {}) {
    return String(lead.sourceChannel || lead.source_channel || lead.source || '').trim();
}

function leadSourceLabel(valueOrLead) {
    const key = typeof valueOrLead === 'string' ? valueOrLead : leadSourceKey(valueOrLead);
    return key ? LEAD_DICTIONARY.sourceLabel(key) : '—';
}

function isMaysternyaBotLead(lead = {}) {
    return leadSourceKey(lead) === 'maysternya_bot';
}

function leadOriginBadge(lead = {}) {
    const label = leadSourceLabel(lead);
    return label && label !== '—' ? label : '';
}

function leadContextFromRecord(record = {}) {
    return window.CrmBusinessContext?.normalize?.(
        record.businessContext
        || record.business_context
        || record.inbound?.businessContext
        || currentBusinessContext
    ) || currentBusinessContext || 'event_genix';
}

function leadRecordText(record = {}, keys = []) {
    for (const key of keys) {
        const value = record?.[key];
        if (value === undefined || value === null) continue;
        const text = String(value).trim();
        if (text) return text;
    }
    return '';
}

function leadTimelineRouteForContext(context = leadBusinessContext()) {
    const normalized = window.CrmBusinessContext?.normalize?.(context) || context || 'event_genix';
    if (normalized === 'maysternya_doli') return '/maysternya-doli';
    return '/';
}

function leadTimelineHref(params = {}, context = leadBusinessContext()) {
    const normalized = window.CrmBusinessContext?.normalize?.(context) || context || 'event_genix';
    const url = new URL(leadTimelineRouteForContext(normalized), window.location.origin);
    if (normalized && normalized !== 'event_genix') url.searchParams.set('businessContext', normalized);
    Object.entries(params || {}).forEach(([key, value]) => {
        if (value === undefined || value === null || value === '') return;
        url.searchParams.set(key, String(value));
    });
    return `${url.pathname}${url.search}${url.hash}`;
}

function leadBusinessScope() {
    return window.CrmBusinessContext?.scope?.() || { mode: 'single', activeContext: leadBusinessContext() };
}

function isMaysternyaLeadContext() {
    const scope = leadBusinessScope();
    return scope.mode === 'single' && leadBusinessContext() === 'maysternya_doli';
}

function leadConversionActionLabel() {
    return isMaysternyaLeadContext() ? 'Створити запис' : 'Забронювати';
}

// L-07: one booking action for the lead in every view (table, kanban, workspace).
// It is offered only on a sales stage and while the lead has no live booking;
// a cancelled linked booking does not count.
const LEAD_BOOKABLE_STAGES = Object.freeze(['new', 'contacted', 'info_sent', 'deal', 'waiting']);

function leadBookingActionState(lead = {}, linkedBooking) {
    const stage = String(lead?.pipeline_stage || lead?.pipelineStage || 'new').trim() || 'new';
    const bookingId = lead?.booking_id ?? lead?.bookingId ?? null;
    const status = linkedBooking !== undefined
        ? (linkedBooking ? String(linkedBooking.status || 'confirmed').trim().toLowerCase() : '')
        : String(lead?.linked_booking_status || lead?.linkedBookingStatus || '').trim().toLowerCase();
    const hasLiveBooking = Boolean(bookingId && status && status !== 'cancelled');
    // X-11: an archived lead is read-only until it is restored.
    const archived = Boolean(lead?.archived_at || lead?.archivedAt);
    return {
        canBook: !hasLiveBooking && !archived && LEAD_BOOKABLE_STAGES.includes(stage),
        hasLiveBooking,
        // Maysternya books one online consultation: the Park booking types do not apply.
        needsModeChoice: !isMaysternyaLeadContext()
    };
}

const LEAD_BOOKING_CONVERSION_MODES = Object.freeze({
    activity: Object.freeze({ bookingMode: 'activity', timelineView: 'animators' }),
    kitchen_room: Object.freeze({ bookingMode: 'kitchen_room', timelineView: 'rooms' })
});

const LEAD_BOOKING_CONVERSION_MENU_ITEMS = Object.freeze([
    Object.freeze({
        mode: 'activity',
        icon: '🎭',
        label: 'Бронь з активністю',
        description: 'Свято / програма'
    }),
    Object.freeze({
        mode: 'kitchen_room',
        icon: '🍽',
        label: 'Бронь з їжею та кімнатою',
        description: 'Банкет / меню'
    })
]);

function leadBookingConversionModeConfig(mode) {
    const key = String(mode || '').trim();
    return LEAD_BOOKING_CONVERSION_MODES[key] || null;
}

function syncLeadPresentationUi() {
    const maysternyaMode = isMaysternyaLeadContext();
    if (document.body) document.body.dataset.leadBusinessContext = leadBusinessContext();
    const addBtn = document.getElementById('addLeadBtn');
    if (addBtn) {
        const addLabel = maysternyaMode ? 'Нова заявка' : 'Новий лід';
        addBtn.setAttribute('aria-label', addLabel);
        const addText = addBtn.querySelector('.btn-add-label');
        if (addText) addText.textContent = addLabel;
        else addBtn.textContent = `+ ${addLabel}`;
    }
    const search = document.getElementById('leadsSearch');
    if (search) search.placeholder = maysternyaMode ? 'Клієнт, телефон або запит' : 'Імʼя, телефон або Instagram';
    // The select-all column and sort buttons stay intact (L-06); only the labels follow the business.
    const headers = [...document.querySelectorAll('#tableView .leads-table thead th')]
        .filter(header => !header.classList.contains('lead-col-select'));
    const labels = maysternyaMode
        ? ['Клієнт', 'Контакт', 'Джерело', 'Запит', 'Етап', 'Дата', 'Створено', 'Відповідальний', 'Дії']
        : ['Клієнт', 'Телефон', 'Джерело', 'Тип', 'Етап', 'Свято', 'Створено', 'Відповідальний', 'Дії'];
    headers.forEach((header, index) => {
        if (!labels[index]) return;
        const target = header.querySelector('.leads-sort-btn') || header;
        target.textContent = labels[index];
    });
    syncLeadModalBusinessFields();
}

function syncLeadModalBusinessFields() {
    const maysternyaMode = isMaysternyaLeadContext();
    const eventLegend = document.getElementById('leadEditorEventLegend');
    if (eventLegend) eventLegend.textContent = maysternyaMode ? 'Консультація' : 'Подія та гості';
    const notesLegend = document.getElementById('leadEditorNotesLegend');
    if (notesLegend) notesLegend.textContent = maysternyaMode ? 'Запит' : 'Нотатки';
    const celebrantsGroup = document.getElementById('leadCelebrants')?.closest('.form-group');
    if (celebrantsGroup) celebrantsGroup.hidden = maysternyaMode;
    const dateLabel = document.querySelector('label[for="leadEventDate"], #leadEventDate')?.closest('.form-group')?.querySelector('label');
    if (dateLabel) dateLabel.textContent = maysternyaMode ? 'Бажана дата консультації' : 'Бажана дата';
    const notesLabel = document.getElementById('leadNotes')?.closest('.form-group')?.querySelector('label');
    if (notesLabel) notesLabel.textContent = maysternyaMode ? 'Запит / повідомлення' : 'Нотатки';
    if (maysternyaMode) {
        const children = document.getElementById('leadChildrenCount');
        const adults = document.getElementById('leadAdultsCount');
        if (children) children.value = '';
        if (adults) adults.value = '';
        setCelebrantsEditorValue('leadCelebrants', [], { markInitial: false });
    }
    syncLeadEventDetailsVisibility();
}

function currentLeadUser() {
    const stateUser = typeof AppState !== 'undefined' ? AppState.currentUser : null;
    if (stateUser?.id || stateUser?.username || stateUser?.name) return stateUser;
    try {
        const saved = JSON.parse(localStorage.getItem('pzp_current_user') || 'null');
        return saved && typeof saved === 'object' ? saved : null;
    } catch {
        return null;
    }
}

function findCurrentLeadAssigneeId() {
    const currentUser = currentLeadUser();
    if (!currentUser) return '';
    const currentId = Number(currentUser.id);
    const currentUsername = String(currentUser.username || '').trim().toLowerCase();
    const match = (usersData || []).find(user => {
        if (Number.isInteger(currentId) && currentId > 0 && Number(user.id) === currentId) return true;
        return currentUsername && String(user.username || '').trim().toLowerCase() === currentUsername;
    });
    return match?.id ? String(match.id) : '';
}

function applyDefaultLeadAssignee(options = {}) {
    const sel = document.getElementById('leadAssignedTo');
    if (!sel) return;
    if (!options.force && sel.value) return;
    const assigneeId = findCurrentLeadAssigneeId();
    if (assigneeId && Array.from(sel.options).some(option => option.value === assigneeId)) {
        sel.value = assigneeId;
    }
}

function readLeadGuestInput(id) {
    const value = document.getElementById(id)?.value;
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    return Math.min(parsed, 200);
}

function readLeadGuestCounts() {
    return {
        children: readLeadGuestInput('leadChildrenCount'),
        adults: readLeadGuestInput('leadAdultsCount')
    };
}

function syncLeadGuestsTotal() {
    const totalEl = document.getElementById('leadGuestsTotal');
    if (!totalEl) return;
    const counts = readLeadGuestCounts();
    totalEl.textContent = `Разом гостей: ${counts.children + counts.adults}`;
}

function syncLeadEventDetailsVisibility(options = {}) {
    const panel = document.getElementById('leadEventDetails');
    const dateEl = document.getElementById('leadEventDate');
    const show = Boolean(dateEl?.value) && !isMaysternyaLeadContext();
    if (panel) panel.hidden = !show;
    if (!show && options.clearWhenHidden) {
        const children = document.getElementById('leadChildrenCount');
        const adults = document.getElementById('leadAdultsCount');
        if (children) children.value = '';
        if (adults) adults.value = '';
    }
    syncLeadGuestsTotal();
}

function guestCountsFromLeadNotes(notes = '') {
    const line = String(notes || '')
        .split(/\r?\n/)
        .find(item => item.trim().startsWith(LEAD_GUEST_NOTE_PREFIX));
    if (!line) return { children: 0, adults: 0 };
    const children = line.match(/дітей\s*[-–—:]\s*(\d+)/i);
    const adults = line.match(/дорослих\s*[-–—:]\s*(\d+)/i);
    return {
        children: children ? Math.min(Number.parseInt(children[1], 10) || 0, 200) : 0,
        adults: adults ? Math.min(Number.parseInt(adults[1], 10) || 0, 200) : 0
    };
}

function stripLeadGuestSummary(notes = '') {
    return String(notes || '')
        .split(/\r?\n/)
        .filter(line => !line.trim().startsWith(LEAD_GUEST_NOTE_PREFIX))
        .join('\n')
        .trim();
}

function parseJsonObject(value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value !== 'string') return {};
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function leadGuestCountValue(...values) {
    for (const value of values) {
        if (value === undefined || value === null || value === '') continue;
        const parsed = Number.parseInt(value, 10);
        if (Number.isFinite(parsed) && parsed >= 0) return Math.min(parsed, 200);
    }
    return 0;
}

function leadPreferenceDateValue(...values) {
    for (const value of values) {
        if (!value) continue;
        const date = String(value).slice(0, 10);
        if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    }
    return '';
}

function leadEventPreferenceFromLead(lead = {}) {
    const rawPreference = parseJsonObject(lead.eventPreference || lead.event_preference);
    const legacyCounts = guestCountsFromLeadNotes(lead.notes || '');
    return {
        preferredDate: leadPreferenceDateValue(
            rawPreference.preferredDate,
            rawPreference.preferred_date,
            rawPreference.date,
            rawPreference.eventDate,
            rawPreference.event_date,
            lead.event_date,
            lead.eventDate
        ),
        childrenCount: leadGuestCountValue(
            rawPreference.childrenCount,
            rawPreference.children_count,
            lead.children_count,
            legacyCounts.children
        ),
        adultsCount: leadGuestCountValue(
            rawPreference.adultsCount,
            rawPreference.adults_count,
            legacyCounts.adults
        )
    };
}

function leadConversionPreferredDate(lead = {}) {
    const preference = leadEventPreferenceFromLead(lead);
    return leadPreferenceDateValue(
        preference.preferredDate,
        preference.preferred_date,
        lead.event_date,
        lead.eventDate,
        lead.booking_date,
        lead.bookingDate,
        lead.date
    );
}

function isLeadBusinessReadOnly() {
    return Boolean(window.CrmBusinessContext?.isReadOnly?.(leadBusinessScope()));
}

function leadReadOnlyMessage(actionLabel = 'змінювати ліди') {
    return window.CrmBusinessContext?.readOnlyMessage?.(leadBusinessScope(), actionLabel)
        || 'Огляд кількох бізнесів працює тільки для перегляду. Оберіть один бізнес, щоб змінювати ліди.';
}

function guardLeadWrite(actionLabel = 'змінювати ліди') {
    return window.CrmBusinessContext?.guardWrite
        ? window.CrmBusinessContext.guardWrite(actionLabel, leadBusinessScope())
        : !isLeadBusinessReadOnly();
}

function leadStageMoveId(value) {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function isLeadStageMovePending(leadId) {
    const id = leadStageMoveId(leadId);
    return id ? pendingLeadStageMoves.has(id) : false;
}

function syncLeadStageMovePendingUi(leadId = null) {
    const idFilter = leadStageMoveId(leadId);
    document.querySelectorAll('[data-lead-id], .kanban-card[data-id]').forEach(el => {
        const id = leadStageMoveId(el.dataset.leadId || el.dataset.id);
        if (!id || (idFilter && id !== idFilter)) return;
        const pending = pendingLeadStageMoves.has(id);
        el.classList.toggle('is-stage-pending', pending);
        if (pending) {
            el.setAttribute('aria-busy', 'true');
            el.dataset.stagePending = 'true';
        } else {
            el.removeAttribute('aria-busy');
            delete el.dataset.stagePending;
        }
    });
}

function setLeadStageMovePending(leadId, pending) {
    const id = leadStageMoveId(leadId);
    if (!id) return;
    if (pending) pendingLeadStageMoves.add(id);
    else pendingLeadStageMoves.delete(id);
    syncLeadStageMovePendingUi(id);
}

// EG-L59: the note can be saved only when it has text.
function syncLeadQuickNoteButton() {
    const field = document.getElementById('leadQuickNoteText');
    const button = document.querySelector('[onclick^="saveLeadQuickNote"]');
    if (!field || !button || button.dataset.archiveDisabled === 'true') return;
    button.disabled = isLeadBusinessReadOnly() || !field.value.trim();
    button.setAttribute('aria-disabled', String(button.disabled));
}

function syncLeadReadOnlyUi() {
    const readOnly = isLeadBusinessReadOnly();
    if (document.body) document.body.dataset.crmBusinessReadOnly = readOnly ? 'true' : 'false';
    let notice = document.getElementById('leadBusinessReadOnlyNotice');
    if (readOnly && !notice) {
        notice = document.createElement('div');
        notice.id = 'leadBusinessReadOnlyNotice';
        notice.className = 'crm-business-readonly-banner';
        notice.setAttribute('role', 'status');
        document.querySelector('.leads-toolbar')?.insertAdjacentElement('afterend', notice);
    }
    if (notice) {
        notice.textContent = leadReadOnlyMessage('редагувати ліди');
        notice.hidden = !readOnly;
    }
    ['addLeadBtn', 'leadModalSave'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.disabled = readOnly || (id === 'leadModalSave' && leadSaveInFlight);
        el.setAttribute('aria-disabled', String(el.disabled));
        if (readOnly) el.title = leadReadOnlyMessage('редагувати ліди');
        else el.removeAttribute('title');
    });
    document.querySelectorAll([
        '[data-lead-write-action="true"]',
        '.lead-actions .btn-edit',
        '.lead-actions .btn-type',
        '.lead-actions .btn-delete',
        '.lead-actions .btn-convert',
        '.kanban-card-actions button:not([data-lead-view-action])',
        '[data-lead-type-select]',
        '#lostReasonModal .btn-save'
    ].join(',')).forEach(el => {
        if (el.dataset.archiveDisabled === 'true') return;
        const keepClickableForGuard = el.matches?.('[data-lead-type-select], [data-lead-booking-convert]');
        if ('disabled' in el) el.disabled = readOnly && !keepClickableForGuard;
        el.setAttribute('aria-disabled', readOnly ? 'true' : 'false');
        el.classList.toggle('crm-business-readonly-control', readOnly);
        if (readOnly) el.title = leadReadOnlyMessage('редагувати ліди');
        else el.removeAttribute('title');
    });
    syncLeadQuickNoteButton();
    document.querySelectorAll('.kanban-card[draggable]').forEach(card => {
        card.draggable = !readOnly;
        card.classList.toggle('crm-business-readonly-control', readOnly);
        if (readOnly) card.title = leadReadOnlyMessage('перетягувати ліди між етапами');
        else card.removeAttribute('title');
    });
}

function canViewLeadRevenue() {
    return typeof canAccess === 'function' && canAccess('view_revenue');
}

function syncLeadRevenueUi() {
    const canViewRevenue = canViewLeadRevenue();
    const budgetGroup = document.getElementById('ccBudgetGroup');
    const budgetInput = document.getElementById('ccBudget');
    if (budgetGroup) budgetGroup.hidden = !canViewRevenue;
    if (budgetInput) budgetInput.disabled = !canViewRevenue;
}

function initLeadBusinessContext(user) {
    const api = window.CrmBusinessContext;
    currentBusinessContext = api?.initPage?.({
        pageId: 'leads',
        user,
        beforeChange: async () => closeLeadWorkspace({ pushState: false, guard: true }),
        onChange: async ({ current }) => {
            currentBusinessContext = current;
            clearDashboardLeadSelection();
            restoreLeadView();
            syncLeadUrlState();
            workspaceLeadId = null;
            closeLeadWorkspace({ pushState: false, force: true, guard: false });
            syncLeadPresentationUi();
            syncLeadReadOnlyUi();
            await loadLeads();
        }
    }) || 'event_genix';
    syncLeadPresentationUi();
    syncLeadReadOnlyUi();
}

// «Беру»: the server picks one owner; the button shows on every unassigned lead row.
const leadTakeInFlight = new Set();

function leadTakeButtonHtml(lead, name, { variant = 'table' } = {}) {
    if (lead.assigned_to || lead.archived_at) return '';
    const cls = variant === 'kanban' ? 'kanban-action-btn kanban-take-btn' : 'btn-type';
    return `<button type="button" class="${cls}" data-lead-take="${Number(lead.id)}" aria-label="${escapeHtml(`Беру: ${name}`)}">Беру</button>`;
}

async function takeLeadFromBoard(leadId, button) {
    if (leadTakeInFlight.has(leadId)) return;
    leadTakeInFlight.add(leadId);
    if (button) {
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
    }
    try {
        const res = await apiFetch(`/api/leads/${leadId}/take`, { method: 'POST', body: JSON.stringify({}) });
        const data = res ? await res.json().catch(() => ({})) : {};
        if (res?.ok && data.success) {
            if (typeof showNotification === 'function') showNotification('Лід ваш', 'success');
        } else if (typeof showNotification === 'function') {
            showNotification(data.error || 'Не вдалося взяти лід', res?.status === 409 ? 'warning' : 'error');
        }
        await loadLeads({ preservePosition: true });
    } catch (err) {
        if (button) button.disabled = false;
        if (err?.message !== 'Unauthorized' && typeof showNotification === 'function') {
            showNotification('Не вдалося взяти лід', 'error');
        }
    } finally {
        leadTakeInFlight.delete(leadId);
    }
}

async function apiFetch(url, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !guardLeadWrite('змінювати ліди')) {
        throw new Error(leadReadOnlyMessage('змінювати ліди'));
    }
    if (typeof apiFetchWithAuthRetry !== 'function' || typeof getAuthHeaders !== 'function') {
        throw new Error('Shared authentication runtime is unavailable');
    }
    const res = await apiFetchWithAuthRetry(leadApiUrl(url), {
        ...opts,
        headers: { ...getAuthHeaders(!!opts.body), ...opts.headers }
    });
    if (!res) {
        const authFailure = typeof getApiAuthSessionFailure === 'function'
            ? getApiAuthSessionFailure()
            : null;
        if (typeof isApiAuthSessionFailureTransient === 'function'
            && isApiAuthSessionFailureTransient(authFailure)) {
            const error = new Error('Сесію тимчасово не вдалося підтвердити. Повторіть запит.');
            error.code = 'auth_session_transient';
            error.authFailure = authFailure;
            throw error;
        }
        window.location.href = '/';
        throw new Error('Unauthorized');
    }
    if (res.status === 403) {
        const payload = await res.clone().json().catch(() => ({}));
        // C-10: the server answers 403 in English ("Insufficient permissions"); show Ukrainian.
        const serverMessage = typeof payload.error === 'string' && /[а-яіїєґ]/i.test(payload.error) ? payload.error : '';
        const message = serverMessage || (payload.code === 'business_scope_read_only'
            ? leadReadOnlyMessage('змінювати ліди')
            : 'Недостатньо прав для цієї дії');
        if (payload.code === 'business_scope_read_only') {
            if (typeof showNotification === 'function') {
                showNotification(message, 'warning');
            }
        } else if (typeof showNotification === 'function') {
            showNotification(message, 'error');
        }
        const forbidden = new Error(message);
        forbidden.status = 403;
        throw forbidden;
    }
    return res;
}

// Init
document.addEventListener('DOMContentLoaded', async () => {
    let user = null;
    try {
        user = await resolveLeadAuthenticatedUser();
    } catch (error) {
        console.warn('[Leads] Auth bootstrap failed:', error?.message || error);
        showLeadBootstrapError(error);
        return;
    }
    if (!user) {
        if (!leadAuthRedirectHandled) window.location.href = '/';
        return;
    }

    const saved = localStorage.getItem('pzp_dark_mode');
    if (saved !== 'false') {
        document.body.classList.add('dark-mode');
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.colorScheme = 'dark';
    }

    initLeadBusinessContext(user);
    syncLeadRevenueUi();

    normalizeLeadCanonicalRoute();
    setupEvents();
    bindKanbanLeadTypeMenuEvents();
    bindKanbanBookingConversionMenuEvents();
    applyLeadQueryParams();
    await loadUsers();
    await maybeOpenLeadCreateFromUrl();
    await loadLeads();
    if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
    else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
    openWorkspaceFromUrl();
});

// ==========================================
// LEAD BOARD STATE (clients/leads audit S5)
// ==========================================
// Open stages are the working funnel; finished stages collapse into one
// "Завершені" group on the board (L-03) and are excluded from "Активні" (L-05).
const LEAD_OPEN_STAGE_KEYS = Object.freeze(['new', 'contacted', 'info_sent', 'deal', 'deposit_received', 'waiting']);
const LEAD_FINISHED_STAGE_KEYS = Object.freeze(['completed', 'closed', 'lost']);
const LEAD_FINISHED_GROUP_KEY = 'finished';
const LEAD_FINISHED_GROUP_LABEL = 'Завершені';
// WIP limit applies only to stages where a manager actively works (L-03).
const LEAD_WIP_STAGE_KEYS = new Set(['contacted', 'info_sent', 'deal']);
// L-02: a lead needs attention only in an open stage without movement for 2+ days.
const LEAD_IDLE_ALERT_HOURS = 48;
const LEAD_RETURN_LATER_QUEUE = 'return_later';
const LEAD_SORT_LABELS = Object.freeze({
    created_desc: 'Спочатку нові',
    created_asc: 'Спочатку давні',
    event_asc: 'Свято: найближчі спочатку',
    event_desc: 'Свято: від пізньої дати'
});
const DEFAULT_LEAD_SORT = 'created_desc';
let currentLeadSort = DEFAULT_LEAD_SORT;
let currentLeadMineOnly = false;
let currentLeadShowTest = false;
// X-11: the archive view lists archived leads (GET /api/leads?archived=only).
let currentLeadArchived = false;
let currentLeadReturnLater = false;
let leadFinishedExpanded = false;
let leadFinishedCounts = {};
const selectedLeadIds = new Set();
let leadBoardControlsBound = false;
let leadMoveMenuState = null;
let leadBulkInFlight = false;

function isLeadOpenStage(stage) {
    return LEAD_OPEN_STAGE_KEYS.includes(stage || 'new');
}

function isLeadFinishedStage(stage) {
    return LEAD_FINISHED_STAGE_KEYS.includes(stage || 'new');
}

function ukrainianDaysLabel(value) {
    const n = Math.max(0, Math.trunc(Number(value) || 0));
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return `${n} день`;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} дні`;
    return `${n} днів`;
}

function leadTimestampMs(value) {
    if (!value) return null;
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
}

function leadLastActivityMs(lead = {}) {
    const values = [lead.last_activity_at, lead.updated_at, lead.last_contact_at, lead.created_at]
        .map(leadTimestampMs)
        .filter(ms => ms !== null);
    return values.length ? Math.max(...values) : null;
}

function leadNeedsAttention(lead = {}, now = Date.now()) {
    if (!isLeadOpenStage(lead.pipeline_stage || 'new')) return false;
    if ((lead.lead_type || 'quality') !== 'quality') return false;
    const last = leadLastActivityMs(lead);
    if (last === null) return false;
    return (now - last) / 3600000 >= LEAD_IDLE_ALERT_HOURS;
}

function currentLeadAssigneeIdForFilter() {
    const fromList = findCurrentLeadAssigneeId();
    if (fromList) return fromList;
    const id = Number(currentLeadUser()?.id);
    return Number.isInteger(id) && id > 0 ? String(id) : '';
}

function leadIsTest(lead = {}) {
    return lead.is_test === true || lead.is_test === 't' || lead.is_test === 'true';
}

function leadEventDateValue(lead = {}) {
    return lead.event_date || leadEventPreferenceFromLead(lead)?.preferredDate || '';
}

function formatLeadShortDate(value, { withYear = 'auto' } = {}) {
    if (!value) return '';
    const text = String(value);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T12:00:00`) : new Date(text);
    if (Number.isNaN(date.getTime())) return '';
    const showYear = withYear === true || (withYear === 'auto' && date.getFullYear() !== new Date().getFullYear());
    return date.toLocaleDateString('uk-UA', {
        day: '2-digit',
        month: '2-digit',
        ...(showYear ? { year: 'numeric' } : {}),
        timeZone: 'Europe/Kyiv'
    });
}

function leadReturnDueState(lead = {}) {
    const value = String(lead.return_at || '').slice(0, 10);
    if (!value) return '';
    const today = todayKyiv(0);
    if (value < today) return 'overdue';
    if (value === today) return 'today';
    return 'later';
}

function leadReturnChipHtml(lead = {}, editable = false) {
    const value = String(lead.return_at || '').slice(0, 10);
    if (!value) return '';
    const due = leadReturnDueState(lead);
    const label = due === 'today' ? 'сьогодні' : formatLeadShortDate(value);
    if (editable && !lead.archived_at && !isLeadBusinessReadOnly()) {
        return `<button type="button" draggable="false" class="lead-return-chip lead-return-chip--${due}" data-lead-reminder="${Number(lead.id)}" data-kanban-interactive="true" aria-haspopup="dialog">Нагадати ${escapeHtml(label)} · Змінити</button>`;
    }
    return `<span class="lead-return-chip lead-return-chip--${due}">Нагадати ${escapeHtml(label)}</span>`;
}

function leadTestChipHtml(lead = {}) {
    return leadIsTest(lead) ? '<span class="lead-test-chip">тест</span>' : '';
}

function leadPhoneHref(phone) {
    const digits = String(phone || '').trim().replace(/[\s().-]/g, '');
    return /^\+?\d{7,15}$/.test(digits) ? 'tel:' + digits : '';
}

async function loadUsers() {
    try {
        const res = await apiFetch('/api/leads/assignees');
        if (res?.ok) {
            const data = await res.json();
            usersData = Array.isArray(data) ? data : (data.users || []);
        }
    } catch (e) { console.warn('Failed to load users', e); }

    renderLeadBulkAssigneeOptions();
    const sel = document.getElementById('leadAssignedTo');
    if (!sel) return;
    sel.innerHTML = '<option value="">— не призначено —</option>';
    for (const u of usersData) {
        const opt = document.createElement('option');
        opt.value = u.id;
        opt.textContent = u.name || u.username;
        sel.appendChild(opt);
    }
    applyDefaultLeadAssignee();
}

async function loadLeads({ preservePosition = false, finishedToggle = null } = {}) {
    const loadSeq = ++leadLoadSeq;
    const visibleCount = preservePosition ? Math.max(LEAD_TABLE_PAGE_SIZE, leadsData.length) : LEAD_TABLE_PAGE_SIZE;
    const scrollPositions = preservePosition ? [...document.querySelectorAll('main, .main-content, .leads-table-wrap, #kanbanView, .kanban-cards')]
        .map(el => ({ el, stage: el.dataset.stage, top: el.scrollTop, left: el.scrollLeft })) : [];
    const pageScroll = { x: window.scrollX, y: window.scrollY };
    const tbody = document.getElementById('leadsTableBody');
    if (tbody && !preservePosition) tbody.innerHTML = `<tr><td colspan="${LEAD_TABLE_COLUMN_COUNT}" class="empty-state">Завантаження...</td></tr>`;
    syncLeadPresentationUi();
    syncLeadBoardControlsUi();
    if (!preservePosition) renderLeadExplainability({ loading: true });
    currentTypeFilter = leadTypeForCurrentQueue();
    leadCustomerSearchMatches = [];
    leadCustomerSearchQuery = '';
    try {
        const params = leadListParams();
        const search = document.getElementById('leadsSearch')?.value?.trim();
        const statsPromise = loadLeadQueueStats();
        let leadsResult;
        if (currentView === 'kanban') {
            leadsResult = await fetchKanbanLeadPages(params, { preservePosition });
        } else {
            leadsResult = await fetchLeadWindow(params, visibleCount);
        }
        const stats = await statsPromise;
        if (loadSeq !== leadLoadSeq) return;
        leadStatsData = stats;
        leadsData = leadsResult.leads;
        const returnToToggle = finishedToggle && document.activeElement === finishedToggle;
        pruneLeadSelection();
        if (currentView === 'table') leadPagination = { ...leadsResult.pagination, loadingMore: false };
        if (!currentLeadArchived && leadsData.length === 0 && shouldLoadLeadCustomerFallback(search)) {
            leadCustomerSearchQuery = search;
            leadCustomerSearchMatches = await loadLeadCustomerSearchFallback(search);
            if (loadSeq !== leadLoadSeq) return;
        }

        renderStats();
        if (currentView === 'kanban') {
            renderKanban();
        } else {
            renderTable();
        }
        syncWorkspaceHighlight();
        const result = document.getElementById('leadResultCount');
        if (result) {
            const collapsed = currentView === 'kanban' && kanbanShowsCollapsedFinishedGroup();
            const total = normalizeLeadCount(leadsResult.pagination.total) + (collapsed ? kanbanFinishedGroupTotal() : 0);
            result.textContent = 'Знайдено лідів: ' + total;
        }
        if (preservePosition) {
            for (const position of scrollPositions) {
                const el = position.el.isConnected ? position.el
                    : [...document.querySelectorAll('.kanban-cards')].find(item => item.dataset.stage === position.stage);
                if (el) { el.scrollTop = position.top; el.scrollLeft = position.left; }
            }
            if (window.scrollX !== pageScroll.x || window.scrollY !== pageScroll.y) window.scrollTo(pageScroll.x, pageScroll.y);
        }
        if (finishedToggle) {
            saveLeadView();
            if (returnToToggle) {
                const next = document.querySelector('[data-kanban-finished-toggle]');
                next?.focus({ preventScroll: true });
                next?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
        }
    } catch (err) {
        if (loadSeq !== leadLoadSeq) return;
        if (finishedToggle) {
            leadFinishedExpanded = finishedToggle.getAttribute('aria-expanded') === 'true';
            if (typeof showNotification === 'function') showNotification('Не вдалося оновити завершені етапи.', 'warning');
            return;
        }
        console.error('Load leads error', err);
        if (preservePosition) {
            if (typeof showNotification === 'function') showNotification('Список не оновився. Повторіть завантаження.', 'warning');
            return;
        }
        const tbody = document.getElementById('leadsTableBody');
        const retryHtml = '<button type="button" class="btn-secondary" data-lead-retry>Повторити</button>';
        if (currentView === 'kanban') {
            const kanbanWrap = document.getElementById('kanbanView');
            if (kanbanWrap) kanbanWrap.innerHTML = `<div class="kanban-empty">Помилка завантаження. ${retryHtml}</div>`;
        } else if (tbody) {
            tbody.innerHTML = `<tr><td colspan="${LEAD_TABLE_COLUMN_COUNT}" class="empty-state">Помилка завантаження ${retryHtml}</td></tr>`;
        }
    }
}

async function loadLeadQueueStats() {
    try {
        const res = await apiFetch(`/api/leads/stats${currentLeadShowTest ? '' : '?exclude_test=1'}`);
        if (!res) return null;
        if (!res.ok) throw new Error(`Lead stats failed: ${res.status}`);
        const data = await res.json();
        return data || null;
    } catch (err) {
        if (err?.message === 'Unauthorized') throw err;
        console.warn('Failed to load lead queue stats', err);
        return null;
    }
}

function leadQueueMeta(queue = currentLeadQueue) {
    return LEAD_QUEUE_FILTERS[queue] || LEAD_QUEUE_FILTERS[DEFAULT_LEAD_QUEUE];
}

function leadTypeForQueue(queue = currentLeadQueue) {
    return leadQueueMeta(queue).leadType || '';
}

function leadTypeForCurrentQueue() {
    return leadTypeForQueue(currentLeadQueue);
}

function leadQueueFromLeadType(type) {
    const normalized = LEAD_TYPE_MAP[type] || type === LEAD_UNRATED.key ? type : '';
    return Object.entries(LEAD_QUEUE_FILTERS).find(([, meta]) => meta.leadType === normalized)?.[0] || 'all';
}

function normalizeLeadQueue(value) {
    return LEAD_QUEUE_FILTERS[value] ? value : DEFAULT_LEAD_QUEUE;
}

function activeLeadQueueKey() {
    return currentLeadReturnLater ? LEAD_RETURN_LATER_QUEUE : currentLeadQueue;
}

function syncLeadQueueUi() {
    const activeKey = activeLeadQueueKey();
    document.querySelectorAll('[data-lead-queue]').forEach(btn => {
        const active = btn.dataset.leadQueue === activeKey;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-lead-queue-summary-item]').forEach(btn => {
        const active = btn.dataset.leadQueueSummaryItem === activeKey;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

function setLeadQueue(queue, { replace = true } = {}) {
    clearDashboardLeadSelection();
    if (queue === LEAD_RETURN_LATER_QUEUE) {
        currentLeadReturnLater = true;
        currentLeadQueue = DEFAULT_LEAD_QUEUE;
    } else {
        currentLeadReturnLater = false;
        currentLeadQueue = normalizeLeadQueue(queue);
    }
    currentTypeFilter = leadTypeForCurrentQueue();
    syncLeadQueueUi();
    syncLeadUrlState({ replace });
    loadLeads();
}

function leadSearchText() {
    return document.getElementById('leadsSearch')?.value?.trim() || '';
}

// "Активні" means open stages (L-05). A search looks in every queue and stage. Finished leads stay reachable through the
// stage filter "Завершені" and the collapsed board group.
function shouldScopeQueueToOpenStages(forKanban) {
    return !forKanban
        && !leadSearchText()
        && !currentLeadReturnLater
        && !currentPipelineStage
        && !currentLeadLifecycleFilter
        && !currentFilter
        && (currentLeadQueue === DEFAULT_LEAD_QUEUE || currentLeadQueue === 'unrated');
}

function effectiveLeadSort() {
    if (currentLeadReturnLater && currentLeadSort === DEFAULT_LEAD_SORT) return 'return_asc';
    return LEAD_SORT_LABELS[currentLeadSort] ? currentLeadSort : DEFAULT_LEAD_SORT;
}

function leadListParams({ forKanban = currentView === 'kanban' } = {}) {
    const params = new URLSearchParams();
    if (currentLeadArchived) {
        params.set('archived', 'only');
        if (!currentLeadShowTest) params.set('exclude_test', '1');
        if (!forKanban) params.set('sort', effectiveLeadSort());
        if (currentPipelineStage) params.set('pipeline_stage', currentPipelineStage);
        if (currentLeadLifecycleFilter) params.set('lifecycle', currentLeadLifecycleFilter);
        if (currentDateFilter) params.set('event_date', currentDateFilter);
        const archiveMine = currentLeadMineOnly ? currentLeadAssigneeIdForFilter() : '';
        if (archiveMine) params.set('assigned_to', archiveMine);
        const archiveSearch = leadSearchText();
        if (archiveSearch) params.set('search', archiveSearch);
        return params;
    }
    if (currentFilter) params.set('status', currentFilter);
    const search = leadSearchText();
    if (currentTypeFilter && !currentLeadReturnLater && !search) params.set('lead_type', currentTypeFilter);
    if (currentDateFilter) params.set('event_date', currentDateFilter);
    if (currentPipelineStage) params.set('pipeline_stage', currentPipelineStage);
    if (currentLeadAttentionFilter) params.set('attention', currentLeadAttentionFilter);
    if (currentLeadLifecycleFilter) params.set('lifecycle', currentLeadLifecycleFilter);
    else if (shouldScopeQueueToOpenStages(forKanban)) params.set('lifecycle', 'active');
    if (currentLeadReturnLater) params.set('return_later', '1');
    const mine = currentLeadMineOnly ? currentLeadAssigneeIdForFilter() : '';
    if (mine) params.set('assigned_to', mine);
    if (!currentLeadShowTest) params.set('exclude_test', '1');
    if (!forKanban) params.set('sort', effectiveLeadSort());
    if (search) params.set('search', search);
    return params;
}

async function fetchLeadPage(baseParams, { limit = LEAD_TABLE_PAGE_SIZE, offset = 0, order = '' } = {}) {
    const params = new URLSearchParams(baseParams);
    params.set('limit', String(limit));
    params.set('offset', String(Math.max(0, Number(offset) || 0)));
    if (order) params.set('order', order);
    const res = await apiFetch(`/api/leads?${params}`);
    if (!res?.ok) throw new Error(`Lead list failed: ${res?.status || 'offline'}`);
    const data = await res.json();
    return {
        leads: Array.isArray(data?.leads) ? data.leads : [],
        pagination: data?.pagination || { total: 0, limit, offset, nextOffset: offset, hasMore: false }
    };
}

async function fetchLeadWindow(baseParams, count, order = '') {
    let page = await fetchLeadPage(baseParams, { limit: LEAD_TABLE_PAGE_SIZE, offset: 0, order });
    const records = [...page.leads];
    while (records.length < count && page.pagination.hasMore) {
        const offset = Number(page.pagination.nextOffset);
        if (!Number.isInteger(offset) || offset <= Number(page.pagination.offset || 0)) break;
        page = await fetchLeadPage(baseParams, { limit: LEAD_TABLE_PAGE_SIZE, offset, order });
        records.push(...page.leads);
        if (!page.leads.length) break;
    }
    return { leads: records, pagination: page.pagination };
}

function kanbanFinishedGroupExpanded() {
    return leadFinishedExpanded
        || currentLeadLifecycleFilter === 'finished'
        || isLeadFinishedStage(currentPipelineStage);
}

function kanbanVisibleStageKeys() {
    if (currentPipelineStage) return [currentPipelineStage];
    if (currentLeadLifecycleFilter === 'finished') return [...LEAD_FINISHED_STAGE_KEYS];
    const open = [...LEAD_OPEN_STAGE_KEYS];
    if (currentLeadLifecycleFilter === 'active' || currentLeadAttentionFilter) return open;
    return kanbanFinishedGroupExpanded() ? [...open, ...LEAD_FINISHED_STAGE_KEYS] : open;
}

function kanbanShowsCollapsedFinishedGroup() {
    return !currentPipelineStage
        && !currentLeadLifecycleFilter
        && !currentLeadAttentionFilter
        && !kanbanFinishedGroupExpanded();
}

// The collapsed "Завершені" group needs only totals, not cards (L-03).
async function fetchKanbanFinishedCounts(baseParams) {
    const summary = new URLSearchParams(baseParams);
    // Explicit stage filters used to take precedence over status for all three counts.
    summary.delete('status');
    summary.set('lifecycle', 'finished');
    summary.set('summary', 'finished');
    summary.set('limit', '1'); // Bound the list response from an older server.
    const response = await apiFetch(`/api/leads?${summary}`);
    if (!response?.ok) throw new Error('Finished totals unavailable');
    const data = await response.json();
    if (data?.success === true && LEAD_FINISHED_STAGE_KEYS.every(stage =>
        Number.isSafeInteger(data.finishedCounts?.[stage]) && data.finishedCounts[stage] >= 0
    )) return data.finishedCounts;

    // Only an older, successful list response permits the compatibility path.
    if (data?.success !== true || !Array.isArray(data.leads) || !data.pagination || 'finishedCounts' in data) {
        throw new Error('Invalid finished totals');
    }
    const entries = await Promise.all(LEAD_FINISHED_STAGE_KEYS.map(async stage => {
        const params = new URLSearchParams(baseParams);
        params.set('pipeline_stage', stage);
        params.delete('lifecycle');
        const page = await fetchLeadPage(params, { limit: 1, offset: 0, order: 'kanban' });
        return [stage, normalizeLeadCount(page.pagination?.total)];
    }));
    return Object.fromEntries(entries);
}

async function fetchKanbanLeadPages(baseParams, { preservePosition = false } = {}) {
    const loadSeq = leadLoadSeq;
    const stages = kanbanVisibleStageKeys();
    const finishedCountsPromise = kanbanShowsCollapsedFinishedGroup()
        ? fetchKanbanFinishedCounts(baseParams)
        : Promise.resolve({});
    // The failure is handled below, after the pages load; this only stops an "unhandled rejection" meanwhile.
    finishedCountsPromise.catch(() => {});
    const pages = await Promise.all(stages.map(async stage => {
        const params = new URLSearchParams(baseParams);
        params.set('pipeline_stage', stage);
        const count = preservePosition ? Math.max(LEAD_KANBAN_PAGE_SIZE, leadsData.filter(lead => lead.pipeline_stage === stage).length) : LEAD_KANBAN_PAGE_SIZE;
        const page = await fetchLeadWindow(params, count, 'kanban');
        return [stage, page];
    }));
    let finishedCountsFailed = false;
    const finishedCounts = await finishedCountsPromise.catch(err => {
        console.warn('Failed to load finished lead counts', err);
        finishedCountsFailed = true;
        return {};
    });
    if (loadSeq === leadLoadSeq) {
        leadKanbanPagination = Object.fromEntries(pages.map(([stage, page]) => [stage, { ...page.pagination, loadingMore: false }]));
        leadFinishedCounts = finishedCounts;
        leadFinishedCountsFailed = finishedCountsFailed;
    }
    return {
        leads: pages.flatMap(([, page]) => page.leads),
        pagination: { total: pages.reduce((sum, [, page]) => sum + Number(page.pagination.total || 0), 0), hasMore: pages.some(([, page]) => page.pagination.hasMore) }
    };
}

async function loadMoreLeads({ stage = '' } = {}) {
    // Load-more requests from separate Kanban columns may run in parallel.
    // Capture the active list generation without invalidating sibling columns;
    // a new filter/view load still increments leadLoadSeq and rejects stale data.
    const loadSeq = leadLoadSeq;
    const isKanban = currentView === 'kanban';
    const state = isKanban ? leadKanbanPagination[stage] : leadPagination;
    if (!state?.hasMore || state.loadingMore) return;
    const nextState = { ...state, loadingMore: true };
    if (isKanban) leadKanbanPagination = { ...leadKanbanPagination, [stage]: nextState };
    else leadPagination = nextState;
    if (isKanban) updateKanbanLoadMoreButton(stage); else renderTable();

    try {
        const params = leadListParams();
        if (isKanban) params.set('pipeline_stage', stage);
        const page = await fetchLeadPage(params, {
            limit: isKanban ? LEAD_KANBAN_PAGE_SIZE : LEAD_TABLE_PAGE_SIZE,
            offset: state.nextOffset,
            order: isKanban ? 'kanban' : ''
        });
        if (loadSeq !== leadLoadSeq) return;
        const existingIds = new Set(leadsData.map(lead => Number(lead.id)));
        leadsData = [...leadsData, ...page.leads.filter(lead => !existingIds.has(Number(lead.id)))];
        if (isKanban) leadKanbanPagination = { ...leadKanbanPagination, [stage]: { ...page.pagination, loadingMore: false } };
        else leadPagination = { ...page.pagination, loadingMore: false };
        if (isKanban) {
            const hasOtherStages = page.leads.some(lead => (lead.pipeline_stage || 'new') !== stage);
            renderKanban(hasOtherStages ? '' : stage);
        } else renderTable();
    } catch (err) {
        if (loadSeq !== leadLoadSeq) return;
        console.error('Load more leads error', err);
        if (isKanban) leadKanbanPagination = { ...leadKanbanPagination, [stage]: { ...state, loadingMore: false } };
        else leadPagination = { ...state, loadingMore: false };
        if (typeof showNotification === 'function') showNotification('Не вдалося завантажити наступні ліди. Спробуйте ще раз.', 'error');
        if (isKanban) updateKanbanLoadMoreButton(stage); else renderTable();
    }
}

function normalizeLeadCount(value) {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
}

function leadQueueCountsFromStats(stats = leadStatsData) {
    const classification = stats?.classificationStats || stats?.typeStats || {};
    const operational = stats?.operationalQueueStats || {};
    // L-05: "Активні" are quality leads in open stages only.
    const active = normalizeLeadCount(stats?.salesOpenTotal ?? classification.quality ?? stats?.salesTotal ?? stats?.total);
    const unrated = normalizeLeadCount(stats?.unratedOpenTotal);
    const collaboration = normalizeLeadCount(operational.collaboration ?? classification.collaboration);
    const informational = normalizeLeadCount(operational.informational ?? classification.informational);
    const screened = normalizeLeadCount(operational.low_quality ?? classification.low_quality);
    const spam = normalizeLeadCount(operational.spam ?? classification.spam);
    const all = normalizeLeadCount(stats?.allTotal ?? (active + collaboration + informational + screened + spam));
    const returnLater = normalizeLeadCount(stats?.returnLater?.total);
    return { active, unrated, collaboration, informational, screened, spam, all, [LEAD_RETURN_LATER_QUEUE]: returnLater };
}

function leadQueueCount(queue, counts) {
    // Without statistics the real number is unknown; the loaded page is not the total.
    return counts ? normalizeLeadCount(counts[queue]) : '—';
}

function leadConversionSummaryHtml(stats = leadStatsData) {
    const conversion = stats?.conversion30d;
    if (!conversion) return '';
    const created = normalizeLeadCount(conversion.created);
    const booked = normalizeLeadCount(conversion.booked);
    const rate = created > 0 && Number.isFinite(Number(conversion.rate)) ? `${Number(conversion.rate)}%` : '—';
    const detail = created > 0 ? `${booked} з ${created}` : 'нових лідів не було';
    return `<div class="lead-conversion-summary" role="status">
        <span class="lead-conversion-label">Конверсія в бронювання за 30 днів</span>
        <strong class="lead-conversion-value">${escapeHtml(rate)}</strong>
        <span class="lead-conversion-detail">${escapeHtml(detail)}</span>
        <button type="button" class="lead-loss-report-link" onclick="openLeadLossReport()">Причини втрат</button>
    </div>`;
}

function renderStats() {
    const container = document.getElementById('leadsStats');
    if (!container) return;
    container.classList.add('leads-stats--queue-summary');

    const counts = leadStatsData ? leadQueueCountsFromStats(leadStatsData) : null;
    const activeKey = activeLeadQueueKey();
    const queueEntries = [
        ...LEAD_QUEUE_SUMMARY_ORDER.map(queue => ({ key: queue, label: leadQueueMeta(queue).label })),
        { key: LEAD_RETURN_LATER_QUEUE, label: 'Повернути пізніше' }
    ];
    const returnDue = normalizeLeadCount(leadStatsData?.returnLater?.due);
    const tabs = queueEntries.map(({ key, label }) => {
        const isActive = key === activeKey;
        const count = leadQueueCount(key, counts);
        const dueBadge = key === LEAD_RETURN_LATER_QUEUE && returnDue
            ? `<span class="lead-queue-summary-due">сьогодні ${returnDue}</span>`
            : '';
        const separator = key === LEAD_RETURN_LATER_QUEUE ? '<span class="std-tabs-sep" aria-hidden="true"></span>' : '';
        return `${separator}<button type="button" class="std-tab lead-queue-summary-chip${isActive ? ' is-active' : ''}${key === LEAD_RETURN_LATER_QUEUE ? ' lead-queue-summary-chip--return' : ''}" data-lead-queue-summary-item="${key}" onclick="setLeadQueue('${key}')" aria-pressed="${isActive ? 'true' : 'false'}">
            <span class="lead-queue-summary-label">${escapeHtml(label)}</span>
            <strong class="lead-queue-summary-count">${count}</strong>${dueBadge}
        </button>`;
    }).join('');

    container.innerHTML = `
        <div class="lead-queue-summary-row">
            <div class="std-tabs lead-queue-summary" role="group" aria-label="Черги лідів з кількістю записів">
                ${tabs}
            </div>
            <button type="button" class="lead-workflow-info-btn" id="leadWorkflowInfoBtn" aria-label="Пояснення типів ліда й етапів" aria-haspopup="dialog" aria-controls="leadWorkflowInfoModal">i</button>
        </div>
    `;
    const headLine = document.getElementById('leadsHeadSub');
    if (headLine) headLine.innerHTML = leadConversionSummaryHtml();
    bindLeadWorkflowInfoButton();
    revealActiveLeadQueueTab();
}

// The tab row scrolls on narrow screens; keep the chosen queue on screen.
function revealActiveLeadQueueTab() {
    const strip = document.querySelector('#leadsStats .lead-queue-summary');
    const tab = strip?.querySelector('.lead-queue-summary-chip.is-active');
    if (!tab || strip.scrollWidth <= strip.clientWidth) return;
    const stripBox = strip.getBoundingClientRect();
    const tabBox = tab.getBoundingClientRect();
    if (tabBox.left >= stripBox.left && tabBox.right <= stripBox.right) return;
    strip.scrollLeft += tabBox.left - stripBox.left - (stripBox.width - tabBox.width) / 2;
}

function leadPotentialValue(lead) {
    if (!canViewLeadRevenue()) return 0;
    const value = Number(lead?.potential_value ?? lead?.potentialValue ?? lead?.budget_approx ?? 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
}

function isActiveKanbanLead(lead) {
    const type = lead?.lead_type || 'quality';
    return ACTIVE_KANBAN_LEAD_TYPES.has(type);
}

// L-02: red only for open stages without movement for 2+ days; nothing otherwise.
function getIdleColor(lead) {
    return leadNeedsAttention(lead) ? 'idle-red' : '';
}

// The old funnel bar ("→ 20%") was removed (L-05). The mailing view code that
// still calls this lives in another stream and is no longer reachable.
function hideFunnelBar() {}

function todayKyiv(offsetDays = 0) {
    const date = new Date();
    date.setDate(date.getDate() + offsetDays);
    return date.toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });
}

function leadDateFilterLabel(value) {
    if (!value) return '';
    if (value === todayKyiv(0)) return 'Сьогодні';
    if (value === todayKyiv(1)) return 'Завтра';
    return value;
}

function leadPipelineStageLabel(value) {
    return LEAD_DICTIONARY.stageLabel(value);
}

function normalizeLeadCreateStage(value, fallback = 'new') {
    const raw = String(value || '').trim();
    const matched = PIPELINE_STAGES.some(stage => stage.key === raw) ? raw : '';
    return matched || fallback;
}

function positiveLeadQueryId(value) {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function readLeadCreateCustomerId(params = new URLSearchParams()) {
    for (const key of LEAD_CREATE_CUSTOMER_PARAMS) {
        const id = positiveLeadQueryId(params.get(key));
        if (id) return id;
    }
    return null;
}

function leadCreateHandoffRequestFromUrl(params = new URLSearchParams()) {
    const api = window.CrmCreateHandoff;
    if (!api) return null;
    const currentRequest = api.readRequestFromUrl?.(window.location.href);
    if (currentRequest?.entity === 'lead') return currentRequest;

    const token = String(params.get(LEAD_CREATE_HANDOFF_PARAM) || '').trim();
    if (!token) return null;
    try {
        return api.createRequest({
            entity: 'lead',
            businessContext: leadBusinessContext(),
            token,
            returnPath: params.get(api.RETURN_PARAM) || ''
        });
    } catch (err) {
        console.warn('Invalid lead create handoff request', err);
        return null;
    }
}

function readLeadCreateDeepLinkOptions() {
    const params = new URLSearchParams(window.location.search);
    if (params.get(LEAD_CREATE_ACTION_PARAM) !== 'create') return null;
    const origin = String(params.get(LEAD_CREATE_ORIGIN_PARAM) || '').trim();
    const fromBooking = origin === LEAD_BOOKING_CREATE_ORIGIN;
    const createStage = fromBooking ? 'deal' : normalizeLeadCreateStage(params.get(LEAD_CREATE_STAGE_PARAM), 'new');
    return {
        createStage,
        origin,
        lockStage: fromBooking,
        sourceCustomerId: readLeadCreateCustomerId(params),
        handoffRequest: leadCreateHandoffRequestFromUrl(params)
    };
}

function clearLeadCreateUrlParams() {
    if (!window.history || !window.location) return;
    const url = new URL(window.location.href);
    const before = url.search;
    [LEAD_CREATE_ACTION_PARAM, LEAD_CREATE_STAGE_PARAM, LEAD_CREATE_ORIGIN_PARAM, LEAD_CREATE_HANDOFF_PARAM, ...LEAD_CREATE_CUSTOMER_PARAMS].forEach(key => {
        url.searchParams.delete(key);
    });
    const handoffApi = window.CrmCreateHandoff;
    [
        handoffApi?.HANDOFF_PARAM,
        handoffApi?.TOKEN_PARAM,
        handoffApi?.CONTEXT_PARAM,
        handoffApi?.ENTITY_PARAM,
        handoffApi?.RETURN_PARAM
    ].filter(Boolean).forEach(key => url.searchParams.delete(key));
    if (url.search === before) return;
    const previousState = window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
    window.history.replaceState({ ...previousState, leadCreateDeepLinkConsumed: true }, '', `${url.pathname}${url.search}${url.hash}`);
}

async function loadLeadCreateCustomer(customerId) {
    const normalizedCustomerId = positiveLeadQueryId(customerId);
    if (!normalizedCustomerId) return null;

    const res = await apiFetch(`/api/customers/${normalizedCustomerId}`);
    if (!res) return null;
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
        throw new Error(payload.error || '\u041d\u0435 \u0432\u0434\u0430\u043b\u043e\u0441\u044f \u0437\u0430\u0432\u0430\u043d\u0442\u0430\u0436\u0438\u0442\u0438 \u043a\u0430\u0440\u0442\u043a\u0443 \u043a\u043b\u0456\u0454\u043d\u0442\u0430');
    }
    return positiveLeadQueryId(payload.id) ? payload : null;
}

async function maybeOpenLeadCreateFromUrl() {
    const options = readLeadCreateDeepLinkOptions();
    if (!options) return false;
    clearLeadCreateUrlParams();

    let sourceCustomer = null;
    let sourceCustomerLoadFailed = false;
    if (options.sourceCustomerId) {
        try {
            sourceCustomer = await loadLeadCreateCustomer(options.sourceCustomerId);
            sourceCustomerLoadFailed = !sourceCustomer;
        } catch (err) {
            sourceCustomerLoadFailed = true;
            console.warn('Lead create customer prefill failed', err);
        }
    }

    if (!(await openAddModal(options))) return false;
    if (sourceCustomer) {
        prefillLeadModalFromCustomer(sourceCustomer, { includeFallbackNote: false });
    } else if (sourceCustomerLoadFailed && typeof showNotification === 'function') {
        showNotification('\u041a\u0430\u0440\u0442\u043a\u0443 \u043a\u043b\u0456\u0454\u043d\u0442\u0430 \u043d\u0435 \u0432\u0434\u0430\u043b\u043e\u0441\u044f \u0437\u0430\u0432\u0430\u043d\u0442\u0430\u0436\u0438\u0442\u0438. \u0412\u0432\u0435\u0434\u0456\u0442\u044c \u0456\u043c\u02bc\u044f \u0432\u0440\u0443\u0447\u043d\u0443; \u0437\u0432\u02bc\u044f\u0437\u043e\u043a \u0456\u0437 \u0432\u0438\u0431\u0440\u0430\u043d\u0438\u043c \u043a\u043b\u0456\u0454\u043d\u0442\u043e\u043c \u0431\u0443\u0434\u0435 \u0437\u0431\u0435\u0440\u0435\u0436\u0435\u043d\u043e.', 'warning');
    }
    return true;
}

function normalizeLeadCanonicalRoute() {
    if (!window.history || !window.location) return;
    const currentPath = window.location.pathname.replace(/\/$/, '').replace(/\.html$/i, '') || '/';
    if (currentPath !== '/leads') return;
    const url = new URL(window.location.href);
    url.pathname = '/sales-funnel';
    const previousState = window.history.state && typeof window.history.state === 'object'
        ? window.history.state
        : {};
    window.history.replaceState({ ...previousState, leadsRoute: 'sales-funnel' }, '', url);
}

// Persist only view settings. Filters, searches and lead details stay out of storage.
let preferredLeadView = 'table';

function leadViewStorageKey() {
    const userId = currentLeadUser()?.id;
    return userId ? 'leads.view.v1:' + userId + ':' + leadBusinessContext() : null;
}

function restoreLeadView(requestedView) {
    const key = leadViewStorageKey();
    let saved;
    try { if (key) saved = JSON.parse(localStorage.getItem(key)); } catch { /* Unavailable or invalid storage. */ }
    preferredLeadView = LEAD_VIEW_MODES.has(requestedView) ? requestedView
        : LEAD_VIEW_MODES.has(saved?.view) ? saved.view : 'table';
    leadFinishedExpanded = saved?.finished === true;
    setLeadViewButtons(currentLeadArchived ? 'table' : preferredLeadView);
}

function saveLeadView() {
    const key = leadViewStorageKey();
    if (!key) return;
    try {
        localStorage.setItem(key, JSON.stringify({ view: preferredLeadView, finished: leadFinishedExpanded }));
    } catch { /* The current page still works without storage. */ }
}

function setArchiveView(enabled) {
    clearDashboardLeadSelection();
    currentLeadArchived = enabled;
    setLeadViewButtons(enabled ? 'table' : preferredLeadView);
}

// The dashboard source is URL-only. It must never survive a queue or business change.
function isDashboardLeadSelection() {
    return currentLeadAttentionFilter === 'stale_contact_48h'
        && new URLSearchParams(window.location.search).get('dashboardFilter') === currentLeadAttentionFilter;
}

function clearDashboardLeadSelection() {
    if (!isDashboardLeadSelection()) return;
    currentPipelineStage = '';
    currentLeadAttentionFilter = '';
    currentLeadLifecycleFilter = '';
}

function applyLeadQueryParams() {
    setupLeadBoardControls();
    const params = new URLSearchParams(window.location.search);
    const requestedView = params.get('view');
    const requestedStage = params.get('pipeline_stage') || params.get('stage') || '';
    currentPipelineStage = PIPELINE_STAGES.some(stage => stage.key === requestedStage) ? requestedStage : '';
    const requestedAttention = params.get('attention') || '';
    currentLeadAttentionFilter = requestedAttention === 'stale_contact_48h' ? requestedAttention : '';
    const requestedLifecycle = params.get('lifecycle') || '';
    currentLeadLifecycleFilter = ['active', 'finished'].includes(requestedLifecycle) ? requestedLifecycle : '';
    currentFilter = params.get('status') || '';
    const requestedQueue = params.get('lead_queue') || params.get('queue');
    if (LEAD_QUEUE_FILTERS[requestedQueue]) {
        currentLeadQueue = requestedQueue;
    } else if (params.has('lead_type')) {
        currentLeadQueue = leadQueueFromLeadType(params.get('lead_type'));
    } else {
        currentLeadQueue = DEFAULT_LEAD_QUEUE;
    }
    currentLeadReturnLater = params.get('return_later') === '1' || requestedQueue === LEAD_RETURN_LATER_QUEUE;
    currentLeadMineOnly = params.get('mine') === '1';
    currentLeadShowTest = params.get('show_test') === '1';
    currentLeadArchived = params.get('archived') === '1';
    restoreLeadView(requestedView);
    const requestedSort = params.get('sort') || '';
    currentLeadSort = LEAD_SORT_LABELS[requestedSort] ? requestedSort : DEFAULT_LEAD_SORT;
    currentTypeFilter = leadTypeForCurrentQueue();
    currentDateFilter = params.get('event_date') || '';
    // The address names the whole selection: what it does not name must not stay from the previous step.
    const search = document.getElementById('leadsSearch');
    if (search) search.value = params.get('search') || '';
    syncLeadQueueUi();
    syncLeadBoardControlsUi();
}

function syncLeadUrlState({ replace = true } = {}) {
    if (!window.history || !window.location) return;
    const url = new URL(window.location.href);
    const setOrDelete = (key, value) => {
        const clean = String(value || '').trim();
        if (clean) url.searchParams.set(key, clean);
        else url.searchParams.delete(key);
    };

    if (currentView === 'kanban') {
        url.searchParams.set('view', currentView);
    } else if (currentLeadArchived && preferredLeadView === 'kanban') {
        url.searchParams.set('view', preferredLeadView);
    } else {
        url.searchParams.delete('view');
    }
    setOrDelete('status', currentFilter);
    if (currentLeadQueue !== DEFAULT_LEAD_QUEUE) {
        url.searchParams.set('lead_queue', currentLeadQueue);
    } else {
        url.searchParams.delete('lead_queue');
    }
    url.searchParams.delete('queue');
    url.searchParams.delete('lead_type');
    setOrDelete('event_date', currentDateFilter);
    setOrDelete('pipeline_stage', currentPipelineStage);
    setOrDelete('attention', currentLeadAttentionFilter);
    if (!isDashboardLeadSelection()) url.searchParams.delete('dashboardFilter');
    setOrDelete('lifecycle', currentLeadLifecycleFilter);
    setOrDelete('return_later', currentLeadReturnLater ? '1' : '');
    setOrDelete('mine', currentLeadMineOnly ? '1' : '');
    setOrDelete('show_test', currentLeadShowTest ? '1' : '');
    setOrDelete('archived', currentLeadArchived ? '1' : '');
    setOrDelete('sort', currentLeadSort !== DEFAULT_LEAD_SORT ? currentLeadSort : '');
    url.searchParams.delete('stage');
    setOrDelete('search', document.getElementById('leadsSearch')?.value?.trim() || '');

    const next = `${url.pathname}${url.search}${url.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next === current) return;
    const previousState = window.history.state && typeof window.history.state === 'object'
        ? window.history.state
        : {};
    const state = { ...previousState, leadsView: currentView };
    if (replace) window.history.replaceState(state, '', url);
    else window.history.pushState(state, '', url);
}

function getLeadFilterSummary() {
    const search = document.getElementById('leadsSearch')?.value?.trim();
    const maysternyaMode = isMaysternyaLeadContext();
    return [
        currentLeadReturnLater ? { label: maysternyaMode ? 'Черга заявок' : 'Черга лідів', value: 'Повернути пізніше' } : null,
        !currentLeadReturnLater && !search && currentLeadQueue !== DEFAULT_LEAD_QUEUE ? { label: maysternyaMode ? 'Черга заявок' : 'Черга лідів', value: leadQueueMeta().label } : null,
        currentPipelineStage ? { label: 'Етап', value: leadPipelineStageLabel(currentPipelineStage) } : null,
        currentLeadAttentionFilter === 'stale_contact_48h' ? { label: 'Увага', value: 'Без контакту понад 48 год' } : null,
        currentLeadLifecycleFilter === 'active' ? { label: 'Етап', value: 'Незавершені' } : null,
        currentLeadLifecycleFilter === 'finished' ? { label: 'Етап', value: LEAD_FINISHED_GROUP_LABEL } : null,
        currentFilter ? { label: 'Статус', value: STATUS_MAP[currentFilter]?.label || currentFilter } : null,
        currentLeadMineOnly ? { label: 'Відповідальний', value: 'Мої' } : null,
        currentDateFilter ? { label: maysternyaMode ? 'Дата консультації' : 'Дата свята', value: leadDateFilterLabel(currentDateFilter) } : null,
        currentLeadShowTest ? { label: 'Тестові', value: 'показано' } : null,
        currentLeadArchived ? { label: 'Показано', value: 'Архів' } : null,
        search ? { label: 'Пошук', value: currentLeadReturnLater || currentLeadArchived ? search : `${search} · у всіх чергах` } : null
    ].filter(Boolean);
}

// «2 із 4 · »: how many of the active leads the number on the dashboard was about. Other filters of the person make
// the second number unknown, so only the first one is left.
function dashboardLeadSelectionCount() {
    const shown = currentView === 'kanban'
        ? kanbanVisibleStageKeys().reduce((sum, stage) => sum + normalizeLeadCount(leadKanbanPagination[stage]?.total), 0)
        : normalizeLeadCount(leadPagination.total);
    const narrowed = currentLeadQueue !== DEFAULT_LEAD_QUEUE || currentLeadMineOnly || currentDateFilter || currentFilter
        || currentLeadReturnLater || document.getElementById('leadsSearch')?.value?.trim();
    const active = narrowed || !leadStatsData ? 0 : leadQueueCountsFromStats().active;
    return active >= shown && active > 0 ? `${shown} із ${active} · ` : `${shown} · `;
}

function renderLeadExplainability({ loading = false } = {}) {
    if (!window.Explainability) return;
    const filters = getLeadFilterSummary();
    const fromDashboard = isDashboardLeadSelection();
    // «Незавершені» is a part of the number itself, so it is not named once more.
    const html = Explainability.renderFilterSummary(fromDashboard ? filters.filter(filter => filter.value !== 'Незавершені') : filters, {
        label: fromDashboard ? `${loading ? '' : dashboardLeadSelectionCount()}Фільтр із дашборду` : 'Фільтри лідів',
        clearAction: filters.length ? (fromDashboard ? 'leads-dashboard' : 'leads') : '',
        clearLabel: fromDashboard ? 'Показати всі' : 'Скинути фільтри'
    });
    Explainability.setRegion('leadsExplainability', html);
}

function shouldLoadLeadCustomerFallback(search) {
    return String(search || '').trim().length >= 2;
}

function leadCustomerFallbackQueries(search) {
    const trimmed = String(search || '').trim().replace(/\s+/g, ' ');
    if (trimmed.length < 2) return [];
    const compact = trimmed.replace(/\s+/g, '');
    return Array.from(new Set([trimmed, compact].filter(query => query.length >= 2)));
}

async function loadLeadCustomerSearchFallback(search) {
    const matches = [];
    const seenIds = new Set();
    for (const query of leadCustomerFallbackQueries(search)) {
        if (matches.length >= LEAD_CUSTOMER_FALLBACK_LIMIT) break;
        try {
            const params = new URLSearchParams({ q: query });
            const res = await fetch(leadApiUrl(`/api/customers/search?${params}`), {
                headers: getAuthHeaders(false)
            });
            if (!res || res.status === 401 || res.status === 403 || !res.ok) continue;
            const payload = await res.json().catch(() => []);
            const customers = Array.isArray(payload) ? payload : (Array.isArray(payload?.customers) ? payload.customers : []);
            for (const rawCustomer of customers) {
                const customer = normalizeLeadCustomerOption(rawCustomer);
                if (!customer || seenIds.has(customer.id)) continue;
                seenIds.add(customer.id);
                matches.push(customer);
                if (matches.length >= LEAD_CUSTOMER_FALLBACK_LIMIT) break;
            }
        } catch (err) {
            console.warn('Lead customer fallback search failed', err);
        }
    }
    return matches;
}

function leadCustomerFallbackChildrenText(customer = {}) {
    const children = Array.isArray(customer.children)
        ? customer.children.map(child => String(child?.name || child?.childName || child?.child_name || '').trim()).filter(Boolean)
        : [];
    if (children.length === 1) return children[0];
    if (children.length > 1) {
        const visible = children.slice(0, 3).join(', ');
        return children.length > 3 ? `${visible} +${children.length - 3}` : visible;
    }
    return customer.childName || '';
}

function leadCustomerInstagramValue(customer = {}) {
    const direct = String(customer.instagram || '').replace(/^@+/, '').trim();
    if (direct) return direct;
    const identities = Array.isArray(customer.socialIdentities) ? customer.socialIdentities : [];
    const instagram = identities.find(item => /instagram/i.test(String(item?.platform || item?.type || item?.channel || '')));
    return String(instagram?.value || instagram?.handle || instagram?.username || '').replace(/^@+/, '').trim();
}

function leadCustomerFallbackById(customerId) {
    const id = Number(customerId);
    if (!Number.isInteger(id) || id <= 0) return null;
    return (leadCustomerSearchMatches || []).find(customer => Number(customer.id) === id) || null;
}

function renderLeadCustomerSearchFallback() {
    const search = document.getElementById('leadsSearch')?.value?.trim() || '';
    const matches = Array.isArray(leadCustomerSearchMatches) ? leadCustomerSearchMatches.slice(0, LEAD_CUSTOMER_FALLBACK_LIMIT) : [];
    if (!shouldLoadLeadCustomerFallback(search) || search !== leadCustomerSearchQuery || matches.length === 0) return '';
    const visitLabel = isMaysternyaLeadContext() ? 'сес.' : 'віз.';
    const rows = matches.map(customer => {
        const childText = isMaysternyaLeadContext() ? '' : leadCustomerFallbackChildrenText(customer);
        const instagram = leadCustomerInstagramValue(customer);
        const totalBookings = normalizeLeadCount(customer.totalBookings);
        const customerHref = leadCrmContextHref('/customers', { open: customer.id }, customer.businessContext || leadBusinessContext());
        const createLeadDisabled = isLeadBusinessReadOnly() ? ' disabled aria-disabled="true"' : '';
        const meta = [
            customer.phone || '',
            instagram ? '@' + instagram : '',
            childText ? `Діти: ${childText}` : '',
            totalBookings ? `${totalBookings} ${visitLabel}` : ''
        ].filter(Boolean).join(' · ');
        return `<div class="lead-customer-link-preview" data-lead-customer-fallback-id="${escapeHtml(customer.id)}">
            <strong>${escapeHtml(customer.name)}</strong>
            ${meta ? `<span>${escapeHtml(meta)}</span>` : ''}
            <div class="lead-customer-fallback-actions" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-top:8px">
                <a class="workspace-action" href="${escapeHtml(customerHref)}">
                    <span>Відкрити клієнта</span>
                </a>
                <button type="button" class="workspace-action primary" data-lead-write-action="true" data-lead-customer-create-lead="${escapeHtml(customer.id)}"${createLeadDisabled}>
                    <span>Створити лід</span>
                    <span class="workspace-action-note">без автозбереження</span>
                </button>
            </div>
        </div>`;
    }).join('');
    return `<div class="lead-customer-search-fallback" role="status" aria-live="polite" style="display:grid;gap:8px;max-width:640px;margin:16px auto 0;text-align:left">
        <div class="lead-customer-link-hint" style="margin:0">Ліда не знайдено, але є клієнт</div>
        ${rows}
    </div>`;
}

function resetLeadFilters() {
    currentFilter = '';
    currentTypeFilter = leadTypeForCurrentQueue();
    currentDateFilter = '';
    currentPipelineStage = '';
    currentLeadAttentionFilter = '';
    currentLeadLifecycleFilter = '';
    currentLeadMineOnly = false;
    currentLeadShowTest = false;
    currentLeadSort = DEFAULT_LEAD_SORT;
    const search = document.getElementById('leadsSearch');
    if (search) search.value = '';
    syncLeadQueueUi();
    document.querySelectorAll('#dateBtns .filter-btn').forEach(btn => btn.classList.remove('active'));
    syncLeadBoardControlsUi();
    syncLeadUrlState();
    loadLeads();
}

const LEAD_RETURN_LATER_META = Object.freeze({
    label: 'Повернути пізніше',
    emptyTitle: 'Нагадувань немає',
    emptyMessage: 'Виберіть лідів у таблиці й поставте дату в «Повернути пізніше».'
});

function leadEmptyHtml() {
    if (currentLeadArchived) {
        const query = document.getElementById('leadsSearch')?.value?.trim();
        return query ? 'В архіві немає лідів за цим запитом. Змініть пошук або вийдіть з архіву.'
            : 'В архіві немає лідів. Вийдіть з архіву, щоб переглянути інші черги.';
    }
    const filters = getLeadFilterSummary();
    const queue = currentLeadReturnLater ? LEAD_RETURN_LATER_META : leadQueueMeta();
    const hasExtraFilters = filters.some(filter => !String(filter.label || '').startsWith('Черга'));
    const filteredTitle = leadSearchText() && !currentLeadReturnLater
        ? 'За цим пошуком у жодній черзі нічого немає'
        : `У черзі “${queue.label}” немає лідів за цими фільтрами`;
    const maysternyaMode = isMaysternyaLeadContext();
    const customerFallback = renderLeadCustomerSearchFallback();
    if (window.Explainability) {
        const emptyState = Explainability.renderEmptyState({
            icon: '🔎',
            title: hasExtraFilters
                ? filteredTitle
                : queue.emptyTitle,
            message: hasExtraFilters
                ? `Змініть етап, дату, «Мої» або пошук.`
                : queue.emptyMessage,
            clearAction: filters.length ? 'leads' : '',
            clearLabel: maysternyaMode ? 'Скинути фільтри заявок' : 'Скинути фільтри лідів'
        });
        return customerFallback
            ? `<div class="lead-empty-with-fallback" style="width:100%;max-width:760px;margin:0 auto">${emptyState}${customerFallback}</div>`
            : emptyState;
    }
    const text = hasExtraFilters
        ? filteredTitle
        : queue.emptyTitle;
    return customerFallback ? `${escapeHtml(text)}${customerFallback}` : text;
}

const LEAD_TABLE_COLUMN_COUNT = 10;

function leadStageDotHtml(stage) {
    return stage ? LEAD_DICTIONARY.stageDotHtml(stage.key) : '';
}

function leadStageDaysText(lead = {}) {
    if (!isLeadOpenStage(lead.pipeline_stage || 'new')) return '';
    return `на етапі ${formatDaysLabel(getDaysOnStage(lead))}`;
}

function leadMoveButtonHtml(lead = {}, { variant = 'table' } = {}) {
    const stageKey = lead.pipeline_stage || 'new';
    if (lead.archived_at) return escapeHtml(leadPipelineStageLabel(stageKey));
    const stage = PIPELINE_STAGES.find(item => item.key === stageKey);
    const name = lead.client_name || 'лід';
    if (variant === 'kanban') {
        return `<button type="button" draggable="false" class="kanban-action-btn kanban-move-btn" data-lead-move="${Number(lead.id)}" data-lead-stage="${escapeHtml(stageKey)}" data-kanban-interactive="true" aria-haspopup="menu" aria-expanded="false" aria-label="Перемістити: ${escapeHtml(name)}">Перемістити <span aria-hidden="true">▾</span></button>`;
    }
    return `<button type="button" class="lead-stage-btn" data-lead-move="${Number(lead.id)}" data-lead-stage="${escapeHtml(stageKey)}" data-lead-write-action="true" aria-haspopup="menu" aria-expanded="false" aria-label="Етап: ${escapeHtml(leadPipelineStageLabel(stageKey))}. Перемістити: ${escapeHtml(name)}">${leadStageDotHtml(stage)}<span>${escapeHtml(stage?.label || '—')}</span><span class="lead-stage-caret" aria-hidden="true">▾</span></button>`;
}

function renderTable() {
    const tbody = document.getElementById('leadsTableBody');
    const tableWrap = document.getElementById('tableView');
    const kanbanWrap = document.getElementById('kanbanView');
    const mailingWrap = document.getElementById('mailingView');
    if (tableWrap) tableWrap.style.display = '';
    if (kanbanWrap) kanbanWrap.style.display = 'none';
    if (mailingWrap) mailingWrap.style.display = 'none';

    if (!tbody) return;
    const maysternyaMode = isMaysternyaLeadContext();
    renderLeadExplainability();
    syncLeadTableSortUi();
    if (leadsData.length === 0) {
        tbody.innerHTML = `<tr><td colspan="${LEAD_TABLE_COLUMN_COUNT}" class="empty-state">${leadEmptyHtml()}</td></tr>`;
        renderLeadBulkBar();
        return;
    }

    const rows = leadsData.map(l => {
        const lt = leadShownTypeMeta(leadShownType(l.lead_type, l.lead_type_unrated));
        const src = leadSourceLabel(l);
        const created = formatLeadShortDate(l.created_at, { withYear: true }) || '—';
        const eventDate = formatLeadShortDate(leadEventDateValue(l), { withYear: true }) || '—';
        const assigned = l.assigned_name || '—';
        const idleClass = getIdleColor(l);
        const name = l.client_name || '—';
        const phoneHref = leadPhoneHref(l.phone);
        const daysText = leadStageDaysText(l);
        const selected = selectedLeadIds.has(Number(l.id));
        const maysternyaKind = isMaysternyaBotLead(l)
            ? leadSourceLabel('maysternya_bot')
            : (l.quality_category || l.request_topic || l.topic || lt.label);

        const bookingAction = leadBookingActionState(l);
        const convertBtn = !bookingAction.canBook ? '' : (bookingAction.needsModeChoice
            ? `<button type="button" role="menuitem" class="btn-convert" data-lead-booking-convert data-booking-lead-id="${Number(l.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="${escapeHtml(`${leadConversionActionLabel()}: ${name}`)}">${leadConversionActionLabel()}</button>`
            : `<button type="button" role="menuitem" class="btn-convert" onclick="convertLead(${Number(l.id)})">${leadConversionActionLabel()}</button>`);

        return `<tr class="${idleClass}${selected ? ' is-selected' : ''}${leadIsTest(l) ? ' is-test-lead' : ''}" data-lead-id="${l.id}">
            <td class="lead-col-select"><input type="checkbox" class="lead-row-select" data-lead-select="${l.id}"${l.archived_at ? ' disabled' : ''} aria-label="Вибрати: ${escapeHtml(name)}"${selected ? ' checked' : ''}></td>
            <td class="lead-col-client">
                <button type="button" class="lead-name-btn" aria-label="${maysternyaMode ? 'Відкрити заявку' : 'Відкрити лід'}: ${escapeHtml(name)}" data-lead-open="${l.id}" aria-describedby="leadDates-${Number(l.id)}">${escapeHtml(name)}</button>
                <span class="leads-sr-only" id="leadDates-${Number(l.id)}">Свято ${escapeHtml(eventDate)}. Створено ${escapeHtml(created)}.</span>
                ${leadTestChipHtml(l)}${leadReturnChipHtml(l)}
                ${l.instagram ? '<small class="lead-col-sub">Instagram</small>' : ''}
                ${idleClass ? '<span class="lead-attention-note">Без руху понад 2 дні</span>' : ''}
            </td>
            <td class="lead-col-phone">${phoneHref
                ? `<a class="lead-phone-link" href="${escapeHtml(phoneHref)}" aria-label="Зателефонувати: ${escapeHtml(l.phone)}"><span class="lead-phone-icon" aria-hidden="true">📞</span><span class="lead-phone-text">${escapeHtml(l.phone)}</span></a>`
                : escapeHtml(l.phone || '—')}</td>
            <td class="lead-col-source">${escapeHtml(src)}</td>
            <td class="lead-col-type"><span class="lead-type-badge ${isMaysternyaBotLead(l) ? 'type-bot-hooks' : lt.cls}">${maysternyaMode ? escapeHtml(maysternyaKind) : escapeHtml(lt.label)}</span></td>
            <td class="lead-col-stage">${leadMoveButtonHtml(l)}${daysText ? `<small class="lead-stage-days">${escapeHtml(daysText)}</small>` : ''}</td>
            <td class="lead-col-event">${escapeHtml(eventDate)}${l.program_name ? `<small class="lead-col-sub lead-program-name">${escapeHtml(l.program_name)}</small>` : ''}</td>
            <td class="lead-col-created">${escapeHtml(created)}</td>
            <td class="lead-col-assignee">${escapeHtml(assigned)}</td>
            <td class="lead-actions">
                ${l.archived_at ? leadArchivedActionsHtml(l, name) : `${leadTakeButtonHtml(l, name)}
                ${leadRowMoreMenuHtml(l, name, convertBtn, maysternyaMode)}`}
            </td>
        </tr>`;
    }).join('');
    const pagination = leadPagination || {};
    const loadMoreRow = pagination.hasMore
        ? `<tr class="lead-pagination-row"><td colspan="${LEAD_TABLE_COLUMN_COUNT}"><button type="button" class="btn-secondary" data-lead-load-more ${pagination.loadingMore ? 'disabled aria-disabled="true"' : ''}>${pagination.loadingMore ? 'Завантаження…' : `Завантажити ще (${leadsData.length} з ${pagination.total || '…'})`}</button></td></tr>`
        : '';
    tbody.innerHTML = rows + loadMoreRow;
    renderLeadBulkBar();
    syncLeadReadOnlyUi();
}

// ==========================================
// BOARD CONTROLS: filters, sorting, bulk, move menu (S5)
// ==========================================
function leadStageFilterValue() {
    if (currentPipelineStage) return currentPipelineStage;
    if (currentLeadLifecycleFilter === 'finished') return LEAD_FINISHED_GROUP_KEY;
    return '';
}

function renderLeadStageFilterOptions() {
    const select = document.getElementById('leadsStageFilter');
    if (!select || select.dataset.ready === 'true') return;
    const open = LEAD_OPEN_STAGE_KEYS.map(key => PIPELINE_STAGES.find(stage => stage.key === key)).filter(Boolean);
    const finished = LEAD_FINISHED_STAGE_KEYS.map(key => PIPELINE_STAGES.find(stage => stage.key === key)).filter(Boolean);
    select.innerHTML = [
        '<option value="">Усі етапи</option>',
        ...open.map(stage => `<option value="${stage.key}">${escapeHtml(stage.label)}</option>`),
        `<option value="${LEAD_FINISHED_GROUP_KEY}">${LEAD_FINISHED_GROUP_LABEL}: усі</option>`,
        ...finished.map(stage => `<option value="${stage.key}">${LEAD_FINISHED_GROUP_LABEL}: ${escapeHtml(stage.label)}</option>`)
    ].join('');
    select.dataset.ready = 'true';
}

function renderLeadSortOptions() {
    const select = document.getElementById('leadsSortSelect');
    if (!select || select.dataset.ready === 'true') return;
    select.innerHTML = Object.entries(LEAD_SORT_LABELS)
        .map(([key, label]) => `<option value="${key}">${escapeHtml(label)}</option>`)
        .join('');
    select.dataset.ready = 'true';
}

function renderLeadBulkStageOptions() {
    const select = document.getElementById('leadsBulkStage');
    if (!select || select.dataset.ready === 'true') return;
    select.innerHTML = ['<option value="">Новий етап…</option>',
        ...PIPELINE_STAGES.map(stage => `<option value="${stage.key}">${escapeHtml(stage.label)}</option>`)
    ].join('');
    select.dataset.ready = 'true';
}

function renderLeadBulkAssigneeOptions() {
    const select = document.getElementById('leadsBulkAssignee');
    if (!select) return;
    const current = select.value;
    select.innerHTML = ['<option value="">Відповідальний…</option>', '<option value="0">Без відповідального</option>',
        ...(usersData || []).map(user => `<option value="${Number(user.id)}">${escapeHtml(user.name || user.username || '')}</option>`)
    ].join('');
    if (current && Array.from(select.options).some(option => option.value === current)) select.value = current;
}

function leadActiveFilterCount() {
    return [
        leadStageFilterValue(),
        currentLeadAttentionFilter,
        currentLeadMineOnly,
        currentDateFilter,
        currentLeadShowTest,
        currentLeadArchived,
        currentLeadSort !== DEFAULT_LEAD_SORT
    ].filter(Boolean).length;
}

function syncLeadTableSortUi() {
    const sort = effectiveLeadSort();
    document.querySelectorAll('[data-lead-sort-col]').forEach(th => {
        const col = th.dataset.leadSortCol;
        let value = 'none';
        if (col === 'event' && sort === 'event_asc') value = 'ascending';
        if (col === 'event' && sort === 'event_desc') value = 'descending';
        if (col === 'created' && sort === 'created_asc') value = 'ascending';
        if (col === 'created' && sort === 'created_desc') value = 'descending';
        th.setAttribute('aria-sort', value);
    });
}

// Cards on the board keep the order people drag them into, so sorting is a table control.
function syncLeadSortAvailability() {
    const select = document.getElementById('leadsSortSelect');
    if (!select) return;
    const onBoard = currentView === 'kanban';
    select.disabled = onBoard;
    select.title = onBoard ? 'На дошці порядок карток змінюють перетягуванням' : '';
}

function syncLeadBoardControlsUi() {
    renderLeadStageFilterOptions();
    renderLeadSortOptions();
    renderLeadBulkStageOptions();
    const stageSelect = document.getElementById('leadsStageFilter');
    if (stageSelect) stageSelect.value = leadStageFilterValue();
    const sortSelect = document.getElementById('leadsSortSelect');
    if (sortSelect) sortSelect.value = LEAD_SORT_LABELS[currentLeadSort] ? currentLeadSort : DEFAULT_LEAD_SORT;
    syncLeadSortAvailability();
    const mine = document.getElementById('leadsMineToggle');
    if (mine) {
        mine.classList.toggle('active', currentLeadMineOnly);
        mine.setAttribute('aria-pressed', currentLeadMineOnly ? 'true' : 'false');
    }
    const showTest = document.getElementById('leadsShowTest');
    if (showTest) showTest.checked = currentLeadShowTest;
    const showArchived = document.getElementById('leadsShowArchived');
    if (showArchived) showArchived.checked = currentLeadArchived;
    const notice = document.getElementById('leadArchiveNotice');
    if (notice) notice.hidden = !currentLeadArchived;
    const board = document.querySelector('.view-btn[data-view="kanban"]');
    if (board) board.disabled = currentLeadArchived;
    document.querySelectorAll('#dateBtns .filter-btn').forEach(btn => {
        const expected = btn.dataset.date === 'tomorrow' ? todayKyiv(1) : todayKyiv(0);
        const active = currentDateFilter === expected;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    document.querySelectorAll('.view-btn').forEach(btn => {
        const active = btn.dataset.view === currentView;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const count = leadActiveFilterCount();
    const badge = document.getElementById('leadsFiltersCount');
    if (badge) {
        badge.textContent = count ? String(count) : '';
        badge.hidden = !count;
    }
    syncLeadTableSortUi();
}

function setLeadsFilterPanelOpen(open) {
    const panel = document.getElementById('leadsFilterPanel');
    const toggle = document.getElementById('leadsFiltersToggle');
    if (panel) panel.classList.toggle('is-open', open);
    if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function applyLeadBoardFilterChange({ keepStep = false } = {}) {
    syncLeadBoardControlsUi();
    syncLeadUrlState({ replace: !keepStep });
    loadLeads();
}

function pruneLeadSelection() {
    if (!selectedLeadIds.size) return;
    const visible = new Set(leadsData.map(lead => Number(lead.id)));
    for (const id of [...selectedLeadIds]) {
        if (!visible.has(id)) selectedLeadIds.delete(id);
    }
}

function renderLeadBulkBar() {
    const bar = document.getElementById('leadsBulkBar');
    const count = selectedLeadIds.size;
    if (bar) bar.hidden = count === 0 || currentView !== 'table' || currentLeadArchived;
    const label = document.getElementById('leadsBulkCount');
    if (label) label.textContent = `Вибрано: ${count}`;
    const selectAll = document.getElementById('leadsSelectAll');
    if (selectAll) {
        selectAll.disabled = currentLeadArchived;
        const visibleIds = leadsData.map(lead => Number(lead.id));
        const selectedVisible = visibleIds.filter(id => selectedLeadIds.has(id)).length;
        selectAll.checked = visibleIds.length > 0 && selectedVisible === visibleIds.length;
        selectAll.indeterminate = selectedVisible > 0 && selectedVisible < visibleIds.length;
    }
    const dateInput = document.getElementById('leadsBulkReturnDate');
    if (dateInput) dateInput.min = todayKyiv(0);
    const stage = document.getElementById('leadsBulkStage');
    const selection = [...selectedLeadIds].join(',');
    if (bar && bar.dataset.selection !== selection) {
        bar.dataset.selection = selection;
        if (dateInput) dateInput.value = '';
        if (stage) stage.value = '';
    }
    const canApplyStage = count > 0 && Boolean(stage?.value);
    const hint = document.getElementById('leadsBulkStageHint');
    if (hint) hint.textContent = canApplyStage ? 'Вибрано для зміни: ' + count : 'Оберіть новий етап';
    bar?.querySelectorAll('button, select, input').forEach(control => {
        if (control.id === 'leadsBulkClear') return;
        control.disabled = leadBulkInFlight || isLeadBusinessReadOnly()
            || (control.id === 'leadsBulkStageApply' && !canApplyStage);
    });
}

function notifyLeadSelectionLimit() {
    if (typeof showNotification === 'function') showNotification(`За раз можна змінити до ${LEAD_BULK_MAX_SELECTION} лідів. Решту виберіть після цієї дії.`, 'warning');
}

function toggleLeadSelection(leadId, selected) {
    const id = leadStageMoveId(leadId);
    if (!id) return;
    if (selected && !selectedLeadIds.has(id) && selectedLeadIds.size >= LEAD_BULK_MAX_SELECTION) {
        const input = document.querySelector(`[data-lead-select="${id}"]`);
        if (input) input.checked = false;
        notifyLeadSelectionLimit();
        return;
    }
    if (selected) selectedLeadIds.add(id);
    else selectedLeadIds.delete(id);
    document.querySelector(`tr[data-lead-id="${id}"]`)?.classList.toggle('is-selected', selected);
    renderLeadBulkBar();
}

function syncLeadSelectionRows() {
    document.querySelectorAll('[data-lead-select]').forEach(input => {
        const selected = selectedLeadIds.has(Number(input.dataset.leadSelect));
        input.checked = selected;
        input.closest('tr')?.classList.toggle('is-selected', selected);
    });
}

function clearLeadSelection() {
    selectedLeadIds.clear();
    syncLeadSelectionRows();
    renderLeadBulkBar();
}

// Phones hide the checkbox column until the person asks to select leads.
function setLeadSelectMode(active) {
    document.getElementById('tableView')?.classList.toggle('is-selecting', active);
    const toggle = document.getElementById('leadsSelectToggle');
    if (toggle) {
        toggle.setAttribute('aria-pressed', active ? 'true' : 'false');
        toggle.textContent = active ? 'Готово' : 'Вибрати кілька';
    }
    if (!active) clearLeadSelection();
}

// Leads that were not changed stay selected, so the person can repeat the action for them.
async function finishLeadBulkAction(message, type = 'success', failedIds = []) {
    leadBulkInFlight = false;
    selectedLeadIds.clear();
    failedIds.forEach(id => selectedLeadIds.add(id));
    if (typeof showNotification === 'function') showNotification(message, type);
    await loadLeads({ preservePosition: true });
}

async function applyLeadBulkStage() {
    const stage = document.getElementById('leadsBulkStage')?.value || '';
    if (!stage) {
        if (typeof showNotification === 'function') showNotification('Оберіть новий етап', 'warning');
        return;
    }
    if (!selectedLeadIds.size || leadBulkInFlight || !guardLeadWrite('змінювати етап лідів')) return;
    const ids = [...selectedLeadIds];
    let lostReason;
    if (stage === 'lost') {
        // EG-L61: the dialog names how many leads will be closed; cancelling changes nothing and keeps the selection.
        const closing = ids.filter(id => (leadsData.find(item => Number(item.id) === id)?.pipeline_stage || 'new') !== 'lost').length;
        if (!closing) {
            if (typeof showNotification === 'function') showNotification('Вибрані ліди вже провалені', 'warning');
            return;
        }
        lostReason = await requestLeadBulkLostReason(closing);
        if (!lostReason || leadBulkInFlight) return;
    }
    leadBulkInFlight = true;
    renderLeadBulkBar();
    const failed = new Set(ids);
    const pending = [];
    for (const id of ids) {
        const lead = leadsData.find(item => Number(item.id) === id);
        if ((lead?.pipeline_stage || 'new') === stage) { failed.delete(id); continue; }
        try {
            const res = await apiFetch(`/api/leads/${id}/stage`, {
                method: 'PATCH',
                body: JSON.stringify({
                    pipeline_stage: stage,
                    updated_at: leadUpdatedAtForStageMove(id),
                    ...(lostReason ? { lost_reason: lostReason } : {})
                })
            });
            const data = res ? await readLeadStageMovePayload(res) : {};
            if (res?.ok && data.success) {
                failed.delete(id);
                if (data.customerLinkMode === 'choice_required') pending.push(id);
            }
        } catch (err) {
            if (err?.message === 'Unauthorized') break;
            console.warn('Bulk stage move failed', err?.message || err);
        }
    }
    const stageLabel = leadPipelineStageLabel(stage);
    const changed = ids.length - failed.size;
    await finishLeadBulkAction(
        changed === ids.length ? `Етап «${stageLabel}»: ${changed}` : `Етап «${stageLabel}» змінено для ${changed} з ${ids.length}. Незмінені ліди лишилися вибраними — повторіть.`,
        changed === ids.length ? 'success' : 'warning',
        [...failed]
    );
    if (pending.length && typeof showNotification === 'function') {
        showNotification('Уточніть клієнта в картках лідів ' + pending.map(id => '#' + id).join(', '), 'warning');
    }
}

async function postLeadBulkAction(payload, successMessage) {
    if (!selectedLeadIds.size || leadBulkInFlight || !guardLeadWrite('змінювати ліди')) return;
    leadBulkInFlight = true;
    renderLeadBulkBar();
    try {
        const res = await apiFetch('/api/leads/bulk', {
            method: 'POST',
            body: JSON.stringify({ ...payload, ids: [...selectedLeadIds] })
        });
        const data = res ? await res.json().catch(() => ({})) : {};
        if (!res?.ok || !data.success) {
            leadBulkInFlight = false;
            renderLeadBulkBar();
            if (typeof showNotification === 'function') showNotification(data.error || 'Не вдалося змінити ліди', 'error');
            return;
        }
        await finishLeadBulkAction(successMessage(data));
    } catch (err) {
        leadBulkInFlight = false;
        renderLeadBulkBar();
        if (err?.message !== 'Unauthorized' && typeof showNotification === 'function') {
            showNotification('Не вдалося змінити ліди', 'error');
        }
    }
}

function applyLeadBulkAssignee() {
    const value = document.getElementById('leadsBulkAssignee')?.value ?? '';
    if (value === '') {
        if (typeof showNotification === 'function') showNotification('Оберіть відповідального', 'warning');
        return;
    }
    return postLeadBulkAction(
        { action: 'assign', assigned_to: Number(value) || null },
        data => `Відповідального змінено: ${normalizeLeadCount(data.updated)}`
    );
}

// Use the existing scoped endpoint with one explicit ID, independent of table selection.
function openBoardReminder(trigger) {
    const id = Number(trigger.dataset.leadReminder);
    const lead = leadsData.find(item => Number(item.id) === id);
    const dialog = document.getElementById('boardReminder');
    if (!dialog || dialog.open || !lead?.return_at || lead.archived_at || !guardLeadWrite('змінювати нагадування')) return;
    const business = leadBusinessContext();
    const input = dialog.querySelector('#boardReminderDate');
    input.min = todayKyiv(0);
    input.value = String(lead.return_at).slice(0, 10);
    const error = dialog.querySelector('[role="status"]');
    error.textContent = '';
    const form = dialog.querySelector('form');
    dialog.querySelector('[data-close]').onclick = () => dialog.close();
    dialog.oncancel = event => { if (form.hasAttribute('aria-busy')) event.preventDefault(); };
    form.onsubmit = async event => {
        event.preventDefault();
        if (form.hasAttribute('aria-busy') || !guardLeadWrite('змінювати нагадування')) return;
        if (business !== leadBusinessContext() || !trigger.isConnected) {
            dialog.close();
            return;
        }
        const clear = event.submitter?.id === 'boardReminderRemove';
        const payload = clear ? { action: 'clear_return_later' } : { action: 'return_later', date: input.value };
        form.setAttribute('aria-busy', 'true');
        for (const control of form.elements) control.disabled = true;
        try {
            const res = await apiFetch('/api/leads/bulk', {
                method: 'POST', body: JSON.stringify({ ...payload, ids: [id] })
            });
            const data = res && await res.json();
            if (!res?.ok || !data?.success || Number(data.updated) !== 1) {
                error.textContent = 'Зміни не підтверджено. Оновіть дошку та перевірте нагадування.';
                return;
            }
            dialog.close();
            await loadLeads({ preservePosition: true });
            const card = document.querySelector('.kanban-card[data-id="' + id + '"]');
            const next = card?.querySelector('[data-lead-reminder]') || card?.querySelector('[data-lead-open]');
            (next || document.getElementById('leadsSearch'))?.focus({ preventScroll: true });
        } catch {
            error.textContent = 'Не вдалося перевірити зміни. Оновіть дошку перед повторною спробою.';
        } finally {
            form.removeAttribute('aria-busy');
            for (const control of form.elements) control.disabled = false;
        }
    };
    dialog.onkeydown = event => {
        if (event.key !== 'Tab' || event.defaultPrevented) return;
        const controls = Array.from(form.querySelectorAll('input:enabled, button:enabled'))
            .filter(el => el.tabIndex >= 0 && el.getClientRects().length);
        const first = controls[0];
        const last = controls.at(-1);
        if (first && document.activeElement === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        }
    };
    // WebKit pointer activation may leave the previous control focused.
    trigger.focus({ preventScroll: true });
    dialog.showModal();
}

function applyLeadBulkReturnLater() {
    const date = document.getElementById('leadsBulkReturnDate')?.value || '';
    if (!date || date < todayKyiv(0)) {
        if (typeof showNotification === 'function') showNotification('Оберіть дату нагадування, не раніше сьогодні', 'warning');
        document.getElementById('leadsBulkReturnDate')?.focus();
        return;
    }
    return postLeadBulkAction(
        { action: 'return_later', date },
        data => `Нагадати ${formatLeadShortDate(date)}: ${normalizeLeadCount(data.updated)}`
    );
}

function clearLeadBulkReturnLater() {
    return postLeadBulkAction(
        { action: 'clear_return_later' },
        data => `Нагадування прибрано: ${normalizeLeadCount(data.updated)}`
    );
}

function closeLeadMoveMenu({ restoreFocus = false } = {}) {
    const state = leadMoveMenuState;
    if (!state) return;
    leadMoveMenuState = null;
    state.menu.remove();
    if (state.trigger?.isConnected) {
        state.trigger.setAttribute('aria-expanded', 'false');
        if (restoreFocus) state.trigger.focus();
    }
}

function positionLeadMoveMenu(menu, trigger) {
    const rect = trigger.getBoundingClientRect();
    const width = Math.min(260, window.innerWidth - 16);
    menu.style.width = `${width}px`;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    menu.style.left = `${left}px`;
    const menuHeight = menu.offsetHeight || 320;
    const below = rect.bottom + 6;
    const top = below + menuHeight > window.innerHeight - 8 ? Math.max(8, rect.top - menuHeight - 6) : below;
    menu.style.top = `${top}px`;
}

function openLeadMoveMenu(trigger) {
    const leadId = leadStageMoveId(trigger?.dataset?.leadMove);
    if (!leadId) return;
    if (leadMoveMenuState?.trigger === trigger) {
        closeLeadMoveMenu({ restoreFocus: true });
        return;
    }
    closeLeadMoveMenu();
    if (!guardLeadWrite('переміщати ліди між етапами')) return;
    const lead = leadsData.find(item => Number(item.id) === leadId);
    const currentStage = lead?.pipeline_stage || trigger.dataset.leadStage || 'new';
    const menu = document.createElement('div');
    menu.className = 'lead-move-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', `Перемістити: ${lead?.client_name || 'лід'}`);
    menu.innerHTML = `<div class="lead-move-menu-title" aria-hidden="true">Перемістити в…</div>`
        + PIPELINE_STAGES.filter(stage => stage.key !== currentStage).map(stage => `
            <button type="button" role="menuitem" class="lead-move-item" data-lead-move-stage="${stage.key}" tabindex="-1">
                ${leadStageDotHtml(stage)}<span>${escapeHtml(stage.label)}</span>
            </button>`).join('');
    document.body.appendChild(menu);
    positionLeadMoveMenu(menu, trigger);
    trigger.setAttribute('aria-expanded', 'true');
    leadMoveMenuState = { menu, trigger, leadId, currentStage };
    menu.addEventListener('click', event => {
        const item = event.target.closest('[data-lead-move-stage]');
        if (!item) return;
        event.preventDefault();
        const stage = item.dataset.leadMoveStage;
        closeLeadMoveMenu();
        moveLeadToStageFromMenu(leadId, stage);
    });
    menu.addEventListener('keydown', event => {
        const items = Array.from(menu.querySelectorAll('[data-lead-move-stage]'));
        const index = items.indexOf(document.activeElement);
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            items[(index + step + items.length) % items.length]?.focus();
        } else if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            (event.key === 'Home' ? items[0] : items[items.length - 1])?.focus();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeLeadMoveMenu({ restoreFocus: true });
        } else if (event.key === 'Tab') {
            closeLeadMoveMenu({ restoreFocus: true });
        }
    });
    menu.querySelector('[data-lead-move-stage]')?.focus();
}

async function moveLeadToStageFromMenu(leadId, stage) {
    const updatedAt = leadUpdatedAtForStageMove(leadId);
    if (stage === 'lost') {
        document.querySelector(`[data-lead-move="${leadId}"]`)?.focus({ preventScroll: true });
        showLostReasonModal(leadId, stage, { updated_at: updatedAt });
        return;
    }
    const saved = await updateLeadStage(leadId, stage, { updated_at: updatedAt });
    if (saved) document.querySelector(`[data-lead-move="${leadId}"]`)?.focus();
}

function setupLeadBoardControls() {
    if (leadBoardControlsBound) return;
    leadBoardControlsBound = true;
    bindPipelineStageHelp();
    document.querySelector('[data-exit-archive]')?.addEventListener('click', () => {
        setArchiveView(false);
        applyLeadBoardFilterChange();
        document.querySelector('.view-btn.active')?.focus();
    });
    syncLeadBoardControlsUi();
    renderLeadBulkAssigneeOptions();

    document.getElementById('leadsFiltersToggle')?.addEventListener('click', event => {
        const open = event.currentTarget.getAttribute('aria-expanded') !== 'true';
        setLeadsFilterPanelOpen(open);
    });
    document.getElementById('leadsStageFilter')?.addEventListener('change', event => {
        const value = event.target.value;
        currentFilter = '';
        const keepSelection = isDashboardLeadSelection() && (!value || LEAD_OPEN_STAGE_KEYS.includes(value));
        if (!keepSelection) currentLeadAttentionFilter = '';
        currentPipelineStage = PIPELINE_STAGES.some(stage => stage.key === value) ? value : '';
        currentLeadLifecycleFilter = keepSelection ? 'active' : value === LEAD_FINISHED_GROUP_KEY ? 'finished' : '';
        applyLeadBoardFilterChange();
    });
    document.getElementById('leadsMineToggle')?.addEventListener('click', () => {
        currentLeadMineOnly = !currentLeadMineOnly;
        applyLeadBoardFilterChange();
    });
    document.getElementById('leadsShowTest')?.addEventListener('change', event => {
        currentLeadShowTest = Boolean(event.target.checked);
        applyLeadBoardFilterChange();
    });
    document.getElementById('leadsShowArchived')?.addEventListener('change', event => {
        setArchiveView(Boolean(event.target.checked));
        applyLeadBoardFilterChange();
    });
    document.getElementById('leadsSortSelect')?.addEventListener('change', event => {
        currentLeadSort = LEAD_SORT_LABELS[event.target.value] ? event.target.value : DEFAULT_LEAD_SORT;
        applyLeadBoardFilterChange();
    });
    document.querySelectorAll('[data-lead-sort]').forEach(button => {
        button.addEventListener('click', () => {
            const col = button.dataset.leadSort;
            const sort = effectiveLeadSort();
            if (col === 'event') currentLeadSort = sort === 'event_asc' ? 'event_desc' : 'event_asc';
            else currentLeadSort = sort === 'created_desc' ? 'created_asc' : 'created_desc';
            applyLeadBoardFilterChange();
        });
    });
    document.getElementById('leadsSelectAll')?.addEventListener('change', event => {
        const checked = Boolean(event.target.checked);
        let limited = false;
        leadsData.forEach(lead => {
            const id = Number(lead.id);
            if (!checked) selectedLeadIds.delete(id);
            else if (selectedLeadIds.size < LEAD_BULK_MAX_SELECTION) selectedLeadIds.add(id);
            else if (!selectedLeadIds.has(id)) limited = true;
        });
        syncLeadSelectionRows();
        renderLeadBulkBar();
        if (limited) notifyLeadSelectionLimit();
    });
    document.getElementById('leadsSelectToggle')?.addEventListener('click', event => {
        setLeadSelectMode(event.currentTarget.getAttribute('aria-pressed') !== 'true');
    });
    document.getElementById('leadsBulkStage')?.addEventListener('change', renderLeadBulkBar);
    document.getElementById('leadsBulkStageApply')?.addEventListener('click', applyLeadBulkStage);
    document.getElementById('leadsBulkAssigneeApply')?.addEventListener('click', applyLeadBulkAssignee);
    document.getElementById('leadsBulkReturnApply')?.addEventListener('click', applyLeadBulkReturnLater);
    document.getElementById('leadsBulkReturnClear')?.addEventListener('click', clearLeadBulkReturnLater);
    document.getElementById('leadsBulkClear')?.addEventListener('click', clearLeadSelection);

    document.addEventListener('change', event => {
        const rowSelect = event.target.closest?.('[data-lead-select]');
        if (rowSelect) {
            toggleLeadSelection(rowSelect.dataset.leadSelect, rowSelect.checked);
            return;
        }
    });
    // Capture phase: kanban cards stop click propagation for their inner controls.
    document.addEventListener('click', event => {
        const open = event.target.closest?.('[data-lead-open]');
        if (open) {
            event.preventDefault();
            const id = leadStageMoveId(open.dataset.leadOpen);
            if (id) openLeadWorkspace(id, { tab: 'overview', trigger: open });
            return;
        }
        const take = event.target.closest?.('[data-lead-take]');
        if (take) {
            event.preventDefault();
            const id = leadStageMoveId(take.dataset.leadTake);
            if (id) void takeLeadFromBoard(id, take);
            return;
        }
        const move = event.target.closest?.('[data-lead-move]');
        if (move) {
            event.preventDefault();
            openLeadMoveMenu(move);
            return;
        }
        const reminder = event.target.closest?.('[data-lead-reminder]');
        if (reminder) {
            event.preventDefault();
            openBoardReminder(reminder);
            return;
        }
        const finishedToggle = event.target.closest?.('[data-kanban-finished-toggle]');
        if (finishedToggle) {
            event.preventDefault();
            leadFinishedExpanded = finishedToggle.getAttribute('aria-expanded') !== 'true';
            loadLeads({ preservePosition: true, finishedToggle });
        }
    }, true);
    document.addEventListener('pointerdown', event => {
        if (!leadMoveMenuState) return;
        if (leadMoveMenuState.menu.contains(event.target) || leadMoveMenuState.trigger.contains(event.target)) return;
        closeLeadMoveMenu();
    }, true);
    window.addEventListener('resize', () => closeLeadMoveMenu());
    document.addEventListener('scroll', event => {
        if (leadMoveMenuState && !leadMoveMenuState.menu.contains(event.target)) closeLeadMoveMenu();
    }, true);
}

// ==========================================
// UNIFIED MANAGER WORKSPACE
// ==========================================
function getWorkspaceLeadIdFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('lead') || params.get('leadId') || params.get('open');
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeWorkspaceTab(tab) {
    return LEAD_WORKSPACE_TABS.includes(tab) ? tab : 'overview';
}

function getWorkspaceTabFromUrl() {
    return normalizeWorkspaceTab(new URLSearchParams(window.location.search).get('leadTab'));
}

function setWorkspaceUrl(leadId, replace = false) {
    const url = new URL(window.location.href);
    url.searchParams.delete('leadId');
    url.searchParams.delete('open');
    if (leadId) {
        url.searchParams.set('lead', leadId);
        url.searchParams.set('leadTab', currentWorkspaceTab);
        url.searchParams.set('businessContext', leadBusinessContext());
    } else {
        url.searchParams.delete('lead');
        url.searchParams.delete('leadTab');
    }
    const state = { ...window.history.state, leadWorkspace: leadId || null };
    if (url.href === window.location.href && !replace) return;
    if (replace) window.history.replaceState(state, '', url);
    else window.history.pushState(state, '', url);
}

function setLeadWorkspaceTab(tab, options = {}) {
    const changed = currentWorkspaceTab !== normalizeWorkspaceTab(tab);
    currentWorkspaceTab = normalizeWorkspaceTab(tab);
    document.querySelectorAll('#leadWorkspaceTabs [data-workspace-tab]').forEach(button => {
        const selected = button.dataset.workspaceTab === currentWorkspaceTab;
        button.setAttribute('aria-selected', String(selected));
        button.tabIndex = selected ? 0 : -1;
        if (selected && options.focus) {
            button.focus({ preventScroll: true });
            button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
    });
    LEAD_WORKSPACE_TABS.forEach(key => {
        const panel = document.getElementById(`leadWorkspacePanel-${key}`);
        if (panel) panel.hidden = key !== currentWorkspaceTab;
    });
    if (changed) {
        const body = document.getElementById('leadWorkspaceBody');
        if (body) body.scrollTop = 0;
    }
    if (options.pushState !== false && workspaceLeadId) setWorkspaceUrl(workspaceLeadId);
}

function openLeadDetails(leadId) {
    return openLeadWorkspace(leadId, { tab: 'details' });
}

// Keep unfinished edits in this page only, scoped to the signed-in operator and business.
const leadWorkspaceDrafts = new Map();
// Only an unacknowledged submission keeps its key, in the same scope as its draft.
const leadQuickNoteIntents = new Map();
const leadDraftFields = {
    note: ['leadQuickNoteText', 'leadQuickNoteType'],
    step: ['leadNextActionText', 'leadNextActionAt']
};

function leadDraftKey(leadId, kind) {
    return [currentLeadUser()?.id, leadBusinessContext(), Number(leadId), kind].join(':');
}

function trackLeadDrafts(leadId) {
    for (const [kind, ids] of Object.entries(leadDraftFields)) {
        const key = leadDraftKey(leadId, kind);
        const fields = ids.map(id => document.getElementById(id));
        if (fields.some(field => !field)) continue;
        const original = fields.map(field => field.value);
        const draft = leadWorkspaceDrafts.get(key);
        const remember = () => {
            const values = fields.map(field => field.value);
            if (kind === 'note' && !values[0].trim()) leadQuickNoteIntents.delete(key);
            if (values.every((value, i) => value === original[i])) leadWorkspaceDrafts.delete(key);
            else leadWorkspaceDrafts.set(key, values);
            if (values[0].trim()) {
                fields[0].removeAttribute('aria-invalid');
                document.getElementById(ids[0] + 'Error').hidden = true;
            }
            syncLeadQuickNoteButton();
        };
        fields.forEach((field, index) => {
            if (draft) field.value = draft[index];
            field.addEventListener('input', remember);
            field.addEventListener('change', remember);
        });
    }
    syncLeadQuickNoteButton();
}

function leadDraftSaved(leadId, kind) {
    const key = leadDraftKey(leadId, kind);
    const submitted = leadWorkspaceDrafts.get(key);
    return () => {
        if (leadWorkspaceDrafts.get(key) === submitted) leadWorkspaceDrafts.delete(key);
    };
}

function showRequiredLeadField(field) {
    if (!field) return;
    field.setAttribute('aria-invalid', 'true');
    document.getElementById(field.id + 'Error').hidden = false;
    field.focus();
}

function revealLeadEditorField() {
    const field = document.activeElement;
    if (!field?.closest('#leadWorkspace.is-compact #leadEditorForm') || field.closest('.lead-editor-actions')) return;
    const body = document.getElementById('leadWorkspaceBody');
    const actions = body.querySelector('.lead-editor-actions');
    const scroller = body.closest('.is-shallow') || body;
    const viewport = scroller.getBoundingClientRect();
    const rect = field.getBoundingClientRect();
    const bottom = actions && getComputedStyle(actions).position === 'sticky'
        ? actions.getBoundingClientRect().top : viewport.bottom;
    // Leave room for the label when tabbing past the sticky actions.
    if (rect.bottom > bottom - 6 || rect.top < viewport.top + 6) {
        const gap = Math.max(0, bottom - viewport.top - rect.height);
        scroller.scrollTop += rect.top - viewport.top - Math.min(30, gap / 2);
    }
}

function syncLeadWorkspaceViewport() {
    if (!workspaceLeadId) return;
    const panel = document.getElementById('leadWorkspace');
    const view = window.visualViewport;
    if (view && view.scale !== 1) return;
    const height = view?.height ?? window.innerHeight;
    const compact = window.innerWidth <= 768 || height <= 500;
    panel.classList.toggle('is-compact', compact);
    panel.classList.toggle('is-shallow', height < 280);
    panel.style.setProperty('--lead-visible-height', height + 'px');
    panel.style.setProperty('--lead-visible-top', (view?.offsetTop || 0) + 'px');
    if (!compact) document.getElementById('leadTitleToggle').setAttribute('aria-expanded', 'false');
    requestAnimationFrame(revealLeadEditorField);
}

function bindWorkspaceEvents() {
    if (workspaceEventsBound) return;
    workspaceEventsBound = true;

    const titleToggle = document.getElementById('leadTitleToggle');
    titleToggle.addEventListener('click', () => {
        titleToggle.setAttribute('aria-expanded', String(titleToggle.getAttribute('aria-expanded') !== 'true'));
    });
    document.getElementById('leadWorkspaceBody').addEventListener('focusin', () => {
        titleToggle.setAttribute('aria-expanded', 'false');
        requestAnimationFrame(revealLeadEditorField);
    });
    window.addEventListener('resize', syncLeadWorkspaceViewport);
    window.visualViewport?.addEventListener('resize', syncLeadWorkspaceViewport);
    window.visualViewport?.addEventListener('scroll', syncLeadWorkspaceViewport);

    document.getElementById('leadWorkspaceClose')?.addEventListener('click', () => closeLeadWorkspace());
    document.getElementById('leadWorkspaceBackdrop')?.addEventListener('click', () => closeLeadWorkspace());
    document.getElementById('leadWorkspaceTabs')?.addEventListener('click', e => {
        const button = e.target.closest('[data-workspace-tab]');
        if (button) setLeadWorkspaceTab(button.dataset.workspaceTab);
    });
    document.getElementById('leadWorkspaceTabs')?.addEventListener('keydown', e => {
        const button = e.target.closest('[data-workspace-tab]');
        if (!button || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const index = LEAD_WORKSPACE_TABS.indexOf(button.dataset.workspaceTab);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? LEAD_WORKSPACE_TABS.length - 1
            : (index + (e.key === 'ArrowRight' ? 1 : -1) + LEAD_WORKSPACE_TABS.length) % LEAD_WORKSPACE_TABS.length;
        setLeadWorkspaceTab(LEAD_WORKSPACE_TABS[next], { focus: true });
    });
    document.addEventListener('keydown', e => {
        if (!workspaceLeadId || e.defaultPrevented || document.querySelector('.lead-modal-overlay.active, .modal-overlay.active, .confirm-overlay')) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            if (titleToggle.getAttribute('aria-expanded') === 'true') {
                titleToggle.setAttribute('aria-expanded', 'false');
                titleToggle.focus({ preventScroll: true });
                return;
            }
            closeLeadWorkspace();
        }
        if (e.key === 'Tab') {
            const panel = document.getElementById('leadWorkspace');
            const controls = [...(panel?.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex="0"]') || [])]
                .filter(el => !el.disabled && el.tabIndex >= 0 && !el.closest('[hidden]') && el.getClientRects().length);
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (first && (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
                e.preventDefault();
                (e.shiftKey ? last : first).focus();
            }
        }
    });
    window.addEventListener('popstate', async () => {
        const context = new URLSearchParams(window.location.search).get('businessContext');
        if (context && context !== leadBusinessContext()) {
            // Reinitialize the existing business-context runtime rather than reuse another business's data.
            if (await closeActiveLeadEditableSurfaces(false)) window.location.reload();
            else setWorkspaceUrl(workspaceLeadId, true);
            return;
        }
        const leadId = getWorkspaceLeadIdFromUrl();
        if (leadId) await openLeadWorkspace(leadId, { tab: getWorkspaceTabFromUrl(), pushState: false });
        else if (!(await closeLeadWorkspace({ pushState: false }))) return setWorkspaceUrl(workspaceLeadId, true);
        // The list of the dashboard number and the full one are two steps of the history, see «Показати всі».
        if ((new URLSearchParams(window.location.search).get('attention') || '') !== currentLeadAttentionFilter) {
            applyLeadQueryParams();
            loadLeads();
        }
    });
}

function openWorkspaceFromUrl() {
    const leadId = getWorkspaceLeadIdFromUrl();
    if (leadId) openLeadWorkspace(leadId, { tab: getWorkspaceTabFromUrl(), pushState: false });
}

function showWorkspaceShell(focus = true) {
    const panel = document.getElementById('leadWorkspace');
    const backdrop = document.getElementById('leadWorkspaceBackdrop');
    if (!panel || !backdrop) return;
    panel.hidden = false;
    backdrop.hidden = false;
    panel.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => {
        if (!workspaceLeadId) return;
        panel.classList.add('active');
        backdrop.classList.add('active');
        if (workspaceLeadId && focus) document.getElementById('leadWorkspaceClose')?.focus({ preventScroll: true });
    });
}

async function closeLeadWorkspace(options = {}) {
    const { pushState = true, force = false, guard = true } = options;
    if (guard && !force && !(await closeActiveLeadEditableSurfaces(false))) return false;
    if (force && leadEditorSession) await closeLeadModal(true);

    const panel = document.getElementById('leadWorkspace');
    const backdrop = document.getElementById('leadWorkspaceBackdrop');
    const closedLeadId = workspaceLeadId;
    workspaceLeadId = null;
    workspaceRequestSeq += 1;
    currentWorkspaceData = null;
    if (panel) {
        panel.classList.remove('active');
        panel.setAttribute('aria-hidden', 'true');
        setTimeout(() => { if (!workspaceLeadId) panel.hidden = true; }, 200);
    }
    if (backdrop) {
        backdrop.classList.remove('active');
        setTimeout(() => { if (!workspaceLeadId) backdrop.hidden = true; }, 200);
    }
    if (pushState) setWorkspaceUrl(null);
    syncWorkspaceHighlight();
    const returnTarget = workspaceReturnFocus?.isConnected ? workspaceReturnFocus
        : document.querySelector(`[data-lead-id="${closedLeadId}"] .btn-workspace, .kanban-card[data-id="${closedLeadId}"] [data-lead-view-action]`)
            || document.getElementById('leadsSearch');
    returnTarget?.focus({ preventScroll: true });
    workspaceReturnFocus = null;
    return true;
}

async function openLeadWorkspace(leadId, options = {}) {
    const { pushState = true } = options;
    const id = Number(leadId);
    if (!Number.isInteger(id) || id <= 0) return;
    if (workspaceLeadId !== id && !(await closeActiveLeadEditableSurfaces(false))) {
        if (!pushState) setWorkspaceUrl(workspaceLeadId, true);
        return;
    }
    // A tab/history change must not replace the DOM that owns an active draft.
    const preserveEditor = workspaceLeadId === id && leadEditorSession?.leadId === id;
    if (preserveEditor && (options.tab !== undefined || leadEditorSession.loading)) {
        setLeadWorkspaceTab(options.tab ?? currentWorkspaceTab, { pushState });
        return;
    }

    bindWorkspaceEvents();
    const wasOpen = !!workspaceLeadId;
    const sameLead = workspaceLeadId === id;
    if (!wasOpen) workspaceReturnFocus = options.trigger || document.activeElement;
    currentWorkspaceTab = normalizeWorkspaceTab(options.tab ?? (sameLead ? currentWorkspaceTab : 'overview'));
    workspaceLeadId = id;
    if (!preserveEditor) currentWorkspaceData = null;
    workspaceRequestSeq += 1;
    const requestSeq = workspaceRequestSeq;

    if (pushState) setWorkspaceUrl(id);
    document.getElementById('leadTitleToggle').setAttribute('aria-expanded', 'false');
    syncLeadWorkspaceViewport();
    showWorkspaceShell(!wasOpen);
    setLeadWorkspaceTab(currentWorkspaceTab, { pushState: false });
    syncWorkspaceHighlight();
    if (!preserveEditor) renderWorkspaceLoading(id);

    try {
        const res = await apiFetch(`/api/leads/${id}/workspace`);
        if (!res) return;
        const data = await res.json();
        if (requestSeq !== workspaceRequestSeq || workspaceLeadId !== id) return;
        if (!res.ok || !data.success) {
            if (preserveEditor) throw new Error(data.error || 'Не вдалося оновити картку. Чернетку збережено.');
            renderWorkspaceError(data.error || 'Не вдалося завантажити кейс');
            return;
        }
        renderLeadWorkspaceContent(data.workspace);
    } catch (err) {
        if (requestSeq !== workspaceRequestSeq) return;
        if (preserveEditor) {
            if (typeof showNotification === 'function') showNotification(err.message || 'Не вдалося оновити картку. Чернетку збережено.', 'error');
        } else renderWorkspaceError(err.message || 'Помилка завантаження кейсу');
    }
}

function syncWorkspaceHighlight() {
    document.querySelectorAll('[data-lead-id], .kanban-card[data-id]').forEach(el => {
        const id = parseInt(el.dataset.leadId || el.dataset.id, 10);
        el.classList.toggle('is-workspace-open', !!workspaceLeadId && id === workspaceLeadId);
    });
}

function renderWorkspaceLoading(id) {
    document.getElementById('leadWorkspaceTitle').textContent = `Лід #${id}`;
    document.getElementById('leadWorkspaceSubtitle').textContent = 'Завантаження робочого простору';
    const body = document.getElementById('leadWorkspaceBody');
    if (body) body.innerHTML = '<div class="workspace-loading" role="status">Завантаження картки...</div>';
}

function renderWorkspaceError(message) {
    const body = document.getElementById('leadWorkspaceBody');
    if (body) body.innerHTML = `<div class="workspace-error" role="alert">${escapeHtml(message || 'Помилка завантаження')}</div>
        <button type="button" class="workspace-btn" onclick="openLeadWorkspace(${Number(workspaceLeadId)}, { pushState: false })">Спробувати ще раз</button>`;
}

function workspaceDate(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
    return d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function workspaceDateTime(value) {
    if (!value) return '—';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return workspaceDate(value);
    return d.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function workspaceMoney(value) {
    if (!canViewLeadRevenue()) return '—';
    if (value === null || value === undefined || value === '') return '—';
    const num = Number(value);
    if (!Number.isFinite(num)) return '—';
    return num.toLocaleString('uk-UA', { minimumFractionDigits: Number.isInteger(num) ? 0 : 2, maximumFractionDigits: 2 }) + ' ₴';
}

function workspaceText(value, fallback = '—') {
    return escapeHtml(value || fallback);
}

function workspaceBookingIsBanquet(booking = {}) {
    const category = String(booking.category || booking.bookingCategory || '').toLowerCase();
    return category === 'banquet'
        || Boolean(booking.banquetGuests || booking.banquet_guests)
        || Boolean(booking.banquetAdults || booking.banquet_adults)
        || Boolean(booking.banquetTables || booking.banquet_tables)
        || Boolean(booking.banquetMenu || booking.banquet_menu);
}

function workspaceBookingDateTimeText(booking = {}) {
    const dateText = workspaceDate(booking.date);
    const timeText = booking.time || '';
    const arrivalText = workspaceBookingIsBanquet(booking) && timeText ? `Прихід гостей: ${timeText}` : timeText;
    return [dateText, arrivalText].filter(Boolean).join(' ');
}

function parseJsonArray(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return [];
    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function normalizeLeadCelebrants(lead = {}) {
    const raw = parseJsonArray(lead.celebrants);
    if (raw.length) return raw.filter(Boolean).map(item => ({
        name: item.name || item.childName || item.child_name || '',
        age: item.age ?? item.childAge ?? item.child_age ?? '',
        birthday: item.birthday || item.birthDate || item.birth_date || '',
        notes: item.notes || item.note || ''
    }));
    if (lead.childAge || lead.child_age) {
        return [{ name: '', age: lead.childAge || lead.child_age, birthday: '', notes: '' }];
    }
    return [];
}

function formatCelebrantsInput(celebrants = []) {
    return parseJsonArray(celebrants)
        .map(item => [
            item.name || item.childName || item.child_name || '',
            item.birthday || item.birthDate || item.birth_date || '',
            item.age ?? item.childAge ?? item.child_age ?? '',
            item.notes || item.note || ''
        ].filter(value => value !== null && value !== undefined && String(value).trim() !== '').join(' | '))
        .join('\n');
}

function parseCelebrantsInput(value) {
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    const ageTokenPattern = /^(\d{1,3})(?:\s*(?:р\.?|рок(?:и|ів)?))?$/i;
    const agePhrasePattern = /\b(\d{1,3})\s*(?:р\.?|рок(?:и|ів)?)\b/i;
    return String(value || '')
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .slice(0, 20)
        .map(line => {
            const parts = (line.includes('|') ? line.split('|') : line.split(','))
                .map(part => part.trim())
                .filter(Boolean);
            const birthday = parts.find(part => datePattern.test(part)) || null;
            const explicitAgePart = parts.find(part => ageTokenPattern.test(part) && !datePattern.test(part));
            const ageMatch = explicitAgePart?.match(ageTokenPattern) || line.replace(/\d{4}-\d{2}-\d{2}/g, '').match(agePhrasePattern);
            const namePart = parts.find(part => !datePattern.test(part) && !ageTokenPattern.test(part));
            const name = parts.length > 1
                ? namePart
                : line
                    .replace(/\d{4}-\d{2}-\d{2}/g, '')
                    .replace(agePhrasePattern, '')
                    .trim();
            const notes = parts
                .filter(part => part !== namePart && part !== birthday && part !== explicitAgePart)
                .filter(part => !datePattern.test(part) && !ageTokenPattern.test(part))
                .join(', ');
            return {
                name: name || null,
                age: ageMatch ? parseInt(ageMatch[1], 10) : null,
                birthday,
                notes: notes || null,
                source: 'operator'
            };
        });
}

function emptyLeadCelebrant() {
    return { name: '', birthday: '', age: '', notes: '', source: 'operator' };
}

function normalizeCelebrantForEditor(item = {}) {
    if (!item || typeof item !== 'object') return emptyLeadCelebrant();
    const ageValue = item.age ?? item.childAge ?? item.child_age ?? '';
    return {
        name: String(item.name || item.childName || item.child_name || '').trim(),
        birthday: String(item.birthday || item.birthDate || item.birth_date || '').trim(),
        age: ageValue === null || ageValue === undefined ? '' : String(ageValue).trim(),
        notes: String(item.notes || item.note || '').trim(),
        source: item.source || 'operator'
    };
}

function cleanCelebrantsForPayload(rows = []) {
    return (Array.isArray(rows) ? rows : [])
        .map(normalizeCelebrantForEditor)
        .filter(item => item.name || item.birthday || item.age || item.notes)
        .slice(0, 20)
        .map(item => ({
            name: item.name || null,
            birthday: /^\d{4}-\d{2}-\d{2}$/.test(item.birthday) ? item.birthday : null,
            age: item.age === '' ? null : parseInt(item.age, 10),
            notes: item.notes || null,
            source: item.source || 'operator'
        }))
        .filter(item => item.name || item.birthday || Number.isFinite(item.age) || item.notes)
        .map(item => ({
            ...item,
            age: Number.isFinite(item.age) && item.age >= 0 && item.age <= 120 ? item.age : null
        }));
}

function celebrantsEditorRowsFromValue(value) {
    if (Array.isArray(value)) {
        return value.map(normalizeCelebrantForEditor).filter(item => item.name || item.birthday || item.age || item.notes);
    }
    const parsedJson = parseJsonArray(value);
    if (parsedJson.length) {
        return parsedJson.map(normalizeCelebrantForEditor).filter(item => item.name || item.birthday || item.age || item.notes);
    }
    return parseCelebrantsInput(value).map(normalizeCelebrantForEditor).filter(item => item.name || item.birthday || item.age || item.notes);
}

function getCelebrantsRowsElement(targetId) {
    return document.getElementById(`${targetId}Rows`);
}

function getCelebrantsPreviewElement(targetId) {
    return document.getElementById(`${targetId}Preview`);
}

function readCelebrantsEditorRows(targetId) {
    const rowsEl = getCelebrantsRowsElement(targetId);
    if (!rowsEl) return [];
    return Array.from(rowsEl.querySelectorAll('[data-celebrant-row]')).map(row => normalizeCelebrantForEditor({
        name: row.querySelector('[data-celebrant-field="name"]')?.value || '',
        birthday: row.querySelector('[data-celebrant-field="birthday"]')?.value || '',
        age: row.querySelector('[data-celebrant-field="age"]')?.value || '',
        notes: row.querySelector('[data-celebrant-field="notes"]')?.value || ''
    }));
}

function getCelebrantsEditorState(targetId) {
    return JSON.stringify(cleanCelebrantsForPayload(readCelebrantsEditorRows(targetId)));
}

function renderCelebrantsPreview(targetId) {
    const preview = getCelebrantsPreviewElement(targetId);
    if (!preview) return;
    const count = cleanCelebrantsForPayload(readCelebrantsEditorRows(targetId)).length;
    preview.textContent = count ? `${count} дітей буде збережено` : '0 дітей буде збережено';
}

function syncCelebrantsMirror(targetId, options = {}) {
    const textarea = document.getElementById(targetId);
    const payload = cleanCelebrantsForPayload(readCelebrantsEditorRows(targetId));
    if (textarea) {
        textarea.value = formatCelebrantsInput(payload);
        if (options.markInitial) textarea.dataset.initialValue = JSON.stringify(payload);
    }
    renderCelebrantsPreview(targetId);
    return payload;
}

function syncCelebrantAge(row) {
    const date = row.querySelector('[data-celebrant-field="birthday"]');
    const age = row.querySelector('[data-celebrant-field="age"]');
    const today = todayKyiv(0);
    date.max = today;
    const invalid = date.value > today || date.validity.badInput;
    date.setCustomValidity(invalid ? 'Перевірте дату народження. Вона не може бути в майбутньому.' : '');
    date.setAttribute('aria-invalid', String(invalid));
    const hint = row.querySelector('[data-child-date-hint]');
    hint.textContent = invalid ? date.validationMessage : date.value ? 'Вік станом на ' + today.split('-').reverse().join('.') + ' (Київ)' : '';
    age.readOnly = !!date.value;
    if (age.readOnly) {
        const [year, month, day] = date.value.split('-').map(Number);
        const current = Number(today.slice(0, 4));
        const anniversary = new Date(Date.UTC(current, month - 1, Math.min(day, new Date(Date.UTC(current, month, 0)).getUTCDate())));
        age.value = invalid ? '' : String(current - year - Number(anniversary.toISOString().slice(0, 10) > today));
    }
}

function renderCelebrantsEditor(targetId, rows = []) {
    const rowsEl = getCelebrantsRowsElement(targetId);
    if (!rowsEl) return;
    const editableRows = (Array.isArray(rows) && rows.length ? rows : [emptyLeadCelebrant()])
        .map(normalizeCelebrantForEditor);
    rowsEl.innerHTML = editableRows.map((item, index) => `
        <div class="lead-celebrant-row" data-celebrant-row data-index="${index}">
            <div class="lead-celebrant-field">
                <label for="${targetId}-name-${index}">Ім'я дитини<span class="leads-sr-only"> ${index + 1}</span></label>
                <input id="${targetId}-name-${index}" type="text" data-celebrant-field="name" value="${escapeHtml(item.name)}" placeholder="Саша">
            </div>
            <div class="lead-celebrant-field">
                <label for="${targetId}-birthday-${index}">ДН<span class="leads-sr-only"> ${index + 1}</span></label>
                <input id="${targetId}-birthday-${index}" aria-describedby="${targetId}-hint-${index}" type="date" data-celebrant-field="birthday" value="${escapeHtml(item.birthday)}">
                <small id="${targetId}-hint-${index}" data-child-date-hint role="status"></small>
            </div>
            <div class="lead-celebrant-field">
                <label for="${targetId}-age-${index}">Вік<span class="leads-sr-only"> ${index + 1}</span></label>
                <input id="${targetId}-age-${index}" type="number" min="0" max="120" data-celebrant-field="age" value="${escapeHtml(item.age)}" placeholder="4">
            </div>
            <div class="lead-celebrant-field">
                <label for="${targetId}-notes-${index}">Нотатка<span class="leads-sr-only"> ${index + 1}</span></label>
                <input id="${targetId}-notes-${index}" type="text" data-celebrant-field="notes" value="${escapeHtml(item.notes)}" placeholder="опційно">
            </div>
            <button type="button" class="lead-celebrant-remove" data-celebrants-action="remove" data-target="${escapeHtml(targetId)}" data-index="${index}" aria-label="Прибрати дитину ${index + 1}">×</button>
        </div>
    `).join('');
    rowsEl.querySelectorAll('[data-celebrant-row]').forEach(syncCelebrantAge);
    syncCelebrantsMirror(targetId);
}

function setCelebrantsEditorValue(targetId, value = [], options = {}) {
    const rows = celebrantsEditorRowsFromValue(value);
    renderCelebrantsEditor(targetId, rows);
    syncCelebrantsMirror(targetId, { markInitial: options.markInitial !== false });
}

function getCelebrantsPayload(targetId, validate = true) {
    const invalid = getCelebrantsRowsElement(targetId)?.querySelector('input:invalid');
    if (validate && invalid) throw leadEditorValidationError(invalid.validationMessage, invalid.id);
    return syncCelebrantsMirror(targetId);
}

function isCelebrantsEditorDirty(targetId) {
    const textarea = document.getElementById(targetId);
    const initial = textarea?.dataset?.initialValue || '[]';
    return getCelebrantsEditorState(targetId) !== initial;
}

function bindCelebrantsEditors() {
    if (bindCelebrantsEditors.bound) return;
    bindCelebrantsEditors.bound = true;
    document.addEventListener('input', event => {
        if (!event.target?.matches?.('[data-celebrant-field]')) return;
        const editor = event.target.closest('[data-celebrants-editor]');
        const targetId = editor?.dataset?.celebrantsEditor;
        if (event.target.dataset.celebrantField === 'birthday') syncCelebrantAge(event.target.closest('[data-celebrant-row]'));
        if (targetId) syncCelebrantsMirror(targetId);
    });
    document.addEventListener('click', event => {
        const button = event.target.closest('[data-celebrants-action]');
        if (!button) return;
        const targetId = button.dataset.target;
        if (!targetId) return;
        const rows = readCelebrantsEditorRows(targetId);
        if (button.dataset.celebrantsAction === 'add') {
            rows.push(emptyLeadCelebrant());
            renderCelebrantsEditor(targetId, rows);
        } else if (button.dataset.celebrantsAction === 'remove') {
            const index = Number.parseInt(button.dataset.index, 10);
            const nextRows = rows.filter((_, i) => i !== index);
            renderCelebrantsEditor(targetId, nextRows.length ? nextRows : [emptyLeadCelebrant()]);
        }
    });
}

function renderCelebrantsValue(lead = {}) {
    const celebrants = normalizeLeadCelebrants(lead);
    if (!celebrants.length) return workspaceText(lead.childrenCount || lead.children_count);
    return celebrants.map((item, index) => {
        const label = item.name || `#${index + 1}`;
        const details = [item.age ? `${item.age} р.` : '', item.birthday || ''].filter(Boolean).join(', ');
        return escapeHtml(details ? `${label} (${details})` : label);
    }).join('<br>');
}

function normalizeWorkspaceChild(item = {}) {
    const ageValue = item.ageSnapshot ?? item.age_snapshot ?? item.age ?? item.childAge ?? item.child_age ?? '';
    const birthdayValue = item.birthday || item.birthDate || item.birth_date || item.childBirthday || item.child_birthday || '';
    const birthday = birthdayValue instanceof Date
        ? birthdayValue.toISOString().slice(0, 10)
        : String(birthdayValue || '').trim().slice(0, 10);
    return {
        name: String(item.name || item.childName || item.child_name || '').trim(),
        birthday,
        age: ageValue === null || ageValue === undefined ? '' : String(ageValue).trim(),
        note: String(item.note || item.notes || '').trim()
    };
}

function workspaceChildAgeText(child = {}) {
    if (child.age === '' || child.age === null || child.age === undefined) return '';
    const numberValue = Number(child.age);
    return Number.isFinite(numberValue) && Number.isInteger(numberValue)
        ? `${numberValue} р.`
        : String(child.age).trim();
}

function workspaceCustomerChildRows(customer = {}, lead = {}) {
    const customerChildren = Array.isArray(customer?.children)
        ? customer.children.map(normalizeWorkspaceChild).filter(child => child.name || child.birthday || child.age || child.note)
        : [];
    if (customerChildren.length) return { source: 'customer.children', children: customerChildren };

    const leadChildren = normalizeLeadCelebrants(lead)
        .map(normalizeWorkspaceChild)
        .filter(child => child.name || child.birthday || child.age || child.note);
    if (leadChildren.length) return { source: 'lead.celebrants', children: leadChildren };

    const legacyChild = normalizeWorkspaceChild({
        name: customer?.childName || customer?.child_name,
        birthday: customer?.childBirthday || customer?.child_birthday
    });
    return legacyChild.name || legacyChild.birthday
        ? { source: 'customer.childName', children: [legacyChild] }
        : { source: 'none', children: [] };
}

function renderWorkspaceCustomerChildren(customer = {}, lead = {}) {
    const resolved = workspaceCustomerChildRows(customer, lead);
    if (!resolved.children.length) return workspaceText(null);
    return `
        <div class="workspace-child-list" role="list" data-child-source="${escapeHtml(resolved.source)}">
            ${resolved.children.map((child, index) => {
                const name = child.name || `#${index + 1}`;
                const age = workspaceChildAgeText(child);
                const birthday = child.birthday ? workspaceDate(child.birthday) : '—';
                const note = child.note || '—';
                return `
                    <div class="workspace-row workspace-child-row" role="listitem">
                        <div class="workspace-child-name">${escapeHtml(name)}</div>
                        <div class="workspace-child-facts">
                            <div class="workspace-child-fact">
                                <span>Вік</span>
                                <strong>${age ? escapeHtml(age) : '—'}</strong>
                            </div>
                            <div class="workspace-child-fact">
                                <span>ДН</span>
                                <strong>${escapeHtml(birthday)}</strong>
                            </div>
                            <div class="workspace-child-fact workspace-child-note">
                                <span>Нотатка</span>
                                <strong>${escapeHtml(note)}</strong>
                            </div>
                        </div>
                    </div>
                `;
            }).join('')}
        </div>
    `;
}

function workspaceCleanNote(value) {
    return String(value || '').replace(/\r\n/g, '\n').trim();
}

function workspaceNoteKey(value) {
    return workspaceCleanNote(value).replace(/\s+/g, ' ').toLowerCase();
}

function workspaceStripLeadAutoNoteBlock(value, lead = {}) {
    const text = workspaceCleanNote(value);
    const leadId = String(lead.id || '').trim();
    if (!text || !leadId) return text;
    const lines = text.split('\n');
    const markerPattern = new RegExp(`^\\s*(?:Лід|Lead)\\s*#${leadId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    const start = lines.findIndex(line => markerPattern.test(line));
    if (start === -1) return text;
    let end = start + 1;
    while (end < lines.length && lines[end].trim()) end += 1;
    return [
        ...lines.slice(0, start),
        ...lines.slice(end + (end < lines.length ? 1 : 0))
    ].join('\n').trim();
}

function workspaceCustomerVisibleNotes(customer = {}, lead = {}) {
    const text = workspaceStripLeadAutoNoteBlock(customer?.notes, lead);
    const leadNote = workspaceCleanNote(lead?.notes);
    if (!text || !leadNote) return text;
    const leadNoteKeys = new Set([
        workspaceNoteKey(leadNote),
        workspaceNoteKey(`Нотатки ліда: ${leadNote}`),
        workspaceNoteKey(`Lead notes: ${leadNote}`)
    ]);
    return text
        .split('\n')
        .filter(line => !leadNoteKeys.has(workspaceNoteKey(line)))
        .join('\n')
        .trim();
}

function renderWorkspaceNoteText(value) {
    const text = workspaceCleanNote(value);
    return text ? `<div class="workspace-note-text">${escapeHtml(text)}</div>` : workspaceText(null);
}

// ==========================================
// LEAD WORKSPACE FORMATTERS (pure; L-01, X-06, L-08, L-09)
// Stored values -> short Ukrainian text. No raw keys, JSON or "[object Object]".
// ==========================================
const LEAD_WS_STAGE_LABELS = LEAD_DICTIONARY.STAGE_LABELS;

const LEAD_WS_TYPE_LABELS = LEAD_DICTIONARY.LEAD_TYPE_LABELS;

const LEAD_WS_BOOKING_STATUS_LABELS = {
    confirmed: 'Підтверджено',
    preliminary: 'Попереднє',
    pending: 'Очікує підтвердження',
    cancelled: 'Скасовано',
    canceled: 'Скасовано',
    completed: 'Відбулося',
    done: 'Відбулося',
    no_show: 'Не прийшли'
};

const LEAD_WS_TASK_STATUS_LABELS = {
    todo: 'До виконання',
    new: 'Нова',
    open: 'Відкрита',
    in_progress: 'В роботі',
    blocked: 'Заблокована',
    review: 'На перевірці',
    done: 'Виконана',
    cancelled: 'Скасована',
    archived: 'В архіві'
};

const LEAD_WS_TASK_PRIORITY_LABELS = {
    urgent: 'терміново',
    high: 'високий пріоритет',
    normal: '',
    medium: '',
    low: 'низький пріоритет'
};

const LEAD_WS_INTERACTION_TYPE_LABELS = {
    call: 'Дзвінок',
    note: 'Нотатка',
    message_sent: 'Повідомлення надіслано',
    message_sent_tg: 'Повідомлення в Telegram',
    reply_received: 'Відповідь клієнта',
    meeting: 'Зустріч',
    meeting_prep: 'Підготовка до зустрічі',
    message_draft: 'Чернетка повідомлення',
    landing_submission: 'Заявка з сайту',
    debrief: 'Підсумок розмови',
    status_change: 'Етап',
    sms: 'Повідомлення',
    viber: 'Viber',
    telegram: 'Telegram',
    instagram: 'Instagram',
    whatsapp: 'WhatsApp',
    email: 'Лист',
    visit: 'Візит'
};

// Detail keys a manager can read; anything else is never printed.
const LEAD_WS_DETAIL_LABELS = {
    reason: 'Причина',
    lostReason: 'Причина',
    lost_reason: 'Причина',
    comment: 'Коментар',
    note: 'Коментар',
    text: 'Коментар',
    nextAction: 'Наступний крок',
    next_action: 'Наступний крок',
    outcome: 'Результат',
    duration: 'Тривалість'
};

const LEAD_WS_OPEN_STAGES = new Set(['new', 'contacted', 'info_sent', 'deal', 'deposit_received', 'waiting']);

function leadWsCleanString(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'object') return '';
    return String(value).trim();
}

function leadWsStageLabel(stage) {
    const key = leadWsCleanString(stage);
    return LEAD_WS_STAGE_LABELS[key] || '';
}

function leadWsBookingStatusLabel(status) {
    const key = leadWsCleanString(status).toLowerCase();
    if (!key) return 'Підтверджено';
    return LEAD_WS_BOOKING_STATUS_LABELS[key] || 'Інший статус';
}

function leadWsTaskStatusLabel(status) {
    const key = leadWsCleanString(status).toLowerCase();
    return LEAD_WS_TASK_STATUS_LABELS[key] || (key ? 'Інший статус' : '');
}

function leadWsTaskPriorityLabel(priority) {
    const key = leadWsCleanString(priority).toLowerCase();
    return Object.prototype.hasOwnProperty.call(LEAD_WS_TASK_PRIORITY_LABELS, key) ? LEAD_WS_TASK_PRIORITY_LABELS[key] : '';
}

function leadWsParseDetails(value) {
    if (!value) return {};
    if (typeof value === 'object' && !Array.isArray(value)) return value;
    if (typeof value === 'string') {
        try {
            const parsed = JSON.parse(value);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch (_) {
            return {};
        }
    }
    return {};
}

function leadWsPad2(n) {
    return String(n).padStart(2, '0');
}

// "16.11, 14:12" in Kyiv time; the year is shown only when it differs from now.
function leadWsHistoryDateTime(value, now = new Date()) {
    if (!value) return '';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    let parts;
    try {
        const fmt = new Intl.DateTimeFormat('uk-UA', {
            timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit', hour12: false
        });
        parts = Object.fromEntries(fmt.formatToParts(date).map(p => [p.type, p.value]));
    } catch (_) {
        parts = {
            day: leadWsPad2(date.getDate()), month: leadWsPad2(date.getMonth() + 1), year: String(date.getFullYear()),
            hour: leadWsPad2(date.getHours()), minute: leadWsPad2(date.getMinutes())
        };
    }
    const currentYear = String((now instanceof Date ? now : new Date(now)).getFullYear());
    const day = `${parts.day}.${parts.month}${parts.year && parts.year !== currentYear ? '.' + parts.year : ''}`;
    return `${day}, ${parts.hour}:${parts.minute}`;
}

/**
 * One history row as { title, meta, details[] }.
 * status_change → "Етап: Новий лід → Угода"; lead type workflow → "Тип: Якісний → Співпраця".
 * Details only list known keys with plain text values.
 */
function formatLeadHistoryEntry(item = {}, options = {}) {
    const now = options.now || new Date();
    const details = leadWsParseDetails(item.details);
    const type = leadWsCleanString(item.type);
    let title = '';

    if (type === 'status_change') {
        const oldType = leadWsCleanString(details.oldLeadType);
        const newType = leadWsCleanString(details.newLeadType);
        if (oldType && newType && oldType !== newType) {
            title = `Тип: ${LEAD_WS_TYPE_LABELS[oldType] || 'Інший'} → ${LEAD_WS_TYPE_LABELS[newType] || 'Інший'}`;
        } else {
            const from = leadWsStageLabel(details.oldStage);
            const to = leadWsStageLabel(details.newStage);
            if (from && to) title = `Етап: ${from} → ${to}`;
            else if (to) title = `Етап: ${to}`;
            else title = 'Етап змінено';
        }
    } else {
        const summary = leadWsCleanString(item.summary);
        const typeLabel = LEAD_WS_INTERACTION_TYPE_LABELS[type] || '';
        // Legacy server summaries were English technical strings.
        const technical = /^(Pipeline|Lead type workflow)\s*:/i.test(summary);
        if (typeLabel && summary && !technical) title = `${typeLabel}: ${summary}`;
        else title = typeLabel || (technical ? '' : summary) || 'Подія';
    }

    const who = leadWsCleanString(item.manager_name || item.created_by_name || item.userName || item.managerName);
    const when = leadWsHistoryDateTime(item.created_at || item.createdAt, now);
    const meta = [when, who].filter(Boolean).join(' · ');

    const detailLines = [];
    const seenLabels = new Set();
    for (const [key, label] of Object.entries(LEAD_WS_DETAIL_LABELS)) {
        const text = leadWsCleanString(details[key]);
        if (!text || seenLabels.has(label)) continue;
        if (type !== 'status_change' && title.includes(text)) continue;
        seenLabels.add(label);
        detailLines.push(`${label}: ${text.length > 240 ? text.slice(0, 239) + '…' : text}`);
    }
    if (item.follow_up_date) {
        const followUp = leadWsHistoryDateTime(`${String(item.follow_up_date).slice(0, 10)}T09:00:00`, now).split(',')[0];
        const outcomes = { cancelled: 'скасовано', rescheduled: 'перенесено', completed: 'виконано' };
        const outcome = item.type === 'return_later'
            ? (item.follow_up_done ? outcomes[details.reminderOutcome] || 'закрито' : 'очікує')
            : (item.follow_up_done ? 'виконано' : '');
        if (followUp) detailLines.push(`Нагадати: ${followUp}${outcome ? ' · ' + outcome : ''}`);
    }
    return { title, meta, details: detailLines };
}

function leadWsSortHistoryRows(rows = []) {
    return [...rows].sort((a, b) => {
        const at = new Date(a?.created_at || a?.createdAt || 0).getTime() || 0;
        const bt = new Date(b?.created_at || b?.createdAt || 0).getTime() || 0;
        return bt - at;
    });
}

/** Splits workspace bookings into the lead's own bookings and other customer bookings. */
function splitLeadWorkspaceBookings(bookings = [], leadBookingId = null) {
    const own = [];
    const other = [];
    const leadKey = leadBookingId === null || leadBookingId === undefined ? '' : String(leadBookingId);
    for (const booking of bookings || []) {
        if (!booking) continue;
        const isOwn = booking.isLeadBooking === true || (leadKey && String(booking.id) === leadKey);
        (isOwn ? own : other).push(booking);
    }
    return { own, other };
}

// EG-L06: a confirmed booking is the source of the real programme and price.
const LEAD_WS_UNCONFIRMED_BOOKING_STATUSES = new Set(['preliminary', 'pending', 'cancelled', 'canceled']);

function leadConfirmedBookings(bookings = [], leadBookingId = null) {
    return splitLeadWorkspaceBookings(bookings, leadBookingId).own
        .filter(booking => !LEAD_WS_UNCONFIRMED_BOOKING_STATUSES.has(leadWsCleanString(booking.status).toLowerCase()));
}

function leadWsDayKey(value) {
    if (!value) return '';
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    try {
        return date.toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });
    } catch (_) {
        return date.toISOString().slice(0, 10);
    }
}

/** 'overdue' | 'today' | 'upcoming' | 'none' for the "Наступний крок" deadline. */
function leadNextActionState(nextActionAt, now = new Date()) {
    if (!nextActionAt) return 'none';
    const due = new Date(nextActionAt);
    if (Number.isNaN(due.getTime())) return 'none';
    if (due.getTime() < now.getTime()) return 'overdue';
    return leadWsDayKey(due) === leadWsDayKey(now) ? 'today' : 'upcoming';
}

/** Days from today (Kyiv) to the lead's own event date; null when unknown. */
function leadWsDaysUntilEvent(dateValue, now = new Date()) {
    const target = leadWsDayKey(typeof dateValue === 'string' ? dateValue.slice(0, 10) : dateValue);
    const today = leadWsDayKey(now);
    if (!target || !today) return null;
    const diff = Date.UTC(...target.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0)))
        - Date.UTC(...today.split('-').map((n, i) => Number(n) - (i === 1 ? 1 : 0)));
    return Math.round(diff / 86400000);
}

function leadWsPluralDays(n) {
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 20) return 'днів';
    if (last === 1) return 'день';
    if (last >= 2 && last <= 4) return 'дні';
    return 'днів';
}

function leadWsEventCueText(days) {
    if (days === null || days === undefined || Number.isNaN(days)) return '';
    if (days < 0) return `Свято минуло ${Math.abs(days)} ${leadWsPluralDays(days)} тому`;
    if (days === 0) return 'Свято сьогодні';
    if (days === 1) return 'Свято завтра';
    return `До свята ${days} ${leadWsPluralDays(days)}`;
}

function leadWsIsOpenStage(stage) {
    return LEAD_WS_OPEN_STAGES.has(leadWsCleanString(stage) || 'new');
}

/** Monthly lost-reason rows → [{ reason, count, share }] sorted by count. */
function leadLostReasonReportRows(rows = []) {
    const total = rows.reduce((sum, row) => sum + (Number(row.count) || 0), 0);
    return rows
        .map(row => ({
            reason: leadWsCleanString(row.reason) || 'Без причини',
            count: Number(row.count) || 0,
            share: total ? Math.round(((Number(row.count) || 0) / total) * 100) : 0
        }))
        .filter(row => row.count > 0)
        .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, 'uk'));
}

function workspaceNoteRows(workspace = {}) {
    const lead = workspace.lead || {};
    const customer = workspace.customer || {};
    const rows = [];
    const seen = new Set();
    const add = (source, title, text) => {
        const clean = workspaceCleanNote(text);
        const key = workspaceNoteKey(clean);
        if (!clean || seen.has(key)) return;
        seen.add(key);
        rows.push({
            workspaceNote: true,
            source,
            title,
            text: clean
        });
    };
    add('lead.notes', 'Нотатки ліда', lead.notes);
    add('customer.notes', 'Нотатки клієнта', workspaceCustomerVisibleNotes(customer, lead));
    return rows;
}

function workspaceInteractionRows(workspace = {}) {
    const noteRows = workspaceNoteRows(workspace);
    const activityRows = leadWsSortHistoryRows([...(workspace.interactions || []), ...(workspace.communications || [])]);
    return [...noteRows, ...activityRows];
}

function renderWorkspaceInteractionRow(item = {}) {
    if (item.workspaceNote) {
        return `
            <div class="workspace-row workspace-note-row" data-note-source="${escapeHtml(item.source)}">
                <div class="workspace-row-title">${workspaceText(item.title)}</div>
                ${renderWorkspaceNoteText(item.text)}
            </div>
        `;
    }
    const entry = formatLeadHistoryEntry(item);
    return `
        <div class="workspace-row workspace-history-row">
            <div class="workspace-row-title">${escapeHtml(entry.title)}</div>
            ${entry.meta ? `<div class="workspace-row-meta">${escapeHtml(entry.meta)}</div>` : ''}
            ${entry.details.map(line => `<div class="workspace-row-meta">${escapeHtml(line)}</div>`).join('')}
        </div>
    `;
}

function renderWorkspaceHistoryList(rows = []) {
    const visible = rows.slice(0, 15);
    const rest = rows.slice(15);
    return workspaceList(visible, renderWorkspaceInteractionRow, 'Взаємодій і коментарів ще немає')
        + (rest.length ? `<details class="workspace-list-more"><summary>Показати ще ${rest.length}</summary>${workspaceList(rest, renderWorkspaceInteractionRow, '')}</details>` : '');
}

function leadWorkspaceChildSourceOrder(workspace = {}) {
    const sourceOrder = workspace?.contract?.children?.sourceOrder;
    return Array.isArray(sourceOrder) && sourceOrder.length
        ? sourceOrder
        : [...LEAD_WORKSPACE_CHILD_SOURCE_ORDER];
}

function leadWorkspaceNotesContract(workspace = {}) {
    const notes = workspace?.contract?.notes;
    return notes && typeof notes === 'object'
        ? {
            mergePolicy: notes.mergePolicy || LEAD_WORKSPACE_NOTES_CONTRACT.mergePolicy,
            leadNotesPath: notes.leadNotesPath || LEAD_WORKSPACE_NOTES_CONTRACT.leadNotesPath,
            customerNotesPath: notes.customerNotesPath || LEAD_WORKSPACE_NOTES_CONTRACT.customerNotesPath,
            childNotePaths: Array.isArray(notes.childNotePaths) && notes.childNotePaths.length
                ? notes.childNotePaths
                : [...LEAD_WORKSPACE_NOTES_CONTRACT.childNotePaths]
        }
        : {
            ...LEAD_WORKSPACE_NOTES_CONTRACT,
            childNotePaths: [...LEAD_WORKSPACE_NOTES_CONTRACT.childNotePaths]
        };
}

function workspaceBadge(text, cls = '') {
    if (!text) return '';
    return `<span class="workspace-badge ${cls}">${escapeHtml(text)}</span>`;
}

function workspaceStageBadge(stageKey) {
    return `<span class="workspace-badge stage">${LEAD_DICTIONARY.stageDotHtml(stageKey)}${escapeHtml(LEAD_DICTIONARY.stageLabel(stageKey))}</span>`;
}

function workspaceLink(href, label, cls = '') {
    if (!href) return `<span class="workspace-btn ${cls}" aria-disabled="true">${escapeHtml(label)}</span>`;
    return `<a class="workspace-btn ${cls}" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
}

function workspaceSafeExternalUrl(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
        const url = new URL(text);
        return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch {
        return '';
    }
}

function workspaceInlineLink(href, label = href) {
    const safeUrl = workspaceSafeExternalUrl(href);
    if (!safeUrl) return workspaceText(label || href);
    return `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener">${workspaceText(label || safeUrl)}</a>`;
}

function workspaceObjectEntries(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    return Object.entries(value).filter(([, item]) => item !== undefined && item !== null && String(item).trim());
}

function renderLeadInboundSection(lead = {}) {
    const contactChannels = Array.isArray(lead.contactChannels)
        ? lead.contactChannels.map(item => String(item || '').trim()).filter(Boolean)
        : [];
    const utmEntries = workspaceObjectEntries(lead.utm);
    const hasInboundData = Boolean(
        lead.externalId
        || lead.eventType
        || lead.eventId
        || lead.bookingId
        || lead.inquiryId
        || lead.page
        || lead.email
        || lead.topic
        || lead.message
        || lead.sessionType
        || contactChannels.length
        || utmEntries.length
    );
    if (!hasInboundData) return '';

    return `
        <section class="workspace-section">
            <h3>Дані заявки</h3>
            <dl class="workspace-kv">
                <dt>Бізнес</dt><dd>${workspaceText(lead.businessContext)}</dd>
                <dt>External ID</dt><dd>${workspaceText(lead.externalId)}</dd>
                <dt>CRM event</dt><dd>${workspaceText(lead.eventType)}</dd>
                <dt>Event ID</dt><dd>${workspaceText(lead.eventId)}</dd>
                <dt>Booking ID</dt><dd>${workspaceText(lead.bookingId)}</dd>
                <dt>Inquiry ID</dt><dd>${workspaceText(lead.inquiryId)}</dd>
                <dt>Email</dt><dd>${workspaceText(lead.email)}</dd>
                <dt>Тема</dt><dd>${workspaceText(lead.topic)}</dd>
                <dt>Повідомлення</dt><dd>${workspaceText(lead.message)}</dd>
                <dt>Тип сесії</dt><dd>${workspaceText(lead.sessionType)}</dd>
                <dt>Сторінка</dt><dd>${lead.page ? workspaceInlineLink(lead.page) : workspaceText(null)}</dd>
                <dt>Канали</dt><dd>${contactChannels.length ? contactChannels.map(item => workspaceBadge(item)).join(' ') : workspaceText(null)}</dd>
                <dt>UTM</dt><dd>${utmEntries.length ? utmEntries.map(([key, value]) => `${escapeHtml(key)}=${workspaceText(value)}`).join('<br>') : workspaceText(null)}</dd>
            </dl>
        </section>
    `;
}

function workspaceList(items, renderer, emptyText) {
    if (!items || !items.length) return `<div class="workspace-empty">${escapeHtml(emptyText)}</div>`;
    return `<div class="workspace-list">${items.map(renderer).join('')}</div>`;
}

function leadCrmContextHref(path, params = {}, context = leadBusinessContext()) {
    const normalized = window.CrmBusinessContext?.normalize?.(context) || context || 'event_genix';
    const url = new URL(path, window.location.origin);
    if (normalized && normalized !== 'event_genix') url.searchParams.set('businessContext', normalized);
    Object.entries(params || {}).forEach(([key, value]) => {
        if (value === undefined || value === null || value === '') return;
        url.searchParams.set(key, String(value));
    });
    return `${url.pathname}${url.search}${url.hash}`;
}

// Non-managers open linked tasks in «Мій день» instead of the Task Center.
function leadTaskEntryHref(href) {
    return window.CrmTaskEntry?.href?.(href) || href;
}

function leadOmniHref(workspace, conversation) {
    const context = leadContextFromRecord(workspace?.lead || {});
    const confirmedLinks = workspace?.conversationContext?.confirmedLinks || workspace?.conversations || [];
    const selected = conversation?.id
        ? confirmedLinks.find(item => String(item.id) === String(conversation.id) && item.confidence === 'confirmed')
        : null;
    if (selected?.available) return leadCrmContextHref('/omni', { conversation: selected.id, businessContext: context }, context);
    const resolution = workspace?.conversationContext?.resolution;
    if (resolution?.action === 'open' && resolution.conversationId) {
        return leadCrmContextHref('/omni', { conversation: resolution.conversationId, businessContext: context }, context);
    }
    return null;
}

function leadConversationChannelLabel(conversation) {
    const channel = String(conversation?.channel || '').trim().toLowerCase();
    const labels = {
        telegram: 'Telegram',
        viber: 'Viber',
        viber_personal: 'Viber',
        facebook: 'Facebook',
        instagram: 'Instagram',
        whatsapp: 'WhatsApp',
        sms: 'SMS',
        binotel: 'Binotel'
    };
    return labels[channel] || (channel ? channel.charAt(0).toUpperCase() + channel.slice(1) : 'Omni');
}

function leadConversationOpenLabel(conversation) {
    return `Відкрити ${leadConversationChannelLabel(conversation)}`;
}

function leadConversationDisplayName(conversation) {
    return conversation?.customerName || conversation?.customerPhone || leadConversationChannelLabel(conversation);
}

function leadContactLinks(lead, workspace) {
    const tel = leadPhoneHref(lead.phone) || leadPhoneHref(workspace.customer?.phone);
    const exactConversation = exactLeadConversation(workspace);
    const omni = leadOmniHref(workspace, exactConversation);
    return [
        tel ? workspaceLink(tel, 'Подзвонити', 'success') : '',
        exactConversation ? workspaceLink(omni, leadConversationOpenLabel(exactConversation), 'primary') : '',
        '<button type="button" class="workspace-btn" onclick="setLeadWorkspaceTab(\'communications\', { focus: true })">Комунікації</button>'
    ].join('');
}

function jsCallAttr(call) {
    return escapeHtml(call);
}

function workspaceAction(action) {
    const cls = ['workspace-action', action.cls || '', action.disabled ? 'disabled' : ''].filter(Boolean).join(' ');
    const title = action.title ? ` title="${escapeHtml(action.title)}"` : '';
    const note = action.note ? `<span class="workspace-action-note">${escapeHtml(action.note)}</span>` : '';
    const label = `<span class="workspace-action-label">${escapeHtml(action.label)}</span>${note}`;
    if (action.href && !action.disabled) {
        const target = action.external ? ' target="_blank" rel="noopener"' : '';
        return `<a class="${cls}" href="${escapeHtml(action.href)}"${target}${title}>${label}</a>`;
    }
    if (action.bookingConvertLeadId && !action.disabled) {
        // Same trigger contract as the kanban/table booking menu (L-07).
        return `<button type="button" class="${cls}" data-lead-booking-convert data-booking-lead-id="${Number(action.bookingConvertLeadId)}" data-additional="${Boolean(action.additional)}" aria-haspopup="menu" aria-expanded="false"${title}>${label}</button>`;
    }
    if (action.onClick && !action.disabled) {
        return `<button type="button" class="${cls}" onclick="${jsCallAttr(action.onClick)}"${title}>${label}</button>`;
    }
    return `<span class="${cls}" aria-disabled="true"${title}>${label}</span>`;
}

function exactLeadConversation(workspace) {
    const resolution = workspace?.conversationContext?.resolution;
    if (resolution?.action !== 'open' || !resolution.conversationId) return null;
    return (workspace.conversationContext?.confirmedLinks || workspace.conversations || [])
        .find(conv => String(conv?.id) === String(resolution.conversationId) && conv.available) || null;
}

function waitingReplyConversation(workspace) {
    const conversations = workspace.conversations || [];
    return conversations.find(conv => conv && conv.waitingReply && conv.confidence === 'confirmed')
        || null;
}

function replySlaText(conversation) {
    if (!conversation?.waitingReply) return '';
    switch (conversation.replySlaState) {
        case 'overdue': return 'Відповідь прострочено';
        case 'due_soon': return 'Час на відповідь спливає';
        case 'on_track': return 'Відповідь вчасно';
        default: return '';
    }
}

function waitingReplyText(conversation) {
    if (!conversation?.waitingReply || !conversation.awaitingReplySince) return '';
    const sla = replySlaText(conversation);
    return [`Очікуємо відповідь з ${workspaceDateTime(conversation.awaitingReplySince)}`, sla].filter(Boolean).join(' · ');
}

function exactLeadBooking(workspace) {
    const leadBookingId = workspace.lead?.bookingId;
    if (!leadBookingId) return null;
    return (workspace.bookings || []).find(booking => booking && String(booking.id) === String(leadBookingId)) || null;
}

function timelineHrefForBooking(booking, context = leadBusinessContext()) {
    if (!booking?.id || !booking?.date) return null;
    return leadTimelineHref({
        date: String(booking.date).slice(0, 10),
        highlight: booking.id
    }, context);
}

function exactOpenWorkspaceTask(workspace) {
    const leadId = String(workspace.lead?.id || '');
    const exactBooking = exactLeadBooking(workspace);
    const exactBookingId = exactBooking ? String(exactBooking.id) : '';
    return (workspace.tasks || []).find(task => {
        if (!task || ['done', 'archived', 'cancelled'].includes(task.status)) return false;
        if (task.isExactCaseTask) return true;
        if (task.sourceType === 'lead' && String(task.sourceId || '') === leadId) return true;
        return exactBookingId && task.sourceType === 'booking' && String(task.sourceId || '') === exactBookingId;
    }) || null;
}

function renderWorkspaceStageControl(lead) {
    const currentStage = lead.pipelineStage || 'new';
    const options = PIPELINE_STAGES.map(stage =>
        `<option value="${escapeHtml(stage.key)}"${stage.key === currentStage ? ' selected' : ''}>${escapeHtml(stage.label)}</option>`
    ).join('');
    return `
        <label class="workspace-stage-control">
            <span>Етап</span>
            <select aria-label="Змінити етап ліда" onchange="moveLeadWorkspaceStage(${lead.id}, this.value)">
                ${options}
            </select>
        </label>
    `;
}

function renderManagerActionStrip(workspace) {
    const lead = workspace.lead || {};
    const waitingConversation = waitingReplyConversation(workspace);
    const exactBooking = exactLeadBooking(workspace);
    const exactTask = exactOpenWorkspaceTask(workspace);
    const bookingHref = timelineHrefForBooking(exactBooking, leadContextFromRecord(lead));
    const canConfirmBooking = exactBooking?.status === 'preliminary' && typeof canAccess === 'function' && canAccess('edit_booking');
    const canSeeBookingButNotConfirm = exactBooking?.status === 'preliminary' && !canConfirmBooking;
    const maysternyaMode = isMaysternyaLeadContext();
    const taskHref = exactTask ? leadTaskEntryHref(leadCrmContextHref('/tasks', { open: exactTask.id }, leadContextFromRecord(lead))) : null;

    // L-07: one booking action for both businesses — open the live booking, or
    // book (Event Genix asks for the booking type; Maysternya opens its draft).
    const bookingAction = leadBookingActionState(lead, exactBooking || null);
    const leadBookingAction = bookingAction.hasLiveBooking
        ? {
            label: maysternyaMode ? 'Відкрити запис' : 'Відкрити бронювання',
            href: bookingHref,
            cls: 'primary',
            disabled: !bookingHref,
            note: maysternyaMode ? 'є повʼязаний запис' : 'є повʼязане бронювання'
        }
        : (bookingAction.canBook ? {
            label: leadConversionActionLabel(),
            onClick: bookingAction.needsModeChoice ? null : `convertLead(${lead.id})`,
            bookingConvertLeadId: bookingAction.needsModeChoice ? lead.id : null,
            cls: 'primary',
            note: maysternyaMode ? 'драфт у Майстерні' : 'активність або їжа й кімната'
        } : null);

    const actions = [
        leadBookingAction,
        bookingAction.hasLiveBooking && !lead.archivedAt ? {
            label: 'Створити ще одну',
            additional: true,
            bookingConvertLeadId: bookingAction.needsModeChoice ? lead.id : null,
            onClick: bookingAction.needsModeChoice ? null : 'convertLead(' + lead.id + ', { additional: true })',
            cls: 'secondary'
        } : null,
        (leadPhoneHref(lead.phone) || leadPhoneHref(workspace.customer?.phone)) ? {
            label: 'Передзвонити',
            onClick: `createLeadWorkspaceCallbackTask(${lead.id})`,
            cls: 'warning'
        } : null,
        maysternyaMode ? {
            label: 'Написати',
            onClick: `createLeadWorkspaceFollowUpTask(${lead.id}, 'write')`,
            cls: 'warning'
        } : null,
        maysternyaMode ? {
            label: 'Оплата',
            onClick: `createLeadWorkspaceFollowUpTask(${lead.id}, 'payment')`,
            cls: 'warning'
        } : null,
        maysternyaMode ? {
            label: 'Після сесії',
            onClick: `createLeadWorkspaceFollowUpTask(${lead.id}, 'post_session')`,
            cls: 'warning'
        } : null,
        {
            label: 'Відкрити задачу',
            href: taskHref,
            disabled: !exactTask,
            note: exactTask ? '' : 'Немає активної пов’язаної задачі'
        },
        {
            label: 'Виконати задачу',
            onClick: exactTask ? `completeLeadWorkspaceTask(${lead.id}, ${exactTask.id})` : null,
            cls: 'success',
            disabled: !exactTask,
            note: exactTask ? '' : 'Немає активної пов’язаної задачі'
        },
        {
            label: 'Підтвердити бронювання',
            onClick: canConfirmBooking ? `confirmLeadWorkspaceBooking(${lead.id}, ${JSON.stringify(String(exactBooking.id))})` : null,
            cls: 'success',
            disabled: !canConfirmBooking,
            note: exactBooking?.status === 'preliminary'
                ? (canSeeBookingButNotConfirm ? 'Недостатньо прав для підтвердження' : '')
                : (exactBooking ? 'Бронювання не потребує підтвердження' : 'Бронювання ще не пов’язано')
        }
    ].filter(Boolean);

    return `
        <section class="manager-action-strip" aria-label="Швидкі дії менеджера">
            <div class="manager-action-strip-head">
                <div>
                    <h3>Швидкі дії</h3>
                    <p>Наступні кроки роботи з лідом.</p>
                </div>
                ${renderWorkspaceStageControl(lead)}
            </div>
            ${waitingConversation ? `<div class="manager-action-strip-note waiting">${escapeHtml(waitingReplyText(waitingConversation))}</div>` : ''}
            <div class="manager-action-grid">
                ${actions.map(workspaceAction).join('')}
            </div>
        </section>
    `;
}

function leadConversationTags(conversation) {
    return [
        conversation?.isPrimary ? workspaceBadge('Основний', 'stage') : '',
        conversation?.isOrigin ? workspaceBadge('Джерело ліда', 'warning') : '',
        conversation?.confidence === 'suggested' ? workspaceBadge('Непідтверджений збіг', 'warning') : ''
    ].filter(Boolean).join('');
}

function renderConfirmedLeadConversation(workspace, conversation) {
    const href = conversation?.available ? leadOmniHref(workspace, conversation) : null;
    const account = conversation?.businessAccountName || 'Бізнес-акаунт не вказано';
    const activity = conversation?.lastMessageAt
        ? `Остання активність: ${workspaceDateTime(conversation.lastMessageAt)}`
        : 'Активність ще не зафіксована';
    const action = conversation?.available
        ? workspaceLink(href, leadConversationOpenLabel(conversation), 'primary')
        : '<span class="workspace-btn" aria-disabled="true">Діалог недоступний</span>';
    const primaryAction = !conversation?.isPrimary && conversation?.available
        ? `<button type="button" class="workspace-btn" onclick="makeLeadConversationPrimary(${Number(workspace.lead?.id)}, ${Number(conversation.id)})">Зробити основним</button>`
        : '';
    return `
        <div class="workspace-row workspace-conversation-row">
            <div class="workspace-row-top">
                <div>
                    <div class="workspace-row-title">${workspaceText(leadConversationDisplayName(conversation))}</div>
                    <div class="workspace-row-meta">${workspaceText(leadConversationChannelLabel(conversation))} · ${workspaceText(account)}</div>
                    <div class="workspace-row-meta">${escapeHtml(activity)}</div>
                    ${conversation?.waitingReply ? `<div class="workspace-row-meta waiting">${escapeHtml(waitingReplyText(conversation))}</div>` : ''}
                    ${conversation?.lastMessage ? `<div class="workspace-row-meta">${workspaceText(conversation.lastMessage)}</div>` : ''}
                    <div class="workspace-badge-row workspace-conversation-tags">${leadConversationTags(conversation)}</div>
                </div>
            </div>
            <div class="workspace-actions workspace-conversation-actions">${action}${primaryAction}</div>
        </div>
    `;
}

function renderSuggestedLeadConversation(conversation, leadId) {
    const activity = conversation?.lastMessageAt
        ? `Остання активність: ${workspaceDateTime(conversation.lastMessageAt)}`
        : 'Активність ще не зафіксована';
    return `
        <div class="workspace-row workspace-conversation-row suggested">
            <div class="workspace-row-top">
                <div>
                    <div class="workspace-row-title">${workspaceText(leadConversationDisplayName(conversation))}</div>
                    <div class="workspace-row-meta">${workspaceText(leadConversationChannelLabel(conversation))} · ${escapeHtml(activity)}</div>
                    <div class="workspace-badge-row workspace-conversation-tags">${leadConversationTags(conversation)}</div>
                </div>
            </div>
            <div class="workspace-actions workspace-conversation-actions">
                <button type="button" class="workspace-btn" onclick="openLeadConversationLinkDialog(${Number(leadId)}, ${Number(conversation.id)})">Прив’язати діалог</button>
            </div>
        </div>
    `;
}

function renderLeadCommunications(workspace) {
    const leadId = Number(workspace?.lead?.id || 0);
    const context = workspace?.conversationContext || {};
    const confirmed = context.confirmedLinks || workspace?.conversations || [];
    const suggestions = context.suggestions || [];
    const resolution = context.resolution || {};
    const resolutionNotice = resolution.action === 'unavailable'
        ? '<div class="workspace-empty" role="status">Обраний діалог недоступний. Перевірте зв’язки перед вибором іншого.</div>'
        : resolution.action === 'choose'
            ? '<div class="workspace-empty">Оберіть підтверджений діалог у списку.</div>' : '';
    const confirmedHtml = confirmed.length
        ? `<div class="workspace-list">${confirmed.map(conversation => renderConfirmedLeadConversation(workspace, conversation)).join('')}</div>`
        : '<div class="workspace-empty">Підтверджених діалогів ще немає. Прив’яжіть потрібний діалог лише після перевірки менеджером.</div>';
    const suggestionsHtml = suggestions.length
        ? `
            <div class="workspace-conversation-subhead">Можливі збіги — не прив’язані</div>
            <div class="workspace-list">${suggestions.map(conversation => renderSuggestedLeadConversation(conversation, leadId)).join('')}</div>
        `
        : '';
    return `
        <section class="workspace-section full">
            <h3>Комунікації</h3>
            ${resolutionNotice}
            ${confirmedHtml}
            ${suggestionsHtml}
            <div class="workspace-actions workspace-conversation-actions" style="justify-content:flex-start;margin-top:12px">
                <button type="button" class="workspace-btn" onclick="openLeadConversationLinkDialog(${leadId})">Прив’язати діалог</button>
            </div>
        </section>
    `;
}

function workspacePanel(tab, content) {
    return `<div id="leadWorkspacePanel-${tab}" class="lead-workspace-panel" role="tabpanel"
        aria-labelledby="leadWorkspaceTab-${tab}" tabindex="0" ${tab === currentWorkspaceTab ? '' : 'hidden'}>${content}</div>`;
}

function workspaceCompactList(items, renderer, emptyText) {
    const rows = items || [];
    return workspaceList(rows.slice(0, 3), renderer, emptyText)
        + (rows.length > 3 ? `<details class="workspace-list-more"><summary>Показати решту (${rows.length - 3})</summary>${workspaceList(rows.slice(3), renderer, emptyText)}</details>` : '');
}

function workspaceLeadSubstitutionText(substitution) {
    const { id, state } = substitution || {};
    if (!id || !['active', 'completed'].includes(state)) return '';
    return `№${escapeHtml(id)} · ${state === 'active' ? 'погоджено' : 'завершено'}`;
}

function renderWorkspaceBookingFacts(lead = {}, bookings = []) {
    return leadConfirmedBookings(bookings, lead.bookingId).flatMap(booking => {
        const href = booking.date ? timelineHrefForBooking(booking, leadContextFromRecord(lead)) : null;
        const when = workspaceBookingDateTimeText(booking);
        const name = [workspaceText(booking.programName || booking.category || 'Бронювання'), when ? escapeHtml(when) : ''].filter(Boolean).join(' · ');
        return [
            ['Програма за бронюванням', `${name}${href ? ` · <a class="workspace-row-link" data-lead-booking-source href="${escapeHtml(href)}">Відкрити бронювання</a>` : ''}`],
            ...(canViewLeadRevenue() ? [['Ціна бронювання', workspaceMoney(booking.price)]] : [])
        ];
    });
}

function renderWorkspaceLeadData(lead, bookings = []) {
    const preference = leadEventPreferenceFromLead({ ...lead, children_count: lead.childrenCount ?? lead.children_count });
    const rawPreference = parseJsonObject(lead.eventPreference || lead.event_preference);
    const hasGuestSummary = String(lead.notes || '').includes(LEAD_GUEST_NOTE_PREFIX);
    const substitution = workspaceLeadSubstitutionText(lead.substitution);
    const hasChildren = [rawPreference.childrenCount, rawPreference.children_count, lead.childrenCount, lead.children_count]
        .some(value => value !== null && value !== undefined && value !== '') || hasGuestSummary;
    const hasAdults = [rawPreference.adultsCount, rawPreference.adults_count]
        .some(value => value !== null && value !== undefined && value !== '') || hasGuestSummary;
    const maysternyaMode = isMaysternyaLeadContext();
    const fields = [
        ['Ім’я', workspaceText(lead.clientName)],
        ['Телефон', workspaceText(lead.phone)],
        ['Відповідальний', workspaceText(lead.assignedName)],
        ...(substitution ? [['Підміна', substitution]] : []),
        ['Джерело', workspaceText(leadSourceLabel(lead))],
        ['Бажана дата', workspaceDate(preference.preferredDate)],
        [maysternyaMode ? 'Консультація' : 'Бажана програма', workspaceText(lead.programName || lead.sessionType)],
        ...(maysternyaMode ? [] : [
            ['Діти', hasChildren ? String(preference.childrenCount) : '—'],
            ['Дорослі', hasAdults ? String(preference.adultsCount) : '—'],
            ['Разом гостей', hasChildren && hasAdults ? String(preference.childrenCount + preference.adultsCount) : '—'],
            ['Іменинники', renderCelebrantsValue(lead)]
        ]),
        ...(canViewLeadRevenue() ? [['Бюджет (орієнтовний)', lead.potentialValue !== null && lead.potentialValue !== undefined && lead.potentialValue !== '' ? workspaceMoney(lead.potentialValue) : '—']] : []),
        ...renderWorkspaceBookingFacts(lead, bookings),
        ['Наступний крок', lead.nextAction ? `${escapeHtml(lead.nextAction)}${lead.nextActionAt ? ' · до ' + workspaceDateTime(lead.nextActionAt) : ''}` : '—'],
        ['Категорія', workspaceText(QUALITY_CATEGORIES[lead.qualityCategory] || lead.qualityCategory)],
        ['Причина закриття', workspaceText(lead.lostReason)],
        ['Створено', workspaceDateTime(lead.createdAt)],
        ['Оновлено', workspaceDateTime(lead.updatedAt)],
        ['Останній зафіксований дзвінок', workspaceDateTime(lead.lastCallAt)],
        ['Нотатки ліда', renderWorkspaceNoteText(lead.notes)],
        ...(lead.message && lead.message !== lead.notes ? [['Повідомлення', renderWorkspaceNoteText(lead.message)]] : [])
    ];
    return `<section class="workspace-section full" id="leadWorkspaceDataView">
        <div class="workspace-section-heading-actions"><h3>Дані ліда</h3>
            <button type="button" class="workspace-btn" data-lead-write-action="true" onclick="editLead(${lead.id})">${maysternyaMode ? 'Редагувати заявку' : 'Редагувати'}</button>
        </div>
        <p>${maysternyaMode ? '' : `Кількість дорослих задайте після вибору бажаної дати. Бажану програму${canViewLeadRevenue() ? ' й орієнтовний бюджет' : ''} можна змінити до підтвердження бронювання; далі діють дані бронювання.`}</p>
        <dl class="workspace-kv">${fields.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join('')}</dl>
        ${lead.instagram ? `<details><summary>Збережені дані Instagram</summary><p>${workspaceText(lead.instagram)}</p><p>Значення з ліда; ім’я профілю не підтверджено.</p></details>` : ''}
    </section>`;
}

// L-08: "what party is this" line under the lead name.
function renderWorkspacePartySummary(lead = {}, bookings = []) {
    const preference = leadEventPreferenceFromLead({ ...lead, children_count: lead.childrenCount ?? lead.children_count });
    const childrenKnown = [lead.childrenCount, lead.children_count, parseJsonObject(lead.eventPreference).childrenCount]
        .some(value => value !== null && value !== undefined && value !== '');
    const budget = canViewLeadRevenue() && lead.potentialValue !== null && lead.potentialValue !== undefined && lead.potentialValue !== ''
        ? workspaceMoney(lead.potentialValue)
        : '';
    const items = [
        ['Дата свята', preference.preferredDate ? workspaceDate(preference.preferredDate) : 'не вказано'],
        ['Діти', childrenKnown ? String(preference.childrenCount) : 'не вказано'],
        ...(canViewLeadRevenue() ? [['Бюджет (орієнтовний)', budget || 'не вказано']] : []),
        ['Бажана програма', lead.programName ? escapeHtml(lead.programName) : 'не обрано'],
        ...renderWorkspaceBookingFacts(lead, bookings)
    ];
    return `<dl class="workspace-party" aria-label="Що за свято">
        ${items.map(([label, value]) => `<div class="workspace-party-item"><dt>${label}</dt><dd>${value}</dd></div>`).join('')}
    </dl>`;
}

// L-08: one explicit next step with a deadline; overdue is red.
function renderWorkspaceNextStep(lead = {}) {
    const text = String(lead.nextAction || '').trim();
    const state = text || lead.nextActionAt ? leadNextActionState(lead.nextActionAt) : 'none';
    const due = lead.nextActionAt ? workspaceDateTime(lead.nextActionAt) : '';
    const stateText = state === 'overdue' ? 'Прострочено' : state === 'today' ? 'Сьогодні' : '';
    const current = text
        ? `<p class="workspace-next-step-current">${escapeHtml(text)}${due ? ` · до ${due}` : ''}${stateText ? ` · <strong>${stateText}</strong>` : ''}</p>`
        : `<p class="workspace-next-step-current workspace-empty">Наступний крок не заплановано</p>`;
    const dueValue = lead.nextActionAt && !Number.isNaN(new Date(lead.nextActionAt).getTime())
        ? localDateTimeInput(new Date(lead.nextActionAt))
        : '';
    return `<section class="workspace-section workspace-next-step is-${state}" aria-labelledby="leadNextStepTitle">
        <h3 id="leadNextStepTitle">Наступний крок</h3>
        ${current}
        <div class="workspace-next-step-form">
            <div class="workspace-field">
                <label for="leadNextActionText">Що зробити (обов’язково)</label>
                <input type="text" id="leadNextActionText" required aria-describedby="leadNextActionTextError" maxlength="300" value="${escapeHtml(text)}" placeholder="Наприклад: надіслати меню">
                <small id="leadNextActionTextError" aria-live="polite" hidden>Напишіть, що треба зробити.</small>
            </div>
            <div class="workspace-field">
                <label for="leadNextActionAt">Коли</label>
                <input type="datetime-local" id="leadNextActionAt" value="${escapeHtml(dueValue)}">
            </div>
            <div class="workspace-actions">
                <button type="button" class="workspace-btn primary" data-lead-write-action="true" onclick="saveLeadNextAction(${Number(lead.id)})">Зберегти крок</button>
                ${text ? `<button type="button" class="workspace-btn success" data-lead-write-action="true" onclick="completeLeadNextAction(${Number(lead.id)})">Виконано</button>` : ''}
            </div>
        </div>
    </section>`;
}

// L-08: quick note or call log written to the lead history.
function renderWorkspaceQuickNote(lead = {}) {
    return `<section class="workspace-section workspace-quick-note" aria-labelledby="leadQuickNoteTitle">
        <h3 id="leadQuickNoteTitle">Швидка нотатка</h3>
        <div class="workspace-quick-note-form">
            <div class="workspace-field">
                <label for="leadQuickNoteType">Що сталося</label>
                <select id="leadQuickNoteType">
                    <option value="note">Нотатка</option>
                    <option value="call">Дзвінок</option>
                </select>
            </div>
            <div class="workspace-field workspace-field-wide">
                <label for="leadQuickNoteText">Текст (обов’язково)</label>
                <textarea id="leadQuickNoteText" required aria-describedby="leadQuickNoteTextError" rows="2" maxlength="2000" placeholder="Що домовились або що сказав клієнт"></textarea>
                <small id="leadQuickNoteTextError" aria-live="polite" hidden>Напишіть текст нотатки.</small>
            </div>
            <div class="workspace-actions">
                <button type="button" class="workspace-btn primary" data-lead-write-action="true" disabled aria-disabled="true" onclick="saveLeadQuickNote(${Number(lead.id)})">Додати в історію</button>
            </div>
        </div>
    </section>`;
}

function renderWorkspaceBookingRow(booking = {}, lead = {}) {
    const meta = [
        workspaceBookingDateTimeText(booking),
        leadWsBookingStatusLabel(booking.status),
        canViewLeadRevenue() && ({
            unpaid: 'Не оплачено', partial: 'Завдаток', paid: 'Оплачено повністю', received: 'Кошти отримано'
        })[booking.paymentState],
        booking.room ? `кімната ${booking.room}` : '',
        canViewLeadRevenue() && booking.price !== null && booking.price !== undefined && booking.price !== '' ? workspaceMoney(booking.price) : ''
    ].filter(Boolean).join(' · ');
    const href = booking.date ? timelineHrefForBooking(booking, leadContextFromRecord(lead)) : null;
    return `
        <div class="workspace-row">
            <div class="workspace-row-top">
                <div>
                    <div class="workspace-row-title">${workspaceText(booking.programName || booking.category || 'Бронювання')}</div>
                    <div class="workspace-row-meta">${escapeHtml(meta)}</div>
                </div>
                ${href ? `<a class="workspace-row-link" href="${escapeHtml(href)}">Відкрити в графіку</a>` : ''}
            </div>
        </div>
    `;
}

// X-06: this lead's booking first; other customer bookings stay collapsed.
function renderWorkspaceBookingsSection(workspace = {}, lead = {}, maysternyaMode = false) {
    const { own, other } = splitLeadWorkspaceBookings(workspace.bookings || [], lead.bookingId);
    const ownTitle = maysternyaMode ? 'Запис цієї заявки' : 'Бронювання цього ліда';
    const otherTitle = maysternyaMode ? 'Інші записи клієнта' : 'Інші бронювання клієнта';
    const renderRow = booking => renderWorkspaceBookingRow(booking, lead);
    return `<section class="workspace-section full" id="leadWorkspaceBookings">
        <h3>${ownTitle}</h3>
        ${workspaceList(own, renderRow, maysternyaMode ? 'Запис ще не привʼязано до заявки' : 'Бронювання ще не привʼязано до ліда')}
        ${other.length ? `<details class="workspace-list-more workspace-other-bookings">
            <summary>${otherTitle} (${other.length})</summary>
            ${workspaceList(other, renderRow, '')}
        </details>` : ''}
    </section>`;
}

function renderWorkspaceTaskRow(task = {}, lead = {}) {
    const meta = [
        leadWsTaskStatusLabel(task.status),
        leadWsTaskPriorityLabel(task.priority),
        task.deadline ? `до ${workspaceDateTime(task.deadline)}` : ''
    ].filter(Boolean).join(' · ');
    return `
        <div class="workspace-row">
            <div class="workspace-row-top">
                <div>
                    <div class="workspace-row-title">${workspaceText(task.title)}</div>
                    ${meta ? `<div class="workspace-row-meta">${escapeHtml(meta)}</div>` : ''}
                </div>
                <a class="workspace-row-link" href="${escapeHtml(leadTaskEntryHref(leadCrmContextHref('/tasks', { open: task.id }, leadContextFromRecord(lead))))}">Відкрити задачу</a>
            </div>
        </div>
    `;
}

function renderLeadWorkspaceContent(workspace) {
    const lead = workspace.lead || {};
    const customer = workspace.customer;
    const pendingCount = workspace.customerChoices?.length || 0;
    const canonical = workspace.canonical || {};
    const urgency = workspace.urgency || {};
    const maysternyaMode = isMaysternyaLeadContext();
    // X-08: people see only pipeline_stage; the legacy status stays in code.
    const stage = PIPELINE_STAGES.find(s => s.key === (canonical.stage || lead.pipelineStage || 'new'));
    const type = leadShownTypeMeta(leadShownType(lead.leadType, lead.leadTypeUnrated));
    const waitingConversation = waitingReplyConversation(workspace);
    // X-06: the event cue comes from this lead's own date or booking only (server urgency).
    const eventDays = urgency.daysUntilEvent;
    const eventCue = maysternyaMode ? '' : leadWsEventCueText(eventDays);
    const eventCueClass = eventDays !== null && eventDays !== undefined && eventDays <= 1 ? 'urgent' : 'warning';
    document.getElementById('leadWorkspaceTitle').textContent = maysternyaMode
        ? (lead.clientName ? `Заявка: ${lead.clientName}` : `Заявка #${lead.id}`)
        : (lead.clientName || `Лід #${lead.id}`);
    document.getElementById('leadWorkspaceSubtitle').textContent = maysternyaMode
        ? `Майстерня долі · заявка #${lead.id} · запис і подальший звʼязок`
        : `Картка ліда #${lead.id}`;

    const customerHref = customer?.id ? leadCrmContextHref('/customers', { open: customer.id }, leadContextFromRecord(lead)) : null;
    const childSourceOrder = leadWorkspaceChildSourceOrder(workspace);
    const notesContract = leadWorkspaceNotesContract(workspace);
    const customerVisibleNotes = workspaceCustomerVisibleNotes(customer, lead);
    const noteAndInteractionRows = workspaceInteractionRows(workspace);
    const body = document.getElementById('leadWorkspaceBody');
    if (!body) return;
    const preserveEditor = leadEditorSession?.leadId === Number(lead.id) && !leadEditorSession.loading;
    const editor = preserveEditor ? document.getElementById('leadEditorForm') : null;
    const editorFocus = editor?.contains(document.activeElement) ? document.activeElement : null;
    const bodyScroll = body.scrollTop;
    // Refresh communication/customer/task data without destroying form values,
    // listeners or the original edit baseline.
    if (editor) parkLeadEditorForm();
    currentWorkspaceData = workspace;

    const heroHtml = `
        <section class="workspace-hero">
            <div class="workspace-hero-main">
                <div>
                    <h3 class="workspace-name">${workspaceText(lead.clientName, maysternyaMode ? `Заявка #${lead.id}` : `Лід #${lead.id}`)}</h3>
                    <div class="workspace-meta">
                        ${lead.phone ? workspaceText(lead.phone) : ''}
                        ${lead.instagram ? `<button type="button" class="workspace-btn" data-copy-instagram data-clarity-mask="true">Instagram · ${workspaceText(lead.instagram)} · Копіювати</button>` : ''}
                        ${!leadPhoneHref(lead.phone) && !leadPhoneHref(customer?.phone) && !lead.instagram
                            ? '<button type="button" class="workspace-btn" data-lead-add-phone>Додати телефон у даних ліда</button>' : ''}
                    </div>
                    <div class="workspace-badge-row">
                        ${workspaceStageBadge(stage ? stage.key : 'new')}
                        ${!maysternyaMode && type === LEAD_UNRATED ? '<small class="workspace-type-note">Тип ще не вибрали. Лід рахується серед активних.</small>' : ''}
                        ${workspaceBadge(maysternyaMode ? (isMaysternyaBotLead(lead) ? leadSourceLabel('maysternya_bot') : (lead.topic || lead.sessionType || leadSourceLabel(lead) || 'Заявка')) : (type.label || 'Лід'))}
                        ${waitingConversation ? workspaceBadge(waitingReplyText(waitingConversation), 'waiting') : ''}
                        ${eventCue ? workspaceBadge(eventCue, eventCueClass) : ''}
                        ${urgency.overdueTasks ? workspaceBadge(`Прострочено задач: ${urgency.overdueTasks}`, 'urgent') : ''}
                    </div>
                </div>
                <div class="workspace-actions">
                    ${leadContactLinks(lead, workspace)}
                </div>
            </div>
            ${maysternyaMode ? '' : renderWorkspacePartySummary(lead, currentWorkspaceData?.bookings || [])}
        </section>
    `;
    const detailsHtml = `
        <section class="workspace-section" id="leadWorkspaceEditorHost" hidden aria-label="Редагування даних ліда"></section>
        <div class="workspace-grid workspace-lead-data-grid" data-child-source-order="${escapeHtml(childSourceOrder.join('|'))}" data-notes-merge-policy="${escapeHtml(notesContract.mergePolicy)}">
            ${renderWorkspaceLeadData(lead, currentWorkspaceData?.bookings || [])}
            <section class="workspace-section">
                <h3>Клієнт</h3>
                ${customer ? `
                    <dl class="workspace-kv">
                        <dt>Ім'я</dt><dd>${workspaceText(customer.name)}</dd>
                        <dt>Телефон</dt><dd>${workspaceText(customer.phone)}</dd>
                        ${maysternyaMode ? '' : `<dt>Діти / іменинники</dt><dd>${renderWorkspaceCustomerChildren(customer, lead)}</dd>`}
                        <dt>${maysternyaMode ? 'Сесії' : 'Візити'}</dt><dd>${customer.totalBookings || 0} · ${workspaceMoney(customer.totalSpent)}</dd>
                        <dt>${maysternyaMode ? 'Остання сесія' : 'Останній'}</dt><dd>${workspaceDate(customer.lastVisit)}</dd>
                        ${customerVisibleNotes ? `<dt>Нотатки клієнта</dt><dd>${renderWorkspaceNoteText(customerVisibleNotes)}</dd>` : ''}
                    </dl>
                    <div class="workspace-actions" style="justify-content:flex-start;margin-top:12px">
                        <button type="button" class="workspace-btn" onclick="openLeadCustomerCard(${lead.id})">Відкрити клієнта</button>
                        <button type="button" class="workspace-btn" data-lead-write-action="true" onclick="linkWorkspaceLeadCustomer(${lead.id})">Змінити клієнта</button>
                    </div>
                ` : `
                    <div class="workspace-empty">${pendingCount
                        ? `Уточніть клієнта. Кількість збігів — ${pendingCount}.`
                        : 'Клієнта ще не прив’язано.'}</div>
                    <div class="workspace-actions">
                        <button type="button" class="workspace-btn" data-lead-write-action="true" onclick="createLeadCustomerCard(${lead.id})">${pendingCount ? 'Обрати клієнта' : 'Створити клієнта'}</button>
                        <button type="button" class="workspace-btn" data-lead-write-action="true" onclick="linkWorkspaceLeadCustomer(${lead.id})">Прив’язати клієнта</button>
                    </div>
                `}
            </section>

            ${renderLeadInboundSection(lead)}
        </div>
    `;
    const substitution = workspaceLeadSubstitutionText(lead.substitution);
    const overviewHtml = `
        ${renderManagerActionStrip(workspace)}
        ${lead.returnAt ? `<p class="workspace-section">Нагадування «Повернути пізніше» · ${escapeHtml(formatLeadShortDate(lead.returnAt, { withYear: true }))}</p>` : ''}
        ${renderWorkspaceNextStep(lead)}
        ${renderWorkspaceQuickNote(lead)}
        <section class="workspace-section">
            <h3>Хто веде</h3>
            <dl class="workspace-kv">
                <dt>Відповідальний</dt><dd>${workspaceText(lead.assignedName)}</dd>
                ${substitution ? `<dt>Підміна</dt><dd>${substitution}</dd>` : ''}
                <dt>Клієнт</dt><dd>${customer ? workspaceLink(customerHref, customer.name || 'Відкрити клієнта') : 'Ще не привʼязано'}</dd>
            </dl>
            <button type="button" class="workspace-btn" onclick="setLeadWorkspaceTab('details', { focus: true })">Усі дані ліда</button>
        </section>
        <div class="workspace-grid">
            ${renderWorkspaceBookingsSection(workspace, lead, maysternyaMode)}

            <section class="workspace-section">
                <h3>Задачі ліда</h3>
                ${workspaceCompactList(workspace.tasks || [], task => renderWorkspaceTaskRow(task, lead), 'Немає привʼязаних задач')}
            </section>
        </div>
    `;
    const historyHtml = `
            <section class="workspace-section">
                <h3>Історія ліда</h3>
                ${renderWorkspaceHistoryList(noteAndInteractionRows)}
            </section>

    `;
    body.innerHTML = heroHtml
        + workspacePanel('overview', overviewHtml)
        + workspacePanel('details', detailsHtml)
        + workspacePanel('communications', renderLeadCommunications(workspace))
        + workspacePanel('history', historyHtml);
    if (lead.archivedAt) {
        body.insertAdjacentHTML('afterbegin', '<p role="status" class="workspace-section">Лід в архіві. Для змін відновіть його в таблиці.</p>');
        body.querySelectorAll('button:not([data-copy-instagram]):not([data-lead-view-action]), input, textarea, select').forEach(control => {
            control.disabled = true;
            control.dataset.archiveDisabled = 'true';
            control.setAttribute('aria-disabled', 'true');
        });
        setLeadWorkspaceTab(currentWorkspaceTab, { pushState: false });
        return;
    }
    trackLeadDrafts(lead.id);
    body.querySelector('[data-lead-add-phone]')?.addEventListener('click', () => setLeadWorkspaceTab('details', { focus: true }));
    body.querySelector('[data-copy-instagram]')?.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(String(lead.instagram).trim());
            if (typeof showNotification === 'function') showNotification('Контакт Instagram скопійовано', 'success');
        } catch {
            if (typeof showNotification === 'function') showNotification('Браузер заблокував копіювання. Виділіть контакт у даних ліда.', 'warning');
        }
    });
    if (editor) {
        const host = document.getElementById('leadWorkspaceEditorHost');
        host.appendChild(editor);
        host.hidden = false;
        document.getElementById('leadWorkspaceDataView').hidden = true;
    }
    setLeadWorkspaceTab(currentWorkspaceTab, { pushState: false });
    syncLeadReadOnlyUi();
    if (editor) {
        body.scrollTop = bodyScroll;
        editorFocus?.focus({ preventScroll: true });
    }
}

// ==========================================
// KANBAN VIEW
// ==========================================
// L-02: the stage-entered time comes from the latest stage change in the
// interaction log (server field stage_entered_at); creation is the fallback.
function getDaysOnStage(lead) {
    const ref = lead.stage_entered_at || lead.stageEnteredAt || lead.created_at;
    const ms = leadTimestampMs(ref);
    if (ms === null) return 0;
    return Math.max(0, Math.floor((Date.now() - ms) / 86400000));
}

function formatDaysLabel(days) {
    if (days === 0) return 'менше доби';
    return ukrainianDaysLabel(days);
}
// Place the explanation outside the scrollable columns so their edges cannot clip it.
function bindPipelineStageHelp() {
    const board = document.getElementById('kanbanView');
    if (!board) return;
    const tip = document.createElement('div');
    tip.id = 'pipelineStageHint';
    tip.className = 'pipeline-stage-hint';
    tip.setAttribute('role', 'tooltip');
    tip.hidden = true;
    document.body.appendChild(tip);
    let owner;
    function hide() {
        tip.hidden = true;
        owner = null;
    }
    function show(button) {
        owner = button;
        tip.textContent = button.dataset.tooltip;
        tip.hidden = false;
        const rect = button.getBoundingClientRect();
        const left = rect.left + (rect.width - tip.offsetWidth) / 2;
        const below = rect.bottom + 6;
        tip.style.left = Math.max(8, Math.min(left, innerWidth - tip.offsetWidth - 8)) + 'px';
        tip.style.top = Math.max(8, below + tip.offsetHeight <= innerHeight - 8
            ? below : rect.top - tip.offsetHeight - 6) + 'px';
    }
    for (const event of ['focusin', 'pointerover', 'click']) {
        board.addEventListener(event, e => {
            const button = e.target.closest('.pipeline-stage-help');
            if (button && (event !== 'pointerover' || e.pointerType === 'mouse')) show(button);
        });
    }
    board.addEventListener('pointerout', e => {
        if (owner === e.target && e.pointerType === 'mouse' && owner !== document.activeElement) hide();
    });
    board.addEventListener('focusout', e => { if (owner === e.target) hide(); });
    document.addEventListener('pointerdown', e => { if (owner && e.target !== owner) hide(); });
    document.addEventListener('keydown', e => {
        if (owner && e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            hide();
        }
    }, true);
    document.addEventListener('scroll', () => {
        if (!owner) return;
        const r = owner.getBoundingClientRect();
        const area = board.getBoundingClientRect();
        if (r.right <= area.left || r.left >= area.right || r.bottom <= 0 || r.top >= innerHeight) hide();
        else show(owner);
    }, true);
    window.addEventListener('resize', hide);
    new MutationObserver(() => { if (owner && !owner.isConnected) hide(); })
        .observe(board, { childList: true, subtree: true });
}

function renderPipelineStageHelp(stage = {}) {
    const label = stage.label || 'етап';
    const hint = stage.hint || 'Опис етапу ще не задано.';
    return `<button type="button" class="pipeline-stage-help" aria-label="${escapeHtml(`${label}: ${hint}`)}" data-tooltip="${escapeHtml(hint)}">!</button>`;
}

function renderLeadTypeSelect(lead = {}) {
    const leadId = Number(lead.id || 0);
    const current = leadShownTypeMeta(leadShownType(lead.lead_type, lead.lead_type_unrated));
    const clientName = lead.client_name || 'лід';
    return `<button type="button" draggable="false" class="lead-type-select lead-type-select--kanban ${current.cls}" data-lead-type-select data-kanban-interactive="true" data-lead-id="${leadId}" aria-haspopup="menu" aria-expanded="false" aria-label="Якість ліда: ${escapeHtml(clientName)}" title="Змінити якість ліда">
        <span class="lead-type-select-dot" aria-hidden="true"></span>
        <span class="lead-type-select-label">${escapeHtml(current.label)}</span>
        <span class="lead-type-select-caret" aria-hidden="true">▾</span>
    </button>`;
}

function renderLeadBookingConversionButton(lead = {}) {
    const bookingAction = leadBookingActionState(lead);
    if (!bookingAction.canBook) return '';
    const leadId = Number(lead.id || 0);
    const clientName = lead.client_name || 'лід';
    const label = leadConversionActionLabel();
    const popup = bookingAction.needsModeChoice ? ' aria-haspopup="menu" aria-expanded="false"' : '';
    return `<button type="button" draggable="false" class="kanban-action-btn kanban-booking-convert-btn" data-lead-booking-convert data-kanban-interactive="true" data-lead-id="${leadId}"${popup} aria-label="${escapeHtml(`${label}: ${clientName}`)}" title="${escapeHtml(label)}">📅</button>`;
}

function updateKanbanLoadMoreButton(stage) {
    const column = findKanbanColumn(document.getElementById('kanbanView'), stage);
    const button = column?.querySelector('[data-lead-load-more]');
    if (!button) return;
    const { loadingMore, total } = leadKanbanPagination[stage];
    button.disabled = loadingMore;
    if (loadingMore) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
    const count = column.querySelectorAll('.kanban-card').length;
    button.textContent = loadingMore ? 'Завантаження…' : `Завантажити ще (${count} з ${total || count})`;
}

function findKanbanColumn(board, stage) {
    return Array.from(board?.children || []).find(column => column.dataset?.stage === stage);
}

function kanbanColumnKeyForStage(stage) {
    const key = stage || 'new';
    if (isLeadFinishedStage(key) && kanbanShowsCollapsedFinishedGroup()) return LEAD_FINISHED_GROUP_KEY;
    return key;
}

function renderKanbanCard(l) {
    const idleClass = getIdleColor(l);
    const stageKey = l.pipeline_stage || 'new';
    const name = l.client_name || '—';
    const phone = l.phone || '';
    const phoneLabel = phone || '—';
    const phoneHref = leadPhoneHref(phone);
    const eventDate = formatLeadShortDate(leadEventDateValue(l));
    const updatedAt = l.updated_at || l.updatedAt || '';
    const daysLine = isLeadOpenStage(stageKey)
        ? `<div class="kanban-days${idleClass ? ' days-warn' : ''}">На етапі ${escapeHtml(formatDaysLabel(getDaysOnStage(l)))}</div>`
        : '';

    return `<div class="kanban-card ${idleClass}${leadIsTest(l) ? ' is-test-lead' : ''}" draggable="true" data-id="${l.id}" data-stage="${escapeHtml(stageKey)}" data-updated-at="${escapeHtml(updatedAt)}">
                <div class="kanban-card-top">
                    <button type="button" draggable="false" class="kanban-card-name kanban-card-open" data-lead-open="${l.id}" data-kanban-interactive="true">${escapeHtml(name)}</button>
                    ${leadTestChipHtml(l)}
                </div>
                ${daysLine}
                ${idleClass ? '<div class="kanban-attention">Без руху понад 2 дні</div>' : ''}
                <div class="kanban-card-meta">
                    <span class="kanban-card-meta-text">${escapeHtml(phoneLabel)}</span>
                    ${renderLeadTypeSelect(l)}
                    ${leadOriginBadge(l) ? `<span class="lead-origin-chip ${isMaysternyaBotLead(l) ? 'lead-origin-chip--bot' : ''}">${escapeHtml(leadOriginBadge(l))}</span>` : ''}
                </div>
                ${eventDate ? `<div class="kanban-card-date">Свято ${escapeHtml(eventDate)}</div>` : ''}
                ${l.program_name ? `<div class="kanban-card-date lead-program-name">${escapeHtml(l.program_name)}</div>` : ''}
                ${leadReturnChipHtml(l, true)}
                <div class="kanban-card-actions" data-kanban-actions onclick="event.stopPropagation()" onpointerdown="event.stopPropagation()">
                    ${phoneHref ? `<a class="kanban-action-btn" href="${escapeHtml(phoneHref)}" aria-label="Зателефонувати: ${escapeHtml(name)}">📞</a>` : ''}
                    ${leadTakeButtonHtml(l, name, { variant: 'kanban' })}
                    ${renderLeadBookingConversionButton(l)}
                    <button class="kanban-action-btn" type="button" data-lead-view-action="true" onclick="event.stopPropagation(); openLeadDetails(${l.id})" aria-label="Дані ліда: ${escapeHtml(name)}">✎</button>
                    ${leadMoveButtonHtml(l, { variant: 'kanban' })}
                </div>
            </div>`;
}

function renderKanbanStageColumn(stage, leads, { collapseControl = false } = {}) {
    const pagination = leadKanbanPagination[stage.key] || { total: leads.length, hasMore: false, loadingMore: false };
    const total = Number(pagination.total || leads.length);
    const isEmpty = leads.length === 0;
    // L-03: the limit warns only on work stages, as visible text.
    const isOverWip = LEAD_WIP_STAGE_KEYS.has(stage.key) && total > WIP_LIMIT;
    const totalSum = leads.reduce((sum, l) => sum + leadPotentialValue(l), 0);
    const cards = leads.map(renderKanbanCard).join('');
    const wipWarning = isOverWip ? `<span class="wip-warning">понад ${WIP_LIMIT}</span>` : '';
    const collapse = collapseControl
        ? `<button type="button" class="kanban-finished-collapse" data-kanban-finished-toggle aria-expanded="true">Згорнути завершені</button>`
        : '';

    return `<div class="kanban-column ${isEmpty ? 'kanban-column-empty' : ''} ${isOverWip ? 'kanban-column-wip' : ''}" data-stage="${stage.key}" role="region" aria-label="${escapeHtml(`${stage.label}: ${total}`)}">
            <div class="kanban-column-header lead-stage-edge--${escapeHtml(LEAD_DICTIONARY.stageTone(stage.key))}">
                <div class="kanban-stage-title">
                    <span class="kanban-stage-name">${leadStageDotHtml(stage)}<span>${escapeHtml(stage.label)}</span></span>
                    ${renderPipelineStageHelp(stage)}
                </div>
                <span class="kanban-count">${leads.length}${total > leads.length ? ` / ${total}` : ''}</span>
                ${wipWarning}
                ${collapse}
            </div>
            ${totalSum > 0 ? `<div class="kanban-column-sum">${totalSum.toLocaleString('uk-UA')} ₴${total > leads.length ? ' <small>по показаних</small>' : ''}</div>` : ''}
                <div class="kanban-cards" data-stage="${stage.key}">
                    ${cards || '<div class="kanban-empty">Порожньо</div>'}
                </div>
                ${pagination.hasMore ? `<button type="button" class="btn-secondary kanban-load-more" data-lead-load-more data-lead-load-stage="${escapeHtml(stage.key)}" ${pagination.loadingMore ? 'disabled aria-disabled="true"' : ''}>${pagination.loadingMore ? 'Завантаження…' : `Завантажити ще (${leads.length} з ${total})`}</button>` : ''}
            </div>`;
}

function kanbanFinishedGroupTotal() {
    return LEAD_FINISHED_STAGE_KEYS.reduce((sum, key) => sum + normalizeLeadCount(leadFinishedCounts[key]), 0);
}

// L-03: completed, closed and lost leads collapse into one narrow "Завершені" column.
function renderKanbanFinishedGroupColumn() {
    const failed = leadFinishedCountsFailed;
    const total = failed ? '—' : kanbanFinishedGroupTotal();
    const rows = LEAD_FINISHED_STAGE_KEYS.map(key => {
        const stage = PIPELINE_STAGES.find(item => item.key === key);
        return `<li>${leadStageDotHtml(stage)}<span>${escapeHtml(stage?.label || key)}</span><strong>${normalizeLeadCount(leadFinishedCounts[key])}</strong></li>`;
    }).join('');
    return `<div class="kanban-column kanban-column-finished-group" data-stage="${LEAD_FINISHED_GROUP_KEY}" role="region" aria-label="${escapeHtml(`${LEAD_FINISHED_GROUP_LABEL}: ${total}`)}">
            <div class="kanban-column-header">
                <div class="kanban-stage-title"><span class="kanban-stage-name"><span>${LEAD_FINISHED_GROUP_LABEL}</span></span></div>
                <span class="kanban-count">${total}</span>
            </div>
            ${failed
                ? '<div class="kanban-empty" role="status">Не вдалося завантажити кількість. <button type="button" class="btn-secondary" data-lead-retry>Повторити</button></div>'
                : `<ul class="kanban-finished-counts">${rows}</ul>`}
            <button type="button" class="btn-secondary kanban-finished-toggle" data-kanban-finished-toggle aria-expanded="false">Показати</button>
        </div>`;
}

function renderKanban(onlyStage = '') {
    const tableWrap = document.getElementById('tableView');
    const kanbanWrap = document.getElementById('kanbanView');
    const mailingWrap = document.getElementById('mailingView');
    if (tableWrap) tableWrap.style.display = 'none';
    if (kanbanWrap) kanbanWrap.style.display = 'flex';
    if (mailingWrap) mailingWrap.style.display = 'none';

    if (!kanbanWrap) return;
    renderLeadExplainability();
    renderLeadBulkBar();
    const showFinishedGroup = kanbanShowsCollapsedFinishedGroup();
    if (leadsData.length === 0 && (!showFinishedGroup || (!leadFinishedCountsFailed && kanbanFinishedGroupTotal() === 0))) {
        kanbanWrap.innerHTML = leadEmptyHtml();
        return;
    }
    const kanbanLeads = leadsData;

    const grouped = {};
    for (const s of PIPELINE_STAGES) grouped[s.key] = [];
    for (const l of kanbanLeads) {
        const stage = l.pipeline_stage || 'new';
        if (!grouped[stage]) grouped[stage] = [];
        grouped[stage].push(l);
    }

    const visibleKeys = kanbanVisibleStageKeys();
    const collapsibleFinished = leadFinishedExpanded
        && !currentPipelineStage
        && !currentLeadLifecycleFilter
        && !currentLeadAttentionFilter;
    const columns = visibleKeys
        .map(key => PIPELINE_STAGES.find(stage => stage.key === key))
        .filter(Boolean)
        .map(stage => ({ key: stage.key, html: () => renderKanbanStageColumn(stage, grouped[stage.key] || [], {
            collapseControl: collapsibleFinished && stage.key === LEAD_FINISHED_STAGE_KEYS[0]
        }) }));
    if (showFinishedGroup) columns.push({ key: LEAD_FINISHED_GROUP_KEY, html: renderKanbanFinishedGroupColumn });

    const column = !kanbanDragState && onlyStage ? findKanbanColumn(kanbanWrap, onlyStage) : null;
    const selectedColumns = column ? columns.filter(item => item.key === onlyStage) : columns;
    const columnsHtml = selectedColumns.map(item => item.html()).join('');

    let rendered = kanbanWrap;
    if (activeKanbanLeadTypePopover && (!column || column.contains(activeKanbanLeadTypePopover.trigger))) closeKanbanLeadTypeMenus();
    if (activeKanbanBookingConversionPopover && (!column || column.contains(activeKanbanBookingConversionPopover.trigger))) closeKanbanBookingConversionMenus();
    if (leadMoveMenuState && (!column || column.contains(leadMoveMenuState.trigger))) closeLeadMoveMenu();
    if (column && columnsHtml) {
        column.outerHTML = columnsHtml;
        rendered = findKanbanColumn(kanbanWrap, onlyStage) || kanbanWrap;
    } else {
        kanbanWrap.innerHTML = columns.map(item => item.html()).join('');
    }
    bindKanbanLeadTypeTriggerControls(rendered);
    bindKanbanBookingConversionTriggerControls(rendered);
    setupKanbanDragDrop(rendered);
    syncLeadReadOnlyUi();
    syncLeadStageMovePendingUi();
}

function setupKanbanDragDrop(root = document) {
    const cards = root.querySelectorAll('.kanban-card[draggable]');
    const columns = root.matches?.('.kanban-column') ? [root] : root.querySelectorAll('.kanban-column');

    cards.forEach(card => {
        card.querySelectorAll('a, button, select, [data-kanban-actions]').forEach(control => {
            if (control.matches?.('[data-lead-type-select]')) return;
            if (control.matches?.('[data-lead-booking-convert]')) return;
            control.addEventListener('click', event => event.stopPropagation());
            control.addEventListener('pointerdown', event => event.stopPropagation());
        });
    });

    cards.forEach(card => {
        card.addEventListener('click', event => {
            if (isKanbanInteractiveTarget(event.target)) return;
            const leadId = Number(card.dataset.id || 0);
            if (leadId) openLeadWorkspace(leadId);
        });
        card.addEventListener('dragstart', e => {
            if (isKanbanInteractiveTarget(e.target)) {
                e.preventDefault();
                return;
            }
            const leadId = leadStageMoveId(card.dataset.id);
            if (isLeadStageMovePending(leadId)) {
                e.preventDefault();
                if (typeof showNotification === 'function') showNotification('Лід уже оновлюється. Дочекайтесь завершення.', 'info');
                return;
            }
            e.dataTransfer.setData('text/plain', card.dataset.id);
            e.dataTransfer.effectAllowed = 'move';
            kanbanDragState = {
                leadId,
                originStage: card.closest('.kanban-cards')?.dataset.stage || '',
                dropped: false
            };
            card.classList.add('dragging');
        });
        card.addEventListener('dragend', () => {
            card.classList.remove('dragging');
            clearKanbanDropStates();
            if (!kanbanDragState?.dropped) renderKanban();
            kanbanDragState = null;
            syncKanbanEmptyPlaceholders();
        });
    });

    columns.forEach(col => {
        const dropZone = col.querySelector('.kanban-cards');
        if (!dropZone) return;

        const setDropState = active => {
            col.classList.toggle('is-drop-target', active);
            dropZone.classList.toggle('drag-over', active);
        };

        col.addEventListener('dragenter', e => {
            e.preventDefault();
            setDropState(true);
        });
        col.addEventListener('dragover', e => {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
            const draggingCard = document.querySelector('.kanban-card.dragging');
            if (draggingCard) {
                moveDraggingCardIntoKanbanColumn(dropZone, draggingCard, e.clientY);
            }
            setDropState(true);
        });
        col.addEventListener('dragleave', e => {
            if (!col.contains(e.relatedTarget)) setDropState(false);
        });
        col.addEventListener('drop', async e => {
            e.preventDefault();
            setDropState(false);
            const draggingCard = document.querySelector('.kanban-card.dragging');
            const leadId = e.dataTransfer.getData('text/plain') || draggingCard?.dataset.id;
            const newStage = dropZone.dataset.stage || col.dataset.stage;
            if (!leadId || !newStage) return;
            if (kanbanDragState) kanbanDragState.dropped = true;
            const orderedLeadIds = getKanbanOrderedLeadIds(dropZone);

            // If moving to 'lost', ask for reason; the card returns to its column until saved.
            if (newStage === 'lost') {
                if (kanbanDragState) kanbanDragState.dropped = false;
                showLostReasonModal(parseInt(leadId), newStage, {
                    updated_at: draggingCard?.dataset.updatedAt || leadUpdatedAtForStageMove(leadId)
                });
                return;
            }

            const saved = await updateLeadStage(parseInt(leadId), newStage, {
                updated_at: draggingCard?.dataset.updatedAt || leadUpdatedAtForStageMove(leadId),
                kanban_order: orderedLeadIds
            });
            if (!saved) renderKanban();
        });
    });
}

function clearKanbanDropStates() {
    document.querySelectorAll('.kanban-column.is-drop-target').forEach(col => {
        col.classList.remove('is-drop-target');
    });
    document.querySelectorAll('.kanban-cards.drag-over').forEach(col => {
        col.classList.remove('drag-over');
    });
}

function syncKanbanEmptyPlaceholders() {
    document.querySelectorAll('.kanban-cards').forEach(col => {
        const hasCards = Boolean(col.querySelector('.kanban-card'));
        col.querySelectorAll('.kanban-empty').forEach(empty => {
            empty.hidden = hasCards;
        });
    });
}

function getKanbanOrderedLeadIds(col) {
    return Array.from(col?.querySelectorAll?.('.kanban-card[data-id]') || [])
        .map(card => Number(card.dataset.id))
        .filter(id => Number.isInteger(id) && id > 0);
}

function leadUpdatedAtForStageMove(leadId) {
    const normalizedLeadId = leadStageMoveId(leadId);
    if (!normalizedLeadId) return '';
    if (Number(currentWorkspaceData?.lead?.id) === normalizedLeadId) {
        return currentWorkspaceData.lead.updatedAt || currentWorkspaceData.lead.updated_at || '';
    }
    const lead = leadsData.find(item => Number(item.id) === normalizedLeadId);
    if (lead?.updated_at || lead?.updatedAt) return lead.updated_at || lead.updatedAt;
    const card = document.querySelector(`.kanban-card[data-id="${normalizedLeadId}"]`);
    return card?.dataset?.updatedAt || '';
}

function moveDraggingCardIntoKanbanColumn(col, draggingCard, clientY) {
    const afterElement = getKanbanDragAfterElement(col, clientY);
    if (afterElement) {
        col.insertBefore(draggingCard, afterElement);
    } else {
        col.appendChild(draggingCard);
    }
    syncKanbanEmptyPlaceholders();
}

function getKanbanDragAfterElement(col, y) {
    return Array.from(col.querySelectorAll('.kanban-card[draggable]:not(.dragging)'))
        .reduce((closest, child) => {
            const box = child.getBoundingClientRect();
            const offset = y - box.top - box.height / 2;
            if (offset < 0 && offset > closest.offset) {
                return { offset, element: child };
            }
            return closest;
        }, { offset: Number.NEGATIVE_INFINITY, element: null }).element;
}

async function readLeadStageMovePayload(res) {
    const parsed = await res.json().catch(() => ({}));
    const payload = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    const requestId = payload.requestId || payload.request_id || res.headers?.get?.('x-request-id') || '';
    return requestId && !payload.requestId ? { ...payload, requestId } : payload;
}

function leadStageMoveFailureMessage(payload = {}) {
    if (payload.code === 'lead_version_conflict') {
        return 'Лід уже змінили в іншому місці. Оновлюю дошку.';
    }
    if (payload.retryable === true || payload.code === 'lead_write_locked') {
        return 'Лід зараз оновлюється. Спробуйте ще раз через кілька секунд.';
    }
    const message = payload.error || payload.message || 'Не вдалося змінити етап ліда';
    const requestId = payload.requestId || payload.request_id || '';
    return `${message}${requestId ? ` · код: ${requestId}` : ''}`;
}

function notifyLeadStageMoveFailure(payload = {}) {
    if (typeof showNotification !== 'function') return;
    const type = payload.code === 'lead_version_conflict' || payload.retryable === true || payload.code === 'lead_write_locked' ? 'warning' : 'error';
    showNotification(leadStageMoveFailureMessage(payload), type);
}

function isLeadVersionConflictPayload(payload = {}) {
    return payload.code === 'lead_version_conflict';
}

function hasLeadStageMoveWarning(payload = {}, code) {
    return Array.isArray(payload.warnings)
        && payload.warnings.some(warning => warning?.code === code);
}

function notifyLeadStageMoveWarnings(payload = {}) {
    if (typeof showNotification !== 'function') return;
    if (hasLeadStageMoveWarning(payload, 'kanban_order_not_saved')) {
        showNotification('Етап збережено, порядок оновиться після перезавантаження.', 'info');
    }
}

async function updateLeadStage(leadId, stage, extraFields = {}) {
    const normalizedLeadId = leadStageMoveId(leadId);
    if (!normalizedLeadId) return false;
    if (!guardLeadWrite('переміщати ліди між етапами')) return false;
    if (isLeadStageMovePending(normalizedLeadId)) {
        if (typeof showNotification === 'function') showNotification('Лід уже оновлюється. Дочекайтесь завершення.', 'info');
        return false;
    }
    setLeadStageMovePending(normalizedLeadId, true);
    const context = leadBusinessContext();
    try {
        const body = { pipeline_stage: stage, ...extraFields };
        if (!body.updated_at && !body.updatedAt && !body.lead_updated_at && !body.leadUpdatedAt && !body.version) {
            body.updated_at = leadUpdatedAtForStageMove(normalizedLeadId);
        }
        const res = await apiFetch(`/api/leads/${normalizedLeadId}/stage`, { method: 'PATCH', body: JSON.stringify(body) });
        if (!res) {
            notifyLeadStageMoveFailure();
            return false;
        }
        const data = await readLeadStageMovePayload(res);
        if (context !== leadBusinessContext()) return false;
        if (res.ok && data.success) {
            const previousStage = leadStageBeforeMove(normalizedLeadId);
            const stageChanged = previousStage !== stage;
            // A reorder inside one column is not a stage change: no toast (L-04).
            if (stageChanged && typeof showNotification === 'function') {
                showNotification(`Етап: ${leadPipelineStageLabel(stage)}`, 'success');
            }
            notifyLeadStageMoveWarnings(data);
            if (data.customer?.id && currentWorkspaceData?.lead?.id === normalizedLeadId) {
                currentWorkspaceData = {
                    ...currentWorkspaceData,
                    lead: data.lead || currentWorkspaceData.lead,
                    customer: data.customer
                };
            }

            if (stage === 'deposit_received' && stageChanged) {
                if (typeof showNotification === 'function') showNotification('Завдаток зафіксовано. Задачі ліда створюються автоматично.', 'info');
            }
            const needsChoice = await handleDealCustomerChoice(normalizedLeadId, data);
            const openedCustomerCard = !needsChoice && stage === 'deal' && stageChanged && data.customer?.id
                ? await offerDealCustomerCardFlow(normalizedLeadId, data.lead, data.customer, data.customerLinkMode)
                : false;
            if (!openedCustomerCard) {
                // L-04: refresh only the two affected columns (or the table row) and the counters.
                await refreshAfterLeadStageMove(normalizedLeadId, {
                    fromStage: previousStage,
                    toStage: stage,
                    serverLead: data.lead,
                    orderedLeadIds: extraFields.kanban_order
                });
                if (workspaceLeadId === normalizedLeadId) openLeadWorkspace(normalizedLeadId, { pushState: false });
            }
            return true;
        }
        notifyLeadStageMoveFailure(data);
        if (isLeadVersionConflictPayload(data)) {
            await loadLeads();
            if (workspaceLeadId === normalizedLeadId) openLeadWorkspace(normalizedLeadId, { pushState: false });
        }
    } catch (e) {
        console.error('Update stage error', e);
        if (e?.message !== 'Unauthorized') {
            notifyLeadStageMoveFailure({ error: e?.message || 'Не вдалося змінити етап ліда' });
        }
    } finally {
        setLeadStageMovePending(normalizedLeadId, false);
    }
    return false;
}

function leadStageBeforeMove(leadId) {
    const lead = leadsData.find(item => Number(item.id) === leadId);
    if (lead) return lead.pipeline_stage || 'new';
    const workspaceLead = Number(currentWorkspaceData?.lead?.id) === leadId ? currentWorkspaceData.lead : null;
    return workspaceLead?.pipelineStage || workspaceLead?.pipeline_stage || '';
}

function leadVisibleUnderCurrentFilters(lead = {}) {
    const stage = lead.pipeline_stage || 'new';
    if (currentPipelineStage && stage !== currentPipelineStage) return false;
    if (currentLeadLifecycleFilter === 'finished' && !isLeadFinishedStage(stage)) return false;
    if ((currentLeadLifecycleFilter === 'active' || currentLeadAttentionFilter) && isLeadFinishedStage(stage)) return false;
    if (currentView === 'table' && shouldScopeQueueToOpenStages(false) && isLeadFinishedStage(stage)) return false;
    return true;
}

async function refreshLeadStatsQuietly() {
    const seq = leadLoadSeq;
    const stats = await loadLeadQueueStats().catch(() => null);
    if (!stats || seq !== leadLoadSeq) return;
    leadStatsData = stats;
    renderStats();
}

function adjustKanbanStageTotal(stage, delta) {
    if (!stage) return;
    const pagination = leadKanbanPagination[stage];
    if (pagination) {
        leadKanbanPagination = {
            ...leadKanbanPagination,
            [stage]: { ...pagination, total: Math.max(0, Number(pagination.total || 0) + delta) }
        };
    } else if (isLeadFinishedStage(stage) && kanbanShowsCollapsedFinishedGroup()) {
        leadFinishedCounts = { ...leadFinishedCounts, [stage]: Math.max(0, normalizeLeadCount(leadFinishedCounts[stage]) + delta) };
    }
}

// L-04: after a stage move only the source and target columns (or the table)
// re-render from local data; counters refresh in the background.
async function refreshAfterLeadStageMove(leadId, { fromStage = '', toStage = '', serverLead = null, orderedLeadIds = null } = {}) {
    const index = leadsData.findIndex(item => Number(item.id) === leadId);
    if (index < 0 || !fromStage || currentFilter) {
        await loadLeads({ preservePosition: true });
        return;
    }
    const changed = fromStage !== toStage;
    const nowIso = new Date().toISOString();
    const merged = {
        ...leadsData[index],
        ...(serverLead && typeof serverLead === 'object' ? serverLead : {}),
        pipeline_stage: toStage,
        last_activity_at: nowIso
    };
    if (changed) merged.stage_entered_at = nowIso;
    let next = [...leadsData];
    next[index] = merged;
    const stillVisible = leadVisibleUnderCurrentFilters(merged);
    if (!stillVisible) {
        next.splice(index, 1);
        if (currentView === 'table' && leadPagination) {
            leadPagination = { ...leadPagination, total: Math.max(0, Number(leadPagination.total || 0) - 1) };
        }
        selectedLeadIds.delete(leadId);
    } else if (currentView === 'kanban' && Array.isArray(orderedLeadIds) && orderedLeadIds.length) {
        const order = new Map(orderedLeadIds.map((id, position) => [Number(id), position]));
        const inStage = next.filter(lead => (lead.pipeline_stage || 'new') === toStage)
            .sort((a, b) => (order.get(Number(a.id)) ?? Number.MAX_SAFE_INTEGER) - (order.get(Number(b.id)) ?? Number.MAX_SAFE_INTEGER));
        next = [...next.filter(lead => (lead.pipeline_stage || 'new') !== toStage), ...inStage];
    }
    leadsData = next;

    if (currentView === 'kanban') {
        if (changed) {
            adjustKanbanStageTotal(fromStage, -1);
            if (stillVisible) adjustKanbanStageTotal(toStage, 1);
        }
        const kanbanWrap = document.getElementById('kanbanView');
        const keys = [...new Set([kanbanColumnKeyForStage(fromStage), kanbanColumnKeyForStage(toStage)])];
        const missing = keys.some(key => !findKanbanColumn(kanbanWrap, key)
            && kanbanVisibleStageKeys().concat(kanbanShowsCollapsedFinishedGroup() ? [LEAD_FINISHED_GROUP_KEY] : []).includes(key));
        if (missing || !leadsData.length) renderKanban();
        else keys.forEach(key => { if (findKanbanColumn(kanbanWrap, key)) renderKanban(key); });
    } else if (changed || !stillVisible) {
        renderTable();
    }
    syncWorkspaceHighlight();
    if (changed) refreshLeadStatsQuietly();
}

// ==========================================
// LEAD TYPE MENU (context)
// ==========================================
function showTypeMenu(leadId, event) {
    if (!guardLeadWrite('змінювати тип ліда')) return;
    event.stopPropagation();
    const trigger = event.currentTarget || event.target;
    const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
    closeKanbanLeadTypeMenus();
    if (wasOpen) return;

    const lead = leadsData.find(l => l.id === leadId);
    if (!lead) return;

    const menu = document.createElement('div');
    menu.className = 'type-menu-popup lead-type-popover';
    menu.setAttribute('role', 'menu');
    trigger.setAttribute('aria-expanded', 'true');
    menu.innerHTML = Object.entries(LEAD_TYPE_MAP).map(([key, meta]) =>
        `<button type="button" role="menuitemradio" aria-checked="${key === leadShownType(lead.lead_type, lead.lead_type_unrated)}" onclick="setLeadType(${Number(leadId)}, '${key}', event)">${escapeHtml(meta.label)}</button>`
    ).join('');

    const rect = trigger.getBoundingClientRect();
    menu.style.top = rect.bottom + 4 + 'px';
    menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 220)) + 'px';
    document.body.appendChild(menu);
    activeKanbanLeadTypePopover = { leadId, trigger, menu };
    prepareLeadKanbanMenu(menu, trigger, closeKanbanLeadTypeMenus, rect);
}

function leadTypeNeedsReason(type) {
    return Object.prototype.hasOwnProperty.call(LEAD_TYPE_REASON_OPTIONS, type);
}

function buildLostReasonText(reason, notes) {
    const cleanReason = String(reason || '').trim();
    const cleanNotes = String(notes || '').trim();
    return cleanNotes ? `${cleanReason}: ${cleanNotes}` : cleanReason;
}

function resetLeadTypeReasonRequest(value = null) {
    const request = leadTypeReasonRequest;
    leadTypeReasonRequest = null;
    if (request?.resolve) request.resolve(value);
}

function populateLostReasonOptions(options = LOSS_REASONS) {
    const select = document.getElementById('lostReasonSelect');
    if (!select) return;
    select.innerHTML = [
        '<option value="">— оберіть причину —</option>',
        ...options.map(reason => `<option value="${escapeHtml(reason)}">${escapeHtml(reason)}</option>`)
    ].join('');
}

function updateLostReasonDetailsVisibility() {
    const overlay = document.getElementById('lostReasonModal');
    const group = document.getElementById('lostReasonNotesGroup');
    const notes = document.getElementById('lostReasonNotes');
    const select = document.getElementById('lostReasonSelect');
    if (!overlay || !group) return;

    const detailsMode = overlay.dataset.detailsMode || 'always';
    const shouldShow = detailsMode === 'always' || select?.value === 'Інше';
    group.hidden = !shouldShow;
    if (!shouldShow && notes) notes.value = '';
}

function openLostReasonSurface({
    leadId,
    stage = '',
    leadType = '',
    updatedAt = '',
    reasonMode = 'stage',
    title = 'Причина втрати',
    saveLabel = 'Зберегти',
    options = LOSS_REASONS,
    detailsMode = 'always'
} = {}) {
    const overlay = document.getElementById('lostReasonModal');
    if (!overlay) return false;
    overlay.dataset.leadId = leadId;
    overlay.dataset.stage = stage;
    overlay.dataset.leadType = leadType;
    overlay.dataset.reasonMode = reasonMode;
    overlay.dataset.detailsMode = detailsMode;
    if (updatedAt) overlay.dataset.leadUpdatedAt = updatedAt;
    else delete overlay.dataset.leadUpdatedAt;

    const titleEl = document.getElementById('lostReasonTitle');
    if (titleEl) titleEl.textContent = title;
    const saveBtn = overlay.querySelector('[data-lost-reason-save]');
    if (saveBtn) saveBtn.textContent = saveLabel;
    populateLostReasonOptions(options);
    const select = document.getElementById('lostReasonSelect');
    const notes = document.getElementById('lostReasonNotes');
    if (select) select.value = '';
    if (notes) notes.value = '';
    updateLostReasonDetailsVisibility();
    showLeadDialog(overlay, {
        initialFocus: '#lostReasonSelect',
        onRequestClose: () => closeLostReasonModal(false)
    });
    rememberLeadSecondarySurface('lostReasonModal');
    return true;
}

function requestLeadTypeReason(leadId, type) {
    if (!leadTypeNeedsReason(type)) return Promise.resolve(undefined);
    if (!guardLeadWrite('змінювати тип ліда')) return Promise.resolve(null);
    resetLeadTypeReasonRequest(null);

    return new Promise(resolve => {
        leadTypeReasonRequest = { resolve, leadId: Number(leadId), leadType: type };
        const opened = openLostReasonSurface({
            leadId,
            leadType: type,
            reasonMode: 'lead_type',
            title: LEAD_TYPE_REASON_TITLES[type] || 'Причина зміни типу',
            options: LEAD_TYPE_REASON_OPTIONS[type],
            detailsMode: 'other'
        });
        if (!opened) resetLeadTypeReasonRequest(null);
    });
}

function resetLeadCreateStageReasonRequest(value = null) {
    const request = leadCreateStageReasonRequest;
    leadCreateStageReasonRequest = null;
    if (request?.resolve) request.resolve(value);
}

function requestLeadCreateStageLostReason() {
    if (!guardLeadWrite('створювати втрачений лід')) return Promise.resolve(null);
    resetLeadCreateStageReasonRequest(null);

    return new Promise(resolve => {
        leadCreateStageReasonRequest = { resolve };
        const opened = openLostReasonSurface({
            leadId: 0,
            stage: 'lost',
            reasonMode: 'create_stage',
            title: 'Причина втрати нового ліда',
            options: LOSS_REASONS,
            detailsMode: 'always'
        });
        if (!opened) resetLeadCreateStageReasonRequest(null);
    });
}

function resetLeadBulkLostReasonRequest(value = null) {
    const request = leadBulkLostReasonRequest;
    leadBulkLostReasonRequest = null;
    if (request?.resolve) request.resolve(value);
}

function requestLeadBulkLostReason(count) {
    resetLeadBulkLostReasonRequest(null);
    return new Promise(resolve => {
        leadBulkLostReasonRequest = { resolve };
        const opened = openLostReasonSurface({
            leadId: 0,
            stage: 'lost',
            reasonMode: 'bulk_stage',
            title: `Перевести в «${leadPipelineStageLabel('lost')}» лідів: ${count}?`,
            saveLabel: `Підтвердити: ${count}`
        });
        if (!opened) resetLeadBulkLostReasonRequest(null);
    });
}

async function prepareCreateStagePayload(stage) {
    const normalizedStage = normalizeLeadCreateStage(stage, 'new');
    if (normalizedStage === 'deposit_received') {
        const confirmed = await confirmLeadUiAction('Створити лід одразу на етапі “Завдаток”? Після збереження спрацюють дії завдатку.', {
            type: 'warning',
            okText: 'Так, створити із завдатком',
            cancelText: 'Скасувати'
        });
        if (!confirmed) return null;
        return { pipeline_stage: normalizedStage };
    }
    if (normalizedStage === 'lost') {
        const lostReason = await requestLeadCreateStageLostReason();
        if (!lostReason) return null;
        return { pipeline_stage: normalizedStage, lost_reason: lostReason };
    }
    return { pipeline_stage: normalizedStage };
}
async function leadTypePatchOptions(leadId, type) {
    if (!leadTypeNeedsReason(type)) return {};
    const lostReason = await requestLeadTypeReason(leadId, type);
    if (!lostReason) return null;
    return { lostReason };
}

async function persistLeadType(leadId, type, { reload = true, lostReason } = {}) {
    if (!guardLeadWrite('змінювати тип ліда')) return false;
    const normalizedType = LEAD_TYPE_MAP[type] ? type : 'quality';
    if (normalizedType === 'collaboration') return openLeadCollaborationComposer(leadId);
    const body = { lead_type: normalizedType };
    if (lostReason !== undefined) body.lost_reason = lostReason;
    const res = await apiFetch(`/api/leads/${leadId}`, { method: 'PATCH', body: JSON.stringify(body) });
    if (!res) return false;
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) {
        throw new Error(data.error || 'Не вдалося змінити тип ліда');
    }
    if (typeof showNotification === 'function') {
        showNotification(LEAD_TYPE_WORKFLOW_MESSAGES[normalizedType] || `Тип змінено: ${LEAD_TYPE_MAP[normalizedType]?.label}`, 'success');
    }
    if (reload) await loadLeads();
    return true;
}

async function setLeadType(leadId, type, event) {
    if (event) event.stopPropagation();
    if (!guardLeadWrite('змінювати тип ліда')) return;
    closeKanbanLeadTypeMenus();

    const lead = leadsData.find(l => Number(l.id) === Number(leadId));
    const previousType = leadShownType(lead?.lead_type, lead?.lead_type_unrated);
    const nextType = LEAD_TYPE_MAP[type] ? type : previousType;
    if (nextType === previousType) return;

    // If quality type from the full menu, show category picker.
    if (nextType === 'quality') {
        showQualityCategoryModal(leadId);
        return;
    }

    try {
        const patchOptions = await leadTypePatchOptions(leadId, nextType);
        if (!patchOptions) return;
        await persistLeadType(leadId, nextType, patchOptions);
    } catch (e) {
        console.error('Set lead type error', e);
        if (typeof showNotification === 'function') showNotification(e.message || 'Не вдалося змінити тип ліда', 'error');
    }
}

function closeKanbanLeadTypeMenus() {
    activeKanbanLeadTypePopover?.trigger.setAttribute('aria-expanded', 'false');
    document.querySelectorAll('.lead-type-popover').forEach(el => el.remove());
    document.querySelectorAll('[data-lead-type-select][aria-expanded="true"]').forEach(control => {
        control.setAttribute('aria-expanded', 'false');
    });
    activeKanbanLeadTypePopover = null;
}

function closeDetachedLeadTypeMenus() {
    if (activeKanbanLeadTypePopover) closeKanbanLeadTypeMenus();
}

function closeKanbanBookingConversionMenus() {
    document.querySelectorAll('.lead-booking-conversion-popover').forEach(el => el.remove());
    document.querySelectorAll('[data-lead-booking-convert][aria-expanded="true"]').forEach(control => {
        control.setAttribute('aria-expanded', 'false');
    });
    activeKanbanBookingConversionPopover = null;
}

function closeDetachedBookingConversionMenus() {
    if (!activeKanbanBookingConversionPopover && !document.querySelector('.lead-booking-conversion-popover')) return;
    closeKanbanBookingConversionMenus();
}

function closestLeadTypeElement(target, selector) {
    const elementTarget = target?.nodeType === 1 ? target : target?.parentElement;
    return elementTarget?.closest?.(selector) || null;
}

function prepareLeadKanbanMenu(menu, trigger, close, rect) {
    const items = [...menu.querySelectorAll('button:not(:disabled)')];
    menu.style.maxHeight = `${Math.max(0, window.innerHeight - 16)}px`;
    menu.style.overflowY = 'auto';
    const height = menu.getBoundingClientRect().height;
    if (rect.bottom + 8 + height > window.innerHeight - 8) {
        menu.style.top = `${Math.max(8, rect.top - height - 8)}px`;
    }
    menu.addEventListener('keydown', event => {
        if (event.key === 'Escape' || event.key === 'Tab') {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
            }
            close();
            trigger.focus({ preventScroll: true });
            return;
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !items.length) return;
        event.preventDefault();
        const current = items.indexOf(document.activeElement);
        const last = items.length - 1;
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
            : event.key === 'ArrowDown' ? (current + 1) % items.length
            : current <= 0 ? last : current - 1;
        items[next].focus();
    });
    items[0]?.focus({ preventScroll: true });
}

function isKanbanInteractiveTarget(target) {
    return Boolean(closestLeadTypeElement(target, [
        'a',
        'button',
        'select',
        'textarea',
        'input',
        '[data-kanban-actions]',
        '[data-kanban-interactive="true"]',
        '[data-lead-type-select]',
        '[data-lead-booking-convert]',
        '.lead-type-popover',
        '.lead-booking-conversion-popover'
    ].join(',')));
}

function leadTypeTriggerFromEvent(event) {
    if (event?.currentTarget?.matches?.('[data-lead-type-select]')) {
        return event.currentTarget;
    }
    return closestLeadTypeElement(event?.target, '[data-lead-type-select]');
}

function handleKanbanLeadTypeTriggerEvent(event) {
    const trigger = leadTypeTriggerFromEvent(event);
    if (!trigger) return;
    event.preventDefault();
    event.stopPropagation();
    if (trigger.disabled || event.repeat) return;

    const leadId = Number(trigger.dataset.leadId || 0);
    if (!leadId) return;
    const keyboard = event.type === 'keydown' || (event.type === 'click' && event.detail === 0);
    if (!keyboard) {
        const now = Date.now();
        if (kanbanLeadTypeTriggerOpenedLeadId === leadId && now - kanbanLeadTypeTriggerOpenedAt < 700) return;
        kanbanLeadTypeTriggerOpenedAt = now;
        kanbanLeadTypeTriggerOpenedLeadId = leadId;
    }
    if (isLeadBusinessReadOnly()) {
        showKanbanLeadTypeReadOnlyNotice(trigger);
        return;
    }

    showKanbanLeadTypeMenu(leadId, event);
}

function bindKanbanLeadTypeTriggerControls(root = document) {
    root.querySelectorAll('[data-lead-type-select]').forEach(trigger => {
        if (trigger.dataset.leadTypeTriggerBound === 'true') return;
        trigger.dataset.leadTypeTriggerBound = 'true';
        trigger.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            handleKanbanLeadTypeTriggerEvent(event);
        });
    });
}

function leadBookingConversionTriggerFromEvent(event) {
    if (event?.currentTarget?.matches?.('[data-lead-booking-convert]')) {
        return event.currentTarget;
    }
    return closestLeadTypeElement(event?.target, '[data-lead-booking-convert]');
}

function handleKanbanBookingConversionTriggerEvent(event) {
    const trigger = leadBookingConversionTriggerFromEvent(event);
    if (!trigger) return;
    event.preventDefault();
    event.stopPropagation();
    if (trigger.disabled || event.repeat) return;

    const leadId = Number(trigger.dataset.bookingLeadId || trigger.dataset.leadId || 0);
    if (!leadId) return;
    const keyboard = event.type === 'keydown' || (event.type === 'click' && event.detail === 0);
    if (!keyboard) {
        const now = Date.now();
        if (kanbanBookingConversionTriggerOpenedLeadId === leadId && now - kanbanBookingConversionTriggerOpenedAt < 700) return;
        kanbanBookingConversionTriggerOpenedAt = now;
        kanbanBookingConversionTriggerOpenedLeadId = leadId;
    }
    if (!guardLeadWrite('створювати бронювання з ліда')) return;

    if (isMaysternyaLeadContext()) {
        // L-07: no booking-type menu for Maysternya — open the record draft directly.
        closeKanbanBookingConversionMenus();
        convertLead(leadId);
        return;
    }
    showKanbanBookingConversionMenu(leadId, event);
}

function bindKanbanBookingConversionTriggerControls(root = document) {
    root.querySelectorAll('[data-lead-booking-convert]').forEach(trigger => {
        if (trigger.dataset.leadBookingConversionTriggerBound === 'true') return;
        trigger.dataset.leadBookingConversionTriggerBound = 'true';
        trigger.addEventListener('keydown', event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            handleKanbanBookingConversionTriggerEvent(event);
        });
    });
}

function bindKanbanBookingConversionMenuEvents() {
    if (kanbanBookingConversionMenuEventsBound) return;
    kanbanBookingConversionMenuEventsBound = true;

    const handleTriggerCapture = event => {
        const trigger = leadBookingConversionTriggerFromEvent(event);
        if (trigger) {
            handleKanbanBookingConversionTriggerEvent(event);
            return;
        }
        if (closestLeadTypeElement(event.target, '.lead-booking-conversion-popover')) {
            event.stopPropagation();
            return;
        }
    };

    document.addEventListener('pointerdown', handleTriggerCapture, true);
    document.addEventListener('mousedown', handleTriggerCapture, true);
    document.addEventListener('touchstart', handleTriggerCapture, true);

    document.addEventListener('click', event => {
        const option = closestLeadTypeElement(event.target, '[data-lead-booking-conversion-option]');
        if (option) {
            event.preventDefault();
            event.stopPropagation();
            const leadId = Number(option.dataset.leadId || 0);
            updateLeadBookingConversionFromKanban(leadId, option.dataset.bookingMode || '', event);
            return;
        }

        const trigger = closestLeadTypeElement(event.target, '[data-lead-booking-convert]');
        if (trigger) {
            handleKanbanBookingConversionTriggerEvent(event);
            return;
        }

        if (!closestLeadTypeElement(event.target, '.lead-booking-conversion-popover')) {
            closeKanbanBookingConversionMenus();
        }
    }, true);

    document.addEventListener('scroll', event => {
        if (closestLeadTypeElement(event.target, '.lead-booking-conversion-popover')) return;
        closeDetachedBookingConversionMenus();
    }, true);

    window.addEventListener('resize', closeDetachedBookingConversionMenus);
}

function showKanbanBookingConversionMenu(leadId, event) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }

    const trigger = leadBookingConversionTriggerFromEvent(event)
        || document.querySelector(`[data-lead-booking-convert][data-booking-lead-id="${Number(leadId)}"], [data-lead-booking-convert][data-lead-id="${Number(leadId)}"]`);
    if (!trigger) return;
    if (!guardLeadWrite('створювати бронювання з ліда')) return;

    const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
    closeKanbanLeadTypeMenus();
    closeKanbanBookingConversionMenus();
    if (wasOpen) return;

    trigger.setAttribute('aria-expanded', 'true');
    const rect = trigger.getBoundingClientRect();
    const menu = document.createElement('div');
    menu.className = 'lead-booking-conversion-popover';
    menu.setAttribute('role', 'menu');
    menu.dataset.leadId = String(leadId);
    menu.style.top = `${Math.round(rect.bottom + 8)}px`;
    menu.style.left = `${Math.round(Math.max(8, Math.min(rect.left, window.innerWidth - 256)))}px`;
    menu.innerHTML = LEAD_BOOKING_CONVERSION_MENU_ITEMS.map(item => `<button type="button" class="lead-booking-conversion-item" role="menuitem" data-lead-booking-conversion-option="true" data-lead-id="${Number(leadId)}" data-booking-mode="${escapeHtml(item.mode)}">
        <span class="lead-booking-conversion-icon" aria-hidden="true">${item.icon}</span>
        <span class="lead-booking-conversion-copy">
            <span class="lead-booking-conversion-label">${escapeHtml(item.label)}</span>
            <span class="lead-booking-conversion-description">${escapeHtml(item.description)}</span>
        </span>
    </button>`).join('');
    document.body.appendChild(menu);
    activeKanbanBookingConversionPopover = { leadId: Number(leadId), trigger, menu };
    prepareLeadKanbanMenu(menu, trigger, closeKanbanBookingConversionMenus, rect);
}

async function updateLeadBookingConversionFromKanban(leadId, bookingMode, event) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }
    const additional = activeKanbanBookingConversionPopover?.trigger.dataset.additional === 'true';
    activeKanbanBookingConversionPopover?.trigger.focus({ preventScroll: true });
    closeKanbanBookingConversionMenus();
    if (!leadBookingConversionModeConfig(bookingMode)) return false;
    if (!guardLeadWrite('створювати бронювання з ліда')) return false;
    return convertLeadToBookingMode(leadId, bookingMode, { additional });
}

function showKanbanLeadTypeReadOnlyNotice(trigger) {
    closeKanbanLeadTypeMenus();
    const scope = leadBusinessScope();
    const message = leadReadOnlyMessage('змінювати якість ліда');
    if (typeof showNotification === 'function') showNotification(message, 'warning');
    if (!trigger) return;

    trigger.setAttribute('aria-expanded', 'true');
    trigger.title = message;
    trigger.classList.add('lead-type-select--blocked-pulse');
    setTimeout(() => trigger.classList.remove('lead-type-select--blocked-pulse'), 700);

    const rect = trigger.getBoundingClientRect();
    const notice = document.createElement('div');
    notice.className = 'lead-type-popover lead-type-popover--notice';
    notice.setAttribute('role', 'status');
    notice.dataset.leadTypeReadonlyNotice = 'true';
    notice.style.top = `${Math.round(rect.bottom + 8)}px`;
    notice.style.left = `${Math.round(Math.max(8, Math.min(rect.left, window.innerWidth - 280)))}px`;
    const modeLabel = scope?.mode === 'all'
        ? 'увімкнений огляд усіх бізнесів'
        : 'увімкнений огляд кількох бізнесів';
    notice.innerHTML = `<div class="lead-type-popover-notice-title">Тільки перегляд</div>
        <div class="lead-type-popover-notice-text">${escapeHtml(message)}</div>
        <div class="lead-type-popover-notice-meta">${escapeHtml(modeLabel)}. Оберіть один бізнес у перемикачі, щоб змінити якість.</div>`;
    document.body.appendChild(notice);

    setTimeout(() => {
        if (notice.isConnected) notice.remove();
        if (trigger.getAttribute('aria-expanded') === 'true') {
            trigger.setAttribute('aria-expanded', 'false');
        }
    }, 3600);
}

function bindKanbanLeadTypeMenuEvents() {
    if (kanbanLeadTypeMenuEventsBound) return;
    kanbanLeadTypeMenuEventsBound = true;

    const handleTriggerCapture = event => {
        const trigger = leadTypeTriggerFromEvent(event);
        if (trigger) {
            handleKanbanLeadTypeTriggerEvent(event);
            return;
        }
        if (closestLeadTypeElement(event.target, '.lead-type-popover')) {
            event.stopPropagation();
            return;
        }
    };

    document.addEventListener('pointerdown', handleTriggerCapture, true);
    document.addEventListener('mousedown', handleTriggerCapture, true);
    document.addEventListener('touchstart', handleTriggerCapture, true);

    document.addEventListener('click', event => {
        const option = closestLeadTypeElement(event.target, '[data-lead-type-option]');
        if (option) {
            event.preventDefault();
            event.stopPropagation();
            const leadId = Number(option.dataset.leadId || 0);
            updateLeadTypeFromKanbanSelect(leadId, option.dataset.leadType || '', event);
            return;
        }

        const trigger = closestLeadTypeElement(event.target, '[data-lead-type-select]');
        if (trigger) {
            handleKanbanLeadTypeTriggerEvent(event);
            return;
        }

        if (!closestLeadTypeElement(event.target, '.lead-type-popover')) {
            closeKanbanLeadTypeMenus();
        }
    }, true);

    document.addEventListener('scroll', event => {
        if (closestLeadTypeElement(event.target, '.lead-type-popover')) return;
        closeDetachedLeadTypeMenus();
    }, true);

    window.addEventListener('resize', closeDetachedLeadTypeMenus);
}

function showKanbanLeadTypeMenu(leadId, event) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }

    const trigger = leadTypeTriggerFromEvent(event)
        || document.querySelector(`[data-lead-type-select][data-lead-id="${Number(leadId)}"]`);
    if (isLeadBusinessReadOnly()) {
        showKanbanLeadTypeReadOnlyNotice(trigger);
        return;
    }
    if (!guardLeadWrite('змінювати тип ліда')) return;

    const lead = leadsData.find(l => Number(l.id) === Number(leadId));
    const currentType = leadShownType(lead?.lead_type, lead?.lead_type_unrated);
    const wasOpen = trigger?.getAttribute('aria-expanded') === 'true';
    closeKanbanBookingConversionMenus();
    closeKanbanLeadTypeMenus();
    if (wasOpen || !trigger) return;

    trigger.setAttribute('aria-expanded', 'true');
    const rect = trigger.getBoundingClientRect();
    const menu = document.createElement('div');
    menu.className = 'lead-type-popover';
    menu.setAttribute('role', 'menu');
    menu.dataset.leadId = String(leadId);
    menu.style.top = `${Math.round(rect.bottom + 8)}px`;
    menu.style.left = `${Math.round(Math.max(8, Math.min(rect.left, window.innerWidth - 220)))}px`;
    menu.innerHTML = Object.entries(LEAD_TYPE_MAP).map(([key, meta]) => {
        const selected = key === currentType ? ' is-selected' : '';
        return `<button type="button" class="lead-type-popover-item ${meta.cls}${selected}" role="menuitemradio" aria-checked="${key === currentType ? 'true' : 'false'}" data-lead-type-option="true" data-lead-id="${Number(leadId)}" data-lead-type="${escapeHtml(key)}">
            <span class="lead-type-popover-dot" aria-hidden="true"></span>
            <span class="lead-type-popover-label">${escapeHtml(meta.label)}</span>
        </button>`;
    }).join('');
    document.body.appendChild(menu);
    activeKanbanLeadTypePopover = { leadId: Number(leadId), trigger, menu };
    prepareLeadKanbanMenu(menu, trigger, closeKanbanLeadTypeMenus, rect);
}

async function updateLeadTypeFromKanbanSelect(leadId, type, event) {
    if (event) {
        event.stopPropagation();
        event.preventDefault();
    }
    activeKanbanLeadTypePopover?.trigger.focus({ preventScroll: true });
    closeKanbanLeadTypeMenus();
    const select = document.querySelector(`[data-lead-type-select][data-lead-id="${Number(leadId)}"]`);
    const lead = leadsData.find(l => Number(l.id) === Number(leadId));
    const previousType = leadShownType(lead?.lead_type, lead?.lead_type_unrated);
    const nextType = LEAD_TYPE_MAP[type] ? type : previousType;
    if (nextType === previousType) return;
    if (!guardLeadWrite('змінювати тип ліда')) {
        return;
    }
    if (nextType === 'quality') {
        showQualityCategoryModal(leadId);
        return;
    }
    const patchOptions = await leadTypePatchOptions(leadId, nextType);
    if (!patchOptions) return;
    if (select) {
        select.disabled = true;
        select.classList.add('is-saving');
    }
    try {
        const saved = await persistLeadType(leadId, nextType, { reload: false, ...patchOptions });
        if (!saved || nextType === 'collaboration') {
            return;
        }
        if (lead) Object.assign(lead, { lead_type: nextType, lead_type_unrated: false });
        await loadLeads();
    } catch (e) {
        console.error('Kanban lead type select error', e);
        if (typeof showNotification === 'function') showNotification(e.message || 'Не вдалося змінити тип ліда', 'error');
    } finally {
        if (select) {
            select.disabled = false;
            select.classList.remove('is-saving');
        }
    }
}

// L-16: every lead dialog goes through the shared focus trap (js/ui.js openModal):
// a named dialog, Escape closes it, Tab stays inside, focus returns to the trigger.
function showLeadDialog(modal, options = {}) {
    if (!modal) return;
    const show = el => { el.classList.remove('hidden'); el.classList.add('active'); };
    const hide = el => el.classList.remove('active');
    if (typeof openModal === 'function') {
        openModal(modal, options.trigger || document.activeElement, {
            show,
            hide,
            initialFocus: options.initialFocus,
            onRequestClose: options.onRequestClose
        });
        return;
    }
    show(modal);
    const focusTarget = options.initialFocus ? modal.querySelector(options.initialFocus) : null;
    setTimeout(() => focusTarget?.focus(), 0);
}

function hideLeadDialog(modal) {
    if (!modal) return;
    const hide = el => el.classList.remove('active');
    if (typeof closeModal === 'function') closeModal(modal, { force: true, hide });
    else hide(modal);
}

function showQualityCategoryModal(leadId) {
    if (!guardLeadWrite('змінювати тип ліда')) return;
    const overlay = document.getElementById('qualityCategoryModal');
    if (!overlay) return;
    overlay.dataset.leadId = leadId;
    showLeadDialog(overlay, { onRequestClose: () => closeQualityCategoryModal() });
}

function closeQualityCategoryModal() {
    const overlay = document.getElementById('qualityCategoryModal');
    if (!overlay) return;
    hideLeadDialog(overlay);
}

function openLeadWorkflowInfoModal() {
    const overlay = document.getElementById('leadWorkflowInfoModal');
    if (!overlay) return;
    showLeadDialog(overlay, { trigger: document.getElementById('leadWorkflowInfoBtn'), onRequestClose: () => closeLeadWorkflowInfoModal() });
}

function closeLeadWorkflowInfoModal() {
    const overlay = document.getElementById('leadWorkflowInfoModal');
    if (!overlay) return;
    hideLeadDialog(overlay);
}

function bindLeadWorkflowInfoButton() {
    const button = document.getElementById('leadWorkflowInfoBtn');
    if (button && button.dataset.bound !== 'true') {
        button.dataset.bound = 'true';
        button.addEventListener('click', openLeadWorkflowInfoModal);
    }
    const reportButton = document.getElementById('leadLossReportOpen');
    if (reportButton && reportButton.dataset.bound !== 'true') {
        reportButton.dataset.bound = 'true';
        reportButton.addEventListener('click', () => openLeadLossReport());
    }
    const reportClose = document.getElementById('leadLossReportClose');
    if (reportClose && reportClose.dataset.bound !== 'true') {
        reportClose.dataset.bound = 'true';
        reportClose.addEventListener('click', closeLeadLossReport);
    }
    const reportMonth = document.getElementById('leadLossReportMonth');
    if (reportMonth && reportMonth.dataset.bound !== 'true') {
        reportMonth.dataset.bound = 'true';
        reportMonth.addEventListener('change', () => loadLeadLossReport(reportMonth.value));
    }
}

// L-09: "Причини втрат за місяць" — sales (quality) leads moved to "Провалено".
let leadLossReportSeq = 0;

function leadLossReportCurrentMonth() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' }).slice(0, 7);
}

function renderLeadLossReport(data = {}) {
    const rows = leadLostReasonReportRows(data.reasons || []);
    if (!rows.length) {
        return `<p class="workspace-empty">За цей місяць втрачених продажів немає.</p>`
            + (data.nonSalesTotal ? `<p class="lead-loss-report-note">Відсіяно неякісних звернень: ${Number(data.nonSalesTotal)}</p>` : '');
    }
    return `<table class="lead-loss-report-table" aria-labelledby="leadLossReportTitle">
        <thead><tr><th scope="col">Причина</th><th scope="col" class="num">Лідів</th><th scope="col" class="num">Частка</th></tr></thead>
        <tbody>${rows.map(row => `<tr><td>${escapeHtml(row.reason)}</td><td class="num">${row.count}</td><td class="num">${row.share}%</td></tr>`).join('')}</tbody>
    </table>
    <p class="lead-loss-report-note">Усього втрачено продажів: ${rows.reduce((sum, row) => sum + row.count, 0)}${data.nonSalesTotal ? ` · відсіяно неякісних звернень: ${Number(data.nonSalesTotal)}` : ''}</p>`;
}

async function loadLeadLossReport(month = '') {
    const body = document.getElementById('leadLossReportBody');
    if (!body) return null;
    const value = /^\d{4}-\d{2}$/.test(String(month || '')) ? month : leadLossReportCurrentMonth();
    const seq = ++leadLossReportSeq;
    body.innerHTML = '<p class="workspace-empty">Рахуємо причини...</p>';
    try {
        const res = await apiFetch(`/api/leads/lost-reasons?month=${encodeURIComponent(value)}`);
        if (!res) throw new Error('Не вдалося завантажити причини втрат');
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) throw new Error(data.error || 'Не вдалося завантажити причини втрат');
        if (seq !== leadLossReportSeq) return null;
        body.innerHTML = renderLeadLossReport(data);
        return data;
    } catch (err) {
        if (seq !== leadLossReportSeq) return null;
        body.innerHTML = `<p class="workspace-empty" role="alert">${escapeHtml(err.message || 'Не вдалося завантажити причини втрат')}</p>`;
        return null;
    }
}

let returnToWorkflowInfo = false;

async function openLeadLossReport(month = '') {
    const modal = document.getElementById('leadLossReportModal');
    if (!modal) return;
    const info = document.getElementById('leadWorkflowInfoModal');
    returnToWorkflowInfo = Boolean(info?.classList.contains('active'));
    if (returnToWorkflowInfo) closeLeadWorkflowInfoModal();
    const input = document.getElementById('leadLossReportMonth');
    const value = month || input?.value || leadLossReportCurrentMonth();
    if (input) input.value = value;
    showLeadDialog(modal, { initialFocus: '#leadLossReportMonth', onRequestClose: () => closeLeadLossReport() });
    await loadLeadLossReport(value);
}

function closeLeadLossReport() {
    hideLeadDialog(document.getElementById('leadLossReportModal'));
    if (returnToWorkflowInfo) {
        returnToWorkflowInfo = false;
        showLeadDialog(document.getElementById('leadWorkflowInfoModal'), {
            trigger: document.getElementById('leadWorkflowInfoBtn'),
            initialFocus: '#leadLossReportOpen',
            onRequestClose: closeLeadWorkflowInfoModal
        });
    }
}

function getLeadSecondaryState(modalId) {
    const fields = LEAD_SECONDARY_MODAL_FIELDS[modalId] || [];
    return fields.map(id => {
        const el = document.getElementById(id);
        return el ? el.value : '';
    }).join('|');
}

function rememberLeadSecondarySurface(modalId) {
    const overlay = document.getElementById(modalId);
    if (!overlay) return;
    leadSecondaryInitialState.set(modalId, getLeadSecondaryState(modalId));
    if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(overlay);
}

function isLeadSecondaryDirty(modalId) {
    return getLeadSecondaryState(modalId) !== (leadSecondaryInitialState.get(modalId) || '');
}

async function confirmLeadUiAction(message, options = {}) {
    if (typeof confirmModal === 'function') {
        return confirmModal(message, options);
    }
    if (typeof showNotification === 'function') {
        showNotification('Підтвердження недоступне. Оновіть сторінку і повторіть дію.', 'error');
    }
    return false;
}

async function closeLeadSecondaryModal(modalId, force = false) {
    const overlay = document.getElementById(modalId);
    if (!overlay) return true;
    const closeNow = () => {
        hideLeadDialog(overlay);
        leadSecondaryInitialState.set(modalId, getLeadSecondaryState(modalId));
    };

    if (window.UnsafeDismissGuard) {
        return window.UnsafeDismissGuard.attemptCloseEditableSurface(overlay, closeNow, {
            force,
            isDirty: () => isLeadSecondaryDirty(modalId)
        });
    }

    if (!force && isLeadSecondaryDirty(modalId)) {
        const confirmed = await confirmLeadUiAction('Є незбережені зміни. Закрити без збереження?', {
            type: 'warning',
            okText: 'Закрити без збереження',
            cancelText: 'Повернутись'
        });
        if (!confirmed) return false;
    }

    closeNow();
    return true;
}

async function closeLostReasonModal(force = false) {
    const overlay = document.getElementById('lostReasonModal');
    const reasonMode = overlay?.dataset.reasonMode || '';
    const leadId = Number(overlay?.dataset.leadId || 0);
    if (!force && reasonMode === 'editor_stage' && overlay.dataset.saving === 'true') return false;
    const closed = await closeLeadSecondaryModal('lostReasonModal', force);
    if (closed && reasonMode === 'stage') syncWorkspaceStageSelect(leadId);
    if (closed && reasonMode === 'lead_type') resetLeadTypeReasonRequest(null);
    if (closed && reasonMode === 'create_stage') resetLeadCreateStageReasonRequest(null);
    if (closed && reasonMode === 'bulk_stage') resetLeadBulkLostReasonRequest(null);
    return closed;
}

async function closeActiveLeadEditableSurfaces(force = false) {
    if (leadEditorSession && !(await closeLeadModal(force))) return false;
    const surfaces = [
        { id: 'leadModal', close: () => closeLeadModal(force) },
        { id: 'lostReasonModal', close: () => closeLostReasonModal(force) }
    ];

    for (const surface of surfaces) {
        const overlay = document.getElementById(surface.id);
        if (overlay?.classList.contains('active') && !(await surface.close())) return false;
    }
    return true;
}

async function setQualityCategory(category) {
    const overlay = document.getElementById('qualityCategoryModal');
    if (!overlay) return;
    if (!guardLeadWrite('змінювати тип ліда')) return;
    const leadId = parseInt(overlay.dataset.leadId);
    const lead = leadsData.find(l => Number(l.id) === Number(leadId));
    const body = { lead_type: 'quality', quality_category: category };
    if (lead && !isActiveKanbanLead(lead)) {
        body.pipeline_stage = 'new';
        body.lost_reason = null;
    }
    closeQualityCategoryModal();

    try {
        const res = await apiFetch(`/api/leads/${leadId}`, {
            method: 'PATCH',
            body: JSON.stringify(body)
        });
        if (!res) throw new Error('Не вдалося змінити тип ліда');
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) throw new Error(data.error || 'Не вдалося змінити тип ліда');
        if (typeof showNotification === 'function') showNotification(`Якісний лід: ${QUALITY_CATEGORIES[category] || category}`, 'success');
        await loadLeads();
        if (workspaceLeadId === leadId) openLeadWorkspace(leadId, { pushState: false });
    } catch (e) {
        console.error('Set quality category error', e);
        if (typeof showNotification === 'function') showNotification(e.message || 'Не вдалося змінити тип ліда', 'error');
    }
}

// ==========================================
// LOST REASON MODAL
// ==========================================
function showLostReasonModal(leadId, stage, options = {}) {
    if (!guardLeadWrite('закривати ліди')) return;
    resetLeadTypeReasonRequest(null);
    openLostReasonSurface({
        leadId,
        stage,
        updatedAt: options.updated_at || options.updatedAt || leadUpdatedAtForStageMove(leadId),
        reasonMode: 'stage',
        title: 'Причина втрати',
        options: LOSS_REASONS,
        detailsMode: 'always'
    });
}

async function saveLostReason() {
    if (!guardLeadWrite('закривати ліди')) return;
    const overlay = document.getElementById('lostReasonModal');
    const leadId = parseInt(overlay.dataset.leadId);
    const reason = document.getElementById('lostReasonSelect')?.value;
    const notes = document.getElementById('lostReasonNotes')?.value;
    const lostReason = buildLostReasonText(reason, notes);
    if (!reason?.trim()) {
        if (typeof showNotification === 'function') showNotification('Оберіть причину', 'warning');
        document.getElementById('lostReasonSelect')?.focus();
        return;
    }

    if (overlay.dataset.reasonMode === 'editor_stage') {
        if (leadEditorSession?.leadId !== leadId || overlay.dataset.saving === 'true') return;
        const button = overlay.querySelector('[data-lost-reason-save]');
        overlay.dataset.saving = 'true';
        if (button) button.disabled = true;
        try {
            // Save the stage and every other dirty field in the same PATCH.
            await saveLead({ editorLossReason: lostReason });
        } finally {
            delete overlay.dataset.saving;
            if (button) button.disabled = false;
        }
        return;
    }
    if (overlay.dataset.reasonMode === 'lead_type') {
        const request = leadTypeReasonRequest;
        if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.markClean(overlay);
        await closeLeadSecondaryModal('lostReasonModal', true);
        leadTypeReasonRequest = null;
        if (request?.resolve) request.resolve(lostReason);
        return;
    }
    if (overlay.dataset.reasonMode === 'bulk_stage') {
        const request = leadBulkLostReasonRequest;
        leadBulkLostReasonRequest = null;
        if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.markClean(overlay);
        await closeLeadSecondaryModal('lostReasonModal', true);
        if (request?.resolve) request.resolve(lostReason);
        return;
    }
    if (overlay.dataset.reasonMode === 'create_stage') {
        const request = leadCreateStageReasonRequest;
        if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.markClean(overlay);
        await closeLeadSecondaryModal('lostReasonModal', true);
        leadCreateStageReasonRequest = null;
        if (request?.resolve) request.resolve(lostReason);
        return;
    }

    // L-09: a sales loss keeps the lead type (a quality lead stays quality) and
    // the dialog closes only after the server confirmed the move.
    if (overlay.dataset.saving === 'true') return;
    overlay.dataset.saving = 'true';
    const saveBtn = overlay.querySelector('[data-lost-reason-save]');
    if (saveBtn) saveBtn.disabled = true;
    let saved = false;
    try {
        saved = await updateLeadStage(leadId, 'lost', {
            updated_at: overlay.dataset.leadUpdatedAt || leadUpdatedAtForStageMove(leadId),
            lost_reason: lostReason
        });
    } finally {
        delete overlay.dataset.saving;
        if (saveBtn) saveBtn.disabled = false;
    }
    if (!saved) {
        // updateLeadStage already reported the server error; keep the typed reason.
        document.getElementById('lostReasonSelect')?.focus();
        return;
    }
    if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.markClean(overlay);
    await closeLostReasonModal(true);
    if (typeof showNotification === 'function') {
        showNotification('Лід закрито як втрачений', 'success');
    }
}


// ==========================================
// SETUP
// ==========================================
function bindLeadModalButton(id, action) {
    const btn = document.getElementById(id);
    if (!btn || btn.dataset.leadModalBound === 'true') return;
    btn.dataset.leadModalBound = 'true';

    // A tap already ends in a click; touchend also fires after scrolling over the button.
    btn.addEventListener('click', () => action());
}

function setupEvents() {
    if (setupEvents.bound) return;
    setupEvents.bound = true;
    bindWorkspaceEvents();
    bindLeadRowMenus();

    // View toggle buttons
    document.querySelectorAll('.view-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const nextView = LEAD_VIEW_MODES.has(btn.dataset.view) ? btn.dataset.view : 'table';
            if (currentLeadArchived) return;
            preferredLeadView = nextView;
            saveLeadView();
            setLeadViewButtons(nextView);
            syncLeadUrlState();
            loadLeads();
        });
    });

    document.querySelectorAll('[data-lead-queue]').forEach(btn => {
        btn.addEventListener('click', () => {
            setLeadQueue(btn.dataset.leadQueue || DEFAULT_LEAD_QUEUE);
        });
    });

    // Filter buttons
    document.querySelectorAll('#filterBtns .filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#filterBtns .filter-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            currentFilter = btn.dataset.status;
            currentPipelineStage = '';
            syncLeadUrlState();
            loadLeads();
        });
    });

    // Date filter buttons (Сьогодні / Завтра)
    document.querySelectorAll('#dateBtns .filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const isActive = btn.classList.contains('active');
            document.querySelectorAll('#dateBtns .filter-btn').forEach(b => b.classList.remove('active'));
            if (isActive) {
                // Toggle off — clear date filter
                currentDateFilter = '';
            } else {
                btn.classList.add('active');
                const now = new Date();
                if (btn.dataset.date === 'tomorrow') {
                    now.setDate(now.getDate() + 1);
                }
                currentDateFilter = now.toLocaleDateString('en-CA', { timeZone: 'Europe/Kyiv' });
            }
            syncLeadUrlState();
            loadLeads();
        });
    });

    // Search
    let searchTimeout;
    const searchInput = document.getElementById('leadsSearch');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            clearTimeout(searchTimeout);
            searchTimeout = setTimeout(() => {
                syncLeadUrlState();
                loadLeads();
            }, 300);
        });
    }
    document.addEventListener('click', (e) => {
        const clear = e.target.closest('[data-explain-clear^="leads"]');
        if (!clear) return;
        e.preventDefault();
        if (clear.dataset.explainClear === 'leads-dashboard') {
            // Only what came with the number goes away: the queue, search, date, «Мої» and the order stay. «Назад» returns it.
            clearDashboardLeadSelection();
            applyLeadBoardFilterChange({ keepStep: true });
        } else resetLeadFilters();
    });
    document.addEventListener('click', (e) => {
        const createFromCustomer = e.target.closest('[data-lead-customer-create-lead]');
        if (!createFromCustomer) return;
        e.preventDefault();
        openLeadFromCustomerFallback(createFromCustomer.dataset.leadCustomerCreateLead);
    });
    document.addEventListener('click', (e) => {
        const retry = e.target.closest('[data-lead-retry]');
        if (retry) {
            e.preventDefault();
            loadLeads();
            return;
        }
        const loadMore = e.target.closest('[data-lead-load-more]');
        if (!loadMore || loadMore.disabled) return;
        e.preventDefault();
        loadMoreLeads({ stage: loadMore.dataset.leadLoadStage || '' });
    });

    // Add lead button
    const addBtn = document.getElementById('addLeadBtn');
    if (addBtn) addBtn.addEventListener('click', () => openAddModal({ trigger: addBtn }));
    bindLeadWorkflowInfoButton();
    bindLeadModalButton('leadModalCancel', closeLeadModal);
    bindLeadModalButton('leadModalSave', saveLead);
    const practice = document.getElementById('leadPractice');
    practice?.addEventListener('toggle', () => {
        document.getElementById('leadCreateEditorHost').hidden = practice.open;
        if (practice.open) document.getElementById('leadPracticeName').focus();
        else {
            document.getElementById('leadPracticeCard').textContent = '';
            document.getElementById('leadPracticeName').value = 'Навчальний лід';
        }
    });
    bindLeadModalButton('leadPracticeCreate', () => {
        const name = document.getElementById('leadPracticeName').value.trim();
        const card = document.getElementById('leadPracticeCard');
        if (!name) {
            card.textContent = 'Введіть вигадане ім’я';
            return;
        }
        card.innerHTML = `<strong>Тестова картка · ${escapeHtml(name)}</strong>
            <p>Якісний (початковий тип)</p>
            <label for="practiceStage">Тестовий етап</label>
            <select id="practiceStage">${PIPELINE_STAGES.map(stage => `<option>${escapeHtml(stage.label)}</option>`).join('')}</select>
            <label for="practiceNote">Навчальна нотатка</label>
            <textarea id="practiceNote" maxlength="500" rows="2"></textarea>`;
        document.getElementById('practiceStage').focus();
    });
    bindLeadModalButton('leadPracticeClose', () => {
        practice.open = false;
        practice.querySelector('summary').focus();
    });
    bindCelebrantsEditors();
    const leadEventDate = document.getElementById('leadEventDate');
    leadEventDate?.addEventListener('input', () => syncLeadEventDetailsVisibility());
    leadEventDate?.addEventListener('change', () => syncLeadEventDetailsVisibility());
    window.addEventListener('beforeunload', event => {
        if (!leadEditorSession || leadEditorSession.loading || (!leadSaveInFlight && !isModalDirty())) return;
        event.preventDefault();
        event.returnValue = '';
    });
    ['leadChildrenCount', 'leadAdultsCount'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', syncLeadGuestsTotal);
    });
    document.getElementById('lostReasonSelect')?.addEventListener('change', updateLostReasonDetailsVisibility);
    ['leadPhone', 'leadInstagram'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', () => {
            document.getElementById(id)?.removeAttribute('aria-invalid');
            scheduleLeadContactMatches();
        });
    });
    document.getElementById('leadSource')?.addEventListener('change', event => event.target.removeAttribute('aria-invalid'));
    leadContactMatchBox()?.addEventListener('click', event => {
        const button = event.target.closest('[data-lead-contact-open-lead]');
        if (!button) return;
        event.preventDefault();
        openLeadFromContactMatch(button.dataset.leadContactOpenLead);
    });
    document.getElementById('leadPipelineStage')?.addEventListener('change', syncLeadStageCreateHint);

    // Close modals on overlay click
    document.querySelectorAll('.lead-modal-overlay').forEach(overlay => {
        overlay.addEventListener('click', (e) => {
            if (e.target === e.currentTarget) {
                if (overlay.id === 'leadModal') closeLeadModal(false);
                else if (overlay.id === 'qualityCategoryModal') closeQualityCategoryModal();
                else if (overlay.id === 'lostReasonModal') closeLostReasonModal(false);
                else if (overlay.id === 'leadWorkflowInfoModal') closeLeadWorkflowInfoModal();
                else if (overlay.id === 'leadLossReportModal') closeLeadLossReport();
                else overlay.classList.remove('active');
            }
        });
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        if (document.querySelector('.confirm-overlay')) return;
        const modal = document.getElementById('leadModal');
        const lostReasonModal = document.getElementById('lostReasonModal');
        const qualityCategoryModal = document.getElementById('qualityCategoryModal');
        const leadWorkflowInfoModal = document.getElementById('leadWorkflowInfoModal');
        if (modal?.classList.contains('active')) {
            e.preventDefault();
            closeLeadModal(false);
            return;
        }
        if (lostReasonModal?.classList.contains('active')) {
            e.preventDefault();
            closeLostReasonModal(false);
            return;
        }
        if (qualityCategoryModal?.classList.contains('active')) {
            e.preventDefault();
            closeQualityCategoryModal();
            return;
        }
        // Escape may arrive before the modal's first animation frame has moved focus.
        if (document.getElementById('leadLossReportModal')?.classList.contains('active')) {
            e.preventDefault();
            closeLeadLossReport();
            return;
        }
        if (leadWorkflowInfoModal?.classList.contains('active')) {
            e.preventDefault();
            closeLeadWorkflowInfoModal();
        }
    });
}

function syncLeadStageCreateHint() {
    const modal = document.getElementById('leadModal');
    const hint = document.getElementById('leadStageHint');
    const select = document.getElementById('leadPipelineStage');
    if (!hint || !select) return;
    const isCreate = !document.getElementById('leadEditId')?.value;
    const locked = modal?.dataset.stageLocked === 'true';
    const stage = normalizeLeadCreateStage(select.value, 'new');
    hint.classList.toggle('is-locked', locked);
    if (locked && modal?.dataset.origin === LEAD_BOOKING_CREATE_ORIGIN) {
        hint.hidden = false;
        hint.textContent = 'Створення з бронювання: етап зафіксовано як “Угода”, щоб бронювання отримало лід і клієнта.';
        return;
    }
    if (isCreate && stage === 'deposit_received') {
        hint.hidden = false;
        hint.textContent = 'Етап “Завдаток” запустить дії завдатку. Перед збереженням буде підтвердження.';
        return;
    }
    if (isCreate && stage === 'lost') {
        hint.hidden = false;
        hint.textContent = 'Для етапу “Втрачено” потрібно буде вказати причину втрати перед збереженням.';
        return;
    }
    hint.hidden = true;
    hint.textContent = '';
}

function configureLeadStageControls({ editing = false, stage = 'new', leadType = 'quality', leadTypeUnrated = false, locked = false, origin = '' } = {}) {
    const stageGroup = document.getElementById('leadStageGroup');
    const typeGroup = document.getElementById('leadTypeGroup');
    const stageEl = document.getElementById('leadPipelineStage');
    const typeEl = document.getElementById('leadLeadType');
    const normalizedStage = normalizeLeadCreateStage(stage, 'new');
    if (stageGroup) stageGroup.style.display = '';
    if (typeGroup) typeGroup.style.display = editing ? '' : 'none';
    if (stageEl) {
        stageEl.value = normalizedStage;
        stageEl.disabled = Boolean(locked);
        stageEl.setAttribute('aria-disabled', locked ? 'true' : 'false');
    }
    if (typeEl) {
        const shownType = leadShownType(leadType, leadTypeUnrated);
        // "Не оцінено" is only the starting state: a rated lead cannot be put back to it.
        const unratedOption = typeEl.querySelector(`option[value="${LEAD_UNRATED.key}"]`);
        if (unratedOption) unratedOption.hidden = unratedOption.disabled = shownType !== LEAD_UNRATED.key;
        typeEl.value = shownType;
        typeEl.disabled = !editing;
    }
    const modal = document.getElementById('leadModal');
    if (modal) {
        modal.dataset.origin = origin || '';
        modal.dataset.createStage = normalizedStage;
        modal.dataset.stageLocked = locked ? 'true' : 'false';
    }
    syncLeadStageCreateHint();
}

function resetLeadCreateHandoffState() {
    activeLeadCreateHandoffRequest = null;
    const modal = document.getElementById('leadModal');
    if (!modal) return;
    delete modal.dataset.sourceCustomerId;
    delete modal.dataset.origin;
    delete modal.dataset.createStage;
    delete modal.dataset.stageLocked;
}

async function openAddModal(options = {}) {
    if (!guardLeadWrite('створювати ліди')) return;
    if (leadEditorSession && !(await closeLeadModal())) return false;
    parkLeadEditorForm();
    document.querySelectorAll('#leadEditorForm [data-preserved-option]').forEach(option => option.remove());
    const fromBooking = options.origin === LEAD_BOOKING_CREATE_ORIGIN;
    const createStage = fromBooking ? 'deal' : normalizeLeadCreateStage(options.createStage, 'new');
    const sourceCustomerId = positiveLeadQueryId(options.sourceCustomerId);
    activeLeadCreateHandoffRequest = options.handoffRequest || null;

    const practice = document.getElementById('leadPractice');
    if (practice) {
        practice.open = false;
        practice.hidden = Boolean(fromBooking || sourceCustomerId || activeLeadCreateHandoffRequest || isMaysternyaLeadContext());
    }
    document.getElementById('leadModalTitle').textContent = isMaysternyaLeadContext() ? 'Нова заявка' : 'Новий лід';
    document.getElementById('leadEditId').value = '';
    document.getElementById('leadName').value = '';
    document.getElementById('leadPhone').value = '';
    document.getElementById('leadInstagram').value = '';
    document.getElementById('leadSource').value = '';
    document.getElementById('leadEventDate').value = '';
    document.getElementById('leadChildrenCount').value = '';
    document.getElementById('leadAdultsCount').value = '';
    setCelebrantsEditorValue('leadCelebrants', [], { markInitial: true });
    document.getElementById('leadNotes').value = '';
    document.getElementById('leadAssignedTo').value = '';
    applyDefaultLeadAssignee({ force: true });
    syncLeadModalBusinessFields();
    syncLeadWishFields(null);
    syncLeadEventDetailsVisibility({ clearWhenHidden: true });
    configureLeadStageControls({
        editing: false,
        stage: createStage,
        leadType: 'quality',
        leadTypeUnrated: true,
        locked: Boolean(options.lockStage || fromBooking),
        origin: options.origin || ''
    });

    const modal = document.getElementById('leadModal');
    if (modal) {
        delete modal.dataset.sourceCustomerId;
        if (sourceCustomerId) modal.dataset.sourceCustomerId = String(sourceCustomerId);
    }
    modalInitialState = getModalState();
    leadEditorSession = { leadId: null, businessContext: leadBusinessContext(), initialValues: getLeadEditorValues(), lead: null };
    syncLeadReadOnlyUi();
    showLeadDialog(modal, { trigger: options.trigger, initialFocus: '#leadName', onRequestClose: () => closeLeadModal(false) });
    rememberLeadEditor();
    document.getElementById('leadName')?.focus();
    resetLeadContactMatches();
    return true;
}
function customerFallbackLeadNote(customer = {}) {
    const parts = [
        `Клієнт у базі #${customer.id}: ${customer.name || 'без імені'}.`,
        'Лід відкрито вручну з клієнтської картки; запис ще не створено.'
    ];
    return parts.join('\n');
}

function prefillLeadModalFromCustomer(customer = {}, options = {}) {
    const instagram = leadCustomerInstagramValue(customer);
    const includeFallbackNote = options.includeFallbackNote !== false;
    const nameEl = document.getElementById('leadName');
    const phoneEl = document.getElementById('leadPhone');
    const instagramEl = document.getElementById('leadInstagram');
    const notesEl = document.getElementById('leadNotes');
    if (nameEl) nameEl.value = customer.name || '';
    if (phoneEl) phoneEl.value = customer.phone || '';
    if (instagramEl) instagramEl.value = instagram ? '@' + instagram : '';
    if (notesEl && includeFallbackNote) notesEl.value = customerFallbackLeadNote(customer);
    // L-10: a known customer source carries over so the operator does not pick it again.
    const sourceEl = document.getElementById('leadSource');
    const customerSource = String(customer.source || '').trim();
    if (sourceEl && !sourceEl.value && customerSource && [...sourceEl.options].some(option => option.value === customerSource)) {
        sourceEl.value = customerSource;
    }

    const modal = document.getElementById('leadModal');
    if (modal && customer.id) modal.dataset.sourceCustomerId = String(customer.id);
    modalInitialState = getModalState();
    if (leadEditorSession) leadEditorSession.initialValues = getLeadEditorValues();
    rememberLeadEditor();
    nameEl?.focus();
}

async function openLeadFromCustomerFallback(customerId) {
    const customer = leadCustomerFallbackById(customerId);
    if (!customer) {
        if (typeof showNotification === 'function') showNotification('Клієнта з підказки вже не знайдено. Повторіть пошук.', 'error');
        return;
    }
    if (!(await openAddModal())) return;
    if (!document.getElementById('leadModal')?.classList.contains('active')) return;
    prefillLeadModalFromCustomer(customer);
}

function parkLeadEditorForm() {
    const form = document.getElementById('leadEditorForm');
    const host = document.getElementById('leadCreateEditorHost');
    if (form && host && form.parentElement !== host) host.appendChild(form);
}

function rememberLeadEditor() {
    const form = document.getElementById('leadEditorForm');
    if (form && window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(form);
}

function leadEditorIsCurrent(session) {
    return leadEditorSession === session && session.businessContext === leadBusinessContext();
}

function setLeadEditorSelect(id, value, label) {
    const select = document.getElementById(id);
    if (!select) return;
    select.querySelectorAll('[data-preserved-option]').forEach(option => option.remove());
    const text = String(value ?? '');
    if (text && ![...select.options].some(option => option.value === text)) {
        const option = document.createElement('option');
        option.value = text;
        option.textContent = label || text;
        option.dataset.preservedOption = 'true';
        select.appendChild(option);
    }
    select.value = text;
}

async function editLead(leadId) {
    if (!guardLeadWrite('редагувати ліди')) return;
    const id = Number(leadId);
    if (!Number.isInteger(id) || id <= 0) return;
    if (leadEditorSession?.leadId === id) {
        setLeadWorkspaceTab('details');
        document.getElementById('leadName')?.focus();
        return;
    }
    if (leadEditorSession && !(await closeLeadModal())) return;
    if (workspaceLeadId !== id || !currentWorkspaceData) await openLeadWorkspace(id, { tab: 'details' });
    if (workspaceLeadId !== id || !currentWorkspaceData) return;
    setLeadWorkspaceTab('details');
    const session = { leadId: id, businessContext: leadBusinessContext(), loading: true };
    leadEditorSession = session;
    const seq = ++leadEditorRequestSeq;
    workspaceRequestSeq += 1;
    let host = document.getElementById('leadWorkspaceEditorHost');
    if (!host) { leadEditorSession = null; return; }
    host.hidden = false;
    host.innerHTML = '<p role="status">Завантаження даних для редагування…</p>';
    try {
        const res = await apiFetch(`/api/leads/${id}/workspace`);
        if (!res) throw new Error('Не вдалося завантажити дані ліда');
        const data = await res.json();
        if (seq !== leadEditorRequestSeq || !leadEditorIsCurrent(session) || workspaceLeadId !== id) return;
        if (!res.ok || !data.success || Number(data.workspace?.lead?.id) !== id) throw new Error(data.error || 'Не вдалося завантажити дані ліда');
        renderLeadWorkspaceContent(data.workspace);
        host = document.getElementById('leadWorkspaceEditorHost');
        host.hidden = false;
        const record = data.workspace.lead;
        const lead = {
            ...record, client_name: record.clientName, assigned_to: record.assignedTo,
            event_date: record.eventDate, children_count: record.childrenCount,
            pipeline_stage: record.pipelineStage, lead_type: record.leadType, lead_type_unrated: record.leadTypeUnrated
        };
        session.lead = lead;
        fillLeadEditor(lead, data.workspace.bookings || []);
        const form = document.getElementById('leadEditorForm');
        host.replaceChildren(form);
        document.getElementById('leadWorkspaceDataView').hidden = true;
        session.loading = false;
        session.initialValues = getLeadEditorValues();
        modalInitialState = getModalState();
        rememberLeadEditor();
        document.getElementById('leadName')?.focus({ preventScroll: true });
        const compact = host.closest('.lead-workspace.is-compact');
        host.scrollIntoView({ block: 'start', behavior: compact ? 'instant' : 'smooth' });
    } catch (err) {
        if (!leadEditorIsCurrent(session)) return;
        leadEditorSession = null;
        host.hidden = true;
        if (typeof showNotification === 'function') showNotification(err.message || 'Помилка завантаження ліда', 'error');
    }
}

let leadProgramRequestSeq = 0;

// EG-L06: the wish and the estimate stay separate from the booking's own programme and price.
function syncLeadWishFields(lead = null, bookings = []) {
    const group = document.getElementById('leadWishGroup');
    const program = document.getElementById('leadProgram');
    const budget = document.getElementById('leadBudget');
    if (!group || !program || !budget) return;
    leadProgramRequestSeq += 1;
    const maysternyaMode = isMaysternyaLeadContext();
    const canBudget = canViewLeadRevenue();
    const locked = leadConfirmedBookings(bookings, lead?.bookingId).length > 0;
    group.hidden = !lead || (maysternyaMode && !canBudget);
    document.getElementById('leadProgramGroup').hidden = maysternyaMode;
    document.getElementById('leadBudgetGroup').hidden = !canBudget;
    program.replaceChildren(new Option('— не обрано —', ''));
    setLeadEditorSelect('leadProgram', lead?.programId, lead?.programName || 'Збережена програма');
    budget.value = canBudget ? lead?.potentialValue ?? '' : '';
    budget.removeAttribute('aria-invalid');
    program.disabled = locked;
    budget.disabled = locked;
    document.getElementById('leadWishHint').textContent = locked
        ? 'Бронювання підтверджено: справжні програма й ціна — у бронюванні. Тут лишилися побажання клієнта.'
        : 'Побажання клієнта. Ціну бронювання вони не змінюють.';
    if (lead && !locked && !maysternyaMode) loadLeadProgramOptions();
}

async function loadLeadProgramOptions() {
    const seq = leadProgramRequestSeq;
    try {
        const path = '/api/products?active=true&domain=program';
        const res = await apiFetch(window.CrmBusinessContext?.apiUrl
            ? window.CrmBusinessContext.apiUrl(path, leadBusinessContext())
            : path);
        const products = res?.ok ? await res.json() : null;
        if (seq !== leadProgramRequestSeq) return;
        if (!Array.isArray(products)) throw new Error('Program list is unavailable');
        const select = document.getElementById('leadProgram');
        const current = select.value;
        const saved = select.querySelector('[data-preserved-option]');
        const known = products.filter(product => product?.id);
        select.replaceChildren(
            new Option('— не обрано —', ''),
            ...known.map(product => new Option(product.name || product.label || product.id, product.id)),
            ...(saved && !known.some(product => String(product.id) === saved.value) ? [saved] : [])
        );
        select.value = current;
    } catch (err) {
        if (seq !== leadProgramRequestSeq) return;
        console.warn('Lead program list failed', err?.message || err);
        document.getElementById('leadWishHint').textContent = 'Не вдалося завантажити список програм. Збережену програму залишено; відкрийте форму ще раз, щоб змінити.';
    }
}

function fillLeadEditor(lead, bookings = []) {
    resetLeadCreateHandoffState();
    const id = lead.id;
    document.getElementById('leadEditId').value = id;
    document.getElementById('leadName').value = lead.client_name || '';
    document.getElementById('leadPhone').value = lead.phone || '';
    document.getElementById('leadInstagram').value = lead.instagram || '';
    setLeadEditorSelect('leadSource', lead.source);
    const eventPreference = leadEventPreferenceFromLead(lead);
    document.getElementById('leadEventDate').value = eventPreference.preferredDate || '';
    document.getElementById('leadChildrenCount').value = isMaysternyaLeadContext() ? '' : eventPreference.childrenCount;
    document.getElementById('leadAdultsCount').value = isMaysternyaLeadContext() ? '' : eventPreference.adultsCount;
    setCelebrantsEditorValue('leadCelebrants', isMaysternyaLeadContext() ? [] : normalizeLeadCelebrants(lead), { markInitial: true });
    document.getElementById('leadNotes').value = isMaysternyaLeadContext() ? (lead.notes || '') : stripLeadGuestSummary(lead.notes || '');
    setLeadEditorSelect('leadAssignedTo', lead.assigned_to, lead.assignedName || 'Збережений відповідальний');
    syncLeadModalBusinessFields();
    syncLeadWishFields(lead, bookings);

    configureLeadStageControls({
        editing: true,
        stage: lead.pipeline_stage || 'new',
        leadType: lead.lead_type || 'quality',
        leadTypeUnrated: lead.lead_type_unrated,
        locked: false,
        origin: ''
    });

}

function getLeadEditorValues() {
    const fields = ['leadName', 'leadPhone', 'leadInstagram', 'leadSource', 'leadEventDate', 'leadChildrenCount', 'leadAdultsCount', 'leadCelebrants', 'leadNotes', 'leadAssignedTo', 'leadPipelineStage', 'leadLeadType', 'leadProgram', 'leadBudget'];
    return Object.fromEntries(fields.map(id => {
        const el = document.getElementById(id);
        return [id, el ? el.value : ''];
    }));
}

function getModalState() {
    return JSON.stringify(getLeadEditorValues());
}

function isModalDirty() {
    return getModalState() !== modalInitialState;
}

async function closeLeadModal(force = false) {
    const modal = document.getElementById('leadModal');
    if (!force && leadSaveInFlight) {
        if (typeof showNotification === 'function') showNotification('Дочекайтеся завершення збереження.', 'info');
        return false;
    }
    const session = leadEditorSession;
    const form = document.getElementById('leadEditorForm');
    const closeNow = () => {
        leadEditorRequestSeq += 1;
        leadEditorSession = null;
        setLeadEditorSaving(false);
        parkLeadEditorForm();
        if (modal?.classList.contains('active')) hideLeadDialog(modal);
        resetLeadCreateHandoffState();
        resetLeadContactMatches();
        modalInitialState = getModalState();
        const host = document.getElementById('leadWorkspaceEditorHost');
        if (host) { host.hidden = true; host.replaceChildren(); }
        const view = document.getElementById('leadWorkspaceDataView');
        if (view) {
            view.hidden = false;
            if (session?.leadId) view.querySelector('button')?.focus({ preventScroll: true });
        }
    };
    if (window.UnsafeDismissGuard && form) {
        return window.UnsafeDismissGuard.attemptCloseEditableSurface(form, closeNow, {
            force,
            isDirty: () => Boolean(session && !session.loading && isModalDirty()),
            message: 'Є незбережені зміни в ліді. Закрити без збереження?',
            okText: 'Закрити без збереження',
            cancelText: 'Повернутись'
        });
    }
    if (!force && session && !session.loading && isModalDirty()) {
        if (typeof confirmModal === 'function') {
            if (!await confirmModal('Є незбережені дані. Закрити?', { type: 'warning', okText: 'Закрити' })) return false;
        } else return false;
    }
    closeNow();
    return true;
}

function leadModalSourceCustomerId() {
    const customerId = Number(document.getElementById('leadModal')?.dataset.sourceCustomerId || 0);
    return Number.isInteger(customerId) && customerId > 0 ? customerId : null;
}

async function linkSavedLeadToFallbackCustomer(leadId, customerId) {
    const normalizedLeadId = Number(leadId);
    const normalizedCustomerId = Number(customerId);
    if (!Number.isInteger(normalizedLeadId) || normalizedLeadId <= 0 || !Number.isInteger(normalizedCustomerId) || normalizedCustomerId <= 0) {
        return null;
    }
    try {
        const res = await apiFetch(`/api/leads/${normalizedLeadId}/link-customer`, {
            method: 'POST',
            body: JSON.stringify(leadPayload({
                customerId: normalizedCustomerId
            }))
        });
        if (!res) {
            if (typeof showNotification === 'function') showNotification('Лід створено, але клієнта не привʼязано.', 'warning');
            return null;
        }
        const data = await res.json();
        if (!data.success) {
            if (typeof showNotification === 'function') {
                showNotification(data.error || 'Лід створено, але клієнта не привʼязано.', 'warning');
            }
            return null;
        }
        if (typeof showNotification === 'function') showNotification('Лід створено і привʼязано до клієнта.', 'success');
        return {
            customerId: positiveLeadQueryId(data.customer?.id) || normalizedCustomerId,
            data
        };
    } catch (err) {
        console.warn('Link saved lead to fallback customer failed', err);
        if (typeof showNotification === 'function') showNotification('Лід створено, але клієнта не привʼязано.', 'warning');
        return null;
    }
}

function completeLeadCreateHandoff(leadId, customerId = null) {
    const request = activeLeadCreateHandoffRequest;
    const handoffApi = window.CrmCreateHandoff;
    const normalizedLeadId = positiveLeadQueryId(leadId);
    if (!request || !handoffApi || !normalizedLeadId) return false;

    const payload = { leadId: normalizedLeadId };
    const normalizedCustomerId = positiveLeadQueryId(customerId);
    if (normalizedCustomerId) payload.customerId = normalizedCustomerId;

    const result = handoffApi.sendCreated(request, 'lead.created', payload);
    if (!result?.ok) {
        if (typeof showNotification === 'function') showNotification('Лід створено, але бронювання його не отримало. Поверніться до бронювання вручну.', 'warning');
        return false;
    }

    handoffApi.completeChildAfterSend?.(result, { close: true });
    if (result.returnPath) {
        window.setTimeout(() => {
            window.location.assign(result.returnPath);
        }, 150);
    }
    return true;
}
function leadEditorValidationError(message, fieldId) {
    const error = new Error(message);
    error.fieldId = fieldId;
    return error;
}

// L-10: a lead needs a way to reach the person (phone or Instagram) and, when
// created by hand, a source. Legacy leads without contacts can still be edited.
function validateLeadEditorContacts(values, { editing = false, changed = () => true } = {}) {
    const phone = String(values.leadPhone || '').trim();
    const instagram = String(values.leadInstagram || '').trim().replace(/^@+/, '');
    const contactsTouched = !editing || changed('leadPhone') || changed('leadInstagram');
    if (contactsTouched && !phone && !instagram) {
        throw leadEditorValidationError('Вкажіть телефон або Instagram', 'leadPhone');
    }
    if (phone && changed('leadPhone') && phone.replace(/\D/g, '').length < 9) {
        throw leadEditorValidationError('Перевірте номер телефону: потрібно щонайменше 9 цифр', 'leadPhone');
    }
    if (!editing && !String(values.leadSource || '').trim()) {
        throw leadEditorValidationError('Оберіть, звідки прийшов клієнт', 'leadSource');
    }
}

function collectLeadEditorPayload(session = leadEditorSession) {
    const values = getLeadEditorValues();
    const editing = Boolean(session?.leadId);
    const changed = id => !editing || values[id] !== session.initialValues[id];
    const name = values.leadName.trim();
    if (!name) throw leadEditorValidationError("Вкажіть імʼя клієнта", 'leadName');
    validateLeadEditorContacts(values, { editing, changed });
    if (!isMaysternyaLeadContext()) {
        for (const id of ['leadChildrenCount', 'leadAdultsCount']) {
            const value = values[id];
            if (changed(id) && value !== '' && (!Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > 200)) {
                throw new Error('Кількість гостей має бути цілим числом від 0 до 200');
            }
        }
    }
    const leadCelebrants = isMaysternyaLeadContext() ? [] : getCelebrantsPayload('leadCelebrants', changed('leadCelebrants'));
    const leadCelebrantsDirty = !isMaysternyaLeadContext() && changed('leadCelebrants');
    const eventDate = values.leadEventDate || null;
    const guestCounts = isMaysternyaLeadContext() ? { children: 0, adults: 0 } : readLeadGuestCounts();
    const childrenCount = isMaysternyaLeadContext()
        ? null
        : (values.leadChildrenCount !== '' ? guestCounts.children : (leadCelebrants.length || null));
    const rawNotes = isMaysternyaLeadContext() ? values.leadNotes.trim() : stripLeadGuestSummary(values.leadNotes);
    const candidates = {
        leadName: ['client_name', name],
        leadPhone: ['phone', values.leadPhone.trim() || null],
        leadInstagram: ['instagram', values.leadInstagram.trim() || null],
        leadSource: ['source', values.leadSource || null],
        leadNotes: ['notes', rawNotes || null],
        leadAssignedTo: ['assigned_to', Number(values.leadAssignedTo) || null]
    };
    const body = {};
    for (const [field, [key, value]] of Object.entries(candidates)) {
        if (changed(field)) body[key] = value;
    }
    const guestsChanged = !isMaysternyaLeadContext() && (changed('leadChildrenCount') || changed('leadAdultsCount'));
    if (changed('leadEventDate') || guestsChanged) {
        const previousPreference = parseJsonObject(session?.lead?.eventPreference || session?.lead?.event_preference);
        const preference = leadEventPreferenceFromLead(session?.lead || {});
        body.event_date = eventDate;
        // The API also derives children_count from preference. Preserve the legacy
        // value when only the date/adult count changed, including hidden Maysternya data.
        body.children_count = editing && !changed('leadChildrenCount')
            ? session.lead.children_count ?? null : childrenCount;
        body.eventPreference = eventDate ? {
            preferredDate: eventDate,
            childrenCount: isMaysternyaLeadContext() ? preference.childrenCount : childrenCount ?? 0,
            adultsCount: isMaysternyaLeadContext() ? preference.adultsCount : guestCounts.adults,
            notes: previousPreference.notes ?? previousPreference.note ?? null
        } : null;
    }
    if ((!editing || leadCelebrantsDirty) && !isMaysternyaLeadContext()) body.celebrants = leadCelebrants;
    if (editing) {
        if (changed('leadPipelineStage')) body.pipeline_stage = values.leadPipelineStage;
        if (changed('leadLeadType') && values.leadLeadType !== LEAD_UNRATED.key) body.lead_type = values.leadLeadType;
        if (changed('leadProgram')) body.program_id = values.leadProgram || null;
        const budgetInput = document.getElementById('leadBudget');
        budgetInput?.removeAttribute('aria-invalid');
        if (canViewLeadRevenue() && (changed('leadBudget') || budgetInput?.validity?.badInput)) {
            const budget = values.leadBudget.trim();
            if (budgetInput?.validity?.badInput || (budget && (!Number.isInteger(Number(budget)) || Number(budget) < 0 || Number(budget) > 2147483647))) {
                throw leadEditorValidationError('Бюджет має бути цілим числом від 0', 'leadBudget');
            }
            body.potential_value = budget ? Number(budget) : null;
        }
    }
    return body;
}

// L-10: while typing a phone or Instagram, show an existing customer or open lead.
let leadContactMatchTimer = null;
let leadContactMatchSeq = 0;

function leadContactMatchBox() {
    return document.getElementById('leadContactMatches');
}

function resetLeadContactMatches() {
    clearTimeout(leadContactMatchTimer);
    leadContactMatchSeq += 1;
    const box = leadContactMatchBox();
    if (box) {
        box.hidden = true;
        box.replaceChildren();
    }
    ['leadPhone', 'leadInstagram', 'leadName', 'leadSource'].forEach(id => document.getElementById(id)?.removeAttribute('aria-invalid'));
}

function scheduleLeadContactMatches() {
    clearTimeout(leadContactMatchTimer);
    leadContactMatchTimer = setTimeout(() => { checkLeadContactMatches(); }, 400);
}

function renderLeadContactMatches(data = {}) {
    const box = leadContactMatchBox();
    if (!box) return;
    const customers = Array.isArray(data.customers) ? data.customers : [];
    const leads = Array.isArray(data.leads) ? data.leads : [];
    if (!customers.length && !leads.length) {
        box.hidden = true;
        box.replaceChildren();
        return;
    }
    const context = leadBusinessContext();
    const rows = [
        ...leads.map(lead => `<li class="lead-contact-match">
            <span>Відкритий лід: <strong>${escapeHtml(lead.clientName || 'Без імені')}</strong> · ${escapeHtml(leadWsStageLabel(lead.pipelineStage) || 'Новий лід')}</span>
            <button type="button" class="workspace-btn" data-lead-contact-open-lead="${Number(lead.id)}">Відкрити</button>
        </li>`),
        ...customers.map(customer => `<li class="lead-contact-match">
            <span>Є клієнт: <strong>${escapeHtml(customer.name || 'Без імені')}</strong></span>
            <a class="workspace-btn" href="${escapeHtml(leadCrmContextHref('/customers', { open: customer.id }, context))}" target="_blank" rel="noopener">Відкрити</a>
        </li>`)
    ];
    box.innerHTML = `<p class="lead-contact-matches-title">Такий контакт уже є</p><ul>${rows.join('')}</ul>`;
    box.hidden = false;
}

async function checkLeadContactMatches() {
    const phone = String(document.getElementById('leadPhone')?.value || '').trim();
    const instagram = String(document.getElementById('leadInstagram')?.value || '').trim().replace(/^@+/, '');
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 9 && instagram.length < 2) {
        renderLeadContactMatches({});
        return null;
    }
    const seq = ++leadContactMatchSeq;
    const body = { excludeLeadId: leadEditorSession?.leadId || null };
    if (digits.length >= 9) body.phone = phone;
    if (instagram.length >= 2) body.instagram = instagram;
    try {
        // POST keeps the phone out of URLs and access logs.
        const res = await apiFetch('/api/leads/contact-matches', { method: 'POST', body: JSON.stringify(leadPayload(body)) });
        if (!res || !res.ok) return null;
        const data = await res.json().catch(() => ({}));
        if (seq !== leadContactMatchSeq || data.success === false) return null;
        renderLeadContactMatches(data);
        return data;
    } catch (err) {
        console.warn('Lead contact match check failed', err?.message || err);
        return null;
    }
}

async function openLeadFromContactMatch(leadId) {
    const id = Number(leadId);
    if (!Number.isInteger(id) || id <= 0) return;
    if (!(await closeLeadModal(false))) return;
    await openLeadWorkspace(id);
}

function setLeadEditorSaving(saving) {
    const form = document.getElementById('leadEditorForm');
    if (!form) return;
    form.setAttribute('aria-busy', String(saving));
    form.querySelectorAll('input, select, textarea, button').forEach(control => {
        if (saving) {
            control.dataset.disabledBeforeSave = String(control.disabled);
            control.disabled = true;
        } else if (control.dataset.disabledBeforeSave !== undefined) {
            control.disabled = control.dataset.disabledBeforeSave === 'true';
            delete control.dataset.disabledBeforeSave;
        }
    });
    const saveBtn = document.getElementById('leadModalSave');
    if (saveBtn) {
        saveBtn.textContent = saving ? 'Збереження...' : 'Зберегти';
        saveBtn.disabled = saving || isLeadBusinessReadOnly();
        saveBtn.setAttribute('aria-disabled', String(saveBtn.disabled));
    }
}

async function saveLead({ editorLossReason } = {}) {
    if (!leadEditorSession?.leadId && document.getElementById('leadPractice')?.open) return;
    if (!guardLeadWrite('редагувати ліди') || leadSaveInFlight) return;
    const session = leadEditorSession;
    if (!session || session.loading || !leadEditorIsCurrent(session)) return;
    const editId = session.leadId;
    const sourceCustomerId = editId ? null : leadModalSourceCustomerId();
    // Includes reason prompts and composer navigation.
    leadSaveInFlight = true;
    try {
        const body = collectLeadEditorPayload(session);
        setLeadEditorSaving(true);
        if (editId && body.lead_type === 'collaboration') {
            delete body.lead_type;
            delete body.pipeline_stage;
            await openLeadCollaborationComposer(editId, body);
            return;
        }
        if (editId && body.lead_type && leadTypeNeedsReason(body.lead_type)) {
            const patchOptions = await leadTypePatchOptions(editId, body.lead_type);
            if (!patchOptions || !leadEditorIsCurrent(session)) return;
            if (patchOptions.lostReason !== undefined) body.lost_reason = patchOptions.lostReason;
        } else if (editId && body.pipeline_stage === 'lost') {
            if (!editorLossReason) {
                openLostReasonSurface({ leadId: editId, stage: 'lost', reasonMode: 'editor_stage' });
                return;
            }
            body.lost_reason = editorLossReason;
        } else if (!editId) {
            const stagePayload = await prepareCreateStagePayload(document.getElementById('leadPipelineStage')?.value || 'new');
            if (!stagePayload || !leadEditorIsCurrent(session)) return;
            Object.assign(body, stagePayload);
            if (sourceCustomerId) body.customerId = sourceCustomerId;
        }
        if (!leadEditorIsCurrent(session)) return;
        let data = { success: true };
        if (!editId || Object.keys(body).length) {
            const res = await apiFetch(editId ? `/api/leads/${editId}` : '/api/leads', {
                method: editId ? 'PATCH' : 'POST', body: JSON.stringify(leadPayload(body))
            });
            if (!res) throw new Error('Не вдалося зберегти лід. Введені дані залишено у формі.');
            data = await res.json();
            if (!res.ok || !data.success) throw new Error(data.error || 'Помилка збереження');
        }
        if (!leadEditorIsCurrent(session)) return;
        if (editorLossReason) await closeLostReasonModal(true);
        const savedLeadId = editId || data.lead?.id;
        let linkedCustomerResult = null;
        const responseCustomerId = positiveLeadQueryId(data.customer?.id);
        if (!editId && sourceCustomerId && savedLeadId && responseCustomerId !== sourceCustomerId) {
            linkedCustomerResult = await linkSavedLeadToFallbackCustomer(savedLeadId, sourceCustomerId);
        }
        if (!leadEditorIsCurrent(session)) return;
        if (!editId && savedLeadId) {
            completeLeadCreateHandoff(savedLeadId, linkedCustomerResult?.customerId || responseCustomerId || sourceCustomerId || null);
        }
        setLeadEditorSaving(false);
        await closeLeadModal(true);
        if (savedLeadId && session.businessContext === leadBusinessContext()) {
            await handleDealCustomerChoice(savedLeadId, data);
        }
        await loadLeads({ preservePosition: true });
        if (editId && workspaceLeadId === editId && session.businessContext === leadBusinessContext() && !leadEditorSession) {
            await openLeadWorkspace(editId, { pushState: false });
        }
    } catch (err) {
        if (err?.fieldId && leadEditorIsCurrent(session)) {
            const field = document.getElementById(err.fieldId);
            field?.setAttribute('aria-invalid', 'true');
            field?.focus();
        }
        if (leadEditorIsCurrent(session) && typeof showNotification === 'function') {
            const message = err.name === 'TypeError'
                ? 'Не вдалося з’єднатися із сервером. Введені дані залишилися у формі.'
                : err.message || 'Помилка збереження';
            showNotification(message, 'error');
        }
    } finally {
        leadSaveInFlight = false;
        if (!leadEditorSession || leadEditorIsCurrent(session)) setLeadEditorSaving(false);
        // A newer draft can open while the saved lead's list refresh is pending.
        // Reconcile its action availability without resetting its fields.
        else syncLeadReadOnlyUi();
    }
}

// X-11 / C-10: archive and restore need leads.manage, like DELETE /api/leads/:id
// and POST /api/leads/:id/restore; other roles do not see these controls.
function canManageLeadArchive() {
    const user = typeof AppState !== 'undefined' ? AppState.currentUser : null;
    if (user && typeof resolveCapability === 'function') return resolveCapability(user, 'leads.manage', { type: 'action' }).allowed === true;
    return typeof canAccess === 'function' && canAccess('leads.manage') === true;
}

function leadArchivedActionsHtml(lead, name) {
    const id = Number(lead.id);
    const label = `<span class="lead-archived-chip">В архіві</span>`;
    if (!canManageLeadArchive()) return label;
    return `${label}<button type="button" class="btn-restore" data-lead-write-action="true" onclick="restoreLead(${id})" aria-label="Відновити лід: ${escapeHtml(name)}">Відновити</button>`;
}

function leadRowMoreMenuHtml(lead, name, convertBtn, maysternyaMode) {
    const id = Number(lead.id);
    const archive = canManageLeadArchive()
        ? `<button type="button" class="lead-row-more-item lead-row-more-item--danger" data-lead-write-action="true" role="menuitem" onclick="deleteLead(${id})">Перенести в архів</button>`
        : '';
    return `<span class="lead-row-more" data-lead-row-menu>
        <button type="button" class="btn-more" data-lead-row-menu-toggle aria-haspopup="menu" aria-expanded="false" aria-controls="leadRowMenu${id}" aria-label="Інші дії: ${escapeHtml(name)}" title="Інші дії">⋯</button>
        <span class="lead-row-more-list" id="leadRowMenu${id}" role="menu" aria-label="Інші дії з лідом" hidden>
            <button type="button" class="btn-type" role="menuitem" aria-haspopup="menu" aria-expanded="false" onclick="showTypeMenu(${id}, event)">${maysternyaMode ? 'Запит' : 'Тип'}</button>
            ${convertBtn}
            ${archive}
        </span>
    </span>`;
}

function setLeadViewButtons(view) {
    currentView = LEAD_VIEW_MODES.has(view) ? view : 'table';
    document.querySelectorAll('.view-btn').forEach(button => {
        const active = button.dataset.view === currentView;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    syncLeadSortAvailability();
}

function closeLeadRowMenus(except = null) {
    document.querySelectorAll('[data-lead-row-menu].is-open').forEach(menu => {
        if (menu === except) return;
        menu.classList.remove('is-open');
        const list = menu.querySelector('[role="menu"]');
        if (list) list.hidden = true;
        menu.querySelector('[data-lead-row-menu-toggle]')?.setAttribute('aria-expanded', 'false');
    });
}

function bindLeadRowMenus() {
    if (bindLeadRowMenus.bound) return;
    bindLeadRowMenus.bound = true;
    const items = menu => [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')]
        .filter(item => item.getClientRects().length);
    document.addEventListener('focusin', event => {
        if (event.target.closest('.lead-type-popover, .lead-booking-conversion-popover')) return;
        closeLeadRowMenus(event.target.closest('[data-lead-row-menu]'));
    });
    const open = (menu, toggle) => {
        closeLeadRowMenus(menu);
        menu.classList.add('is-open');
        const list = menu.querySelector('[role="menu"]');
        list.hidden = false;
        const rect = toggle.getBoundingClientRect();
        const above = rect.top > window.innerHeight - rect.bottom && rect.bottom + list.offsetHeight + 8 > window.innerHeight;
        list.style.maxHeight = `${Math.max(44, (above ? rect.top : window.innerHeight - rect.bottom) - 8)}px`;
        list.style.top = above ? 'auto' : 'calc(100% + 4px)';
        list.style.bottom = above ? 'calc(100% + 4px)' : 'auto';
        toggle.setAttribute('aria-expanded', 'true');
        items(menu)[0]?.focus();
    };
    document.addEventListener('click', event => {
        const toggle = event.target.closest?.('[data-lead-row-menu-toggle]');
        const menu = event.target.closest?.('[data-lead-row-menu]');
        if (toggle && menu) {
            event.stopPropagation();
            if (menu.classList.contains('is-open')) closeLeadRowMenus();
            else open(menu, toggle);
            return;
        }
        if (!menu || event.target.closest?.('[role="menuitem"]')) closeLeadRowMenus();
    });
    document.addEventListener('keydown', event => {
        const menu = event.target.closest?.('[data-lead-row-menu]');
        if (!menu) return;
        const toggle = menu.querySelector('[data-lead-row-menu-toggle]');
        const list = items(menu);
        const index = list.indexOf(document.activeElement);
        if (event.key === 'Tab' && menu.classList.contains('is-open')) {
            closeLeadRowMenus();
            toggle?.focus({ preventScroll: true });
        } else if (event.key === 'Escape' && menu.classList.contains('is-open')) {
            event.preventDefault();
            event.stopPropagation();
            closeLeadRowMenus();
            toggle?.focus();
        } else if (event.key === 'ArrowDown' && event.target === toggle) {
            event.preventDefault();
            open(menu, toggle);
        } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && index >= 0) {
            event.preventDefault();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            list[(index + step + list.length) % list.length]?.focus();
        }
    });
}

function leadNameForConfirm(id) {
    const numericId = Number(id);
    const lead = (currentWorkspaceData?.lead?.id === numericId ? currentWorkspaceData.lead : null)
        || leadsData.find(item => Number(item?.id) === numericId);
    return String(lead?.client_name || lead?.name || '').trim().slice(0, 120);
}

async function readLeadArchiveResponse(res, fallback) {
    const payload = await res.json().catch(() => ({}));
    if (res.ok && payload?.success === true) return payload;
    const message = res.status === 404 ? 'Лід не знайдено. Оновіть список.'
        : (typeof payload?.error === 'string' && /[а-яіїєґ]/i.test(payload.error) ? payload.error : fallback);
    throw new Error(message);
}

async function deleteLead(id) {
    if (!canManageLeadArchive()) {
        if (typeof showNotification === 'function') showNotification('Немає прав архівувати ліди.', 'error');
        return;
    }
    if (!guardLeadWrite('архівувати ліди')) return;
    const name = leadNameForConfirm(id);
    const question = name ? `Перенести лід «${name}» в архів?` : 'Перенести лід в архів?';
    if (typeof confirmModal === 'function') {
        if (!await confirmModal(`${question} Історія, бронювання й звʼязок із клієнтом залишаться. Лід можна відновити з фільтра «Архів».`, { type: 'danger', okText: 'Перенести в архів' })) return;
    }
    try {
        const res = await apiFetch(`/api/leads/${id}`, { method: 'DELETE' });
        await readLeadArchiveResponse(res, 'Не вдалося перенести лід в архів');
        if (workspaceLeadId === id) closeLeadWorkspace();
        if (typeof showNotification === 'function') showNotification(name ? `Лід «${name}» перенесено в архів` : 'Лід перенесено в архів', 'success');
        await loadLeads();
    } catch (err) {
        console.error('Archive lead error', err);
        // apiFetch already showed the 403 toast.
        if (err.status !== 403 && typeof showNotification === 'function') {
            showNotification(err.message || 'Не вдалося перенести лід в архів', 'error');
        }
    }
}

async function restoreLead(id) {
    if (!canManageLeadArchive()) {
        if (typeof showNotification === 'function') showNotification('Немає прав відновлювати ліди.', 'error');
        return;
    }
    if (!guardLeadWrite('відновлювати ліди')) return;
    const name = leadNameForConfirm(id);
    try {
        const res = await apiFetch(`/api/leads/${id}/restore`, { method: 'POST' });
        await readLeadArchiveResponse(res, 'Не вдалося відновити лід');
        if (typeof showNotification === 'function') showNotification(name ? `Лід «${name}» відновлено` : 'Лід відновлено', 'success');
        await loadLeads();
    } catch (err) {
        console.error('Restore lead error', err);
        if (err.status !== 403 && typeof showNotification === 'function') {
            showNotification(err.message || 'Не вдалося відновити лід', 'error');
        }
    }
}

window.deleteLead = deleteLead;
window.restoreLead = restoreLead;

async function resolveLeadConversionRecord(id) {
    const fromWorkspace = currentWorkspaceData?.lead?.id === id ? currentWorkspaceData.lead : null;
    let lead = fromWorkspace || leadsData.find(l => l.id === id) || null;
    if (!isMaysternyaLeadContext()) return lead;
    const hasMaysternyaDraftContext = Boolean(lead?.topic || lead?.message || lead?.page || lead?.inbound?.topic || lead?.inbound?.message);
    if (hasMaysternyaDraftContext) return lead;
    try {
        const res = await apiFetch(`/api/leads/${id}/workspace`);
        if (!res) return lead;
        const data = await res.json();
        if (data.success && data.workspace?.lead) {
            lead = { ...(lead || {}), ...data.workspace.lead };
            if (currentWorkspaceData?.lead?.id === id) currentWorkspaceData = data.workspace;
        }
    } catch (err) {
        console.warn('Lead conversion workspace hydrate failed', err);
    }
    return lead;
}

async function loadLeadWorkspaceForConversion(id) {
    if (currentWorkspaceData?.lead?.id === id) return currentWorkspaceData;
    try {
        const res = await apiFetch(`/api/leads/${id}/workspace`);
        if (!res) return null;
        const data = await res.json();
        if (data.success && data.workspace) return data.workspace;
    } catch (err) {
        console.warn('Lead booking customer workspace hydrate failed', err);
    }
    return null;
}

// The lead is already saved. Never retry the stage PATCH or create a card
// because the picker was dismissed, the link failed or the workspace was stale.
async function handleDealCustomerChoice(leadId, data) {
    if (data.customerLinkMode === 'customer_changed') {
        showNotification('Лід збережено. Перевірте зв’язок із клієнтом у картці ліда.', 'warning');
        return true;
    }
    if (data.customerLinkMode !== 'choice_required') return false;
    try {
        if (!data.customerChoices?.length) throw new Error('Оновіть картку ліда.');
        const result = await ensureLeadCustomerForBooking(leadId, data.lead, data.customerChoices);
        const prior = data.customerChoices.some(c => c.linked);
        const cancelled = prior ? 'Лід збережено. Чинні прив’язки залишено без змін.'
            : 'Лід збережено. Обрати клієнта можна пізніше в картці ліда.';
        showNotification(result ? dealCustomerCardResultText(result.mode) : cancelled, result ? 'success' : 'info');
    } catch (err) {
        showNotification('Лід збережено. Перевірте вибір клієнта в картці ліда.', 'warning');
    }
    return true;
}

async function ensureLeadCustomerForBooking(leadId, seedLead = null, pendingChoices = null) {
    const context = leadBusinessContext();
    const workspace = pendingChoices ? { lead: seedLead, customerChoices: pendingChoices } : await loadLeadWorkspaceForConversion(leadId);
    if (!workspace || context !== leadBusinessContext()) throw new Error('Оновіть картку ліда.');
    const workspaceLead = workspace.lead ? { ...(seedLead || {}), ...workspace.lead } : seedLead;
    const choices = workspace.customerChoices || [];
    const current = choices.length > 1 ? null : workspace.customer;
    const workspaceCustomer = current || await chooseLeadBookingCustomer(choices);
    if (!workspaceCustomer || context !== leadBusinessContext()) return null;
    const linkBody = workspaceCustomer.id
        ? { customerId: workspaceCustomer.id, ...(!current ? { fromLeadChoices: true } : {}) }
        : { createNew: true };

    if (linkBody.fromLeadChoices && choices.some(c => c.linked)) {
        linkBody.confirmedLinkedIds = choices.filter(c => c.linked).map(c => c.id);
    }
    const res = await apiFetch(`/api/leads/${leadId}/link-customer`, {
        method: 'POST',
        body: JSON.stringify(leadPayload(linkBody))
    });
    if (!res) throw new Error('Customer link request failed');
    const data = await res.json();
    if (!data.success || !data.customer?.id) {
        throw new Error(data.error || 'Не вдалося створити або привʼязати клієнта');
    }

    if (context !== leadBusinessContext()) return null;
    if (data.mode === 'already_linked' && workspace.customerChoices?.filter(c => c.linked).length > 1) {
        const open = await confirmLeadUiAction('У ліда кілька прив’язок. Відкрити обрану картку без зміни інших зв’язків?', {
            okText: 'Відкрити картку', cancelText: 'Пізніше'
        });
        if (open && context === leadBusinessContext()) {
            window.location.href = leadCrmContextHref('/customers', { open: data.customer.id }, context);
        }
    } else if (currentWorkspaceData?.lead?.id === leadId) {
        currentWorkspaceData = {
            ...currentWorkspaceData,
            lead: workspaceLead || currentWorkspaceData.lead,
            customer: data.customer
        };
    }

    return {
        lead: workspaceLead || seedLead,
        customer: data.customer,
        mode: data.mode,
        suggestions: data.suggestions || []
    };
}

async function openLeadCustomerCard(leadId, seedLead = null) {
    const requestSeq = workspaceRequestSeq;
    const workspace = await loadLeadWorkspaceForConversion(leadId);
    const lead = workspace?.lead || seedLead || leadsData.find(l => l.id === leadId) || {};
    if (requestSeq !== workspaceRequestSeq) return false;
    if (workspace?.customer?.id) {
        window.location.href = leadCrmContextHref('/customers', { open: workspace.customer.id }, leadContextFromRecord(lead));
        return true;
    }
    await openLeadDetails(leadId);
    if (typeof showNotification === 'function') showNotification('Клієнта ще не прив’язано. Оберіть «Прив’язати клієнта» або «Створити клієнта».', 'info');
    return false;
}

async function createLeadCustomerCard(leadId) {
    const id = Number(leadId);
    if (!Number.isInteger(id) || id <= 0 || leadCustomerCreationPending.has(id)) return false;
    if (!guardLeadWrite('створити картку клієнта для ліда')) return false;
    leadCustomerCreationPending.add(id);
    const requestSeq = workspaceRequestSeq;
    try {
        const lead = currentWorkspaceData?.lead?.id === id ? currentWorkspaceData.lead : null;
        const ensured = await ensureLeadCustomerForBooking(id, lead);
        if (!ensured?.customer?.id) return false;
        if (requestSeq === workspaceRequestSeq && workspaceLeadId === id) {
            await openLeadWorkspace(id, { pushState: false });
        }
        return true;
    } catch (err) {
        console.error('Create lead customer card error', err);
        if (typeof showNotification === 'function') {
            showNotification(err.message || 'Не вдалося створити клієнта', 'error');
        }
        return false;
    } finally {
        leadCustomerCreationPending.delete(id);
    }
}

function syncLeadDealCustomerContext(leadId, lead = null, customer = null) {
    if (!customer?.id || currentWorkspaceData?.lead?.id !== leadId) return;
    currentWorkspaceData = {
        ...currentWorkspaceData,
        lead: lead || currentWorkspaceData.lead,
        customer
    };
}

async function ensureDealCustomerCardForLead(leadId, seedLead = null, serverCustomer = null, serverMode = '') {
    if (serverCustomer?.id) {
        syncLeadDealCustomerContext(leadId, seedLead, serverCustomer);
        return {
            lead: seedLead,
            customer: serverCustomer,
            mode: serverMode || 'created_or_linked'
        };
    }
    return ensureLeadCustomerForBooking(leadId, seedLead);
}

function dealCustomerCardResultText(mode) {
    if (mode === 'already_linked') return 'Картку вже прив’язано.';
    if (mode === 'created_new') return 'Картку клієнта створено.';
    if (mode === 'linked_existing') return 'Картку клієнта привʼязано до ліда.';
    if (mode === 'updated_existing') return 'Картку клієнта оновлено.';
    return 'Картку клієнта підготовлено.';
}

async function convertLead(id, options = {}) {
    if (!guardLeadWrite('конвертувати ліди')) return;
    const lead = options.lead || await resolveLeadConversionRecord(id);
    if (!lead) return;
    const mode = leadBookingConversionModeConfig(options.bookingMode || options.mode);
    const workspace = typeof currentWorkspaceData !== 'undefined' ? currentWorkspaceData : null;
    const activeIds = options.additional && Number(workspace?.lead?.id) === Number(id)
        ? (workspace.bookings || []).filter(b => b.isLeadBooking && b.status !== 'cancelled').map(b => b.id) : [];
    const hint = { bookingMode: mode?.bookingMode, additionalFor: activeIds.length ? activeIds : undefined };
    try { sessionStorage.setItem('leadBooking:' + id, JSON.stringify(hint)); } catch { /* Ask again on arrival. */ }
    const route = leadTimelineRouteForContext(leadContextFromRecord(lead));
    window.location.href = route + '?leadId=' + encodeURIComponent(id);
    return true;
}

async function convertLeadToBookingMode(id, bookingMode, options = {}) {
    return convertLead(id, { ...options, bookingMode });
}

async function offerDealCustomerCardFlow(leadId, lead = null, customer = null, mode = '') {
    let ensured = null;
    try {
        ensured = await ensureDealCustomerCardForLead(leadId, lead, customer, mode);
    } catch (err) {
        console.error('Lead deal customer ensure error', err);
        if (typeof showNotification === 'function') {
            showNotification(err.message || 'Не вдалося створити картку клієнта для угоди', 'error');
        }
        return false;
    }
    if (!ensured?.customer?.id) {
        if (typeof showNotification === 'function') showNotification('Не вдалося створити картку клієнта для угоди', 'error');
        return false;
    }
    const resultText = dealCustomerCardResultText(ensured.mode);
    const ok = await confirmLeadUiAction(`Етап змінено на "Угода". ${resultText} Відкрити її зараз?`, {
        okText: 'Відкрити картку',
        cancelText: 'Пізніше',
        type: 'success'
    });
    if (!ok) return false;
    const href = leadCrmContextHref('/customers', { open: ensured.customer.id }, leadContextFromRecord(ensured.lead || lead || {}));
    window.location.href = href;
    return true;
}

function localDateTimeInput(date) {
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localDateInput(date = new Date()) {
    return localDateTimeInput(date).slice(0, 10);
}

function leadPrimaryName(lead = {}, leadId = '') {
    return lead.clientName || lead.client_name || lead.name || (leadId ? `лід #${leadId}` : 'лід');
}

function defaultCollaborationTaskTitle(leadId, lead = {}) {
    return `Опрацювати співпрацю: ${leadPrimaryName(lead, leadId)}`;
}

function defaultCollaborationTaskDescription(leadId, lead = {}, comment = '') {
    const contact = [
        lead.phone,
        lead.instagram ? `@${lead.instagram}` : null
    ].filter(Boolean).join(' / ');
    return [
        `Запит на співпрацю з ліда #${leadId}.`,
        leadPrimaryName(lead, leadId) ? `Контакт: ${leadPrimaryName(lead, leadId)}` : null,
        contact ? `Канал: ${contact}` : null,
        lead.notes ? `Нотатки ліда: ${String(lead.notes).slice(0, 600)}` : null,
        comment ? `Коментар менеджера: ${String(comment).trim()}` : null
    ].filter(Boolean).join('\n');
}

async function openLeadCollaborationComposer(leadId, pendingLeadEdits = {}) {
    if (!guardLeadWrite('створювати задачу для співпраці')) return false;
    const workspaceLead = Number(currentWorkspaceData?.lead?.id) === Number(leadId) ? currentWorkspaceData.lead : null;
    const lead = workspaceLead || leadsData.find(item => Number(item.id) === Number(leadId)) || {};
    const today = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
    const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
    return openManualTaskComposer({
        workflow: 'lead_collaboration',
        title: defaultCollaborationTaskTitle(leadId, lead),
        description: defaultCollaborationTaskDescription(leadId, lead),
        date: tomorrow,
        time: '12:00',
        priority: 'normal',
        category: 'operational',
        sourceType: 'lead',
        sourceId: leadId,
        sourceLabel: 'Лід',
        businessContext: leadContextFromRecord(lead),
        pendingLeadEdits
    });
}

async function createLeadWorkspaceCallbackTask(leadId) {
    return createLeadWorkspaceFollowUpTask(leadId, 'callback');
}

async function createLeadWorkspaceFollowUpTask(leadId, presetKey = 'callback') {
    if (!guardLeadWrite('створювати задачі з ліда')) return;
    const workspace = currentWorkspaceData?.lead?.id === leadId ? currentWorkspaceData : null;
    const lead = workspace?.lead || leadsData.find(item => item.id === leadId) || {};
    const preset = MAYSTERNYA_LEAD_TASK_PRESETS[presetKey] || MAYSTERNYA_LEAD_TASK_PRESETS.callback;
    const deadline = new Date();
    deadline.setDate(deadline.getDate() + (preset.offsetDays ?? 1));
    deadline.setHours(preset.hour ?? 10, 0, 0, 0);
    await openManualTaskComposer({
        title: preset.title?.(lead) || `Передзвонити: ${lead.clientName || lead.client_name || `лід #${leadId}`}`,
        description: preset.description?.(leadId) || '',
        date: localDateInput(deadline),
        time: localDateTimeInput(deadline).slice(11, 16),
        priority: preset.priority || 'high',
        category: 'operational',
        kind: 'followup',
        sourceType: 'lead',
        sourceId: leadId,
        sourceLabel: 'Лід',
        businessContext: leadContextFromRecord(lead)
    });
}

async function completeLeadWorkspaceTask(leadId, taskId) {
    if (!guardLeadWrite('змінювати задачі ліда')) return;
    if (!taskId) return;
    const ok = typeof confirmModal === 'function'
        ? await confirmModal('Позначити задачу як виконану?', { okText: 'Виконати', type: 'success' })
        : true;
    if (!ok) return;

    try {
        const res = await apiFetch(`/api/tasks/${taskId}/status`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'done' })
        });
        if (!res) return;
        const data = await res.json();
        if (data.success) {
            if (typeof showNotification === 'function') showNotification('Задачу виконано', 'success');
            await openLeadWorkspace(leadId, { pushState: false });
        } else if (typeof showNotification === 'function') {
            showNotification(data.error || 'Не вдалося виконати задачу', 'error');
        }
    } catch (err) {
        console.error('Complete workspace task error', err);
        if (typeof showNotification === 'function') showNotification('Помилка виконання задачі', 'error');
    }
}

async function patchLeadWorkspaceFields(leadId, body, successText) {
    const clearStep = leadDraftSaved(leadId, 'step');
    const res = await apiFetch(`/api/leads/${leadId}`, { method: 'PATCH', body: JSON.stringify(leadPayload(body)) });
    if (!res) throw new Error('Не вдалося зберегти. Перевірте звʼязок і спробуйте ще раз.');
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) throw new Error(data.error || 'Не вдалося зберегти');
    clearStep();
    if (typeof showNotification === 'function') showNotification(successText, 'success');
    if (workspaceLeadId === Number(leadId)) await openLeadWorkspace(Number(leadId), { pushState: false });
    return data;
}

// L-08: save the "next step" text and deadline. Typed values stay in place on failure.
async function saveLeadNextAction(leadId) {
    if (!guardLeadWrite('планувати наступний крок') || leadWorkspaceSaving) return false;
    const textEl = document.getElementById('leadNextActionText');
    const atEl = document.getElementById('leadNextActionAt');
    const text = String(textEl?.value || '').trim();
    const atValue = String(atEl?.value || '').trim();
    if (!text) {
        showRequiredLeadField(textEl);
        return false;
    }
    const at = atValue ? new Date(atValue) : null;
    if (at && Number.isNaN(at.getTime())) {
        if (typeof showNotification === 'function') showNotification('Перевірте дату наступного кроку', 'warning');
        atEl?.focus();
        return false;
    }
    leadWorkspaceSaving = true;
    try {
        await patchLeadWorkspaceFields(leadId, { next_action: text, next_action_at: at ? at.toISOString() : null }, 'Наступний крок збережено');
        return true;
    } catch (err) {
        if (typeof showNotification === 'function') showNotification(err.message || 'Не вдалося зберегти наступний крок', 'error');
        return false;
    } finally {
        leadWorkspaceSaving = false;
    }
}

async function completeLeadNextAction(leadId) {
    if (!guardLeadWrite('планувати наступний крок') || leadWorkspaceSaving) return false;
    leadWorkspaceSaving = true;
    try {
        await patchLeadWorkspaceFields(leadId, { next_action: null, next_action_at: null }, 'Крок виконано. Заплануйте наступний.');
        return true;
    } catch (err) {
        if (typeof showNotification === 'function') showNotification(err.message || 'Не вдалося оновити наступний крок', 'error');
        return false;
    } finally {
        leadWorkspaceSaving = false;
    }
}

// L-08: quick note / call log. The text stays in the field when saving fails.
async function saveLeadQuickNote(leadId) {
    if (!guardLeadWrite('додавати нотатки до ліда') || leadWorkspaceSaving) return false;
    const textEl = document.getElementById('leadQuickNoteText');
    const typeEl = document.getElementById('leadQuickNoteType');
    const text = String(textEl?.value || '').trim();
    if (!text) {
        showRequiredLeadField(textEl);
        return false;
    }
    leadWorkspaceSaving = true;
    try {
        const key = leadDraftKey(leadId, 'note');
        const type = typeEl?.value === 'call' ? 'call' : 'note';
        let intent = leadQuickNoteIntents.get(key);
        if (!intent || intent.type !== type || intent.text !== text) {
            intent = { type, text, requestId: window.crypto.randomUUID() };
            leadQuickNoteIntents.set(key, intent);
        }
        const clearNote = leadDraftSaved(leadId, 'note');
        const res = await apiFetch(`/api/leads/${leadId}/interactions`, {
            method: 'POST',
            body: JSON.stringify(leadPayload(intent))
        });
        if (!res) throw new Error('Не вдалося зберегти нотатку. Текст залишено в полі.');
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.success !== true) throw new Error(data?.error || 'Не вдалося зберегти нотатку. Текст залишено в полі.');
        leadQuickNoteIntents.delete(key);
        clearNote();
        if (textEl && textEl.value.trim() === text) textEl.value = '';
        syncLeadQuickNoteButton();
        if (typeof showNotification === 'function') showNotification('Додано в історію ліда', 'success');
        if (workspaceLeadId === Number(leadId)) await openLeadWorkspace(Number(leadId), { pushState: false });
        return true;
    } catch (err) {
        if (typeof showNotification === 'function') showNotification(err.message || 'Не вдалося зберегти нотатку. Текст залишено в полі.', 'error');
        return false;
    } finally {
        leadWorkspaceSaving = false;
    }
}

// П7-25: success is shown only after the server explicitly confirmed the booking.
async function confirmLeadWorkspaceBooking(leadId, bookingId) {
    if (!guardLeadWrite('підтверджувати бронювання ліда')) return;
    if (!bookingId || leadWorkspaceSaving) return;
    leadWorkspaceSaving = true;
    try {
        const ok = typeof confirmModal === 'function'
            ? await confirmModal('Підтвердити попереднє бронювання?', { okText: 'Підтвердити', type: 'success' })
            : true;
        if (!ok) return;

        const res = await apiFetch(`/api/bookings/${encodeURIComponent(bookingId)}/confirm`, {
            method: 'POST',
            body: JSON.stringify({ source: 'lead_workspace' })
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || data?.success !== true) {
            if (typeof showNotification === 'function') showNotification(leadBookingConfirmError(data), 'error');
            return;
        }
        if (typeof showNotification === 'function') showNotification('Бронювання підтверджено', 'success');
    } catch (err) {
        console.error('Confirm workspace booking error', err);
        // apiFetch has already explained a 403.
        if (err?.status !== 403 && typeof showNotification === 'function') {
            showNotification('Відповіді від сервера немає. Перевірте статус бронювання, перш ніж повторювати.', 'error');
        }
        return;
    } finally {
        leadWorkspaceSaving = false;
    }
    await openLeadWorkspace(leadId, { pushState: false });
}

function leadBookingConfirmError(data) {
    if (data?.code === 'BANQUET_PACKAGE_OWNER_REQUIRES_ATOMIC_ENDPOINT') {
        return 'Бронювання не підтверджено: воно входить до банкету. Підтвердьте банкет у розкладі.';
    }
    const reason = typeof data?.error === 'string' && /[а-яіїєґ]/i.test(data.error) ? `: ${data.error}` : '';
    return `Бронювання не підтверджено${reason || '. Оновіть картку й перевірте його статус.'}`;
}

function ensureLeadCustomerLinkModal() {
    let modal = document.getElementById('leadCustomerLinkModal');
    if (modal) return modal;

    modal = document.createElement('div');
    modal.id = 'leadCustomerLinkModal';
    modal.className = 'lead-modal-overlay';
    modal.setAttribute('data-clarity-mask', 'true');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'leadCustomerLinkTitle');
    modal.innerHTML = `
        <div class="lead-modal lead-customer-link-modal">
            <h2 id="leadCustomerLinkTitle">Привʼязати клієнта</h2>
            <p class="lead-customer-link-hint" id="leadCustomerLinkHint">Оберіть існуючого клієнта зі списку або створіть нового з даних ліда.</p>
            <div class="form-group">
                <label for="leadCustomerSearch">Пошук клієнта</label>
                <input type="search" id="leadCustomerSearch" placeholder="Імʼя, телефон або Instagram" autocomplete="off">
            </div>
            <div class="form-group">
                <label for="leadCustomerSelect">Існуючий клієнт</label>
                <select id="leadCustomerSelect">
                    <option value="">Почніть пошук клієнта</option>
                </select>
            </div>
            <div class="lead-customer-link-preview is-empty" id="leadCustomerLinkPreview">Клієнта ще не вибрано.</div>
            <div class="modal-btns">
                <button type="button" class="btn-cancel" id="leadCustomerLinkCancel">Скасувати</button>
                <button type="button" class="btn-cancel" id="leadCustomerCreateNew">Створити нового з ліда</button>
                <button type="button" class="btn-save" id="leadCustomerLinkSubmit" disabled>Привʼязати існуючого</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);

    modal.addEventListener('click', (event) => {
        if (event.target === modal) closeLeadCustomerLinkModal();
    });
    modal.querySelector('#leadCustomerLinkCancel')?.addEventListener('click', closeLeadCustomerLinkModal);
    modal.querySelector('#leadCustomerCreateNew')?.addEventListener('click', submitLeadCustomerCreateNew);
    modal.querySelector('#leadCustomerLinkSubmit')?.addEventListener('click', submitLeadCustomerLinkExisting);
    modal.querySelector('#leadCustomerSelect')?.addEventListener('change', renderLeadCustomerLinkPreview);
    modal.querySelector('#leadCustomerSearch')?.addEventListener('input', (event) => {
        clearTimeout(leadCustomerLinkState.searchTimer);
        leadCustomerLinkState.searchSeq += 1;
        modal.querySelector('#leadCustomerSelect').innerHTML = '<option value="">Пошук клієнтів...</option>';
        renderLeadCustomerLinkPreview();
        leadCustomerLinkState.searchTimer = setTimeout(() => {
            loadLeadCustomerLinkOptions(event.target.value);
        }, 250);
    });

    return modal;
}

function normalizeLeadConversationOption(conversation, confidence = 'search') {
    const id = Number(conversation?.id || 0);
    if (!Number.isInteger(id) || id <= 0) return null;
    return {
        id,
        channel: conversation.channel || '',
        customerName: conversation.customerName || conversation.customer_name || conversation.customerPhone || conversation.customer_phone || '',
        lastMessageAt: conversation.lastMessageAt || conversation.last_message_at || null,
        lastMessage: conversation.lastMessage || conversation.last_message || '',
        status: conversation.status || '',
        confidence
    };
}

function mergeLeadConversationOptions(conversations, confidence = 'search') {
    const byId = new Map(leadConversationLinkState.options.map(item => [item.id, item]));
    (conversations || []).map(item => normalizeLeadConversationOption(item, confidence)).filter(Boolean).forEach(item => {
        const existing = byId.get(item.id);
        byId.set(item.id, existing?.confidence === 'suggested' ? existing : item);
    });
    leadConversationLinkState.options = Array.from(byId.values())
        .sort((a, b) => Number(b.lastMessageAt ? new Date(b.lastMessageAt) : 0) - Number(a.lastMessageAt ? new Date(a.lastMessageAt) : 0));
}

function leadConversationOptionLabel(conversation) {
    const parts = [
        leadConversationDisplayName(conversation),
        leadConversationChannelLabel(conversation),
        conversation.lastMessageAt ? `активність ${workspaceDateTime(conversation.lastMessageAt)}` : null,
        conversation.confidence === 'suggested' ? 'непідтверджений збіг' : null
    ].filter(Boolean);
    return parts.join(' · ');
}

function ensureLeadConversationLinkModal() {
    let modal = document.getElementById('leadConversationLinkModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'leadConversationLinkModal';
    modal.className = 'lead-modal-overlay hidden';
    modal.setAttribute('data-clarity-mask', 'true');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'leadConversationLinkTitle');
    modal.innerHTML = `
        <div class="lead-modal lead-customer-link-modal">
            <h2 id="leadConversationLinkTitle">Прив’язати діалог</h2>
            <p class="lead-customer-link-hint" id="leadConversationLinkHint">Оберіть діалог свідомо. Можливі збіги не стають підтвердженими без цієї дії.</p>
            <div class="form-group">
                <label for="leadConversationSearch">Пошук діалогів</label>
                <input type="search" id="leadConversationSearch" placeholder="Ім’я, номер або текст розмови" autocomplete="off">
            </div>
            <div class="form-group">
                <label for="leadConversationSelect">Діалог</label>
                <select id="leadConversationSelect" aria-describedby="leadConversationLinkPreview">
                    <option value="">Завантаження діалогів...</option>
                </select>
            </div>
            <div class="lead-customer-link-preview is-empty" id="leadConversationLinkPreview" role="status">Діалог ще не вибрано.</div>
            <div class="modal-btns">
                <button type="button" class="btn-cancel" id="leadConversationLinkCancel">Скасувати</button>
                <button type="button" class="btn-save" id="leadConversationLinkSubmit" disabled>Прив’язати діалог</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener('click', event => {
        if (event.target === modal) closeLeadConversationLinkDialog();
    });
    modal.querySelector('#leadConversationLinkCancel')?.addEventListener('click', closeLeadConversationLinkDialog);
    modal.querySelector('#leadConversationLinkSubmit')?.addEventListener('click', submitLeadConversationLink);
    modal.querySelector('#leadConversationSelect')?.addEventListener('change', renderLeadConversationLinkPreview);
    modal.querySelector('#leadConversationSearch')?.addEventListener('input', event => {
        clearTimeout(leadConversationLinkState.searchTimer);
        leadConversationLinkState.searchSeq += 1;
        modal.querySelector('#leadConversationSelect').innerHTML = '<option value="">Пошук діалогів...</option>';
        renderLeadConversationLinkPreview();
        leadConversationLinkState.searchTimer = setTimeout(() => loadLeadConversationLinkOptions(event.target.value), 300);
    });
    leadConversationLinkState.modal = modal;
    return modal;
}

function renderLeadConversationLinkOptions(selectedId = '') {
    const select = document.getElementById('leadConversationSelect');
    if (!select) return;
    const options = leadConversationLinkState.options;
    if (!options.length) {
        const query = document.getElementById('leadConversationSearch')?.value.trim();
        select.innerHTML = query ? '<option value="">Нічого не знайдено</option>' : '<option value="">Введіть запит для пошуку</option>';
        renderLeadConversationLinkPreview();
        return;
    }
    select.innerHTML = '<option value="">Оберіть діалог</option>' + options.map(conversation =>
        `<option value="${conversation.id}"${String(conversation.id) === String(selectedId) ? ' selected' : ''}>${escapeHtml(leadConversationOptionLabel(conversation))}</option>`
    ).join('');
    renderLeadConversationLinkPreview();
}

function renderLeadConversationLinkPreview() {
    const preview = document.getElementById('leadConversationLinkPreview');
    const select = document.getElementById('leadConversationSelect');
    if (!preview || !select) return;
    const conversation = leadConversationLinkState.options.find(item => item.id === Number(select.value || 0));
    const submit = document.getElementById('leadConversationLinkSubmit');
    if (submit) submit.disabled = !conversation || leadConversationLinkState.actionInFlight;
    if (!conversation) {
        preview.className = 'lead-customer-link-preview is-empty';
        preview.textContent = 'Діалог ще не вибрано.';
        return;
    }
    preview.className = 'lead-customer-link-preview';
    preview.innerHTML = `<strong>${escapeHtml(leadConversationDisplayName(conversation))}</strong><span>${escapeHtml(leadConversationChannelLabel(conversation))}${conversation.lastMessageAt ? ' · ' + escapeHtml(workspaceDateTime(conversation.lastMessageAt)) : ''}${conversation.confidence === 'suggested' ? ' · непідтверджений збіг' : ''}</span>`;
}

async function loadLeadConversationLinkOptions(query = '') {
    const select = document.getElementById('leadConversationSelect');
    const leadId = leadConversationLinkState.leadId;
    const requestSeq = ++leadConversationLinkState.searchSeq;
    if (!select || !leadId) return;
    const trimmed = String(query || '').trim();
    if (!trimmed) {
        leadConversationLinkState.options = leadConversationLinkState.options.filter(item => item.confidence === 'suggested');
        renderLeadConversationLinkOptions();
        return;
    }
    select.innerHTML = '<option value="">Пошук діалогів...</option>';
    renderLeadConversationLinkPreview();
    try {
        const params = new URLSearchParams({ search: trimmed, limit: '20' });
        const res = await apiFetch(leadOmniApiUrl(`/api/omni/conversations?${params}`));
        const data = res ? await res.json() : null;
        if (requestSeq !== leadConversationLinkState.searchSeq || leadId !== leadConversationLinkState.leadId) return;
        if (!res?.ok || !data?.success) throw new Error(data?.error || 'Не вдалося знайти діалоги');
        const conversations = data?.data?.conversations || [];
        leadConversationLinkState.options = leadConversationLinkState.options.filter(item => item.confidence === 'suggested');
        mergeLeadConversationOptions(conversations);
        renderLeadConversationLinkOptions();
    } catch (error) {
        if (requestSeq !== leadConversationLinkState.searchSeq) return;
        select.innerHTML = '<option value="">Помилка пошуку діалогів</option>';
        if (typeof showNotification === 'function') showNotification(error.message || 'Не вдалося знайти діалоги', 'error');
    }
}

function closeLeadConversationLinkDialog() {
    clearTimeout(leadConversationLinkState.searchTimer);
    leadConversationLinkState.searchSeq += 1;
    const modal = document.getElementById('leadConversationLinkModal');
    if (modal && typeof closeModal === 'function') closeModal(modal, { hide: el => el.classList.remove('active') });
    else modal?.classList.remove('active');
}

async function openLeadConversationLinkDialog(leadId, suggestedConversationId = null) {
    if (!guardLeadWrite('прив’язувати діалог до ліда')) return;
    const workspace = currentWorkspaceData?.lead?.id === Number(leadId) ? currentWorkspaceData : null;
    if (!workspace) return;
    const modal = ensureLeadConversationLinkModal();
    leadConversationLinkState.leadId = Number(leadId);
    leadConversationLinkState.workspaceSeq = workspaceRequestSeq;
    leadConversationLinkState.options = [];
    leadConversationLinkState.actionInFlight = false;
    const suggestions = workspace.conversationContext?.suggestions || [];
    mergeLeadConversationOptions(suggestions, 'suggested');
    const input = modal.querySelector('#leadConversationSearch');
    const hint = modal.querySelector('#leadConversationLinkHint');
    if (hint) hint.textContent = suggestions.length
        ? 'Можливі збіги позначені окремо. Перевірте канал і клієнта перед підтвердженням зв’язку.'
        : 'Знайдіть діалог і підтвердьте зв’язок лише після перевірки менеджером.';
    if (input) input.value = '';
    renderLeadConversationLinkOptions(suggestedConversationId || '');
    if (typeof openModal === 'function') {
        openModal(modal, document.activeElement, {
            show: el => el.classList.remove('hidden') || el.classList.add('active'),
            hide: el => el.classList.remove('active'),
            initialFocus: '#leadConversationSearch',
            onRequestClose: closeLeadConversationLinkDialog
        });
    } else {
        modal.classList.add('active');
        setTimeout(() => input?.focus(), 0);
    }
}

async function submitLeadConversationLink() {
    if (leadConversationLinkState.actionInFlight) return;
    const select = document.getElementById('leadConversationSelect');
    const conversationId = Number(select?.value || 0);
    const leadId = leadConversationLinkState.leadId;
    if (!Number.isInteger(conversationId) || conversationId <= 0) {
        if (typeof showNotification === 'function') showNotification('Оберіть діалог зі списку', 'error');
        select?.focus();
        return;
    }
    leadConversationLinkState.actionInFlight = true;
    const submit = document.getElementById('leadConversationLinkSubmit');
    if (submit) submit.disabled = true;
    try {
        const res = await apiFetch(`/api/leads/${leadId}/conversation-links`, {
            method: 'POST',
            body: JSON.stringify(leadPayload({ conversationId }))
        });
        const data = res ? await res.json() : null;
        if (!res?.ok || !data?.success) throw new Error(data?.error || 'Не вдалося прив’язати діалог');
        closeLeadConversationLinkDialog();
        if (typeof showNotification === 'function') showNotification('Діалог підтверджено для цього ліда.', 'success');
        if (workspaceLeadId === leadId && leadConversationLinkState.workspaceSeq === workspaceRequestSeq) {
            await openLeadWorkspace(leadId, { pushState: false });
        }
    } catch (error) {
        if (typeof showNotification === 'function') showNotification(error.message || 'Не вдалося прив’язати діалог', 'error');
    } finally {
        leadConversationLinkState.actionInFlight = false;
        renderLeadConversationLinkPreview();
    }
}

async function makeLeadConversationPrimary(leadId, conversationId) {
    const actionKey = `${leadId}:${conversationId}`;
    if (leadConversationLinkState.actionInFlight) return;
    leadConversationLinkState.actionInFlight = true;
    try {
        const res = await apiFetch(`/api/leads/${leadId}/conversation-links/${conversationId}/make-primary`, {
            method: 'POST',
            body: JSON.stringify(leadPayload({}))
        });
        const data = res ? await res.json() : null;
        if (!res?.ok || !data?.success) throw new Error(data?.error || 'Не вдалося змінити основний діалог');
        if (typeof showNotification === 'function') showNotification('Основний діалог оновлено. Джерело ліда не змінено.', 'success');
        if (workspaceLeadId === Number(leadId)) await openLeadWorkspace(leadId, { pushState: false });
    } catch (error) {
        console.error('Make lead conversation primary error', actionKey, error);
        if (typeof showNotification === 'function') showNotification(error.message || 'Не вдалося змінити основний діалог', 'error');
    } finally {
        leadConversationLinkState.actionInFlight = false;
    }
}

function normalizeLeadCustomerOption(customer) {
    if (!customer || !customer.id) return null;
    return {
        id: Number(customer.id),
        businessContext: customer.businessContext || customer.business_context || '',
        name: customer.name || customer.clientName || `Клієнт #${customer.id}`,
        phone: customer.phone || '',
        instagram: customer.instagram || '',
        socialIdentities: Array.isArray(customer.socialIdentities)
            ? customer.socialIdentities
            : (Array.isArray(customer.social_identities) ? customer.social_identities : []),
        childName: customer.childName || customer.child_name || '',
        children: Array.isArray(customer.children) ? customer.children : [],
        source: customer.source || '',
        totalBookings: Number(customer.totalBookings ?? customer.total_bookings ?? 0) || 0
    };
}

function leadCustomerSearchSeed(workspace) {
    const lead = workspace?.lead || {};
    const customer = workspace?.customer || {};
    return lead.phone || customer.phone || lead.clientName || lead.client_name || customer.name || '';
}

function mergeLeadCustomerOptions(customers) {
    const seen = new Set();
    leadCustomerLinkState.customers = (customers || [])
        .map(normalizeLeadCustomerOption)
        .filter(Boolean)
        .filter(customer => {
            if (seen.has(customer.id)) return false;
            seen.add(customer.id);
            return true;
        });
}

function renderLeadCustomerLinkOptions(selectedId = '') {
    const select = document.getElementById('leadCustomerSelect');
    if (!select) return;
    const customers = leadCustomerLinkState.customers;
    const visitLabel = isMaysternyaLeadContext() ? 'сес.' : 'віз.';
    if (!customers.length) {
        select.innerHTML = '<option value="">Нічого не знайдено</option>';
        renderLeadCustomerLinkPreview();
        return;
    }
    select.innerHTML = '<option value="">Оберіть існуючого клієнта</option>' + customers.map(customer => {
        const meta = [
            customer.phone,
            customer.instagram ? '@' + String(customer.instagram).replace(/^@+/, '') : '',
            customer.totalBookings ? `${customer.totalBookings} ${visitLabel}` : ''
        ].filter(Boolean).join(' · ');
        const label = `${customer.name}${meta ? ' · ' + meta : ''}`;
        return `<option value="${customer.id}"${String(customer.id) === String(selectedId) ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    }).join('');
    renderLeadCustomerLinkPreview();
}

function renderLeadCustomerLinkPreview() {
    const preview = document.getElementById('leadCustomerLinkPreview');
    const select = document.getElementById('leadCustomerSelect');
    if (!preview || !select) return;
    const selectedId = Number(select.value || 0);
    const customer = leadCustomerLinkState.customers.find(item => item.id === selectedId);
    const submit = document.getElementById('leadCustomerLinkSubmit');
    if (submit) submit.disabled = !customer;
    if (!customer) {
        preview.className = 'lead-customer-link-preview is-empty';
        preview.textContent = leadCustomerLinkState.customers.length
            ? 'Оберіть клієнта зі списку.' : 'Змініть запит або створіть нового клієнта окремою дією.';
        return;
    }
    preview.className = 'lead-customer-link-preview';
    preview.innerHTML = `
        <strong>${escapeHtml(customer.name)}</strong>
        <span>${customer.phone ? escapeHtml(customer.phone) : 'Без телефону'}${customer.instagram ? ' · @' + escapeHtml(String(customer.instagram).replace(/^@+/, '')) : ''}${customer.totalBookings ? ' · ' + escapeHtml(customer.totalBookings) + ' ' + escapeHtml(isMaysternyaLeadContext() ? 'сес.' : 'віз.') : ''}</span>
    `;
}

async function loadLeadCustomerLinkOptions(query, initial = false) {
    const requestSeq = ++leadCustomerLinkState.searchSeq;
    const select = document.getElementById('leadCustomerSelect');
    const trimmed = String(query || '').trim();
    if (!select) return;
    if (trimmed.length < 2) {
        const workspace = currentWorkspaceData?.lead?.id === leadCustomerLinkState.leadId ? currentWorkspaceData : null;
        const current = normalizeLeadCustomerOption(workspace?.customer);
        mergeLeadCustomerOptions(current ? [current] : []);
        renderLeadCustomerLinkOptions(initial ? current?.id : '');
        return;
    }

    select.innerHTML = '<option value="">Пошук клієнтів...</option>';
    renderLeadCustomerLinkPreview();
    try {
        const customers = await apiFetch(`/api/customers/search?q=${encodeURIComponent(trimmed)}`)
            .then(res => {
                if (!res?.ok) throw new Error(`Customer search failed: ${res?.status || 'offline'}`);
                return res.json();
            });
        if (requestSeq !== leadCustomerLinkState.searchSeq) return;
        const workspace = currentWorkspaceData?.lead?.id === leadCustomerLinkState.leadId ? currentWorkspaceData : null;
        const current = normalizeLeadCustomerOption(workspace?.customer);
        const stillInitialSearch = initial && trimmed === String(leadCustomerSearchSeed(workspace) || '').trim();
        mergeLeadCustomerOptions([current, ...(Array.isArray(customers) ? customers : [])].filter(Boolean));
        renderLeadCustomerLinkOptions(stillInitialSearch ? (current?.id || '') : '');
    } catch (err) {
        if (requestSeq !== leadCustomerLinkState.searchSeq) return;
        console.error('Lead customer search error', err);
        select.innerHTML = '<option value="">Помилка пошуку клієнтів</option>';
        if (typeof showNotification === 'function') showNotification('Не вдалося завантажити список клієнтів', 'error');
    }
}

async function linkWorkspaceLeadCustomer(leadId) {
    if (!guardLeadWrite('привʼязувати клієнта до ліда')) return;
    const workspace = currentWorkspaceData?.lead?.id === leadId ? currentWorkspaceData : null;
    const modal = ensureLeadCustomerLinkModal();
    leadCustomerLinkState.leadId = leadId;
    leadCustomerLinkState.customers = [];

    const lead = workspace?.lead || {};
    const hint = modal.querySelector('#leadCustomerLinkHint');
    const title = modal.querySelector('#leadCustomerLinkTitle');
    const input = modal.querySelector('#leadCustomerSearch');
    const current = normalizeLeadCustomerOption(workspace?.customer);
    const seed = leadCustomerSearchSeed(workspace);
    if (title) title.textContent = isMaysternyaLeadContext() ? 'Привʼязати клієнта Майстерні' : 'Привʼязати клієнта';
    if (hint) {
        const leadLabel = lead.clientName || lead.client_name || `лід #${leadId}`;
        hint.textContent = isMaysternyaLeadContext()
            ? `Заявка: ${leadLabel}. Оберіть існуючого клієнта Майстерні або створіть нового з даних заявки.`
            : `Лід: ${leadLabel}. Оберіть існуючого клієнта зі списку або створіть нового з даних ліда.`;
    }
    if (input) input.value = seed;
    mergeLeadCustomerOptions(current ? [current] : []);
    renderLeadCustomerLinkOptions(current?.id || '');
    showLeadDialog(modal, { initialFocus: '#leadCustomerSearch', onRequestClose: () => closeLeadCustomerLinkModal() });
    await loadLeadCustomerLinkOptions(seed, true);
}

function closeLeadCustomerLinkModal() {
    leadCustomerLinkState.searchSeq += 1;
    clearTimeout(leadCustomerLinkState.searchTimer);
    const modal = document.getElementById('leadCustomerLinkModal');
    if (modal) hideLeadDialog(modal);
}

async function submitLeadCustomerLink(body, successText) {
    if (!guardLeadWrite('привʼязувати клієнта до ліда')) return;
    const leadId = leadCustomerLinkState.leadId;
    if (!leadId) return;
    try {
        const res = await apiFetch(`/api/leads/${leadId}/link-customer`, {
            method: 'POST',
            body: JSON.stringify(leadPayload(body))
        });
        if (!res) return;
        const data = await res.json();
        if (data.success) {
            const suggestionText = data.suggestions?.length ? ` Є ${data.suggestions.length} можливих дублікатів.` : '';
            closeLeadCustomerLinkModal();
            if (typeof showNotification === 'function') showNotification(successText + suggestionText, 'success');
            await openLeadWorkspace(leadId, { pushState: false });
        } else if (typeof showNotification === 'function') {
            showNotification(data.error || 'Не вдалося привʼязати клієнта', 'error');
        }
    } catch (err) {
        console.error('Link lead customer error', err);
        if (typeof showNotification === 'function') showNotification('Помилка привʼязки клієнта', 'error');
    }
}

async function submitLeadCustomerLinkExisting() {
    const select = document.getElementById('leadCustomerSelect');
    const customerId = Number(select?.value || 0);
    if (!Number.isInteger(customerId) || customerId <= 0) {
        if (typeof showNotification === 'function') showNotification('Оберіть існуючого клієнта зі списку', 'error');
        select?.focus();
        return;
    }
    await submitLeadCustomerLink({ customerId }, 'Клієнта привʼязано до ліда.');
}

async function submitLeadCustomerCreateNew() {
    const ok = await confirmLeadUiAction('Створити нового клієнта з даних цього ліда?', {
        okText: 'Створити і привʼязати',
        type: 'success'
    });
    if (!ok) return;
    await submitLeadCustomerLink({ createNew: true }, 'Нового клієнта створено і привʼязано до ліда.');
}

// L-09: a cancelled loss puts the workspace stage selector back.
function syncWorkspaceStageSelect(leadId) {
    if (!leadId || Number(workspaceLeadId) !== Number(leadId)) return;
    const stage = currentWorkspaceData?.lead?.pipelineStage || 'new';
    const select = document.querySelector('#leadWorkspaceBody .workspace-stage-control select');
    if (select) select.value = stage;
}

async function moveLeadWorkspaceStage(leadId, stage) {
    if (!leadId || !stage) return;
    const updatedAt = leadUpdatedAtForStageMove(leadId);
    if (stage === 'lost') {
        showLostReasonModal(leadId, stage, { updated_at: updatedAt });
        return;
    }
    const saved = await updateLeadStage(leadId, stage, { updated_at: updatedAt });
    if (!saved) syncWorkspaceStageSelect(leadId);
}

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

window.openLeadWorkspace = openLeadWorkspace;
window.openLeadDetails = openLeadDetails;
window.setLeadWorkspaceTab = setLeadWorkspaceTab;
window.closeLeadWorkspace = closeLeadWorkspace;
window.createLeadWorkspaceCallbackTask = createLeadWorkspaceCallbackTask;
window.createLeadWorkspaceFollowUpTask = createLeadWorkspaceFollowUpTask;
window.completeLeadWorkspaceTask = completeLeadWorkspaceTask;
window.confirmLeadWorkspaceBooking = confirmLeadWorkspaceBooking;
window.saveLeadNextAction = saveLeadNextAction;
window.completeLeadNextAction = completeLeadNextAction;
window.saveLeadQuickNote = saveLeadQuickNote;
window.openLeadCustomerCard = openLeadCustomerCard;
window.createLeadCustomerCard = createLeadCustomerCard;
window.openLeadConversationLinkDialog = openLeadConversationLinkDialog;
window.makeLeadConversationPrimary = makeLeadConversationPrimary;
window.linkWorkspaceLeadCustomer = linkWorkspaceLeadCustomer;
window.closeLeadCustomerLinkModal = closeLeadCustomerLinkModal;
window.moveLeadWorkspaceStage = moveLeadWorkspaceStage;
window.setLeadQueue = setLeadQueue;
window.showKanbanLeadTypeMenu = showKanbanLeadTypeMenu;
window.updateLeadTypeFromKanbanSelect = updateLeadTypeFromKanbanSelect;
window.closeQualityCategoryModal = closeQualityCategoryModal;
window.openLeadLossReport = openLeadLossReport;
window.closeLostReasonModal = closeLostReasonModal;
window.LEAD_BOOKING_CONVERSION_MODES = LEAD_BOOKING_CONVERSION_MODES;
window.convertLeadToBookingMode = convertLeadToBookingMode;
