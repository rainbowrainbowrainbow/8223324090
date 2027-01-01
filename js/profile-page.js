/**
 * profile-page.js — employee profile: My Day, control, results, salary, work base, settings.
 */

// ==========================================
// STATE
// ==========================================
let profileData = null;
let myNotes = [];
let currentUserId = null;
let isOwnProfile = true;
let activeTab = '';
let profileTabRequestSeq = 0;
let initialHrReminderLinkPending = false;
const profileResourceStates = new Map();
let activeProfessionKey = null;
// One tab for the month; its sections load and fail separately.
const PROFILE_EMPLOYEE_TABS = { salary: 'Мій місяць' };
const PROFILE_EMPLOYEE_SECTIONS = { salary: 'Зарплата', results: 'Результати' };
const profileEmployeeMonthState = {};
let profileMaterialsState = {
    key: null,
    loading: false,
    loaded: false,
    articles: [],
    error: ''
};
let myCabinetData = null;
let myCabinetLoadError = '';
let myCabinetLoadState = 'idle';
let cabinetProjectionLatest = null;
let profileControlTasks = null;
let profileControlView = 'control';
let profileControlTotal = null;
let profileControlCountFailedScope = null;
let profileControlSeenPending = false;
let myTasksSegment = 'all';
let cabinetProjectionRequestSequence = 0;
const cabinetProjectionInFlightByPath = new Map();
let cabinetProjectionRecent = { path: '', at: 0, data: null };
// js/profile-projection-sync.js is loaded before this file; the no-op fallback only serves
// non-browser harnesses that evaluate this file alone.
const profileProjectionSync = window.ProfileProjectionSync || {
    createMutationLedger: () => ({ current: () => 0, recordDone() {}, recordReopened() {}, doneSince: () => [], hasChangedSince: () => false }),
    shouldJoinInFlight: (options, hasInFlight) => Boolean(hasInFlight) && options?.force !== true,
    createCompletionGate: () => ({ begin() {}, finish: () => true, abort: () => false, pending: () => 0 })
};
const cabinetMutationLedger = profileProjectionSync.createMutationLedger();
const cabinetCompletionGate = profileProjectionSync.createCompletionGate();
const CABINET_PROJECTION_RECENT_REUSE_MS = 2500;
let cabinetCreateDuePreset = 'today';
let completedDashboardShowAll = false;
let completedDashboardExpanded = false;
let completedDashboardTab = 'today';
let completedDashboardVisibleCount = 5;
let completedDashboardHistoryVisibleCount = 5;
let completedDashboardHistoryState = {
    scopeKey: '',
    items: [],
    nextCursor: '',
    hasMore: false,
    loading: false,
    error: '',
    requestSeq: 0,
    total: 0,
    limit: 36,
    initialized: false
};
let cabinetCreatePriority = 'normal';
let cabinetTaskComposerExpanded = false;
let cabinetCreateContext = null;
let cabinetLeadCollaboration = null;
let cabinetCreateAssignment = null;
let myDayUndatedOpen = false;
// Overdue and future show their first cards; «Показати всі» opens the rest (MD-02).
const MY_DAY_COLLAPSED_LIMIT = 5;
const myDayExpandedBuckets = new Set();
let cabinetTaskSoundSettings = { enabled: true, volume: 0.4, theme: 'subtle' };
let cabinetSnoozeOutsideBound = false;
let cabinetTaskDragDropBound = false;
let cabinetTaskDragState = null;
let cabinetUndoToastTimer = null;
let cabinetProjectionRefreshTimer = null;
let profileSecurityData = null;
let profileControlLinkBound = false;
let profileTelegramAnchorDone = false;
let lastCabinetCreatedTaskId = null;
let cabinetTaskCreatePending = false;
let cabinetTaskCreateAttempt = null;
const CABINET_TASK_PLAIN_TITLE_MAX_LENGTH = 180;
const CABINET_TASK_CREATE_UNKNOWN_TTL_MS = 2 * 60 * 1000;
const CABINET_TASK_CREATE_IDEMPOTENCY_STORAGE_KEY = 'eventGenix.myDay.directCreate.pending.v1';

function notifyTaskWidgetsChanged(detail = {}) {
    const payload = { source: 'profile_my_cabinet', ...detail };
    if (window.TaskUiShared?.TaskMutationSync?.emit) return window.TaskUiShared.TaskMutationSync.emit(payload);
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return null;
    window.dispatchEvent(new CustomEvent('crm:tasks-updated', { detail: payload }));
    return payload;
}

function normalizeCabinetTaskSoundSettings(input = {}) {
    const volume = Math.max(0, Math.min(1, Number(input.task_sound_volume ?? input.taskSoundVolume ?? input.volume ?? 0.4) || 0));
    const theme = String(input.task_sound_theme ?? input.taskSoundTheme ?? input.theme ?? 'subtle').trim();
    return {
        enabled: input.task_sound_enabled !== undefined ? Boolean(input.task_sound_enabled)
            : input.taskSoundEnabled !== undefined ? Boolean(input.taskSoundEnabled)
                : input.enabled !== undefined ? Boolean(input.enabled)
                    : true,
        volume,
        theme: CABINET_TASK_SOUND_THEMES.some(item => item.value === theme) ? theme : 'subtle'
    };
}

function applyCabinetTaskSoundPreferences(preferences = {}) {
    cabinetTaskSoundSettings = normalizeCabinetTaskSoundSettings(preferences);
    window.SoundEngine?.configureTask?.(cabinetTaskSoundSettings);
}

const CABINET_TASK_CATEGORIES = [
    ['admin', 'Адмін'],
    ['event', 'Івент'],
    ['purchase', 'Закупівлі'],
    ['orders', 'Замовлення'],
    ['operational', 'Операційні'],
    ['maintenance', 'Технічні'],
    ['trampoline', 'Батути'],
    ['personal', 'Особисті'],
    ['improvement', 'Покращення'],
    ['repair', 'Ремонт'],
    ['checklist', 'Чек-лісти']
];

const CABINET_TASK_PRIORITIES = window.TaskUiShared?.TASK_PRIORITY_OPTIONS || [
    { value: 'urgent', label: 'Терміново', hint: 'Піднімає задачу вгору і створює нагадування без руху' },
    { value: 'high', label: 'Високий', hint: 'Вище звичайних задач' },
    { value: 'normal', label: 'Звичайний', hint: 'Стандартний пріоритет' },
    { value: 'low', label: 'Низький', hint: 'Можна виконати пізніше' }
];
const CABINET_TASK_PRIORITY_VALUES = window.TaskUiShared?.TASK_PRIORITY_VALUES || CABINET_TASK_PRIORITIES.map(item => item.value);

const CABINET_DUE_PRESETS = [
    { value: 'today', label: 'Сьогодні' },
    { value: 'tomorrow', label: 'Завтра' },
    { value: 'day_after_tomorrow', label: 'Післязавтра' },
    { value: 'plus_3_days', label: '+3 дні' },
    { value: 'month_end', label: 'Кінець місяця' },
    { value: 'no_date', label: 'Без дати' },
    { value: 'custom', label: 'Інша дата' }
];
const CABINET_DUE_PRESET_VALUES = CABINET_DUE_PRESETS.map(item => item.value);
const CABINET_DUE_PRESET_ALIASES = {
    day_after: 'day_after_tomorrow'
};
const expandedCabinetMyDayTaskIds = new Set();
let myDayLinkedDate = null;
let pendingMyDayPeriod = null;

const CABINET_TASK_SOUND_THEMES = [
    { value: 'subtle', label: 'Мʼякий' },
    { value: 'classic', label: 'Класичний' },
    { value: 'rock', label: 'Рок' }
];

const CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT = 36;
const CABINET_COMPLETION_ROWS_INITIAL = 5;
const CABINET_COMPLETION_ROWS_BATCH = 5;

// ==========================================
// UTILITIES
// ==========================================

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatDate(d) {
    if (!d) return '';
    const dt = new Date(d);
    return Number.isNaN(dt.getTime()) ? 'Invalid Date' : profileDateFormatter.format(dt);
}

const profileDateFormatter = new Intl.DateTimeFormat('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' });
const cabinetKyivDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit'
});

function profileDateOffsetStr(days = 0) {
    // Kyiv calendar by the server clock, like the My Day columns (MD-14).
    return cabinetDateKeyOffset(days);
}

function profileFormatTime(value) {
    if (!value) return '';
    const dt = new Date(value);
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleString('uk-UA', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
}

function profileUser(data = profileData) {
    return data?.user || data || {};
}

function profileDisplayName(data = profileData) {
    const user = profileUser(data);
    return data?.displayName || user.displayName || user.name || user.username || data?.username || 'Користувач';
}

function profileUsername(data = profileData) {
    const user = profileUser(data);
    return user.username || data?.username || '';
}

function profileRole(data = profileData) {
    const user = profileUser(data);
    return user.role || data?.role || '';
}

function profileRoleLabel(role) {
    const labels = {
        creator: 'Творець',
        director: 'Директор',
        vice_director: 'Заступник директора',
        senior_manager: 'Старший менеджер',
        manager: 'Менеджер',
        admin: 'Адміністратор',
        hr: 'HR',
        accountant: 'Бухгалтер',
        animator: 'Аніматор',
        instructor: 'Інструктор батутів',
        trampoline_instructor: 'Інструктор батутів',
        senior_instructor: 'Адміністратор ігрових зон',
        maintenance: 'Технічний директор',
        technician: 'Технічний директор',
        cleaning: 'Прибиральник',
        cleaner: 'Прибиральник',
        barista: 'Бариста',
        bartender: 'Бариста',
        cook: 'Кухар',
        head_cook: 'Кухар',
        head_chef: 'Кухар',
        art_director: 'Арт-директор'
    };
    return labels[role] || (typeof ROLE_NAMES !== 'undefined' && ROLE_NAMES[role]) || role || 'Працівник';
}

function profileExtraRoles(data = profileData) {
    const user = profileUser(data);
    const baseRole = String(user.role || data?.role || '').trim();
    const roles = [];
    if (Array.isArray(user.extraRoles)) roles.push(...user.extraRoles);
    if (Array.isArray(user.extra_roles)) roles.push(...user.extra_roles);
    if (Array.isArray(user.roles)) roles.push(...user.roles.filter(role => role !== baseRole));
    return Array.from(new Set(roles.filter(Boolean).map(role => String(role).trim()).filter(role => role && role !== baseRole)));
}

function profileWorkingRoleState(data = profileData) {
    const user = profileUser(data);
    if (window.WorkingRole?.getState) return window.WorkingRole.getState(user);
    const baseRole = String(user.role || data?.role || '').trim();
    const extraRoles = profileExtraRoles(data);
    const activeRole = String(user.activeRole || user.workingRole || baseRole || '').trim();
    const availableRoles = Array.from(new Set([baseRole, ...extraRoles].filter(Boolean)));
    return {
        baseRole,
        realRole: baseRole,
        extraRoles,
        availableRoles,
        activeRole,
        workingRole: activeRole,
        effectiveRole: activeRole,
        isBaseActive: activeRole === baseRole,
        baseLabel: profileRoleLabel(baseRole),
        realLabel: profileRoleLabel(baseRole),
        activeLabel: profileRoleLabel(activeRole),
        workingLabel: profileRoleLabel(activeRole),
        effectiveLabel: profileRoleLabel(activeRole)
    };
}

function profileWorkingRoleOptions(state = profileWorkingRoleState()) {
    return Array.isArray(state.availableRoles) ? state.availableRoles.filter(Boolean) : [];
}

function renderProfileWorkingRoleControl(state = profileWorkingRoleState()) {
    const available = profileWorkingRoleOptions(state);
    const activeRole = state.activeRole || state.workingRole || state.baseRole || '';
    const baseRole = state.baseRole || state.realRole || '';
    const roleLabel = role => window.RoleShell?.getRoleLabel?.(role) || profileRoleLabel(role);
    const roleButtons = available.map(role => {
        const active = role === activeRole;
        return `<button type="button" class="profile-working-role-option ${active ? 'active' : ''}" data-profile-working-role="${escapeHtml(role)}" aria-pressed="${active ? 'true' : 'false'}">
                <b>${escapeHtml(roleLabel(role))}</b>
                <span>${role === baseRole ? 'Основна роль' : 'Додаткова роль'}</span>
            </button>`;
    }).join('');
    const previewNotice = state.previewRole
        ? `<p class="profile-working-role-preview-note">Зараз увімкнено перегляд як «${escapeHtml(state.previewLabel || profileRoleLabel(state.previewRole))}». Ваша робоча роль — «${escapeHtml(state.activeLabel || profileRoleLabel(activeRole))}».</p>`
        : '';
    return `
        <div id="profileWorkingRolePanel" class="profile-working-role-panel" hidden>
            <div class="profile-working-role-head">
                <h2>Робоча роль</h2>
                <button type="button" class="profile-working-role-close" data-profile-working-role-close aria-label="Закрити">×</button>
            </div>
            ${previewNotice}
            <div class="profile-working-role-options" role="list" aria-label="Доступні робочі ролі">${roleButtons}</div>
            ${!state.isBaseActive && baseRole ? '<button type="button" class="profile-working-role-reset" data-profile-working-role-reset>Повернутися до основної ролі</button>' : ''}
        </div>`;
}

const PROFILE_PROFESSION_GUIDES = {
    creator: {
        focus: 'Стратегія CRM, контроль системи, фінальні рішення і якість операцій.',
        responsibilities: ['Тримати фокус команди', 'Приймати фінальні рішення', 'Контролювати критичні алерти'],
        checklist: ['Перевірити критичні алерти', 'Подивитись задачі, що потребують рішення', 'Звірити ключові звіти та фінанси']
    },
    director: {
        focus: 'Операційне керування, пріоритети дня, відповідальність за результат команди.',
        responsibilities: ['Керувати денним фокусом', 'Знімати блокери', 'Контролювати якість виконання'],
        checklist: ['Перевірити задачі команди', 'Підтвердити ризикові рішення', 'Закрити прострочені блокери']
    },
    vice_director: {
        focus: 'Операційна підтримка директора, дисципліна процесів і контроль виконання.',
        responsibilities: ['Підтримувати операційний ритм', 'Контролювати дедлайни', 'Підхоплювати проблемні ділянки'],
        checklist: ['Перевірити сьогоднішні задачі', 'Оновити статуси проблемних процесів', 'Підготувати питання для директора']
    },
    senior_manager: {
        focus: 'Продажі, менеджери, ліди, якість комунікації та виконання плану.',
        responsibilities: ['Контролювати ліди', 'Допомагати менеджерам', 'Підтримувати якість CRM-воронки'],
        checklist: ['Відкрити гарячі ліди', 'Перевірити прострочені follow-up', 'Оновити статус ключових клієнтів']
    },
    manager: {
        focus: 'Клієнти, ліди, бронювання, follow-up і чистота CRM-карток.',
        responsibilities: ['Обробляти ліди', 'Вести клієнтів до бронювання', 'Фіксувати домовленості'],
        checklist: ['Перевірити нові ліди', 'Дотиснути відкриті follow-up', 'Оновити картки клієнтів після дзвінків']
    },
    admin: {
        focus: 'Зал, прийом гостей, зміни, касова дисципліна і операційні задачі дня.',
        responsibilities: ['Тримати зміну', 'Фіксувати операційні події', 'Передавати важливе наступній зміні'],
        checklist: ['Перевірити графік зміни', 'Закрити задачі залу', 'Передати критичні нотатки команді']
    },
    accountant: {
        focus: 'Фінанси, звіти, перевірка витрат/доходів і статуси закриття.',
        responsibilities: ['Перевіряти звіти', 'Підтверджувати фінансові записи', 'Контролювати розбіжності'],
        checklist: ['Відкрити звіти в обробці', 'Перевірити суми та категорії', 'Поставити статус затвердження']
    },
    hr: {
        focus: 'Команда, структура, вакансії, onboarding і кадрові процеси.',
        responsibilities: ['Вести кандидатів', 'Підтримувати структуру', 'Контролювати адаптацію'],
        checklist: ['Перевірити вакансії', 'Оновити кадрові задачі', 'Подивитись onboarding та резерв']
    },
    animator: {
        focus: 'Програми, взаємодія з дітьми, підготовка до подій і якість враження.',
        responsibilities: ['Готуватись до програм', 'Вести подію за сценарієм', 'Повідомляти про ризики'],
        checklist: ['Перевірити сьогоднішню програму', 'Підготувати реквізит', 'Передати результат після події']
    },
    instructor: {
        focus: 'Безпека зони, інструктаж, контроль правил і підтримка гостей.',
        responsibilities: ['Контролювати безпеку', 'Проводити інструктаж', 'Реагувати на порушення'],
        checklist: ['Перевірити зону перед зміною', 'Провести інструктаж', 'Зафіксувати інциденти або ризики']
    },
    art_director: {
        focus: 'Креатив, дизайни, шаблони, brand book і якість візуальних матеріалів.',
        responsibilities: ['Керувати креативними задачами', 'Підтримувати бренд', 'Готувати матеріали до публікації'],
        checklist: ['Перевірити активні дизайни', 'Оновити творчі задачі', 'Підготувати матеріали до погодження']
    },
    default: {
        focus: 'Персональний робочий контекст, задачі, зміни і чек-листи для вашої ролі.',
        responsibilities: ['Тримати задачі в актуальному статусі', 'Перевіряти зміну', 'Фіксувати важливі робочі дії'],
        checklist: ['Перевірити задачі на сьогодні', 'Оновити статуси', 'Переглянути наступну зміну']
    }
};

function normalizeProfileProfessionKey(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '_')
        .replace(/[^a-z0-9_:-]/g, '')
        .slice(0, 64);
}

function normalizeProfileProfessionList(value, exclude = []) {
    const source = Array.isArray(value)
        ? value
        : (typeof value === 'string'
            ? (() => {
                try {
                    const parsed = JSON.parse(value);
                    return Array.isArray(parsed) ? parsed : value.split(/[\n,;]+/);
                } catch {
                    return value.split(/[\n,;]+/);
                }
            })()
            : []);
    const blocked = new Set(exclude.map(normalizeProfileProfessionKey).filter(Boolean));
    const seen = new Set();
    const result = [];
    source.forEach(item => {
        const key = normalizeProfileProfessionKey(item);
        if (!key || blocked.has(key) || seen.has(key)) return;
        seen.add(key);
        result.push(key);
    });
    return result;
}

function profileProfessionCatalog() {
    return Array.isArray(profileData?.professionCatalog) ? profileData.professionCatalog : [];
}

function profileStaffProfile() {
    return profileData?.staffProfile || {};
}

// The "Genix Чат" app in its simplified view. Its CRM mode shows the same profile as the full CRM.
function isChatAppWindow() {
    return globalThis.CrmChatApp?.active === true && globalThis.CrmChatApp.crmMode !== true;
}

// Results and salary exist only for a user with exactly one active employee
// record; the server sends staffProfile only in that case.
function profileVisibleOwnTab(tab) {
    // The simplified app has My Day, the salary and the settings; the other sections stay in CRM mode.
    if (isChatAppWindow() && !['myday', 'salary', 'settings'].includes(tab)) return 'myday';
    return profileData && Object.hasOwn(PROFILE_EMPLOYEE_TABS, tab) && !profileData.staffProfile?.id ? 'myday' : tab;
}

function profileProfessionByKey(key) {
    const normalized = normalizeProfileProfessionKey(key);
    return profileProfessionCatalog().find(item => normalizeProfileProfessionKey(item.key) === normalized) || null;
}

function profilePrimaryProfessionKey() {
    const staff = profileStaffProfile();
    return normalizeProfileProfessionKey(staff.role_type || staff.roleType);
}

function profileSecondaryProfessionKeys() {
    const primary = profilePrimaryProfessionKey();
    const staff = profileStaffProfile();
    return normalizeProfileProfessionList([
        ...normalizeProfileProfessionList(staff.secondary_professions || staff.secondaryProfessions),
        ...(staff.professionAssignments || []).map(item => item.key)
    ], [primary]);
}

// The position is the main profession; the old free text only fills in when there is none.
function profilePositionLabel() {
    const key = profilePrimaryProfessionKey();
    // Same spelling as in HR and the schedule, whatever the catalog row says.
    if (key === 'pizzaiolo') return profileRoleLabel(key);
    if (key) return profileProfessionEntry(key).title;
    return String(profileStaffProfile().position || '').trim();
}

function profileProfessionEntry(key, options = {}) {
    const normalized = normalizeProfileProfessionKey(key) || 'default';
    const catalog = profileProfessionByKey(normalized);
    const guide = PROFILE_PROFESSION_GUIDES[normalized] || PROFILE_PROFESSION_GUIDES.default;
    const title = catalog?.title || (normalized === 'default' ? 'Професію не призначено' : profileRoleLabel(normalized));
    return {
        key: normalized,
        title,
        department: catalog?.department || '',
        shortInfo: catalog?.shortInfo || catalog?.short_info || guide.focus,
        responsibilities: Array.isArray(catalog?.responsibilities) && catalog.responsibilities.length
            ? catalog.responsibilities
            : guide.responsibilities,
        checklist: Array.isArray(catalog?.checklist) ? catalog.checklist : [],
        color: catalog?.color || '#10b981',
        assignment: profileStaffProfile().professionAssignments?.find(item => item.key === normalized) || null,
        primary: options.primary === true
    };
}

function profileProfessionEntries() {
    const primary = profilePrimaryProfessionKey();
    const keys = [primary, ...profileSecondaryProfessionKeys()].filter(Boolean);
    const unique = [];
    const seen = new Set();
    keys.forEach(key => {
        const normalized = normalizeProfileProfessionKey(key);
        if (!normalized || seen.has(normalized)) return;
        seen.add(normalized);
        unique.push(profileProfessionEntry(normalized, { primary: normalized === primary }));
    });
    return unique;
}

function profileProfessionKeys() {
    return profileProfessionEntries().map(entry => entry.key);
}

function ensureActiveProfessionKey() {
    const keys = profileProfessionKeys();
    if (!keys.length) {
        activeProfessionKey = 'default';
        return activeProfessionKey;
    }
    if (!activeProfessionKey || !keys.includes(normalizeProfileProfessionKey(activeProfessionKey))) {
        activeProfessionKey = keys[0];
    }
    return activeProfessionKey;
}

function profileActiveProfessionEntry() {
    const activeKey = ensureActiveProfessionKey();
    return profileProfessionEntries().find(entry => entry.key === activeKey)
        || profileProfessionEntries()[0]
        || profileProfessionEntry('default', { primary: true });
}

function profileTrainingRoleKey(key = ensureActiveProfessionKey()) {
    const normalized = normalizeProfileProfessionKey(key);
    const knownTrainingRoles = new Set(['animator', 'admin', 'manager']);
    if (knownTrainingRoles.has(normalized)) return normalized;
    if (/admin|reception|cashier|operator/.test(normalized)) return 'admin';
    if (/manager|director|creator|sales|lead/.test(normalized)) return 'manager';
    if (/animator|quest|host|show|photo|mk|pinata/.test(normalized)) return 'animator';
    return normalized || 'all';
}

// Old links keep working: ?tab=mytasks and ?tab=results.
function normalizeProfileTaskTab(tab) {
    return { mytasks: 'myday', results: 'salary' }[tab] || tab;
}

const PROFILE_OWN_TABS = ['myday', 'control', 'salary', 'workbase', 'settings'];

function normalizeProfileTab(tab) {
    const normalized = normalizeProfileTaskTab(tab);
    return PROFILE_OWN_TABS.includes(normalized) ? normalized : 'myday';
}

function focusProfileWorkBaseSection() {
    if (activeTab !== 'workbase') return;
    const hash = window.location.hash;
    if (!['#work-base-checklists', '#work-base-materials'].includes(hash)) return;
    window.requestAnimationFrame(() => {
        if (activeTab !== 'workbase' || window.location.hash !== hash) return;
        const section = document.getElementById(hash.slice(1));
        section?.focus({ preventScroll: true });
        section?.scrollIntoView({ block: 'start' });
    });
}

function applyProfilePeriodFromUrl() {
    if (activeTab !== 'myday') return;
    const period = new URLSearchParams(window.location.search).get('period');
    pendingMyDayPeriod = ['today', 'overdue', 'future'].includes(period) ? period : null;
}

function syncProfileTabToUrl(tab = activeTab, options = {}) {
    if (typeof window === 'undefined' || !window.history || !window.location) return;
    const normalized = normalizeProfileTab(tab) || 'myday';
    const params = new URLSearchParams(window.location.search || '');
    if (!isOwnProfile) params.delete('tab');
    else params.set('tab', normalized);
    if ((new URLSearchParams(window.location.search || '').get('tab') || '') !== normalized) {
        params.delete('open');
        params.delete('mode');
    }
    if (normalized !== 'myday') {
        params.delete('period');
        params.delete('date');
        if (normalized !== 'control') params.delete('open');
    }
    if (normalized !== 'control') params.delete('controlView');
    const query = params.toString();
    const hash = options.hash ?? window.location.hash;
    const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}${hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search || ''}${window.location.hash || ''}`;
    if (nextUrl === currentUrl) return;
    const method = options.replace ? 'replaceState' : 'pushState';
    window.history[method]?.({ profileTab: normalized }, '', nextUrl);
}

function profileTaskDialogTab(tab = activeTab) {
    return tab === 'myday' || tab === 'control';
}

function applyProfileControlViewFromUrl() {
    const view = new URLSearchParams(window.location.search || '').get('controlView');
    profileControlView = view === 'completed' ? 'controlCompleted' : 'control';
}

function isProfileTaskProjectionTab(tab = activeTab) {
    return normalizeProfileTaskTab(tab) === 'myday';
}

function renderProfilePrimaryTab(tab, label) {
    const active = activeTab === tab;
    return `<button type="button" class="profile-primary-tab${active ? ' active' : ''}" data-profile-tab="${tab}" onclick="switchTab('${tab}')"${active ? ' aria-current="page"' : ''}>${escapeHtml(label)}</button>`;
}

function profileInitial(data = profileData) {
    return profileDisplayName(data).trim().charAt(0).toUpperCase() || '?';
}

const PROFILE_AVATAR_COLORS = ['#f59e0b', '#10b981', '#0ea5e9', '#6366f1', '#8b5cf6', '#ec4899', '#ef4444', '#64748b'];
// PRF-07: screen readers announce the colour by name, not by its code.
const PROFILE_AVATAR_COLOR_NAMES = ['Бурштиновий', 'Смарагдовий', 'Блакитний', 'Індиго', 'Фіолетовий', 'Рожевий', 'Червоний', 'Сірий'];

function profileAvatarPhotoUrl(data = profileData) {
    const user = profileUser(data);
    return user.avatarUrl || user.avatar_url || data?.avatarUrl || data?.avatar_url || '';
}

function profileCurrentUserSnapshot() {
    const appUser = (typeof AppState !== 'undefined' && AppState.currentUser) ? AppState.currentUser : {};
    let savedUser = {};
    try {
        const key = (typeof CONFIG !== 'undefined' && CONFIG.STORAGE?.CURRENT_USER) ? CONFIG.STORAGE.CURRENT_USER : 'pzp_current_user';
        savedUser = JSON.parse(localStorage.getItem(key) || '{}') || {};
    } catch {}
    return { ...savedUser, ...appUser };
}

function profileAvatarData(data = profileData) {
    const user = profileUser(data);
    const url = profileAvatarPhotoUrl(data);
    return {
        url,
        emoji: user.avatarEmoji || user.avatar_emoji || data?.avatarEmoji || data?.avatar_emoji || '',
        color: user.avatarColor || user.avatar_color || data?.avatarColor || data?.avatar_color || '#f59e0b',
        initial: profileInitial(data)
    };
}

function renderProfileAvatarVisual(className = 'profile-work-avatar', data = profileData, attrs = '') {
    const avatar = profileAvatarData(data);
    const style = avatar.color ? ` style="background:${escapeHtml(avatar.color)}"` : '';
    if (avatar.url) {
        return `<div class="${className}"${attrs}><img src="${escapeHtml(avatar.url)}" alt=""></div>`;
    }
    return `<div class="${className}"${style}${attrs}>${escapeHtml(avatar.initial)}</div>`;
}

function syncOwnProfileAvatarSession(data = profileData) {
    if (!isOwnProfile || !data?.user) return data;
    const sessionUser = profileCurrentUserSnapshot();
    const serverUser = data.user || {};
    data.user = {
        ...sessionUser,
        ...serverUser,
        id: serverUser.id || sessionUser.id || currentUserId || null
    };
    return data;
}

// ==========================================
// API
// ==========================================
async function apiGet(path) {
    try {
        const r = await fetch(`/api${path}`, { headers: getAuthHeaders(false) });
        if (handleAuthError(r)) return null;
        if (!r.ok) return null;
        return await r.json();
    } catch (e) { console.error('API GET', path, e); return null; }
}

async function apiGetScoped(path) {
    try {
        const raw = String(path || '');
        const normalized = raw.startsWith('/api') ? raw : `/api${raw.startsWith('/') ? raw : `/${raw}`}`;
        const url = typeof window !== 'undefined' && window.CrmBusinessContext?.apiUrl
            ? window.CrmBusinessContext.apiUrl(normalized)
            : normalized;
        const r = await fetch(url, { headers: getAuthHeaders(false) });
        if (handleAuthError(r)) return null;
        if (!r.ok) return null;
        return await r.json();
    } catch (e) { console.error('API scoped GET', path, e); return null; }
}

function cabinetCompletionHistoryApiUrl({ cursor = '', limit = CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT } = {}) {
    const params = new URLSearchParams();
    params.set('period', 'history');
    params.set('planningView', 'my-day');
    params.set('limit', String(Math.max(1, Math.min(100, Number(limit || CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT) || CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT))));
    if (cursor) params.set('cursor', String(cursor));
    const path = `/api/tasks/my-cabinet/completions?${params.toString()}`;
    return typeof window !== 'undefined' && window.CrmBusinessContext?.apiUrl
        ? window.CrmBusinessContext.apiUrl(path)
        : path;
}

async function fetchCabinetCompletionHistoryPage({ cursor = '', limit = CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT } = {}) {
    const url = cabinetCompletionHistoryApiUrl({ cursor, limit });
    const response = await fetch(url, { headers: getAuthHeaders(false) });
    if (handleAuthError(response)) {
        return { success: false, error: 'Потрібна повторна авторизація.', status: response?.status || 401 };
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.success === false) {
        return {
            success: false,
            error: payload?.error || payload?.message || 'Не вдалося завантажити історію виконань.',
            code: payload?.code || '',
            status: response.status
        };
    }
    return {
        success: true,
        items: Array.isArray(payload.items) ? payload.items : [],
        pagination: payload.pagination || {},
        totals: payload.totals || {}
    };
}

// Requests cut off by leaving the page are not failures: WebKit rejects them
// with `TypeError: Load failed` instead of an AbortError.
let profilePageLeaving = false;
let profileSwallowedRequests = 0;
// Server time minus device time, from the HTTP Date header. Task cards use it so
// a device with a wrong clock agrees with the server's Kyiv calendar.
let profileServerClockSkewMs = 0;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => { profilePageLeaving = true; });
    window.addEventListener('pageshow', event => {
        profilePageLeaving = false;
        // A page restored from the back/forward cache still waits for the requests
        // cut off on the way out; load it again instead.
        if (event.persisted && profileSwallowedRequests) window.location.reload();
        else if (event.persisted) void dropCreatedTaskDraft();
    });
}

function profileServerNow() {
    return new Date(Date.now() + profileServerClockSkewMs);
}

function rememberProfileServerClock(response) {
    const serverTime = Date.parse(response?.headers?.get?.('date') || '');
    if (!Number.isFinite(serverTime)) return;
    const skew = serverTime - Date.now();
    // The header has one-second precision; ignore ordinary latency and rounding.
    profileServerClockSkewMs = Math.abs(skew) > 60_000 ? skew : 0;
}

async function apiGetScopedJson(path, options = {}) {
    const timeoutMs = Math.max(1000, Number(options.timeoutMs || CABINET_PROJECTION_TIMEOUT_MS));
    const raw = String(path || '');
    const normalized = raw.startsWith('/api') ? raw : `/api${raw.startsWith('/') ? raw : `/${raw}`}`;
    const url = typeof window !== 'undefined' && window.CrmBusinessContext?.apiUrl
        ? window.CrmBusinessContext.apiUrl(normalized)
        : normalized;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeout = controller && typeof window !== 'undefined' && typeof window.setTimeout === 'function'
        ? window.setTimeout(() => controller.abort(), timeoutMs)
        : null;
    const externalSignal = options.signal;
    const abortFromExternal = () => controller?.abort?.();
    if (externalSignal && controller) {
        if (externalSignal.aborted) controller.abort();
        else externalSignal.addEventListener?.('abort', abortFromExternal, { once: true });
    }
    try {
        const response = await fetch(url, {
            headers: getAuthHeaders(false),
            signal: controller?.signal || externalSignal,
            cache: options.cache
        });
        if (handleAuthError(response)) return null;
        rememberProfileServerClock(response);
        const payload = await response.json().catch(error => {
            if (!response.ok) return {};
            // A cut-off success answer is a failure: an empty object would read as «0 задач».
            if (error?.name === 'AbortError') throw error;
            const cutError = new Error('Відповідь сервера надійшла не повністю. Перевірте зʼєднання і повторіть спробу.');
            cutError.code = 'PROFILE_RESPONSE_INCOMPLETE';
            throw cutError;
        });
        if (!response.ok || payload?.success === false) {
            const error = new Error(payload?.error || `HTTP ${response.status}`);
            error.status = response.status;
            error.code = payload?.code || '';
            throw error;
        }
        return payload;
    } catch (error) {
        if (profilePageLeaving && !error?.status) {
            // The page is going away: settle nothing, so no handler paints an error.
            profileSwallowedRequests += 1;
            return new Promise(() => {});
        }
        if (error?.name === 'AbortError' && externalSignal?.aborted) throw error;
        if (error?.name === 'AbortError') {
            const timeoutError = new Error('Час очікування задач вичерпано. Спробуйте повторити.');
            timeoutError.name = 'TimeoutError';
            timeoutError.code = 'MY_DAY_CABINET_TIMEOUT';
            throw timeoutError;
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            const offlineError = new Error('Немає зʼєднання. Мій день покаже останні дані, якщо вони вже були завантажені.');
            offlineError.name = 'OfflineError';
            offlineError.code = 'MY_DAY_CABINET_OFFLINE';
            throw offlineError;
        }
        throw error;
    } finally {
        if (timeout) window.clearTimeout(timeout);
        externalSignal?.removeEventListener?.('abort', abortFromExternal);
    }
}

function cabinetProjectionLoadErrorText(message = '') {
    return message || 'Не вдалося завантажити задачі. Перевірте зʼєднання і повторіть спробу.';
}

function setMyCabinetProjectionData(data, options = {}) {
    if (data && typeof data === 'object') {
        myCabinetData = data;
        myCabinetLoadError = '';
        syncCabinetCompletionHistoryStateFromProjection(data);
        myCabinetLoadState = 'loaded';
        if (data.hrReminderScope && Number.isInteger(data.stats?.controlCount)) {
            profileControlTotal = { scope: data.hrReminderScope, value: data.stats.controlCount };
        }
        syncProfileControlCount();
        return myCabinetData;
    }
    myCabinetLoadError = cabinetProjectionLoadErrorText(options.message);
    myCabinetLoadState = myCabinetData && options.keepExistingOnError === true ? 'stale' : 'error';
    if (options.keepExistingOnError !== true) {
        myCabinetData = null;
    }
    return null;
}

async function loadMyCabinetProjection(options = {}) {
    const requestedFocusDate = cabinetTaskDateKeyFromValue(options.focusDate || '');
    const selectedFocusDate = normalizeCabinetDuePreset(cabinetCreateDuePreset) === 'custom'
        ? cabinetSelectedDueDate()
        : '';
    const focusDate = requestedFocusDate || myDayLinkedDate || selectedFocusDate;
    const params = new URLSearchParams({ planningView: 'my-day' });
    if (focusDate) params.set('focusDate', focusDate);
    const path = `/tasks/my-cabinet?${params}`;
    const reminderScope = cabinetHrReminderScope();
    const cacheKey = `${reminderScope}:${path}`;
    const now = Date.now();
    if (options.force !== true
        && cabinetProjectionRecent.path === cacheKey
        && cabinetProjectionRecent.data
        && now - cabinetProjectionRecent.at <= CABINET_PROJECTION_RECENT_REUSE_MS) {
        return setMyCabinetProjectionData(cabinetProjectionRecent.data, {
            keepExistingOnError: options.keepExistingOnError,
            message: options.message
        });
    }
    if (profileProjectionSync.shouldJoinInFlight(options, cabinetProjectionInFlightByPath.has(cacheKey))) {
        return cabinetProjectionInFlightByPath.get(cacheKey);
    }
    // A forced refresh never joins an older request (its data may predate a local mutation);
    // bumping the sequence below makes the older response non-current, so it is ignored.
    const mutationsAtStart = cabinetMutationLedger.current();
    const requestSequence = ++cabinetProjectionRequestSequence;
    const isCurrent = () => requestSequence === cabinetProjectionRequestSequence && reminderScope === cabinetHrReminderScope();
    const timeoutMs = options.timeoutMs || CABINET_PROJECTION_TIMEOUT_MS;
    myCabinetLoadState = myCabinetData ? 'refreshing' : 'loading';
    if (!myCabinetData) myCabinetLoadError = '';
    // An answer for an outdated scope is dropped, but the caller still needs a result: follow the
    // newer request, or load again for the business that is open now (it must not end as «0 задач»).
    const supersededResult = () => {
        if (requestSequence !== cabinetProjectionRequestSequence) return cabinetProjectionLatest || myCabinetData;
        return loadMyCabinetProjection(options);
    };
    const promise = (async () => {
        try {
            const data = await apiGetScopedJson(path, { timeoutMs });
            if (!isCurrent()) return supersededResult();
            if (data && typeof data === 'object') {
                showFirstMyDayPage(data, { reminderScope, mutationsAtStart });
                await loadCompleteMyDayPeriods(data, { timeoutMs, isCurrent });
                if (!isCurrent()) return supersededResult();
                data.hrReminderScope = reminderScope;
            }
            const applied = setMyCabinetProjectionData(data, {
                keepExistingOnError: options.keepExistingOnError,
                message: options.message
            });
            if (applied && data === applied) {
                // Tasks closed locally while this request was in flight must stay closed.
                reapplyCabinetLocalCompletions(mutationsAtStart);
                if (!cabinetMutationLedger.hasChangedSince(mutationsAtStart)) {
                    cabinetProjectionRecent = { path: cacheKey, at: Date.now(), data };
                }
            }
            return applied;
        } catch (error) {
            if (!isCurrent()) return supersededResult();
            return setMyCabinetProjectionData(null, {
                keepExistingOnError: options.keepExistingOnError !== false,
                message: error?.message || options.message
            });
        } finally {
            if (cabinetProjectionInFlightByPath.get(cacheKey) === promise) {
                cabinetProjectionInFlightByPath.delete(cacheKey);
            }
        }
    })();
    cabinetProjectionInFlightByPath.set(cacheKey, promise);
    cabinetProjectionLatest = promise;
    return promise;
}

// First open: long periods arrive page by page. Paint the first page at once from a copy, so the
// remaining pages are still merged and checked against untouched data; partial counters show «N+».
function showFirstMyDayPage(data, { reminderScope, mutationsAtStart }) {
    if (myCabinetData || !MY_DAY_PERIODS.some(bucket => cabinetBucketMeta(bucket, data)?.hasMore)) return;
    const firstPage = JSON.parse(JSON.stringify(data));
    firstPage.isFirstPage = true;
    firstPage.hrReminderScope = reminderScope;
    setMyCabinetProjectionData(firstPage);
    reapplyCabinetLocalCompletions(mutationsAtStart);
    myCabinetLoadState = 'refreshing';
    if (isOwnProfile) renderCabinetActiveTab();
}

async function apiPost(path, body) {
    try {
        const r = await fetch(`/api${path}`, { method: 'POST', headers: getAuthHeaders(), body: JSON.stringify(body) });
        if (handleAuthError(r)) return normalizeApiErrorResult({ status: r?.status || 401 }, 'Помилка запиту');
        const payload = await r.json().catch(() => ({}));
        if (!r.ok) {
            return normalizeApiErrorResult({ ...payload, status: r.status }, 'Помилка запиту');
        }
        return payload;
    } catch (e) {
        console.error('API POST', path, e);
        return normalizeApiErrorResult(e, 'Помилка запиту');
    }
}

async function apiPut(path, body) {
    try {
        const r = await fetch(`/api${path}`, { method: 'PUT', headers: getAuthHeaders(), body: JSON.stringify(body) });
        if (handleAuthError(r)) return normalizeApiErrorResult({ status: r?.status || 401 }, 'Помилка запиту');
        const payload = await r.json().catch(() => ({}));
        if (!r.ok) {
            return normalizeApiErrorResult({ ...payload, status: r.status }, 'Помилка запиту');
        }
        return payload;
    } catch (e) {
        console.error('API PUT', path, e);
        return normalizeApiErrorResult(e, 'Помилка запиту');
    }
}

async function apiPatch(path, body) {
    try {
        const r = await fetch(`/api${path}`, { method: 'PATCH', headers: getAuthHeaders(), body: JSON.stringify(body) });
        if (handleAuthError(r)) return normalizeApiErrorResult({ status: r?.status || 401 }, 'Помилка запиту');
        const payload = await r.json().catch(() => ({}));
        if (!r.ok) {
            return normalizeApiErrorResult({ ...payload, status: r.status }, 'Помилка запиту');
        }
        return payload;
    } catch (e) {
        console.error('API PATCH', path, e);
        return normalizeApiErrorResult(e, 'Помилка запиту');
    }
}

async function apiDelete(path) {
    try {
        const r = await fetch(`/api${path}`, { method: 'DELETE', headers: getAuthHeaders(false) });
        if (handleAuthError(r)) return normalizeApiErrorResult({ status: r?.status || 401 }, 'Помилка запиту');
        const payload = await r.json().catch(() => ({}));
        if (!r.ok) {
            return normalizeApiErrorResult({ ...payload, status: r.status }, 'Помилка запиту');
        }
        return payload;
    } catch (e) {
        console.error('API DELETE', path, e);
        return normalizeApiErrorResult(e, 'Помилка запиту');
    }
}

// ==========================================
// PAGE INIT
// ==========================================
async function initProfilePage() {
    // Dark mode
    if (localStorage.getItem('pzp_dark_mode') !== 'false') {
        document.body.classList.add('dark-mode');
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.colorScheme = 'dark';
    }

    // Get current user
    try {
        const user = typeof apiVerifyToken === 'function' ? await apiVerifyToken() : null;
        if (!user) {
            if (typeof handleTransientAuthSessionBootstrap === 'function'
                && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload(), containerId: 'main-content' })) {
                return;
            }
            const route = typeof normalizeSafeAuthReturnRoute === 'function' ? normalizeSafeAuthReturnRoute() : '';
            if (route.startsWith('/profile?tab=myday&open=') && typeof rememberAuthReturnRoute === 'function') {
                rememberAuthReturnRoute('my-day-task');
            }
            window.location.href = '/';
            return;
        }
        if (typeof AppState !== 'undefined') AppState.currentUser = user;
        if (typeof hydrateBusinessOperatingProfile === 'function') await hydrateBusinessOperatingProfile(user);
        if (!user.accessContext || user.accessContext.status === 'ready') {
            if (typeof requireActionPermissions === 'function' && !await requireActionPermissions(user)) return;
            window.WorkingRole?.hydrate?.();
        }
        currentUserId = user.id;
    } catch (e) {
        if (typeof handleTransientAuthSessionBootstrap === 'function'
            && handleTransientAuthSessionBootstrap({ error: e, retry: () => window.location.reload(), containerId: 'main-content' })) {
            return;
        }
        window.location.href = '/';
        return;
    }

    // A saved CRM mode comes back a moment later: keep the address the page was opened with.
    if (isChatAppWindow() && window.CrmChatApp.crmModePending) {
        profileChatAppRequestedUrl = window.location.pathname + window.location.search + window.location.hash;
    }
    // Check URL for user ID
    const params = new URLSearchParams(window.location.search);
    const viewUserId = (!isChatAppWindow() && parseInt(params.get('id'))) || currentUserId;
    isOwnProfile = viewUserId === currentUserId;
    const authenticatedProfileUser = typeof AppState !== 'undefined' ? AppState.currentUser : null;
    if (isOwnProfile && authenticatedProfileUser?.accessContext && authenticatedProfileUser.accessContext.status !== 'ready') {
        document.getElementById('main-content').innerHTML = '<div class="profile-page"><section class="profile-work-panel"><h1>Ваш акаунт</h1><p>Оберіть доступний бізнес, щоб відкрити робочий профіль. Якщо доступу немає, зверніться до власника організації.</p><div class="profile-avatar-action-row"><a href="/" class="profile-settings-primary">Вибрати бізнес</a><button type="button" onclick="window.location.reload()">Перевірити доступ</button><button type="button" onclick="profileSignOut()">Вийти</button></div></section></div>';
        if (!isChatAppWindow() && canOpenOrganizationSettings(authenticatedProfileUser)) {
            const actions = document.querySelector('#main-content .profile-avatar-action-row');
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Керувати організацією';
            button.addEventListener('click', () => openOrganizationSettings({ opener: button }));
            actions.appendChild(button);
        }
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell({ markRuntimeReady: false });
        else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
        if (isChatAppWindow()) return;
        const telegramPanel = document.createElement('section');
        telegramPanel.className = 'profile-work-panel';
        document.getElementById('main-content').appendChild(telegramPanel);
        void window.TelegramCrmProfile?.mount(telegramPanel);
        return;
    }
    // «Усі налаштування звуків» (/profile#sound-settings) has no tab of its own in the address.
    const requestedTab = params.get('tab') || (window.location.hash === '#sound-settings' ? 'settings' : null);
    const normalizedRequestedTab = normalizeProfileTab(requestedTab);
    if (isOwnProfile) activeTab = isChatAppWindow() ? profileVisibleOwnTab(normalizedRequestedTab) : normalizedRequestedTab;
    syncProfileTabToUrl(activeTab, { replace: true });
    applyProfileControlViewFromUrl();
    applyProfilePeriodFromUrl();
    if (typeof window !== 'undefined' && window.addEventListener && !window.__profileTabPopstateBound) {
        window.__profileTabPopstateBound = true;
        window.addEventListener('crm:alerts-updated', syncProfileControlNewBadge);
        document.addEventListener('visibilitychange', refreshProfileControlInBackground);
        window.addEventListener('online', refreshProfileControlInBackground);
        window.addEventListener('ws:alert', refreshProfileControlInBackground);
        window.addEventListener('popstate', async () => {
            const nextTab = normalizeProfileTab(new URLSearchParams(window.location.search || '').get('tab')) || 'myday';
            const previousControlView = profileControlView;
            applyProfileControlViewFromUrl();
            // On the same tab the dialog follows the address at once: closing a task must not wait for the board.
            const sameTab = nextTab === activeTab;
            if (sameTab) syncMyDayTaskDialog();
            if (nextTab === 'control' && activeTab === 'control' && previousControlView !== profileControlView) {
                await switchTab('control', { skipUrl: true });
            }
            if (nextTab !== activeTab || ['myday', 'workbase'].includes(nextTab) || Object.hasOwn(PROFILE_EMPLOYEE_TABS, nextTab)) {
                await switchTab(nextTab, { skipUrl: true });
            }
            if (!sameTab) syncMyDayTaskDialog();
        });
        for (const event of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'permissions:lifecycle']) {
            window.addEventListener(event, () => {
                const taskDialog = document.querySelector('.park-task-dialog[open]');
                if (taskDialog && (!taskDialog.canLeave || taskDialog.canLeave())) {
                    // Data invalidation is not an explicit user dismissal. Keep the
                    // navigation intent and reload detail through the scoped API.
                    taskDialog.dataset.keepTaskIntent = 'true';
                    taskDialog.close();
                    queueMicrotask(() => syncMyDayTaskDialog());
                }
                const composer = document.getElementById('cabinetTaskComposer');
                if (composer && composer.dataset.creationScope !== cabinetHrReminderScope()) {
                    cabinetCreateContext = null;
                    cabinetLeadCollaboration = null;
                    cabinetCreateAssignment = null;
                    myCabinetData = null;
                    myDayUndatedOpen = false;
                    myCabinetLoadState = 'loading';
                    rerenderCabinetTaskTabs();
                    void refreshMyCabinetTab({ force: true, keepExistingOnError: false });
                }
                profileControlTasks = null;
                profileControlTotal = null;
                document.querySelectorAll('[data-profile-control-list]').forEach(list => {
                    list.innerHTML = renderProfileControlList(list.dataset.profileControlList);
                });
                syncProfileControlCount();
                if (isOwnProfile && activeTab === 'control') void loadProfileControlTasks();
                for (const section of Object.keys(PROFILE_EMPLOYEE_SECTIONS)) delete profileEmployeeMonthState[section];
                if (isOwnProfile && Object.hasOwn(PROFILE_EMPLOYEE_TABS, activeTab)) {
                    void loadProfileEmployeeMonth(activeTab);
                }
            });
        }
    }

    // Load data
    initialHrReminderLinkPending = isOwnProfile && activeTab === 'myday'
        && window.location.hash === '#hr-personal-reminders';
    await loadProfileData(viewUserId);
    renderProfile();
    if (isOwnProfile && activeTab === 'control') {
        void loadProfileControlTasks();
        markProfileControlCompletionsSeen();
    } else if (isOwnProfile && !isProfileTaskProjectionTab(activeTab)) void loadProfileControlCount();
    if (isOwnProfile && activeTab === 'workbase') {
        void loadProfileWorkMaterials();
        focusProfileWorkBaseSection();
    }
    if (isOwnProfile && Object.hasOwn(PROFILE_EMPLOYEE_TABS, activeTab)) void loadProfileEmployeeMonth(activeTab);
    if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
    else if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
    syncMyDayTaskDialog(null, { initialize: true });
    profileChatAppReady = true;
    if (globalThis.CrmChatApp?.crmMode) await syncProfileChatAppMode();
}

let profileChatAppReady = false;
let profileChatAppRequestedUrl = '';

/** The «CRM» button of the "Genix Чат" app: show or hide the profile sections in place. */
async function syncProfileChatAppMode() {
    if (!profileChatAppReady) return;
    if (isChatAppWindow()) {
        profileChatAppRequestedUrl = '';
        // The simplified app has no other people's profiles.
        if (!isOwnProfile) { window.location.replace('/profile?tab=myday'); return; }
        if (profileVisibleOwnTab(activeTab) !== activeTab && !await switchTab('myday')) return;
        renderProfileAroundTab();
        return;
    }
    const requestedUrl = profileChatAppRequestedUrl;
    profileChatAppRequestedUrl = '';
    const requested = new URL(requestedUrl || window.location.href, window.location.origin);
    const requestedUser = parseInt(requested.searchParams.get('id'));
    if (requestedUrl && requestedUser && requestedUser !== currentUserId) {
        window.history.replaceState(window.history.state, '', requestedUrl);
        isOwnProfile = false;
        await loadProfileData(requestedUser);
        renderProfile();
        return;
    }
    renderProfileAroundTab();
    const tab = normalizeProfileTab(requested.searchParams.get('tab') || (requested.hash === '#sound-settings' ? 'settings' : null));
    if (!requestedUrl || tab === activeTab || document.querySelector('.park-task-dialog[open]')) return;
    window.history.replaceState({ profileTab: tab }, '', requestedUrl);
    syncProfileTabToUrl(tab, { replace: true });
    applyProfileControlViewFromUrl();
    await switchTab(tab, { skipUrl: true });
    syncMyDayTaskDialog(null, { initialize: true });
}

/** Redraws the header and the tabs; the open section keeps its node, so typed text stays. */
function renderProfileAroundTab() {
    const current = document.getElementById('tabContent');
    renderProfile();
    const next = document.getElementById('tabContent');
    if (current && next && current !== next) next.replaceWith(current);
}

async function loadProfileData(userId) {
    // PRF-08: the task board does not depend on the profile record. Start it in
    // parallel; the call below joins this in-flight request instead of waiting for the profile.
    if (isOwnProfile && isProfileTaskProjectionTab(activeTab) && !myCabinetData) {
        loadMyCabinetProjection({ keepExistingOnError: true }).catch(() => {});
    }
    profileData = syncOwnProfileAvatarSession(await apiGet(isOwnProfile ? '/auth/profile' : `/auth/profile/${userId}`));
    myNotes = [];
    if (!isOwnProfile) {
        myCabinetData = null;
        myCabinetLoadError = '';
    }
    ensureActiveProfessionKey();
    if (isOwnProfile && profileVisibleOwnTab(activeTab) !== activeTab) {
        activeTab = 'myday';
        syncProfileTabToUrl('myday', { replace: true, hash: '' });
    }
    if (isOwnProfile && isProfileTaskProjectionTab(activeTab)) {
        myCabinetLoadState = myCabinetData ? 'refreshing' : 'loading';
        loadProfileResource('cabinet', async () => {
            await loadMyCabinetProjection({ keepExistingOnError: true });
            applyCabinetTaskSoundPreferences(myCabinetData?.preferences || {});

            return myCabinetData;
        }).then(() => renderCabinetActiveTab()).catch(error => {
            console.warn('Profile My Day initial projection failed', error);
            renderCabinetActiveTab();
        });
        return;
    }
    await ensureProfileTabData(activeTab);
}

function getProfileResourceState(key) {
    return profileResourceStates.get(key) || { status: 'unloaded', promise: null, value: undefined, error: null };
}

function loadProfileResource(key, loader) {
    const current = getProfileResourceState(key);
    if (current.status === 'loaded') return Promise.resolve(current.value);
    if (current.status === 'loading') return current.promise;

    const promise = Promise.resolve()
        .then(loader)
        .then(value => {
            profileResourceStates.set(key, { status: 'loaded', promise: null, value, error: null });
            return value;
        })
        .catch(error => {
            profileResourceStates.set(key, { status: 'error', promise: null, value: undefined, error });
            throw error;
        });
    profileResourceStates.set(key, { status: 'loading', promise, value: undefined, error: null });
    return promise;
}

async function ensureProfileTabData(tab = activeTab) {
    if (!isOwnProfile) return;
    if (isProfileTaskProjectionTab(tab)) {
        await loadProfileResource('cabinet', async () => {
            await loadMyCabinetProjection();
            applyCabinetTaskSoundPreferences(myCabinetData?.preferences || {});

            return myCabinetData;
        });
    }
    if (tab === 'settings') {
        profileSecurityData = await loadProfileResource('security', () => apiGet('/auth/security'));
    }
}

function renderProfileSecondaryTabs() {
    if (!isOwnProfile) return '';
    const controlBadge = profileControlBadge();
    const context = window.CrmBusinessContext?.scope?.()?.activeContext;
    const controlUrl = '/profile?tab=control' + (context ? '&businessContext=' + encodeURIComponent(context) : '');
    const tabs = [
        ['myday', 'Мій день'], ['control', 'На контролі'], ['salary', PROFILE_EMPLOYEE_TABS.salary],
        ['workbase', 'Робоча база'], ['settings', 'Налаштування']
    ].filter(([id]) => profileVisibleOwnTab(id) === id);
    return `
        <nav class="profile-secondary-work-menu profile-park-nav" aria-label="Розділи профілю">
            <div class="profile-secondary-tabs">
                ${tabs.map(([id, label]) => id === 'control'
                    ? `<a class="profile-primary-tab${activeTab === id ? ' active' : ''}" data-profile-tab="control" data-profile-control-link href="${escapeHtml(controlUrl)}"${activeTab === id ? ' aria-current="page"' : ''}>На контролі <span data-profile-control-count${controlBadge ? '' : ' hidden'} title="${escapeHtml(controlBadge?.title || '')}">${escapeHtml(controlBadge?.text || '')}</span></a>`
                    : renderProfilePrimaryTab(id, label)).join('')}
            </div>
        </nav>`;
}

// ==========================================
// RENDER
// ==========================================
function renderProfile() {
    const mainContent = document.getElementById('main-content');
    if (isChatAppWindow()) window.CrmChatApp?.syncTabs?.();
    if (profileData && isOwnProfile && activeTab !== 'myday' && isChatAppWindow()) {
        // The salary and the settings open from the app's own tabs, without the profile card around them.
        mainContent.innerHTML = `<div class="profile-page profile-work-mode"><div id="tabContent">${renderTabContent()}</div></div>`;
        attachProfileListeners();
        return;
    }
    if (!profileData || isChatAppWindow()) {
        const user = typeof AppState !== 'undefined' ? AppState.currentUser : null;
        if (isOwnProfile && activeTab === 'myday' && currentUserId && user?.id === currentUserId
            && (!user.accessContext || user.accessContext.status === 'ready')) {
            // My Day loads its authorized task projection independently of the profile summary.
            mainContent.innerHTML = `<div class="profile-page profile-work-mode">
                ${isChatAppWindow() ? '' : `<div class="profile-month-message profile-load-error"><p role="alert">Профіль не завантажився.</p><button type="button" class="profile-inline-switch" onclick="window.location.reload()">Спробувати знову</button></div>
                ${renderProfileSecondaryTabs()}`}
                <div id="tabContent">${renderTabContent()}</div>
                ${isChatAppWindow() ? `<details class="profile-work-panel profile-chat-app-sounds">
                    <summary>Звуки та сповіщення</summary>
                    <section id="sound-settings" data-sound-settings></section>
                </details>` : ''}
            </div>`;
            attachProfileListeners();
            return;
        }
        mainContent.innerHTML = isOwnProfile
            ? '<div class="profile-month-message profile-load-error"><p role="alert">Не вдалося завантажити профіль.</p><button type="button" class="profile-inline-switch" onclick="window.location.reload()">Спробувати знову</button></div>'
            : '<div class="profile-load-error"><p>Профіль не знайдено.</p></div>';
        return;
    }

    const p = profileData;
    const name = profileDisplayName(p);
    const username = profileUsername(p);
    const accessRole = profileRole(p);
    const roleLabel = window.RoleShell?.getRoleLabel?.(accessRole) || profileRoleLabel(accessRole);
    const positionLabel = profilePositionLabel();
    const workingRoleState = profileWorkingRoleState(p);
    const workingRoleLabel = workingRoleState.activeLabel || workingRoleState.workingLabel || roleLabel;
    const canSwitchRole = isOwnProfile && profileWorkingRoleOptions(workingRoleState).length > 1;
    const telegramConnected = Boolean(p.user?.telegramConnected);
    const avatar = isOwnProfile
        ? `<span class="profile-avatar-wrap">${renderProfileAvatarVisual('profile-work-avatar profile-avatar-clickable', p, ' role="button" tabindex="0" title="Змінити аватар" aria-label="Змінити аватар" onclick="openProfileAvatarEditor()" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();openProfileAvatarEditor();}"')}<button type="button" class="profile-avatar-camera" aria-label="Змінити аватарку" onclick="openProfileAvatarEditor()"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false"><path fill="currentColor" d="M9 3 7.2 5H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.2L15 3H9Zm3 14.5A4.5 4.5 0 1 1 12 8.5a4.5 4.5 0 0 1 0 9Zm0-2a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z"/></svg></button></span>`
        : renderProfileAvatarVisual('profile-work-avatar', p);

    const html = `
    <div class="profile-page profile-work-mode">
        <div class="profile-header profile-work-header${isOwnProfile ? ' profile-work-header--own' : ''}">
            <div class="profile-identity-block">
                ${avatar}
                <div class="profile-identity-copy">
                    <h1>${escapeHtml(name)}</h1>
                    <div class="profile-identity-meta-row">
                        ${canSwitchRole ? `<div class="profile-working-role-wrap">
                            <button type="button" id="profileWorkingRoleTrigger" class="profile-working-role-trigger" aria-expanded="false" aria-controls="profileWorkingRolePanel">
                                <small>Робоча роль</small>
                                <b>${escapeHtml(workingRoleLabel)}</b>
                            </button>
                            ${renderProfileWorkingRoleControl(workingRoleState)}
                        </div>` : ''}
                        ${positionLabel ? `<span class="profile-role-pill">${escapeHtml(positionLabel)}</span>` : ''}
                        <span>Рівень доступу: ${escapeHtml(roleLabel)}</span>
                        ${username ? `<span>@${escapeHtml(username)}</span>` : ''}
                        ${isOwnProfile ? `<span class="${telegramConnected ? 'is-ok' : ''}">${telegramConnected ? 'Telegram-сповіщення підключено' : 'Telegram-сповіщення не підключено'}</span>` : ''}
                    </div>
                </div>
            </div>
        </div>
        ${renderProfileSecondaryTabs()}
        <div id="tabContent">
            ${renderTabContent()}
        </div>
    </div>`;

    mainContent.innerHTML = html;
    attachProfileListeners();
    revealActiveProfileTab();
}

async function switchTab(tab, options = {}) {
    tab = normalizeProfileTab(tab);
    if (!isOwnProfile) return false;
    const hiddenTab = profileVisibleOwnTab(tab) !== tab;
    if (hiddenTab) tab = 'myday';
    const taskDialog = document.querySelector('.park-task-dialog[open]');
    if (tab !== activeTab && taskDialog?.canLeave && !taskDialog.canLeave()) {
        if (options.skipUrl) {
            window.history.pushState({ ...window.history.state, myDayTask: Number(taskDialog.dataset.myDayTask) }, '', taskDialog.taskLocation);
        }
        return false;
    }
    const requestSeq = ++profileTabRequestSeq;
    const leavingTab = tab !== activeTab;
    activeTab = tab;
    if (tab !== 'myday') myDayLinkedDate = null;
    if (leavingTab) document.querySelector('.park-task-dialog[open]')?.close();
    if (!options.skipUrl || hiddenTab) syncProfileTabToUrl(tab, { hash: '', replace: hiddenTab });
    else applyProfilePeriodFromUrl();
    if (isProfileTaskProjectionTab(tab)) {
        if (!myCabinetData) myCabinetLoadState = 'loading';
        const tabContent = document.getElementById('tabContent');
        if (tabContent) {
            tabContent.innerHTML = renderTabContent();
            attachProfileListeners();
        }
    }
    if (tab === 'settings' && getProfileResourceState('security').status !== 'loaded') {
        // Settings waits for the security summary: show that instead of the previous tab.
        const tabContent = document.getElementById('tabContent');
        if (tabContent) tabContent.innerHTML = '<section class="profile-work-panel" aria-busy="true"><p role="status">Завантаження налаштувань…</p></section>';
        syncProfilePrimaryTabs(tab);
    }
    await ensureProfileTabData(tab);
    if (requestSeq !== profileTabRequestSeq || activeTab !== tab) return false;

    const tabContent = document.getElementById('tabContent');
    if (tabContent) {
        tabContent.innerHTML = renderTabContent();
        attachProfileListeners();
    }
    syncProfilePrimaryTabs(tab);
    if (tab === 'workbase') {
        void loadProfileWorkMaterials();
        focusProfileWorkBaseSection();
    }
    if (Object.hasOwn(PROFILE_EMPLOYEE_TABS, tab)) void loadProfileEmployeeMonth(tab);
    if (tab === 'control') {
        void loadProfileControlTasks();
        markProfileControlCompletionsSeen();
    } else if (!isProfileTaskProjectionTab(tab)) void loadProfileControlCount();
    return true;
}

// In the app the tabs are one scrolling row (css/pwa-hints.css); elsewhere there is nothing to scroll.
function revealActiveProfileTab() {
    const strip = document.querySelector('.profile-secondary-tabs');
    const active = strip?.querySelector('[aria-current="page"]');
    if (!active || strip.scrollWidth <= strip.clientWidth) return;
    const shift = active.getBoundingClientRect().left - strip.getBoundingClientRect().left;
    strip.scrollLeft += shift - (strip.clientWidth - active.offsetWidth) / 2;
}

function syncProfilePrimaryTabs(tab) {
    document.querySelectorAll('.profile-primary-tab').forEach(btn => {
        const isActive = btn.dataset.profileTab === tab;
        btn.classList.toggle('active', isActive);
        if (isActive) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    });
    revealActiveProfileTab();
}

// The header avatar promises «Змінити аватар»: open Settings at the avatar editor.
async function openProfileAvatarEditor() {
    await switchTab('settings');
    const title = document.getElementById('profileAvatarSettingsTitle');
    if (!title) return;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    (document.getElementById('profileAvatarSettings') || title).scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
    title.focus({ preventScroll: true });
}

async function setProfileProfessionContext(key) {
    const normalized = normalizeProfileProfessionKey(key);
    if (!profileProfessionKeys().includes(normalized) || activeTab !== 'workbase') return;
    const restoreFocus = document.activeElement?.dataset.profileProfession === normalized;
    activeProfessionKey = normalized;
    const panel = document.getElementById('tabContent');
    if (panel) panel.innerHTML = renderProfileWorkBase();
    if (restoreFocus) panel?.querySelector(`[data-profile-profession="${normalized}"]`)?.focus();
    void loadProfileWorkMaterials(normalized);
}

function renderTabContent() {
    if (!isOwnProfile) return '';
    switch (activeTab) {
        case 'workbase': return renderProfileWorkBase();
        case 'salary': return renderProfileEmployeeMonth(activeTab);
        case 'control': return renderProfileControlTasks();
        case 'settings': return renderProfileSettingsTab();
        default: return renderMyDayTab();
    }
}

const profileEmployeeMonthKeyFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' });

function profileEmployeeCurrentMonth() {
    return profileEmployeeMonthKeyFormat.format(new Date()).slice(0, 7);
}

// The month switcher never goes before the hire month from the staff card.
function profileEmployeeFirstMonth() {
    const hire = profileData?.staffProfile?.hireMonth || '';
    return /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(hire) && hire <= profileEmployeeCurrentMonth() ? hire : '1900-01';
}

function profileEmployeeSelectedMonth() {
    const month = new URLSearchParams(window.location.search).get('month');
    const current = profileEmployeeCurrentMonth();
    return /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month || '')
        && month <= current && month >= profileEmployeeFirstMonth() ? month : current;
}

function profileEmployeePeriodLabel(month) {
    const [year, number] = month.split('-');
    return `${profileMonthOptions[Number(number) - 1].label} ${year}`;
}

let profileEmployeeRenderers;
let profileEmployeeRenderersPromise;
const profilePageScript = typeof document === 'undefined' ? null : document.currentScript;
const profileAssetQuery = profilePageScript?.src ? new URL(profilePageScript.src).search : '';

async function ensureProfileEmployeeRenderers() {
    if (profileEmployeeRenderers) return profileEmployeeRenderers;
    profileEmployeeRenderersPromise ||= import(`/js/profile-employee-views.js${profileAssetQuery}`).then(({ createEmployeeRenderers }) =>
        createEmployeeRenderers({ escapeHtml, profileEmployeeDateText, profileEmployeeMoney,
            profileEmployeeNumber, profileProfessionByKey, profileRoleLabel })).catch(error => {
        profileEmployeeRenderersPromise = null;
        throw error;
    });
    profileEmployeeRenderers = await profileEmployeeRenderersPromise;
    return profileEmployeeRenderers;
}

async function loadProfileEmployeeMonth(tab, month = profileEmployeeSelectedMonth()) {
    if (!isOwnProfile || activeTab !== tab || !Object.hasOwn(PROFILE_EMPLOYEE_TABS, tab)) return;
    if (!/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month) || month > profileEmployeeCurrentMonth()
        || month < profileEmployeeFirstMonth()) return;
    if (month !== profileEmployeeSelectedMonth()) {
        const url = new URL(window.location.href);
        url.searchParams.set('month', month);
        window.history.pushState({ profileTab: tab }, '', url);
    }
    syncProfileMonthPicker(month);
    await Promise.all(Object.keys(PROFILE_EMPLOYEE_SECTIONS).map(section => loadProfileEmployeeSection(section, month)));
}

function syncProfileMonthPicker(month) {
    const monthInput = document.getElementById('profileEmployeeMonthInput');
    const periodSummary = document.getElementById('profileEmployeePeriodSummary');
    const currentButton = document.getElementById('profileEmployeeResetMonth');
    if (periodSummary) periodSummary.querySelector('span').textContent = profileEmployeePeriodLabel(month);
    if (currentButton) {
        const hadFocus = currentButton === document.activeElement;
        currentButton.disabled = month === profileEmployeeCurrentMonth();
        if (hadFocus && currentButton.disabled) periodSummary?.focus();
    }
    if (!monthInput) return;
    monthInput.value = month;
    monthInput.max = profileEmployeeCurrentMonth();
    monthInput.min = profileEmployeeFirstMonth() === '1900-01' ? '' : profileEmployeeFirstMonth();
    document.getElementById('profileEmployeePrevMonth').disabled = month <= profileEmployeeFirstMonth();
    document.getElementById('profileEmployeeNextMonth').disabled = month >= profileEmployeeCurrentMonth();
}

async function loadProfileEmployeeSection(section, month = profileEmployeeSelectedMonth()) {
    if (!isOwnProfile || !Object.hasOwn(PROFILE_EMPLOYEE_TABS, activeTab)) return;
    const state = { month, loading: true };
    profileEmployeeMonthState[section] = state;
    const update = () => {
        if (!Object.hasOwn(PROFILE_EMPLOYEE_TABS, activeTab) || profileEmployeeMonthState[section] !== state) return;
        const body = document.querySelector(`[data-profile-month-section="${section}"]`);
        if (!body) return;
        const restoreFocus = body.contains(document.activeElement);
        body.setAttribute('aria-busy', String(state.loading));
        body.innerHTML = renderProfileEmployeeSection(section, state);
        profileEmployeeRenderers?.bindMonthlyTaskChart?.(body);
        if (restoreFocus) (body.querySelector('button:not([tabindex="-1"]), select')
            || document.getElementById('profileEmployeePeriodSummary'))?.focus();
    };
    update();
    try {
        const [data] = await Promise.all([
            apiGetScoped(`/auth/profile/me/${section}?month=${encodeURIComponent(month)}`),
            ensureProfileEmployeeRenderers()
        ]);
        state.data = data?.month === month ? data : null;
    } catch {
        state.data = null;
    }
    state.loading = false;
    update();
}

const profileMonthLabelFormat = new Intl.DateTimeFormat('uk-UA', { month: 'long', timeZone: 'UTC' });
const profileMonthOptions = Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1).padStart(2, '0'),
    label: profileMonthLabelFormat.format(new Date(Date.UTC(2000, index, 1)))
}));

function closeProfileMonthChoice({ focus = false } = {}) {
    const choice = document.getElementById('profileEmployeeMonthChoice');
    if (!choice?.open) return;
    choice.open = false;
    if (focus) document.getElementById('profileEmployeePeriodSummary')?.focus();
}

function changeProfileEmployeeMonth(tab) {
    const month = document.getElementById('profileEmployeeMonthInput')?.value || '';
    closeProfileMonthChoice({ focus: true });
    return loadProfileEmployeeMonth(tab, month);
}

if (typeof document !== 'undefined') {
    document.addEventListener('click', event => {
        if (!event.target.closest?.('#profileEmployeeMonthChoice')) closeProfileMonthChoice();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && event.target.closest?.('#profileEmployeeMonthChoice')) closeProfileMonthChoice({ focus: true });
    });
}

function stepProfileEmployeeMonth(tab, delta) {
    const [year, month] = profileEmployeeSelectedMonth().split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1 + delta, 1));
    return loadProfileEmployeeMonth(tab, date.toISOString().slice(0, 7));
}

function renderProfileEmployeeMonth(tab) {
    const month = profileEmployeeSelectedMonth();
    const currentMonth = profileEmployeeCurrentMonth();
    const firstMonth = profileEmployeeFirstMonth();
    return `
        <section class="profile-work-panel profile-employee-month" aria-labelledby="profileEmployeeMonthTitle">
            <div class="profile-panel-head">
                <h2 id="profileEmployeeMonthTitle">${PROFILE_EMPLOYEE_TABS[tab]}</h2>
                <div class="profile-month-picker" role="group" aria-label="Період">
                    <button type="button" aria-label="Попередній місяць" id="profileEmployeePrevMonth"
                        onclick="stepProfileEmployeeMonth('${tab}', -1)"${month <= firstMonth ? ' disabled' : ''}>‹</button>
                    <details class="profile-month-choice" id="profileEmployeeMonthChoice">
                        <summary id="profileEmployeePeriodSummary"><span>${escapeHtml(profileEmployeePeriodLabel(month))}</span></summary>
                        <div class="profile-month-fields">
                            <label class="profile-month-field" for="profileEmployeeMonthInput">Місяць
                                <input type="month" id="profileEmployeeMonthInput" value="${month}" max="${currentMonth}"${firstMonth === '1900-01' ? '' : ` min="${firstMonth}"`} onchange="changeProfileEmployeeMonth('${tab}')">
                            </label>
                        </div>
                    </details>
                    <button type="button" aria-label="Наступний місяць" id="profileEmployeeNextMonth"
                        onclick="stepProfileEmployeeMonth('${tab}', 1)"${month >= currentMonth ? ' disabled' : ''}>›</button>
                    <button type="button" id="profileEmployeeResetMonth"
                        onclick="loadProfileEmployeeMonth('${tab}', profileEmployeeCurrentMonth())"${month === currentMonth ? ' disabled' : ''}>Поточний</button>
                </div>
            </div>
            <div id="profileEmployeeMonthBody">
                ${Object.entries(PROFILE_EMPLOYEE_SECTIONS).map(([section, title]) => {
                    const current = profileEmployeeMonthState[section];
                    const state = current?.month === month ? current : { loading: true };
                    return `<section class="profile-month-section" aria-labelledby="profileMonthSection-${section}">
                        <h3 id="profileMonthSection-${section}">${title}</h3>
                        <div data-profile-month-section="${section}" aria-busy="${state.loading}">${renderProfileEmployeeSection(section, state)}</div>
                    </section>`;
                }).join('')}
            </div>
        </section>`;
}

function renderProfileEmployeeSection(section, state) {
    if (state.loading) return '<p role="status">Завантаження…</p>';
    if (!state.data) return `<div class="profile-month-message">
        <p role="alert">Не вдалося завантажити дані за цей місяць.</p>
        <button type="button" class="profile-inline-switch" onclick="loadProfileEmployeeSection('${section}')">Спробувати знову</button>
    </div>`;
    if (state.data.state === 'unavailable') return '<p role="status">Дані працівника недоступні в цьому кабінеті.</p>';
    return section === 'salary' ? profileEmployeeRenderers.renderSalary(state.data) : profileEmployeeRenderers.renderResults(state.data);
}

const profileSalaryFormat = new Intl.NumberFormat('uk-UA', { style: 'currency', currency: 'UAH' });
const profileResultNumber = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
const profileEmployeeDate = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'short' });

function profileEmployeeDateText(date, format = profileEmployeeDate) {
    if (!date || !Number.isFinite(Date.parse(date))) return '—';
    return format.format(new Date(date));
}

function profileEmployeeMoney(value) {
    return value == null || !Number.isFinite(Number(value)) ? 'Немає даних' : profileSalaryFormat.format(value);
}

function profileEmployeeNumber(value) {
    return value == null ? '—' : profileResultNumber.format(value);
}

function renderProfileProfessionFallbackChecklist(items = []) {
    return `
        <div class="profile-profession-checklist-fallback">
            ${items.map(item => `
                <div class="profile-profession-check-item">
                    <b>${escapeHtml(item)}</b>
                </div>
            `).join('')}
        </div>`;
}

function renderProfileChecklistItemsForProfession(entry = profileActiveProfessionEntry()) {
    const items = Array.isArray(entry.checklist) ? entry.checklist : [];
    if (!items.length) {
        return `
            <div class="profile-empty-professional">
                Чекліста для цієї професії ще немає.
            </div>`;
    }
    return renderProfileProfessionFallbackChecklist(items);
}

async function loadProfileWorkMaterials(key = profileActiveProfessionEntry().key, options = {}) {
    const normalized = normalizeProfileProfessionKey(key) || profileActiveProfessionEntry().key;
    if (normalized === 'default') return;
    if (!options.force && profileMaterialsState.loaded && profileMaterialsState.key === normalized) return profileMaterialsState;
    profileMaterialsState = {
        key: normalized,
        loading: true,
        loaded: false,
        articles: [],
        error: ''
    };
    const pending = profileMaterialsState;
    const workBaseMaterials = document.querySelector('[data-work-base-materials]');
    if (activeTab === 'workbase' && workBaseMaterials) workBaseMaterials.innerHTML = renderProfileWorkBaseMaterials();
    try {
        const trainingRole = encodeURIComponent(profileTrainingRoleKey(normalized));
        const knowledgeBase = await apiGet(`/training/knowledge-base?role=${trainingRole}`);
        if (profileMaterialsState !== pending) return;
        if (!knowledgeBase) throw new Error('Knowledge base request failed');
        const articles = Array.isArray(knowledgeBase?.articles) ? knowledgeBase.articles : [];
        profileMaterialsState = {
            key: normalized,
            loading: false,
            loaded: true,
            articles,
            error: ''
        };
    } catch (error) {
        if (profileMaterialsState !== pending) return;
        console.warn('Profile materials load failed', error);
        profileMaterialsState = {
            key: normalized,
            loading: false,
            loaded: true,
            articles: [],
            error: 'Не вдалося завантажити матеріали.'
        };
    }
    if (activeTab === 'workbase' && workBaseMaterials?.isConnected) {
        workBaseMaterials.innerHTML = renderProfileWorkBaseMaterials();
    } else if (activeTab === 'workbase') {
        const currentMaterials = document.querySelector('[data-work-base-materials]');
        if (currentMaterials) currentMaterials.innerHTML = renderProfileWorkBaseMaterials();
    }
    return profileMaterialsState;
}

function renderProfileMaterialArticleCard(article) {
    const href = `/training?article=${encodeURIComponent(article.id || '')}`;
    const read = Boolean(article.user_completed_at || article.userCompletedAt);
    return `
        <a class="profile-material-card ${read ? 'is-read' : ''}" href="${href}">
            <span>${escapeHtml(article.icon || '📄')}</span>
            <b>${escapeHtml(article.title || 'Матеріал без назви')}</b>
            ${article.summary || article.category ? `<small>${escapeHtml(article.summary || article.category)}</small>` : ''}
            <em>${escapeHtml(String(article.read_time_minutes || 5))} хв${read ? ' · прочитано' : ''}</em>
        </a>`;
}

function renderProfileWorkBaseMaterials() {
    const active = profileActiveProfessionEntry();
    if (active.key === 'default') return '<p>Матеріали з’являться після призначення професії.</p>';
    const state = profileMaterialsState.key === active.key ? profileMaterialsState : null;
    if (!state || state.loading) return '<p role="status">Завантажуємо матеріали…</p>';
    if (state.error) {
        return `<div class="profile-month-message"><p role="alert">${escapeHtml(state.error)}</p>
            <button type="button" class="profile-inline-switch" onclick="loadProfileWorkMaterials(undefined, { force: true })">Спробувати знову</button></div>`;
    }
    return state.articles.length
        ? `<div class="profile-material-grid">${state.articles.map(renderProfileMaterialArticleCard).join('')}</div>`
        : '<p>Матеріалів для цієї професії поки немає.</p>';
}

function renderProfileWorkBase() {
    const active = profileActiveProfessionEntry();
    const entries = profileProfessionEntries();
    const professions = entries.map(entry => {
        const department = entry.department || '';
        const body = `<strong>${escapeHtml(entry.title)}</strong>
            ${department ? `<small>${escapeHtml(department)}</small>` : ''}
            <span>${entry.primary ? 'Основна' : 'Додаткова'}</span>`;
        if (entries.length === 1) return `<div class="profile-work-base-profession is-single">${body}</div>`;
        return `<button type="button" class="profile-work-base-profession" data-profile-profession="${escapeHtml(entry.key)}"
            aria-pressed="${entry.key === active.key}" onclick="setProfileProfessionContext('${escapeHtml(entry.key)}')">
            ${body}
        </button>`;
    });
    const admission = { approved: 'Допущено', pending: 'Очікує допуску', blocked: 'Допуск заблоковано', restricted: 'Обмежений допуск' };
    const assignments = (profileStaffProfile().professionAssignments || []).filter(item => admission[item.admissionStatus]);
    const admissions = profileData?.staffProfile ? `<h3>Поточні допуски</h3>${assignments.length
        ? `<ul class="profile-work-base-admissions">${assignments.map(item => `<li><span>${escapeHtml(profileProfessionByKey(item.key)?.title || profileRoleLabel(item.key))}</span>
            <strong>${admission[item.admissionStatus]}</strong></li>`).join('')}</ul>`
        : '<p>Немає підтверджених записів про допуски.</p>'}` : '';
    if (!entries.length) {
        return `<div class="profile-work-base">
        <section class="profile-work-panel" aria-labelledby="workBaseProfessionsTitle">
            <h2 id="workBaseProfessionsTitle">Робоча база</h2>
            <p>Професію ще не призначено. Чек-листи й матеріали з’являться після призначення.</p>
            ${admissions}
            <p><a class="profile-inline-switch" href="/job-instructions">Мої посадові інструкції</a></p>
        </section>
    </div>`;
    }
    return `<div class="profile-work-base">
        <section class="profile-work-panel" aria-labelledby="workBaseProfessionsTitle">
            <h2 id="workBaseProfessionsTitle">Доступні професії</h2>
            ${professions.length > 1 ? `<div class="profile-work-base-roster" role="group" aria-label="Перемикач професій">${professions.join('')}</div>`
                : professions.length ? `<div class="profile-work-base-roster">${professions[0]}</div>` : '<p>Професії ще не призначено.</p>'}
            ${admissions}
        </section>
        <section class="profile-work-panel" aria-labelledby="workBaseInstructionsTitle">
            <h2 id="workBaseInstructionsTitle">Посадові інструкції</h2>
            <p>Обов’язки, правила й норма перерв для ваших посад. Там само можна позначити «Ознайомлений».</p>
            <a class="profile-inline-switch" href="/job-instructions">Відкрити мої інструкції</a>
        </section>
        <section id="work-base-checklists" class="profile-work-panel" tabindex="-1" aria-labelledby="workBaseChecklistsTitle">
            <h2 id="workBaseChecklistsTitle">Чек-листи професій</h2>
            ${entries.length ? renderProfileChecklistItemsForProfession(active) : '<p>Чек-листи з’являться після призначення професії.</p>'}
        </section>
        <section id="work-base-materials" class="profile-work-panel" tabindex="-1" aria-labelledby="workBaseMaterialsTitle">
            <h2 id="workBaseMaterialsTitle">Матеріали</h2>
            <div data-work-base-materials>${renderProfileWorkBaseMaterials()}</div>
        </section>
    </div>`;
}

function renderProfileAvatarPanel(avatar, currentColor) {
    return `
            <section class="profile-work-panel profile-settings-panel" id="profileAvatarSettings" aria-labelledby="profileAvatarSettingsTitle">
                <div class="profile-panel-head"><h2 id="profileAvatarSettingsTitle" tabindex="-1">Аватарка</h2></div>
                <div class="profile-avatar-editor">
                    <div>
                        <div id="profileAvatarPreview" class="profile-avatar-preview" style="background:${escapeHtml(currentColor)}">
                            ${avatar.url ? `<img src="${escapeHtml(avatar.url)}" alt="">` : escapeHtml(avatar.initial)}
                        </div>
                        <div class="profile-avatar-preview-hint">Так аватарка буде виглядати в меню та профілі</div>
                        <p id="profileAvatarStatus" class="profile-avatar-status" role="status" aria-live="polite" hidden></p>
                    </div>
                    <div class="profile-avatar-controls">
                        <input type="hidden" id="profileAvatarColor" value="${escapeHtml(currentColor)}">
                        <div class="profile-avatar-section">
                            <label>Літера замість фото</label>
                            <div class="profile-avatar-color-grid">
                                ${PROFILE_AVATAR_COLORS.map((color, index) => `<button type="button" class="${color.toLowerCase() === currentColor.toLowerCase() ? 'active' : ''}" style="background:${color}" data-color="${color}" title="${PROFILE_AVATAR_COLOR_NAMES[index] || color}" aria-label="Колір: ${(PROFILE_AVATAR_COLOR_NAMES[index] || color).toLowerCase()}" aria-pressed="${color.toLowerCase() === currentColor.toLowerCase()}" onclick="selectProfileAvatarColor('${color}')"></button>`).join('')}
                            </div>
                            <div class="profile-avatar-action-row">
                                <button type="button" class="profile-settings-primary" onclick="saveProfileAvatar('initials', this)">Зберегти літеру</button>
                            </div>
                        </div>
                        <div class="profile-avatar-upload-card">
                            <label for="profileAvatarFile">Фото з пристрою</label>
                            <div class="profile-avatar-upload-row">
                                <input id="profileAvatarFile" class="profile-avatar-file-input" type="file" accept="image/*" onchange="handleProfileAvatarFileChange(this)">
                                <label class="profile-avatar-file-pick" for="profileAvatarFile">
                                    <span>↑</span>
                                    <b id="profileAvatarFileName">Обрати фото</b>
                                    <small id="profileAvatarFileMeta">Будь-яке фото з пристрою — воно саме стане круглим</small>
                                </label>
                                <div class="profile-avatar-upload-actions" id="profileAvatarUploadActions" hidden>
                                    <button type="button" id="profileAvatarUploadBtn" class="profile-settings-primary" onclick="uploadProfileAvatarFile()" disabled>Зберегти фото</button>
                                    <button type="button" onclick="clearProfileAvatarFile()">Скинути вибір</button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </section>
`;
}

function renderProfileSettingsTab() {
    const avatar = profileAvatarData(profileData);
    const identity = profileData?.user || {};
    const currentColor = avatar.color || '#f59e0b';
    return `
        <div class="profile-settings-shell">
${renderProfileAvatarPanel(avatar, currentColor)}
            <section class="profile-work-panel profile-settings-panel profile-settings-account" aria-labelledby="profileAccountHeading">
                <div class="profile-panel-head"><h2 id="profileAccountHeading">Акаунт</h2></div>
                <div class="profile-settings-identity">
                    <dl>
                        <div><dt>Імʼя та прізвище</dt><dd>${escapeHtml(identity.name || 'Не задано')}</dd></div>
                        <div><dt>Логін для входу</dt><dd>${escapeHtml(identity.username || 'Не задано')}</dd></div>
                    </dl>
                </div>
                <section id="telegram-crm" data-telegram-crm-profile aria-labelledby="telegramCrmHeading"></section>
                <section id="menu-counters" class="profile-security-panel" data-menu-counters hidden aria-labelledby="menuCountersHeading"></section>
                <section id="sound-settings" class="profile-security-panel" data-sound-settings></section>
                ${renderProfileSecurityPanel()}
                <details class="profile-work-access" id="profileWorkAccess">
                    <summary>Робочий доступ</summary>
                    <p id="profileWorkAccessHint">Перевірте, чи доступні ваші задачі, графік, чат, афіша та навчання в Парку.</p>
                    <button type="button" class="btn btn-secondary" id="profileWorkAccessCheck" aria-describedby="profileWorkAccessHint">Перевірити робочий доступ</button>
                    <progress id="profileWorkAccessProgress" aria-label="Перевірка робочого доступу" hidden></progress>
                    <p id="profileWorkAccessStatus" role="status"></p>
                    <ul id="profileWorkAccessResults" hidden></ul>
                </details>
            </section>
        </div>`;
}

function getMenuCounterOptions() {
    return typeof Sidebar !== 'undefined' ? Sidebar.tileOptions?.() || [] : [];
}

// Counters above the menu: each one is switched on separately and kept in the account.
function mountProfileMenuCounters(section) {
    const options = getMenuCounterOptions();
    section.hidden = !options.length;
    if (!options.length) return;
    section.innerHTML = `
        <div class="profile-panel-head"><h3 id="menuCountersHeading">Лічильники в меню</h3></div>
        <p>Плитки з числами під іменем у лівому меню. Вибір однаковий на всіх ваших пристроях.</p>
        ${options.map(option => `<label class="snd-switch"><input type="checkbox" data-menu-counter="${escapeHtml(option.key)}"${option.enabled ? ' checked' : ''}><span class="snd-switch-track" aria-hidden="true"></span><span class="snd-sound-text"><b>${escapeHtml(option.label)}</b><small>${escapeHtml(option.hint)}</small></span></label>`).join('')}
        <p role="status" data-menu-counter-status></p>`;
    const inputs = [...section.querySelectorAll('[data-menu-counter]')];
    const status = section.querySelector('[data-menu-counter-status]');
    section.onchange = async event => {
        const input = event.target.closest('[data-menu-counter]');
        if (!input) return;
        inputs.forEach(item => { item.disabled = true; });
        status.textContent = 'Зберігаємо…';
        try {
            await Sidebar.saveTile(input.dataset.menuCounter, input.checked);
            status.textContent = 'Збережено.';
        } catch {
            input.checked = !input.checked;
            status.textContent = 'Не вдалося зберегти. Перевірте звʼязок і спробуйте ще раз.';
        } finally {
            inputs.forEach(item => { item.disabled = false; });
            input.focus();
        }
    };
}

// The choice made on another device arrives after the page has opened.
window.addEventListener('sidebar:tiles-changed', () => {
    const chosen = new Map(getMenuCounterOptions().map(option => [option.key, option.enabled]));
    document.querySelectorAll('[data-menu-counter]').forEach(input => {
        if (chosen.has(input.dataset.menuCounter)) input.checked = chosen.get(input.dataset.menuCounter);
    });
});

function renderProfileSecurityPanel() {
    const actions = `<div class="profile-security-actions">
                <button type="button" class="profile-settings-primary" onclick="openProfilePasswordModal()">Змінити пароль</button>
                <button type="button" class="profile-security-danger" onclick="revokeProfileSessions()">Вийти з усіх пристроїв</button>
                <button type="button" class="profile-phone-sign-out" onclick="profileSignOut()">Вийти</button>
            </div>`;
    if (!profileSecurityData) {
        return `
        <section class="profile-security-panel" aria-labelledby="profileSecurityHeading">
            <div class="profile-panel-head">
                <div>
                    <span class="profile-kicker">Безпека акаунта</span>
                    <h3 id="profileSecurityHeading">Пароль, пристрої, журнал</h3>
                </div>
            </div>
            <div class="profile-month-message">
                <p role="alert">Не вдалося завантажити дані безпеки.</p>
                <button type="button" class="profile-inline-switch" onclick="refreshProfileSecurityPanel()">Спробувати знову</button>
            </div>
            ${actions}
        </section>`;
    }
    const security = profileSecurityData;
    const user = security.user || profileUser(profileData);
    const rawSessions = Array.isArray(security.sessions) ? security.sessions : [];
    const sessions = normalizeProfileSecuritySessions(rawSessions);
    const events = Array.isArray(security.events) ? [...security.events].sort((a, b) =>
        profileSessionTimeValue(b.created_at || b.createdAt) - profileSessionTimeValue(a.created_at || a.createdAt)) : [];
    const passwordChanged = user.password_changed_at || user.passwordChangedAt;
    return `
        <section class="profile-security-panel" aria-labelledby="profileSecurityHeading">
            <div class="profile-panel-head">
                <div>
                    <span class="profile-kicker">Безпека акаунта</span>
                    <h3 id="profileSecurityHeading">Пароль, пристрої, журнал</h3>
                </div>
                <span>Активні пристрої: ${sessions.length}</span>
            </div>
            <div class="profile-security-grid">
                ${profileSecurityMetric('Пароль', passwordChanged ? profileFormatTime(passwordChanged) : 'ще не змінювався', passwordChanged ? 'остання зміна' : '', passwordChanged ? 'ok' : '')}
            </div>
            ${actions}
            <div class="profile-security-columns">
                <div class="profile-security-card">
                    <div class="profile-security-card-head">
                        <b>Активні пристрої</b>
                        ${rawSessions.length > sessions.length ? '<span>Повторні входи з одного пристрою обʼєднано</span>' : ''}
                    </div>
                    ${renderProfileSecurityList(sessions, renderProfileSessionRow, 'пристрої', 'Активних пристроїв не знайдено.')}
                </div>
                <div class="profile-security-card">
                    <div class="profile-security-card-head">
                        <b>Журнал акаунта</b>
                        <span>паролі, ролі, входи</span>
                    </div>
                    ${renderProfileSecurityList(events, renderProfileSecurityEventRow, 'події', 'Подій безпеки акаунта ще немає.')}
                </div>
            </div>
        </section>`;
}

function renderProfileSecurityList(items, renderRow, label, empty) {
    const limit = 5;
    if (!items.length) return `<p class="profile-security-empty">${empty}</p>`;
    return items.slice(0, limit).map(renderRow).join('') + (items.length > limit ? `
        <details class="profile-security-more">
            <summary><span>Показати ще: ${label} (${items.length - limit})</span><span>Згорнути: ${label}</span></summary>
            ${items.slice(limit).map(renderRow).join('')}
        </details>` : '');
}

function profileSecurityMetric(label, value, hint, tone = '') {
    return `
        <div class="profile-security-metric ${tone}">
            <span>${escapeHtml(label)}</span>
            <b>${escapeHtml(value)}</b>
            <small>${escapeHtml(hint || '')}</small>
        </div>`;
}

function profileSessionTimeValue(value) {
    const time = value ? new Date(value).getTime() : 0;
    return Number.isFinite(time) ? time : 0;
}

function normalizeProfileSecuritySessions(sessions = []) {
    const grouped = new Map();
    sessions.forEach(session => {
        const label = sessionDeviceLabel(session);
        const ip = session.ip_address || session.ipAddress || 'IP не зафіксовано';
        const key = `${label}|${ip}`;
        const createdAt = session.created_at || session.createdAt || null;
        const expiresAt = session.expires_at || session.expiresAt || null;
        const createdMs = profileSessionTimeValue(createdAt);
        const expiresMs = profileSessionTimeValue(expiresAt);
        const current = grouped.get(key);
        if (!current) {
            grouped.set(key, {
                ...session,
                deviceLabel: label,
                ipAddress: ip,
                tokenCount: 1,
                latestCreatedMs: createdMs,
                latestExpiresMs: expiresMs,
                created_at: createdAt,
                expires_at: expiresAt
            });
            return;
        }
        current.tokenCount += 1;
        if (createdMs >= current.latestCreatedMs) {
            current.latestCreatedMs = createdMs;
            current.created_at = createdAt;
            current.createdAt = createdAt;
        }
        if (expiresMs >= current.latestExpiresMs) {
            current.latestExpiresMs = expiresMs;
            current.expires_at = expiresAt;
            current.expiresAt = expiresAt;
        }
    });
    return Array.from(grouped.values())
        .sort((a, b) => (b.latestCreatedMs || 0) - (a.latestCreatedMs || 0));
}

function sessionDeviceLabel(session) {
    const device = String(session.device_info || session.deviceInfo || '').trim();
    if (!device) return 'Невідомий пристрій';
    if (/iPhone|iPad|Android/i.test(device)) return 'Мобільний браузер';
    if (/Windows/i.test(device)) return 'Windows браузер';
    if (/Mac OS|Macintosh/i.test(device)) return 'Mac браузер';
    if (/Linux|X11/i.test(device)) return 'Linux браузер';
    if (/^(?:node|undici|axios|curl|python|okhttp|PostmanRuntime)\b/i.test(device)) return 'Програмний вхід';
    return device.slice(0, 80);
}

function renderProfileSessionRow(session) {
    const ip = session.ipAddress || session.ip_address || 'IP не зафіксовано';
    const tokenCount = Number(session.tokenCount || 1);
    return `
        <div class="profile-security-row">
            <div>
                <b>${escapeHtml(session.deviceLabel || sessionDeviceLabel(session))}</b>
                <span>${escapeHtml(ip)}</span>
            </div>
            <small>${profileFormatTime(session.created_at || session.createdAt)} → ${profileFormatTime(session.expires_at || session.expiresAt)}${tokenCount > 1 ? ` · ${tokenCount} входів згруповано` : ''}</small>
        </div>`;
}

function accountSecurityEventLabel(type) {
    const labels = {
        login_success: 'Вхід виконано',
        login_failed: 'Невдала спроба входу',
        session_logout: 'Вихід із пристрою',
        password_changed: 'Пароль змінено',
        password_reset_by_admin: 'Пароль скинуто адміністратором',
        password_one_time_reissued: 'Видано новий тимчасовий пароль',
        sessions_revoked: 'Вихід з усіх пристроїв',
        account_created: 'Акаунт створено',
        account_created_with_staff_link: 'Акаунт створено і привʼязано до працівника',
        account_profile_updated: 'Профіль акаунта змінено',
        account_profile_staff_linked: 'Акаунт привʼязано до працівника',
        account_profile_staff_unlinked: 'Акаунт відвʼязано від працівника',
        account_staff_unlinked: 'Акаунт відвʼязано від працівника',
        bulk_account_created_with_staff_link: 'Акаунт створено масово',
        account_impersonation_started: 'Вхід від імені користувача',
        account_roles_updated: 'Ролі та доступ змінено',
        account_access_updated: 'Ролі та доступ змінено',
        account_activated: 'Акаунт активовано',
        account_deactivated: 'Акаунт деактивовано'
    };
    return labels[type] || 'Подія акаунта';
}

function accountSecurityReasonLabel(reason) {
    const labels = {
        auth_login: 'вхід',
        password_mismatch: 'невірний пароль',
        user_not_found: 'користувача не знайдено',
        inactive_account: 'акаунт вимкнено',
        self_service: 'самостійна дія',
        account_management: 'керування акаунтом',
        logout_current_device: 'поточний пристрій',
        logout_all_devices: 'усі пристрої'
    };
    return labels[reason] || reason || '';
}

function accountSecurityEventDetails(event) {
    const details = event.details && typeof event.details === 'object' ? event.details : {};
    const type = event.event_type || event.eventType;
    if (type === 'account_roles_updated' || type === 'account_access_updated') {
        const parts = [];
        if (details.oldRole || details.newRole) parts.push(`${details.oldRole || '—'} → ${details.newRole || '—'}`);
        if (details.changed?.extraRoles) parts.push('додаткові ролі оновлено');
        if (details.changed?.pageAllowlist) parts.push('сторінки доступу оновлено');
        if (details.changed?.actionAllowlist) parts.push('дозволи дій оновлено');
        if (details.changed?.actionDenylist) parts.push('заборони дій оновлено');
        return parts.join(' · ');
    }
    if (type === 'login_failed') return accountSecurityReasonLabel(details.reason || event.reason);
    if (type === 'login_success') return '';
    if (type === 'session_logout') return 'цей пристрій';
    if (type === 'sessions_revoked') return details.scope === 'all_devices' ? 'усі пристрої' : '';
    if (type === 'account_impersonation_started') return details.targetRole ? `роль: ${profileRoleLabel(details.targetRole)}` : '';
    if (type === 'password_reset_by_admin' || type === 'password_one_time_reissued') {
        return details.sessionsRevoked ? 'старі сесії відкликано' : '';
    }
    if (type === 'account_created') {
        return details.role ? `роль: ${details.role}` : '';
    }
    return '';
}

function renderProfileSecurityEventRow(event) {
    const actor = event.actor_username || event.actorUsername || 'CRM';
    const target = event.target_username || event.targetUsername || '';
    const reason = event.reason || '';
    const actorSubject = target && target !== actor
        ? `${actor} → ${target}`
        : actor;
    const detail = accountSecurityEventDetails(event);
    const meta = [
        actorSubject,
        accountSecurityReasonLabel(reason),
        detail
    ].filter(Boolean).join(' · ');
    return `
        <div class="profile-security-row">
            <div>
                <b>${escapeHtml(accountSecurityEventLabel(event.event_type || event.eventType))}</b>
                <span>${escapeHtml(meta)}</span>
            </div>
            <small>${profileFormatTime(event.created_at || event.createdAt)}</small>
        </div>`;
}

async function refreshProfileSecurityPanel() {
    profileSecurityData = await apiGet('/auth/security');
    if (activeTab === 'settings') {
        const tabContent = document.getElementById('tabContent');
        if (tabContent) {
            tabContent.innerHTML = renderTabContent();
            attachProfileListeners();
        }
    }
}

async function profileSecurityFetch(path, options = {}, unknownOutcome = 'Не вдалося з\'єднатися. Спробуйте ще раз.') {
    let response;
    try {
        response = await fetch(`/api${path}`, {
            ...options,
            headers: { ...getAuthHeaders(), ...(options.headers || {}) }
        });
    } catch {
        // A lost connection leaves the outcome unknown: the server may have applied the change before the reply was cut off.
        return { success: false, error: unknownOutcome };
    }
    if (handleAuthError(response)) return { success: false, error: 'Потрібна повторна авторизація' };
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { success: false, error: /[А-ЩЬЮЯҐЄІЇа-щьюяґєії]/.test(data.error || '') ? data.error : 'Не вдалося виконати дію. Спробуйте ще раз.' };
    return { success: true, ...data };
}

async function openProfilePasswordModal() {
    if (typeof formModal !== 'function') {
        if (typeof showNotification === 'function') showNotification('Форма зміни пароля недоступна', 'error');
        return;
    }
    const values = await formModal('Змінити пароль', [
        { key: 'currentPassword', label: 'Поточний пароль', type: 'password', required: true, acceptMultilinePassword: true },
        { key: 'newPassword', label: 'Новий пароль', type: 'password', required: true },
        { key: 'repeatPassword', label: 'Повторіть новий пароль', type: 'password', required: true }
    ], { okText: 'Оновити пароль', type: 'warning', icon: '🔐' });
    if (!values) return;
    if (String(values.newPassword || '').length < 8) {
        if (typeof showNotification === 'function') showNotification('Новий пароль має бути не менше 8 символів', 'error');
        return;
    }
    if (values.newPassword !== values.repeatPassword) {
        if (typeof showNotification === 'function') showNotification('Нові паролі не збігаються', 'error');
        return;
    }
    const result = await profileSecurityFetch('/auth/password', {
        method: 'PUT',
        body: JSON.stringify({
            currentPassword: values.currentPassword,
            newPassword: values.newPassword
        })
    }, 'Не вдалося з\'єднатися. Невідомо, чи пароль змінено: спробуйте увійти з новим.');
    if (!result.success) {
        if (typeof showNotification === 'function') showNotification(result.error || 'Не вдалося змінити пароль', 'error');
        return;
    }
    if (typeof showNotification === 'function') showNotification('Пароль оновлено', 'success');
    await refreshProfileSecurityPanel();
}

// Sign-out from a profile button: warns first about unsent chat messages (js/auth.js).
function profileSignOut() {
    if (typeof requestLogout === 'function') return requestLogout();
    return logout();
}

async function revokeProfileSessions() {
    let confirmed = false;
    // The server ends the sessions before sign-out, so the unsent warning is part of this confirmation.
    const unsentChat = typeof readUnsentChatCount === 'function' ? readUnsentChatCount() : 0;
    const unsentNote = unsentChat > 0
        ? ' Також зникнуть ' + unsentChat + ' невідправлених повідомлень у чаті з цього пристрою.'
        : '';
    if (typeof confirmModal === 'function') {
        confirmed = await confirmModal('Завершити всі активні сесії? Поточний пристрій теж вийде з CRM.' + unsentNote, {
            type: 'danger',
            okText: 'Завершити сесії',
            cancelText: 'Скасувати'
        });
    } else if (typeof showNotification === 'function') {
        showNotification('Підтвердження недоступне. Оновіть сторінку і повторіть дію.', 'error');
    }
    if (!confirmed) return;
    const result = await profileSecurityFetch('/auth/security/revoke-sessions', { method: 'POST', body: '{}' },
        'Не вдалося з\'єднатися. Невідомо, чи сесії завершено: перевірте список пристроїв.');
    if (!result.success) {
        if (typeof showNotification === 'function') showNotification(result.error || 'Не вдалося завершити сесії', 'error');
        return;
    }
    if (typeof showNotification === 'function') showNotification('Сесії завершено. Потрібен повторний вхід.', 'success');
    setTimeout(() => logout(), 700);
}

function paintProfileAvatarPreview(mode = 'initials') {
    const preview = document.getElementById('profileAvatarPreview');
    if (!preview) return;
    const color = document.getElementById('profileAvatarColor')?.value || '#f59e0b';
    const url = String(profileAvatarPhotoUrl(profileData) || '').trim();
    preview.innerHTML = '';
    if (mode === 'image' && url) {
        const img = document.createElement('img');
        img.src = url;
        img.alt = '';
        preview.style.background = 'transparent';
        preview.appendChild(img);
        return;
    }
    preview.style.background = color;
    preview.textContent = profileAvatarData().initial;
}

function selectProfileAvatarColor(color) {
    const input = document.getElementById('profileAvatarColor');
    if (input) input.value = color;
    document.querySelectorAll('.profile-avatar-color-grid button').forEach(btn => {
        const selected = (btn.dataset.color || '').toLowerCase() === color.toLowerCase();
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-pressed', String(selected));
    });
    paintProfileAvatarPreview('initials');
}

function formatProfileFileSize(bytes) {
    const size = Number(bytes || 0);
    if (!size) return '0 КБ';
    if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} МБ`;
    return `${Math.ceil(size / 1024)} КБ`;
}

let profileAvatarPrepared = null;
let profileAvatarPrepareToken = 0;
const PROFILE_AVATAR_FILE_HINT = 'Будь-яке фото з пристрою — воно саме стане круглим';

function setProfileAvatarStatus(message = '', kind = 'error') {
    const status = document.getElementById('profileAvatarStatus');
    if (!status) return;
    status.textContent = message;
    status.hidden = !message;
    status.dataset.kind = message ? kind : '';
    if (message && kind === 'error' && typeof showNotification === 'function') showNotification(message, 'error');
}

function releaseProfileAvatarPrepared() {
    profileAvatarPrepareToken += 1;
    if (profileAvatarPrepared?.url) URL.revokeObjectURL(profileAvatarPrepared.url);
    profileAvatarPrepared = null;
}

function clearProfileAvatarFile(options = {}) {
    const input = document.getElementById('profileAvatarFile');
    const nameEl = document.getElementById('profileAvatarFileName');
    const metaEl = document.getElementById('profileAvatarFileMeta');
    const uploadBtn = document.getElementById('profileAvatarUploadBtn');
    const pick = document.querySelector('.profile-avatar-file-pick');
    releaseProfileAvatarPrepared();
    if (input) input.value = '';
    if (nameEl) nameEl.textContent = 'Обрати фото';
    if (metaEl) metaEl.textContent = PROFILE_AVATAR_FILE_HINT;
    if (uploadBtn) uploadBtn.disabled = true;
    if (pick) pick.classList.remove('has-file');
    const uploadActions = document.getElementById('profileAvatarUploadActions');
    if (uploadActions) uploadActions.hidden = true;
    if (options.keepStatus !== true) setProfileAvatarStatus('');
    if (options.restorePreview !== false) {
        const hasUrl = String(profileAvatarPhotoUrl(profileData) || '').trim();
        paintProfileAvatarPreview(hasUrl ? 'image' : 'initials');
    }
}

// Any image is accepted: the phone photo is decoded (EXIF orientation applied), cut to a centred
// square, scaled to at most 512 px and re-encoded as JPEG before it is previewed and uploaded.
async function handleProfileAvatarFileChange(input) {
    const file = input?.files?.[0];
    const nameEl = document.getElementById('profileAvatarFileName');
    const metaEl = document.getElementById('profileAvatarFileMeta');
    const uploadBtn = document.getElementById('profileAvatarUploadBtn');
    const pick = document.querySelector('.profile-avatar-file-pick');
    if (uploadBtn) uploadBtn.disabled = true;
    if (!file) {
        clearProfileAvatarFile();
        return;
    }
    releaseProfileAvatarPrepared();
    const token = profileAvatarPrepareToken;
    setProfileAvatarStatus('Готуємо фото…', 'info');
    if (nameEl) nameEl.textContent = file.name || 'Фото';
    if (metaEl) metaEl.textContent = 'Готуємо фото…';

    let prepared;
    try {
        if (!window.AvatarImage) throw new Error('Не вдалося підготувати фото. Оновіть сторінку і спробуйте ще раз.');
        prepared = await window.AvatarImage.prepare(file);
    } catch (error) {
        if (token !== profileAvatarPrepareToken) return;
        clearProfileAvatarFile({ keepStatus: true });
        setProfileAvatarStatus(error?.userMessage || error?.message || 'Не вдалося прочитати це фото.', 'error');
        return;
    }
    if (token !== profileAvatarPrepareToken) return;

    const url = URL.createObjectURL(prepared.blob);
    profileAvatarPrepared = { blob: prepared.blob, url, name: file.name || 'avatar' };
    setProfileAvatarStatus('');
    if (metaEl) metaEl.textContent = `${formatProfileFileSize(prepared.blob.size)} · готово до збереження`;
    if (uploadBtn) uploadBtn.disabled = false;
    if (pick) pick.classList.add('has-file');
    const uploadActions = document.getElementById('profileAvatarUploadActions');
    if (uploadActions) uploadActions.hidden = false;

    const preview = document.getElementById('profileAvatarPreview');
    if (preview) {
        preview.innerHTML = '';
        const img = document.createElement('img');
        img.src = url;
        img.alt = 'Попередній перегляд аватарки';
        preview.style.background = 'transparent';
        preview.appendChild(img);
    }
}

function applyProfileAvatarResult(result, message = 'Аватарку оновлено') {
    if (!result?.success || !result.user) {
        if (typeof showNotification === 'function') showNotification(result?.error || 'Не вдалося зберегти аватарку', 'error');
        return false;
    }
    profileData.user = { ...(profileData.user || {}), ...result.user };
    try {
        const saved = JSON.parse(localStorage.getItem('pzp_current_user') || '{}');
        const next = { ...saved, ...result.user };
        localStorage.setItem('pzp_current_user', JSON.stringify(next));
        if (typeof AppState !== 'undefined') AppState.currentUser = { ...(AppState.currentUser || {}), ...next };
    } catch {
        localStorage.setItem('pzp_current_user', JSON.stringify(result.user));
        if (typeof AppState !== 'undefined') AppState.currentUser = result.user;
    }
    if (typeof Sidebar !== 'undefined' && Sidebar.initUserCard) Sidebar.initUserCard();
    if (typeof showNotification === 'function') showNotification(message, 'success');
    renderProfile();
    return true;
}

async function uploadProfileAvatarFile() {
    const prepared = profileAvatarPrepared;
    if (!prepared?.blob) {
        setProfileAvatarStatus('Оберіть фото з пристрою', 'error');
        return;
    }

    const button = document.getElementById('profileAvatarUploadBtn');
    const originalText = button?.textContent || 'Завантажити';
    if (button) {
        button.disabled = true;
        button.textContent = 'Завантаження...';
    }

    try {
        const body = new FormData();
        body.append('file', prepared.blob, 'avatar.jpg');
        const response = await fetch('/api/auth/profile/avatar/upload', {
            method: 'POST',
            headers: getAuthHeaders(false),
            body
        });
        if (handleAuthError(response)) return;
        const result = await response.json().catch(() => null);
        if (!response.ok) {
            // Always the real server text; a proxy answer without JSON gets the status code instead.
            const serverText = result?.error || result?.message || `Сервер відхилив фото (код ${response.status})`;
            setProfileAvatarStatus(serverText, 'error');
            return;
        }
        setProfileAvatarStatus('');
        releaseProfileAvatarPrepared();
        applyProfileAvatarResult(result || {}, 'Фото профілю оновлено');
    } catch (err) {
        const offline = err instanceof TypeError || !err?.message;
        setProfileAvatarStatus(offline ? 'Немає зʼєднання із сервером. Перевірте інтернет і повторіть спробу.' : err.message, 'error');
    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = originalText;
        }
    }
}

async function saveProfileAvatar(type, button = null) {
    if (button?.disabled) return;
    const payload = {
        avatarType: type,
        avatarEmoji: '',
        avatarColor: document.getElementById('profileAvatarColor')?.value || '#f59e0b',
        avatarUrl: type === 'image' ? String(profileAvatarPhotoUrl(profileData) || '').trim() : ''
    };
    const originalText = button?.textContent;
    if (button) {
        button.disabled = true;
        button.textContent = 'Зберігаємо...';
    }
    try {
        applyProfileAvatarResult(await apiPatch('/auth/profile/avatar', payload));
    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = originalText;
        }
    }
}

function cabinetList(name) {
    const list = myCabinetData?.[name];
    return Array.isArray(list) ? list : [];
}

function cabinetPlanningList(name) {
    const list = myCabinetData?.planning?.[name];
    return Array.isArray(list) ? list : [];
}

function findCabinetTask(taskId) {
    const id = Number(taskId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const buckets = ['all', 'today', 'deferred', 'overdue', 'waiting', 'private', 'createdByMe', 'completedTodayTasks', 'completedHistory'];
    for (const bucket of buckets) {
        const found = cabinetList(bucket).find(task => Number(task.id || task.taskId || task.task_id) === id);
        if (found) return found;
    }
    for (const bucket of CABINET_PLANNING_TASK_BUCKETS) {
        const found = cabinetPlanningList(bucket).find(task => Number(task.id || task.taskId || task.task_id) === id);
        if (found) return found;
    }
    return null;
}

const CABINET_ACTIVE_TASK_BUCKETS = ['all', 'focus', 'today', 'next', 'deferred', 'waiting', 'private', 'overdue', 'inbox', 'createdByMe'];
const CABINET_PLANNING_TASK_BUCKETS = ['all', 'overdue', 'today', 'tomorrow', 'dayAfterTomorrow', 'plusThreeDays', 'monthEnd', 'noDate', 'future', 'focusDate'];
const cabinetBucketLoadStates = new Map();
const CABINET_PROJECTION_TIMEOUT_MS = 15000;
const CABINET_BUCKET_PAGE_LIMIT = 80;

function cabinetProjectionTaskId(task = {}) {
    return normalizeCabinetTaskId(task?.id || task?.taskId || task?.task_id);
}

function forEachCabinetProjectionTaskList(callback) {
    if (!myCabinetData || typeof myCabinetData !== 'object') return;
    Object.keys(myCabinetData).forEach(key => {
        if (Array.isArray(myCabinetData[key])) callback(myCabinetData, key, key);
    });
    const planning = myCabinetData.planning;
    if (!planning || typeof planning !== 'object') return;
    Object.keys(planning).forEach(key => {
        if (Array.isArray(planning[key])) callback(planning, key, `planning.${key}`);
    });
}

function removeCabinetTaskFromProjection(taskId) {
    const id = normalizeCabinetTaskId(taskId);
    const removed = { task: null, buckets: [] };
    if (!id || !myCabinetData || typeof myCabinetData !== 'object') return removed;
    CABINET_ACTIVE_TASK_BUCKETS.forEach(bucket => {
        const list = myCabinetData[bucket];
        if (!Array.isArray(list)) return;
        for (let index = list.length - 1; index >= 0; index -= 1) {
            if (cabinetProjectionTaskId(list[index]) !== id) continue;
            const [task] = list.splice(index, 1);
            if (!removed.task) removed.task = task;
            removed.buckets.push(bucket);
        }
    });
    const planning = myCabinetData.planning;
    if (planning && typeof planning === 'object') {
        CABINET_PLANNING_TASK_BUCKETS.forEach(bucket => {
            const list = planning[bucket];
            if (!Array.isArray(list)) return;
            for (let index = list.length - 1; index >= 0; index -= 1) {
                if (cabinetProjectionTaskId(list[index]) !== id) continue;
                const [task] = list.splice(index, 1);
                if (!removed.task) removed.task = task;
                removed.buckets.push(`planning.${bucket}`);
            }
            if (!removed.buckets.includes(`planning.${bucket}`)) return;
            const meta = cabinetBucketMeta(bucket);
            if (!meta) return;
            meta.total = Math.max(0, Number(meta.total) - 1);
            meta.returned = list.length;
            if (meta.nextCursor) meta.nextCursor.offset = Math.max(0, Number(meta.nextCursor.offset) - 1);
        });
    }
    return removed;
}

function bumpCabinetNumber(target, key, delta, min = 0) {
    if (!target || typeof target !== 'object') return;
    const current = Number(target[key] || 0);
    const next = current + delta;
    target[key] = min === null ? next : Math.max(min, next);
}

function normalizeCabinetCompletedTaskForProjection(task = {}, fallback = {}) {
    const now = new Date().toISOString();
    const completedAt = task.completedAt || task.completed_at || now;
    const actualSecondsToday = task.actualSecondsToday ?? task.actual_seconds_today ?? fallback.actualSecondsToday ?? fallback.actual_seconds_today ?? 0;
    return {
        ...fallback,
        ...task,
        status: 'done',
        workflowState: 'done',
        workflow_state: 'done',
        completedAt,
        completed_at: completedAt,
        completedParentToday: true,
        completedTodayKind: 'task',
        actualSecondsToday,
        updatedAt: task.updatedAt || task.updated_at || completedAt,
        updated_at: task.updated_at || task.updatedAt || completedAt
    };
}

function syncCabinetProjectionCountersFromBuckets() {
    if (!myCabinetData?.stats) return;
    myCabinetData.stats.waitingCount = cabinetList('waiting').length;
    myCabinetData.stats.overdueCount = cabinetList('overdue').length;
    myCabinetData.stats.deferredCount = cabinetList('deferred').length;
    myCabinetData.stats.privateCount = cabinetList('private').length;
    myCabinetData.stats.inboxCount = cabinetList('inbox').length;
    myCabinetData.stats.focusCount = cabinetList('focus').length;
}

function applyCabinetCompletionStats(removedBuckets = []) {
    if (!myCabinetData || typeof myCabinetData !== 'object') return;
    myCabinetData.stats = myCabinetData.stats || {};
    const stats = myCabinetData.stats;
    stats.taskQuick = stats.taskQuick || {};
    const quick = stats.taskQuick;
    bumpCabinetNumber(stats, 'todayDone', 1, 0);
    bumpCabinetNumber(quick, 'completed', 1, 0);
    bumpCabinetNumber(quick, 'completedToday', 1, 0);
    bumpCabinetNumber(quick, 'completedTotal', 1, 0);
    bumpCabinetNumber(quick, 'completedUnitsToday', 1, 0);
    bumpCabinetNumber(quick, 'completedUnitsTotal', 1, 0);
    bumpCabinetNumber(quick, 'completedParentToday', 1, 0);
    bumpCabinetNumber(quick, 'completedParentTotal', 1, 0);

    const hadToday = removedBuckets.includes('today');
    const hadOverdue = removedBuckets.includes('overdue');
    if (hadToday) {
        bumpCabinetNumber(stats, 'todayPlanned', -1, 0);
        bumpCabinetNumber(stats, 'todayWorkloadCount', -1, 0);
        bumpCabinetNumber(quick, 'todayRemaining', -1, 0);
    }
    if (hadOverdue) {
        bumpCabinetNumber(stats, 'overdueCarryover', -1, 0);
        bumpCabinetNumber(stats, 'overdueCarryoverCount', -1, 0);
        bumpCabinetNumber(quick, 'overdueCarryover', -1, 0);
    }
    if (hadToday || hadOverdue) {
        bumpCabinetNumber(stats, 'activeMyDay', -1, 0);
        bumpCabinetNumber(stats, 'activeMyDayCount', -1, 0);
        bumpCabinetNumber(quick, 'remaining', -1, 0);
        bumpCabinetNumber(quick, 'activeMyDay', -1, 0);
    }
    quick.completedHistoryShown = cabinetCompletedHistoryList().length;
    quick.completedHistoryOverflow = Math.max(0, Number(quick.completedParentTotal ?? quick.completedTotal ?? 0) - quick.completedHistoryShown);
    syncCabinetProjectionCountersFromBuckets();
}

function applyCabinetTaskStatusToProjection(taskId, status, resultTask = {}, fallbackTask = {}) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id || !myCabinetData || typeof myCabinetData !== 'object') return false;
    if (status !== 'done') return false;
    const removed = removeCabinetTaskFromProjection(id);
    const baseTask = resultTask && Object.keys(resultTask).length ? resultTask : (removed.task || fallbackTask || {});
    const completedTask = normalizeCabinetCompletedTaskForProjection(baseTask, removed.task || fallbackTask || {});
    completedTask.id = completedTask.id || id;
    myCabinetData.completedHistory = Array.isArray(myCabinetData.completedHistory) ? myCabinetData.completedHistory : [];
    myCabinetData.completedHistory = myCabinetData.completedHistory.filter(task => cabinetProjectionTaskId(task) !== id);
    myCabinetData.completedHistory.unshift(completedTask);
    myCabinetData.completedHistory = myCabinetData.completedHistory.slice(0, CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT);
    myCabinetData.completedTodayTasks = Array.isArray(myCabinetData.completedTodayTasks) ? myCabinetData.completedTodayTasks : [];
    myCabinetData.completedTodayTasks = myCabinetData.completedTodayTasks.filter(task => cabinetProjectionTaskId(task) !== id);
    myCabinetData.completedTodayTasks.unshift(completedTask);
    applyCabinetCompletionStats(removed.buckets);
    syncCabinetCompletionHistoryStateFromProjection(myCabinetData);
    return true;
}

function applyCabinetTaskPriorityToProjection(taskId, priority = 'normal', resultTask = {}) {
    const id = normalizeCabinetTaskId(taskId);
    const normalized = normalizeCabinetPriority(priority);
    if (!id || !myCabinetData || typeof myCabinetData !== 'object') return false;
    let updated = false;
    forEachCabinetProjectionTaskList((owner, key) => {
        owner[key] = owner[key].map(task => {
            if (cabinetProjectionTaskId(task) !== id) return task;
            updated = true;
            return {
                ...task,
                ...(resultTask || {}),
                priority: normalized,
                taskPriority: normalized,
                priority_level: normalized
            };
        });
    });
    return updated;
}

function cabinetTaskIsActiveInProjection(taskId) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id || !myCabinetData || typeof myCabinetData !== 'object') return false;
    const inList = list => Array.isArray(list) && list.some(task => cabinetProjectionTaskId(task) === id);
    if (CABINET_ACTIVE_TASK_BUCKETS.some(bucket => inList(myCabinetData[bucket]))) return true;
    const planning = myCabinetData.planning;
    return Boolean(planning && typeof planning === 'object'
        && CABINET_PLANNING_TASK_BUCKETS.some(bucket => inList(planning[bucket])));
}

function reapplyCabinetLocalCompletions(sinceSequence) {
    cabinetMutationLedger.doneSince(sinceSequence).forEach(id => {
        if (cabinetTaskIsActiveInProjection(id)) applyCabinetTaskStatusToProjection(id, 'done', {}, {});
    });
}

function noteCabinetLocalMutation(taskId, status) {
    if (status === 'done') cabinetMutationLedger.recordDone(taskId);
    else cabinetMutationLedger.recordReopened(taskId);
    cabinetProjectionRecent = { path: '', at: 0, data: null };
}

function scheduleCabinetProjectionRefresh(delay = 900) {
    if (cabinetProjectionRefreshTimer) clearTimeout(cabinetProjectionRefreshTimer);
    cabinetProjectionRefreshTimer = setTimeout(() => {
        cabinetProjectionRefreshTimer = null;
        if (cabinetCompletionGate.pending() > 0) {
            scheduleCabinetProjectionRefresh(delay);
            return;
        }
        if (!isOwnProfile || !isProfileTaskProjectionTab(activeTab)) return;
        refreshMyCabinetTab({ silent: true, force: true }).catch(error => console.warn('Profile cabinet background refresh failed', error));
    }, delay);
}

function cabinetTaskProjectionContainsId(data, taskId) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id || !data || typeof data !== 'object') return false;
    const buckets = ['all', 'today', 'deferred', 'overdue', 'waiting', 'private', 'createdByMe', 'completedTodayTasks', 'completedHistory'];
    const foundInLegacyBuckets = buckets.some(bucket => Array.isArray(data[bucket])
        && data[bucket].some(task => normalizeCabinetTaskId(task?.id || task?.taskId || task?.task_id) === id));
    if (foundInLegacyBuckets) return true;
    const planning = data.planning;
    return Boolean(planning && typeof planning === 'object' && CABINET_PLANNING_TASK_BUCKETS.some(bucket => Array.isArray(planning[bucket])
        && planning[bucket].some(task => normalizeCabinetTaskId(task?.id || task?.taskId || task?.task_id) === id)));
}

function createdCabinetTaskId(result = {}) {
    return normalizeCabinetTaskId(result?.task?.id || result?.task?.taskId || result?.task?.task_id || result?.taskId || result?.task_id || result?.id);
}

function renderCabinetActiveTab() {
    const tabContent = document.getElementById('tabContent');
    if (tabContent && isProfileTaskProjectionTab(activeTab)) {
        const restore = window.ProfileMyDay?.preservePosition(tabContent);
        window.TaskUI?.closeActionMenu?.();
        const workspace = tabContent.querySelector('.park-my-day #cabinetMyDaySegmentPanel');
        if (workspace) {
            workspace.outerHTML = renderParkMyDayWorkspace();
            tabContent.querySelector('[data-park-my-day-notice]').innerHTML = renderCabinetLoadNotice();
            tabContent.querySelector('[data-cabinet-completion-pulse]').outerHTML = renderCabinetCompletionPulse();
            const reminders = tabContent.querySelector('[data-park-my-day-reminders]');
            if (reminders) reminders.innerHTML = renderMyDayHrReminders();
        } else {
            tabContent.innerHTML = renderTabContent();
        }
        attachProfileListeners();
        restore?.();
        if (pendingMyDayPeriod) {
            const period = tabContent.querySelector(`[data-park-period="${pendingMyDayPeriod}"]`);
            if (period) {
                pendingMyDayPeriod = null;
                window.requestAnimationFrame(() => period.scrollIntoView({ block: 'nearest' }));
            }
        }
        if (initialHrReminderLinkPending) {
            initialHrReminderLinkPending = false;
            if (activeTab === 'myday' && window.location.hash === '#hr-personal-reminders') {
                window.requestAnimationFrame(() => {
                    document.getElementById('hr-personal-reminders')?.scrollIntoView({ block: 'center' });
                });
            }
        }
    }
}

function cabinetCompletedHistoryList() {
    const state = syncCabinetCompletionHistoryStateFromProjection();
    return Array.isArray(state.items) ? state.items : cabinetList('completedHistory');
}

const MY_DAY_PERIODS = ['today', 'overdue', 'future'];

async function loadCompleteMyDayPeriods(projection, { timeoutMs, isCurrent }) {
    await Promise.all(MY_DAY_PERIODS.map(async bucket => {
        let meta = cabinetBucketMeta(bucket, projection);
        if (!meta?.hasMore) return;
        const total = meta.total;
        const today = projection.meta?.calendar?.today;
        const incompleteMessage = 'Не вдалося завантажити повний список задач.';
        while (meta.hasMore && isCurrent()) {
            const offset = meta.offset + meta.returned;
            const params = new URLSearchParams({
                planningView: 'my-day',
                bucket,
                offset: String(offset),
                limit: String(CABINET_BUCKET_PAGE_LIMIT)
            });
            const page = await apiGetScopedJson(`/tasks/my-cabinet?${params}`, { timeoutMs });
            if (!isCurrent()) return;
            const next = page?.meta?.bucketPage;
            if (!next || next.offset !== offset || next.total !== total
                || !Number.isInteger(next.returned) || next.returned < 1
                || next.returned !== page.tasks?.length
                || next.hasMore !== (offset + next.returned < total)
                || (today && page.meta.calendar?.today !== today)) {
                throw new Error(incompleteMessage);
            }
            mergeCabinetBucketPage(bucket, page, projection);
            meta = next;
        }
        if (isCurrent() && projection.planning?.[bucket]?.length !== total) {
            throw new Error(incompleteMessage);
        }
    }));
}

function cabinetBucketMeta(bucket = '', projection = myCabinetData) {
    const key = String(bucket || '').trim();
    const meta = projection?.meta || {};
    if (key === 'completedToday') return meta.buckets?.completedToday || meta.completedToday || null;
    if (key === 'completedHistory') return meta.buckets?.completedHistory || meta.completedHistory || null;
    return meta.buckets?.planning?.[key]
        || meta.planning?.buckets?.[key]
        || meta.buckets?.[key]
        || null;
}

function renderCabinetBucketMore(bucket = '', label = 'Показати ще') {
    const meta = cabinetBucketMeta(bucket);
    if (!meta?.hasMore && !meta?.isPartial) return '';
    const offset = Number(meta.nextCursor?.offset ?? (Number(meta.offset || 0) + Number(meta.returned || 0)));
    const limit = Number(meta.nextCursor?.limit || meta.limit || CABINET_BUCKET_PAGE_LIMIT);
    const total = Number(meta.total || 0);
    const returned = Number(meta.returned || offset || 0);
    const countText = bucket === 'completedToday' && total > 0 ? `<small>Показано ${escapeHtml(returned)} із ${escapeHtml(total)}</small>` : '';
    return `<button type="button" class="cabinet-bucket-more" data-cabinet-bucket-more="${escapeHtml(bucket)}" data-cabinet-bucket-offset="${escapeHtml(offset)}" data-cabinet-bucket-limit="${escapeHtml(limit)}" aria-label="${escapeHtml(label)}">${escapeHtml(label)}${countText}</button>`;
}

function mergeCabinetBucketPage(bucket = '', payload = {}, projection = myCabinetData) {
    const key = String(bucket || '').trim();
    const tasks = Array.isArray(payload.tasks) ? payload.tasks : (Array.isArray(payload.items) ? payload.items : []);
    if (!key || !projection || typeof projection !== 'object') return false;
    const appendUnique = (owner, listKey) => {
        if (!owner || typeof owner !== 'object') return;
        owner[listKey] = Array.isArray(owner[listKey]) ? owner[listKey] : [];
        const existing = new Set(owner[listKey].map(task => cabinetProjectionTaskId(task)).filter(Boolean));
        tasks.forEach(task => {
            const id = cabinetProjectionTaskId(task);
            if (id && existing.has(id)) return;
            if (id) existing.add(id);
            owner[listKey].push(task);
        });
    };
    if (key === 'completedToday') appendUnique(projection, 'completedTodayTasks');
    else if (key === 'completedHistory') appendUnique(projection, 'completedHistory');
    else {
        projection.planning = projection.planning && typeof projection.planning === 'object' ? projection.planning : {};
        appendUnique(projection.planning, key);
        appendUnique(projection.planning, 'all');
    }
    const pageMeta = payload.meta?.bucketPage || null;
    if (pageMeta) {
        projection.meta = projection.meta || {};
        projection.meta.buckets = projection.meta.buckets || {};
        if (key === 'completedToday' || key === 'completedHistory') {
            projection.meta.buckets[key] = pageMeta;
        } else {
            projection.meta.buckets.planning = projection.meta.buckets.planning || {};
            projection.meta.buckets.planning[key] = pageMeta;
            projection.meta.planning = projection.meta.planning || {};
            projection.meta.planning.buckets = projection.meta.planning.buckets || {};
            projection.meta.planning.buckets[key] = pageMeta;
        }
    }
    return true;
}

async function loadCabinetBucketPage(button) {
    const bucket = String(button?.dataset?.cabinetBucketMore || '').trim();
    if (!bucket) return;
    const key = bucket;
    if (cabinetBucketLoadStates.get(key) === 'loading') return;
    const sourceProjection = myCabinetData;
    const scope = cabinetProjectionScopeKey();
    const focusDate = bucket === 'focusDate' ? myDayLinkedDate || cabinetSelectedDueDate() : '';
    const offset = Math.max(0, Number(button?.dataset?.cabinetBucketOffset || 0));
    const limit = Math.max(1, Math.min(Number(button?.dataset?.cabinetBucketLimit || CABINET_BUCKET_PAGE_LIMIT), CABINET_BUCKET_PAGE_LIMIT));
    cabinetBucketLoadStates.set(key, 'loading');
    button.disabled = true;
    button.classList.add('is-busy');
    button.setAttribute('aria-busy', 'true');
    try {
        const params = new URLSearchParams({
            bucket,
            offset: String(offset),
            limit: String(limit),
            planningView: 'my-day'
        });
        if (focusDate) params.set('focusDate', focusDate);
        const payload = await apiGetScopedJson(`/tasks/my-cabinet?${params.toString()}`, {
            timeoutMs: CABINET_PROJECTION_TIMEOUT_MS
        });
        if (myCabinetData !== sourceProjection || scope !== cabinetProjectionScopeKey()
            || (focusDate && focusDate !== (myDayLinkedDate || cabinetSelectedDueDate()))) return;
        mergeCabinetBucketPage(bucket, payload);
        if (bucket === 'completedToday') rerenderCabinetCompletionPulse();
        else rerenderCabinetMyDaySegmentPanel();
    } catch (error) {
        cabinetBucketLoadStates.set(key, 'error');
        window.showNotification?.(error?.message || 'Не вдалося дозавантажити задачі.', 'error');
    } finally {
        cabinetBucketLoadStates.delete(key);
        if (button.isConnected) {
            button.disabled = false;
            button.classList.remove('is-busy');
            button.removeAttribute('aria-busy');
        }
    }
}

function bindCabinetBucketButtons(root) {
    root.querySelectorAll('[data-cabinet-bucket-more]').forEach(button => {
        if (button.dataset.cabinetBucketMoreBound === 'true') return;
        button.dataset.cabinetBucketMoreBound = 'true';
        button.addEventListener('click', event => {
            event.preventDefault();
            void loadCabinetBucketPage(button);
        });
    });
}

function renderCabinetLoadingSkeleton() {
    const rows = Array.from({ length: 4 }).map(() => `
        <div class="cabinet-task-card is-personal-day-card is-my-day-compact-card cabinet-task-card--skeleton">
            <div class="cabinet-task-main cabinet-task-main--my-day">
                <div class="cabinet-task-skeleton-line is-title"></div>
                <div class="cabinet-task-skeleton-row">
                    <span></span><span></span><span></span>
                </div>
            </div>
        </div>`).join('');
    return `<div class="cabinet-task-section cabinet-task-section--loading" aria-hidden="true">
        <div class="cabinet-section-body">${rows}</div>
    </div>`;
}

function cabinetCompletedHistoryCounts(data = myCabinetData) {
    const history = Array.isArray(data?.completedHistory) ? data.completedHistory : [];
    const quick = data?.stats?.taskQuick || {};
    const total = Number(quick.completedParentTotal ?? quick.completedHistoryTotal ?? quick.completedTotal ?? quick.completed ?? history.length) || history.length;
    const shown = Number(quick.completedHistoryShown ?? history.length) || history.length;
    const overflow = Number(quick.completedHistoryOverflow ?? Math.max(0, total - shown)) || 0;
    return { total, shown: Math.min(shown, history.length), overflow };
}

function cabinetCompletionHistoryMeta(data = myCabinetData) {
    const meta = data?.meta?.completedHistory || {};
    return {
        nextCursor: typeof meta.nextCursor === 'string' ? meta.nextCursor : '',
        hasMore: Boolean(meta.hasMore),
        limit: Math.max(1, Math.min(100, Number(meta.limit || CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT) || CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT)),
        returned: Math.max(0, Number(meta.returned || 0) || 0)
    };
}

function cabinetCompletionHistoryScopeKey(data = myCabinetData) {
    const user = (typeof AppState !== 'undefined' && AppState.currentUser) ? AppState.currentUser : {};
    const userId = String(user.id || user.user_id || currentUserId || 'anonymous').trim() || 'anonymous';
    const business = cabinetMyDayBusinessPreferenceScope().replace(/[^a-zA-Z0-9:_-]/g, '_');
    const metaScope = data?.meta?.businessScope && typeof data.meta.businessScope === 'object'
        ? JSON.stringify(data.meta.businessScope)
        : '';
    return `${userId}:${business}:${metaScope}`;
}

function mergeCabinetCompletionHistoryItems(primary = [], secondary = []) {
    const seen = new Set();
    const result = [];
    [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(secondary) ? secondary : [])].forEach(task => {
        const id = cabinetProjectionTaskId(task);
        const key = id ? `id:${id}` : `fallback:${cabinetTaskCompletedAt(task)}:${task?.title || ''}`;
        if (seen.has(key)) return;
        seen.add(key);
        result.push(task);
    });
    return result;
}

function resetCabinetCompletionHistoryState(scopeKey = cabinetCompletionHistoryScopeKey()) {
    completedDashboardHistoryState = {
        scopeKey,
        items: [],
        nextCursor: '',
        hasMore: false,
        loading: false,
        error: '',
        requestSeq: completedDashboardHistoryState.requestSeq || 0,
        total: 0,
        limit: CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT,
        initialized: false
    };
    completedDashboardHistoryVisibleCount = CABINET_COMPLETION_ROWS_INITIAL;
    completedDashboardShowAll = false;
    return completedDashboardHistoryState;
}

function syncCabinetCompletionHistoryStateFromProjection(data = myCabinetData) {
    const scopeKey = cabinetCompletionHistoryScopeKey(data);
    const projectionItems = Array.isArray(data?.completedHistory) ? data.completedHistory : [];
    const meta = cabinetCompletionHistoryMeta(data);
    const counts = cabinetCompletedHistoryCounts(data);
    const current = completedDashboardHistoryState || {};
    const scopeChanged = current.scopeKey !== scopeKey;
    if (scopeChanged) {
        resetCabinetCompletionHistoryState(scopeKey);
    }
    const state = completedDashboardHistoryState;
    const preservePagination = !scopeChanged && state.initialized && state.items.length > projectionItems.length;
    const inferredHasMore = Boolean(meta.hasMore && meta.nextCursor);
    state.scopeKey = scopeKey;
    state.items = mergeCabinetCompletionHistoryItems(projectionItems, scopeChanged ? [] : state.items);
    state.nextCursor = preservePagination ? (state.nextCursor || '') : (meta.nextCursor || state.nextCursor || '');
    state.hasMore = preservePagination ? Boolean(state.hasMore) : inferredHasMore;
    state.limit = meta.limit || state.limit || CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT;
    state.total = Math.max(Number(counts.total || 0) || 0, state.items.length);
    state.initialized = true;
    if (!state.loading) state.error = state.error || '';
    return state;
}

function cabinetCompletionHistoryState() {
    return syncCabinetCompletionHistoryStateFromProjection();
}

function cabinetCompletionHistoryTotalCount() {
    const state = cabinetCompletionHistoryState();
    return Math.max(Number(state.total || 0) || 0, state.items.length);
}

function cabinetTaskCompletedAt(task = {}) {
    return task.completedAt || task.completed_at || task.updatedAt || task.updated_at || task.createdAt || task.created_at || '';
}

function cabinetTaskCanonicalCompletedAt(task = {}) {
    return task.completedAt || task.completed_at || '';
}

function cabinetKyivDateKey(value = new Date()) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    try {
        const parts = cabinetKyivDateFormatter.formatToParts(date).reduce((acc, part) => {
            if (part.type !== 'literal') acc[part.type] = part.value;
            return acc;
        }, {});
        return `${parts.year}-${parts.month}-${parts.day}`;
    } catch (error) {
        return date.toISOString().slice(0, 10);
    }
}

function cabinetCompletedHistoryDayMeta(value) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) {
        return {
            key: 'unknown',
            shortLabel: 'Без дати',
            longLabel: 'Дата закриття не збережена',
            statLabel: 'Без дати'
        };
    }
    const key = cabinetKyivDateKey(date);
    const today = cabinetKyivDateKey(profileServerNow());
    const yesterday = cabinetKyivDateKey(new Date(profileServerNow().getTime() - 24 * 60 * 60 * 1000));
    let relative = '';
    if (key === today) relative = 'Сьогодні';
    if (key === yesterday) relative = 'Вчора';
    const shortDate = date.toLocaleDateString('uk-UA', {
        timeZone: 'Europe/Kyiv',
        day: '2-digit',
        month: '2-digit'
    });
    const longDate = date.toLocaleDateString('uk-UA', {
        timeZone: 'Europe/Kyiv',
        weekday: 'long',
        day: '2-digit',
        month: 'long',
        year: 'numeric'
    });
    return {
        key,
        shortLabel: relative || shortDate,
        longLabel: relative ? `${relative}, ${longDate}` : longDate,
        statLabel: relative || shortDate
    };
}

function groupCabinetCompletedHistoryByDay(tasks = []) {
    return tasks.reduce((groups, task, index) => {
        const completedAt = cabinetTaskCanonicalCompletedAt(task) || cabinetTaskCompletedAt(task);
        const day = cabinetCompletedHistoryDayMeta(completedAt);
        const last = groups[groups.length - 1];
        if (!last || last.day.key !== day.key) {
            groups.push({ day, tasks: [] });
        }
        groups[groups.length - 1].tasks.push({ task, index });
        return groups;
    }, []);
}

function normalizeCabinetPriority(priority = '') {
    if (window.TaskUiShared?.normalizeTaskPriority) {
        return window.TaskUiShared.normalizeTaskPriority(priority);
    }
    const value = String(priority || '').trim().toLowerCase();
    if (value === 'critical') return 'urgent';
    if (value === 'medium') return 'normal';
    return CABINET_TASK_PRIORITIES.some(item => item.value === value) ? value : 'normal';
}

function setCabinetPriorityClass(element, priority = 'normal') {
    if (!element) return normalizeCabinetPriority(priority);
    if (window.TaskUiShared?.applyPriorityClasses) {
        return window.TaskUiShared.applyPriorityClasses(element, priority, {
            priorityClassPrefix: 'priority-'
        });
    }
    const normalized = normalizeCabinetPriority(priority);
    CABINET_TASK_PRIORITY_VALUES.forEach(value => element.classList.remove(`priority-${value}`));
    element.classList.add(`priority-${normalized}`);
    return normalized;
}

function setCabinetPrioritySelectVisual(select, priority = 'normal') {
    if (!select) return normalizeCabinetPriority(priority);
    if (window.TaskUiShared?.applyPriorityClasses) {
        return window.TaskUiShared.applyPriorityClasses(select, priority, {
            selectClassPrefix: 'cabinet-task-priority-select--'
        });
    }
    const normalized = normalizeCabinetPriority(priority);
    CABINET_TASK_PRIORITY_VALUES.forEach(value => select.classList.remove(`cabinet-task-priority-select--${value}`));
    select.classList.add(`cabinet-task-priority-select--${normalized}`);
    select.value = normalized;
    return normalized;
}

function setCabinetPrioritySelectBusy(select, busy) {
    if (!select) return;
    const isBusy = Boolean(busy);
    select.disabled = isBusy;
    select.setAttribute('aria-busy', isBusy ? 'true' : 'false');
    select.closest('.cabinet-task-card')?.classList.toggle('is-updating', isBusy);
}

function cabinetTaskMutationFailure(payload = {}, fallback = 'Не вдалося оновити задачу') {
    if (window.TaskUiShared?.taskMutationFailure) {
        return window.TaskUiShared.taskMutationFailure(payload, null, fallback);
    }
    return {
        success: false,
        error: window.CrmApiErrors?.format?.(payload, fallback) || payload.error || payload.message || fallback,
        offline: Boolean(payload.offline),
        status: payload.status || null,
        requestId: payload.requestId || payload.request_id || null
    };
}

function cabinetTaskOfflineFailure(error, fallback = 'Немає звʼязку з сервером. Перевірте інтернет і спробуйте ще раз.') {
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

function normalizeCabinetTaskMutationResult(result, fallback = 'Не вдалося оновити задачу') {
    if (window.TaskUiShared?.normalizeTaskMutationResult) {
        return window.TaskUiShared.normalizeTaskMutationResult(result, fallback);
    }
    if (result?.success) return result;
    if (result && result.success === false) return cabinetTaskMutationFailure(result, fallback);
    return cabinetTaskOfflineFailure(null, fallback);
}

function applyCabinetTaskPriorityVisualState(taskId, priority = 'normal', sourceSelect = null) {
    const id = normalizeCabinetTaskId(taskId);
    const normalized = normalizeCabinetPriority(priority);
    if (!id) return normalized;
    const cards = new Set();
    const sourceCard = sourceSelect?.closest?.('.cabinet-task-card');
    if (sourceCard) cards.add(sourceCard);
    document.querySelectorAll(`.cabinet-task-card[data-task-id="${id}"]`).forEach(card => cards.add(card));
    cards.forEach(card => {
        if (window.TaskUiShared?.applyPriorityClasses) {
            window.TaskUiShared.applyPriorityClasses(card, normalized, {
                priorityClassPrefix: 'priority-',
                dataAttribute: 'taskPriority'
            });
            window.TaskUiShared.applyPriorityClasses(card.querySelector('[data-cabinet-task-priority-select]'), normalized, {
                selectClassPrefix: 'cabinet-task-priority-select--'
            });
        } else {
            setCabinetPriorityClass(card, normalized);
            card.dataset.taskPriority = normalized;
            setCabinetPrioritySelectVisual(card.querySelector('[data-cabinet-task-priority-select]'), normalized);
        }
    });
    setCabinetPrioritySelectVisual(sourceSelect, normalized);
    return normalized;
}

function cabinetTaskPriorityRank(task = {}) {
    if (window.TaskUiShared?.taskPriorityRank) {
        return window.TaskUiShared.taskPriorityRank(task);
    }
    const priority = normalizeCabinetPriority(task.priority || task.taskPriority || task.priority_level);
    const rank = { urgent: 0, high: 1, normal: 2, low: 3 };
    return rank[priority] ?? rank.normal;
}

function cabinetTaskPriorityLabel(priority = '') {
    if (window.TaskUiShared?.taskPriorityLabel) {
        return window.TaskUiShared.taskPriorityLabel(priority);
    }
    const normalized = normalizeCabinetPriority(priority);
    const configured = CABINET_TASK_PRIORITIES.find(item => item.value === normalized);
    if (configured) return configured.label;
    const labels = {
        critical: 'Критично',
        high: 'Високий',
        medium: 'Середній',
        normal: 'Звичайний',
        low: 'Низький'
    };
    return labels[String(priority || '').toLowerCase()] || priority || 'Звичайний';
}

function cabinetCompletedTodayTasksList() {
    return cabinetList('completedTodayTasks').filter(cabinetTaskParentCompletedToday);
}

function cabinetCompletedTodayKey() {
    return myCabinetData?.meta?.calendar?.today || cabinetKyivDateKey(profileServerNow());
}

function cabinetTaskParentCompletedToday(task = {}) {
    const completedAt = cabinetTaskCanonicalCompletedAt(task);
    return String(task.status || task.workflowState || task.workflow_state || '').toLowerCase() === 'done'
        && completedAt
        && cabinetKyivDateKey(completedAt) === cabinetCompletedTodayKey();
}

function cabinetCompletedTodayMetrics(tasks = cabinetCompletedTodayTasksList()) {
    const quick = myCabinetData?.stats?.taskQuick || {};
    return {
        parentTasks: Number(quick.completedParentToday ?? tasks.length)
    };
}

function cabinetCompletionVisibleCount(total = 0) {
    const safeTotal = Math.max(0, Number(total || 0));
    if (normalizeCabinetCompletionTab() === 'history') {
        const current = Math.max(CABINET_COMPLETION_ROWS_INITIAL, Number(completedDashboardHistoryVisibleCount || 0));
        return Math.min(safeTotal, Number.isFinite(current) ? current : CABINET_COMPLETION_ROWS_INITIAL);
    }
    if (completedDashboardShowAll) return safeTotal;
    const current = Math.max(CABINET_COMPLETION_ROWS_INITIAL, Number(completedDashboardVisibleCount || 0));
    return Math.min(safeTotal, Number.isFinite(current) ? current : CABINET_COMPLETION_ROWS_INITIAL);
}

function renderCabinetCompletionTaskRow(task = {}, index = 0, mode = 'today') {
    const taskId = normalizeCabinetTaskId(task.id || task.taskId || task.task_id);
    const completedAt = cabinetTaskCompletedAt(task);
    const completedMeta = [
        'Задача виконана',
        completedAt ? profileFormatTime(completedAt) : ''
    ].filter(Boolean).join(' · ');
    const actionAttrs = taskId
        ? `data-cabinet-task-action="open" data-task-id="${taskId}"`
        : 'disabled';
    return `<div class="park-completed-row"><button type="button" class="cabinet-completion-row" ${actionAttrs} aria-label="${escapeHtml(`Відкрити виконання: ${task.title || 'Без назви'}`)}">
        <span class="cabinet-completion-row-mark" aria-hidden="true">${cabinetTaskStatus(task) === 'done' ? '✓' : index + 1}</span>
        <span class="cabinet-completion-row-main">
            <b>${escapeHtml(task.title || 'Без назви')}</b>
            <small>${escapeHtml(completedMeta)}</small>
        </span>
    </button>
    ${mode === 'history' && taskId ? `<button type="button" class="park-task-secondary" data-cabinet-task-action="restore-completed" data-task-id="${taskId}">Відновити</button>` : ''}
    </div>`;
}

function normalizeCabinetCompletionTab(tab = completedDashboardTab) {
    return tab === 'history' ? 'history' : 'today';
}

function renderCabinetCompletionTabs(activeTab = normalizeCabinetCompletionTab()) {
    const todayCount = cabinetCompletedTodayMetrics().parentTasks;
    const historyCount = cabinetCompletionHistoryTotalCount();
    return `<div class="cabinet-completion-tabs" role="tablist" aria-label="Зріз виконань">
        <button type="button" id="cabinetCompletionTabToday" class="${activeTab === 'today' ? 'active' : ''}" data-cabinet-completion-tab="today" role="tab" tabindex="${activeTab === 'today' ? '0' : '-1'}" aria-selected="${activeTab === 'today' ? 'true' : 'false'}" aria-controls="cabinetCompletionDetails">Сьогодні <b>${formatCabinetPulseCount(todayCount)}</b></button>
        <button type="button" id="cabinetCompletionTabHistory" class="${activeTab === 'history' ? 'active' : ''}" data-cabinet-completion-tab="history" role="tab" tabindex="${activeTab === 'history' ? '0' : '-1'}" aria-selected="${activeTab === 'history' ? 'true' : 'false'}" aria-controls="cabinetCompletionDetails">Історія <b>${formatCabinetPulseCount(historyCount)}</b></button>
    </div>`;
}

function renderCabinetCompletionDetails() {
    const activeTab = normalizeCabinetCompletionTab();
    const todayTasks = cabinetCompletedTodayTasksList();
    const historyState = cabinetCompletionHistoryState();
    const history = historyState.items;
    const cancelledTasks = activeTab === 'history' ? cabinetList('cancelledHistory') : [];
    const tasks = activeTab === 'history' ? history : todayTasks;
    const visibleCount = cabinetCompletionVisibleCount(tasks.length);
    const visibleTasks = tasks.slice(0, visibleCount);
    const localOverflow = Math.max(0, tasks.length - visibleTasks.length);
    const historyHasMore = activeTab === 'history' && Boolean(historyState.hasMore);
    const historyLoading = activeTab === 'history' && Boolean(historyState.loading);
    const historyError = activeTab === 'history' ? historyState.error || '' : '';
    const title = activeTab === 'history' ? 'Історія' : 'Сьогодні';
    const empty = activeTab === 'history'
        ? 'Історія виконань поки порожня.'
        : 'Ще немає виконань сьогодні.';
    const rows = activeTab === 'history'
        ? groupCabinetCompletedHistoryByDay(visibleTasks).map((group, groupIndex) => {
            const day = group.day || cabinetCompletedHistoryDayMeta(null);
            return `<div class="cabinet-completion-day-divider" role="separator">${escapeHtml(day.longLabel)}</div>
                ${group.tasks.map(({ task, index }) => renderCabinetCompletionTaskRow(task, index, activeTab)).join('')}`;
        }).join('')
        : visibleTasks.map((task, index) => renderCabinetCompletionTaskRow(task, index, activeTab)).join('');
    const totalHistory = cabinetCompletionHistoryTotalCount();
    const totalToday = cabinetCompletedTodayMetrics(todayTasks).parentTasks;
    const visibleToday = formatCabinetExactCount(visibleTasks.length);
    const countLabel = activeTab === 'history'
        ? `Завантажено ${formatCabinetExactCount(history.length)} із ${formatCabinetExactCount(totalHistory)}`
        : `Задач: ${visibleToday}${visibleTasks.length < totalToday ? ` із ${formatCabinetExactCount(totalToday)}` : ''}`;
    const footerLabel = activeTab === 'history' && historyHasMore && !localOverflow
        ? 'Завантажити ще'
        : `Показати ще · +${formatCabinetPulseCount(localOverflow)}`;
    const showFooter = activeTab === 'history'
        ? (localOverflow > 0 || historyHasMore || Boolean(historyError))
        : localOverflow > 0;
    return `<div id="cabinetCompletionDetails" class="cabinet-completion-details" data-cabinet-completion-details role="tabpanel" tabindex="0" aria-labelledby="${activeTab === 'history' ? 'cabinetCompletionTabHistory' : 'cabinetCompletionTabToday'}">
        <div class="cabinet-completion-list">
            <div class="cabinet-completion-list-head">
                <h4>${escapeHtml(title)}</h4>
                <span>${escapeHtml(countLabel)}</span>
            </div>
            ${visibleTasks.length
                ? rows
                : cancelledTasks.length ? '' : `<div class="cabinet-completion-empty">${escapeHtml(empty)}</div>`}
            ${cancelledTasks.length ? `<div class="cabinet-completion-day-divider">Нещодавно скасовані</div>
                ${cancelledTasks.map(task => `<div class="park-completed-row"><button type="button" class="cabinet-completion-row"
                    data-cabinet-task-action="open" data-task-id="${normalizeCabinetTaskId(task.id)}">
                    <span class="cabinet-completion-row-main"><b>${escapeHtml(task.title || 'Без назви')}</b>
                    <small>Скасовано</small></span>
                </button></div>`).join('')}` : ''}
            ${historyError ? `<div class="cabinet-completion-error" role="status">${escapeHtml(historyError)}</div>` : ''}
            ${historyLoading ? '<div class="cabinet-completion-loading" role="status">Завантажуємо історію…</div>' : ''}
            ${showFooter ? `<button type="button" class="cabinet-completion-all" data-cabinet-completion-all="true" ${historyLoading ? 'disabled aria-busy="true"' : ''}>${escapeHtml(historyError ? 'Спробувати знову' : footerLabel)}</button>` : ''}
            ${activeTab !== 'history' && !showFooter ? renderCabinetBucketMore('completedToday') : ''}
        </div>
    </div>`;
}

function renderCabinetCompletionPulse() {
    const tasks = cabinetCompletedTodayTasksList();
    const historyCounts = cabinetCompletedHistoryCounts();
    const metrics = cabinetCompletedTodayMetrics(tasks);
    if (activeTab === 'myday') {
        return `<section class="cabinet-completion-pulse park-completion-board is-expanded" data-cabinet-completion-pulse aria-label="Виконано сьогодні">
            <div class="park-completion-heading">
                <h3><span aria-hidden="true">✓</span> Виконано сьогодні</h3>
                <b class="park-completion-count">${formatCabinetExactCount(metrics.parentTasks)}</b>
            </div>
            <button type="button" class="park-group-return" data-park-jump="today">↑ До задач на сьогодні</button>
            <a href="/profile?tab=salary" class="profile-task-kpi-link">Виконання задач</a>
            ${renderCabinetCompletionTabs()}
            ${renderCabinetCompletionDetails()}
        </section>`;
    }
    const expanded = Boolean(completedDashboardExpanded);
    const hasData = tasks.length > 0 || metrics.parentTasks > 0;
    const allTimeLabel = `${formatCabinetPulseCount(Math.max(historyCounts.total, historyCounts.shown))} за весь час`;
    return `<section class="cabinet-completion-pulse ${hasData ? '' : 'is-empty'} ${expanded ? 'is-expanded' : ''}" data-cabinet-completion-pulse aria-label="Виконано">
        <div class="cabinet-completion-summary">
            <div class="cabinet-completion-head">
                <div class="cabinet-completion-title">
                    <span class="cabinet-kicker">Виконано</span>
                    <h3>${hasData ? 'Виконано сьогодні' : 'Ще немає виконань'}</h3>
                    <p>${escapeHtml(allTimeLabel)} · останні ${formatCabinetPulseCount(historyCounts.shown)} задач</p>
                </div>
            </div>
            <div class="cabinet-completion-metrics">
                <span><b>${formatCabinetPulseCount(metrics.parentTasks)}</b><small>задач</small></span>
            </div>
            <div class="cabinet-completion-actions">
                <button type="button" class="cabinet-completion-toggle" data-cabinet-completion-toggle aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="cabinetCompletionDetails">
                    ${expanded ? 'Згорнути' : 'Відкрити'}
                </button>
            </div>
        </div>
        ${expanded ? `${renderCabinetCompletionTabs()}${renderCabinetCompletionDetails()}` : ''}
    </section>`;
}

function rerenderCabinetCompletionPulse() {
    const current = document.querySelector('[data-cabinet-completion-pulse]');
    if (!current) return;
    current.outerHTML = renderCabinetCompletionPulse();
    const next = document.querySelector('[data-cabinet-completion-pulse]');
    if (!next) return;
    bindCabinetTaskActions(next);
    bindCabinetCompletionPulse(next);
    bindCabinetBucketButtons(next);
}

async function loadNextCabinetCompletionHistoryPage() {
    const state = cabinetCompletionHistoryState();
    if (state.loading || !state.hasMore || !state.nextCursor) return state;
    const requestSeq = (state.requestSeq || 0) + 1;
    const scopeKey = state.scopeKey;
    const cursor = state.nextCursor;
    state.requestSeq = requestSeq;
    state.loading = true;
    state.error = '';
    rerenderCabinetCompletionPulse();
    try {
        const result = await fetchCabinetCompletionHistoryPage({ cursor, limit: state.limit || CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT });
        const current = completedDashboardHistoryState;
        if (current.requestSeq !== requestSeq || current.scopeKey !== scopeKey || normalizeCabinetCompletionTab() !== 'history') {
            if (current.requestSeq === requestSeq && current.scopeKey === scopeKey) current.loading = false;
            return current;
        }
        if (!result?.success) {
            current.loading = false;
            current.error = result?.error || 'Не вдалося завантажити історію виконань.';
            return current;
        }
        const pagination = result.pagination || {};
        current.items = mergeCabinetCompletionHistoryItems(current.items, result.items || []);
        current.nextCursor = typeof pagination.nextCursor === 'string' ? pagination.nextCursor : '';
        current.hasMore = Boolean(pagination.hasMore);
        current.limit = Number(pagination.limit || current.limit || CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT) || CABINET_COMPLETED_HISTORY_VISIBLE_LIMIT;
        current.total = Math.max(
            Number(result.totals?.completedParentTotal || 0) || 0,
            current.total || 0,
            current.items.length
        );
        current.loading = false;
        current.error = '';
        return current;
    } catch (error) {
        const current = completedDashboardHistoryState;
        if (current.requestSeq === requestSeq && current.scopeKey === scopeKey) {
            current.loading = false;
            current.error = error?.message || 'Не вдалося завантажити історію виконань.';
        }
        return current;
    } finally {
        rerenderCabinetCompletionPulse();
    }
}

async function showMoreCabinetCompletionDetails() {
    completedDashboardExpanded = true;
    if (normalizeCabinetCompletionTab() === 'history') {
        const state = cabinetCompletionHistoryState();
        const current = cabinetCompletionVisibleCount(state.items.length);
        if (current < state.items.length) {
            completedDashboardHistoryVisibleCount = Math.min(state.items.length, current + CABINET_COMPLETION_ROWS_BATCH);
            completedDashboardShowAll = false;
            rerenderCabinetCompletionPulse();
            return;
        }
        if (state.hasMore && !state.loading) {
            await loadNextCabinetCompletionHistoryPage();
            const nextState = cabinetCompletionHistoryState();
            completedDashboardHistoryVisibleCount = Math.min(nextState.items.length, current + CABINET_COMPLETION_ROWS_BATCH);
            completedDashboardShowAll = false;
            rerenderCabinetCompletionPulse();
            return;
        }
        completedDashboardHistoryVisibleCount = current;
        rerenderCabinetCompletionPulse();
        return;
    }
    const tasks = cabinetCompletedTodayTasksList();
    const current = cabinetCompletionVisibleCount(tasks.length);
    completedDashboardVisibleCount = Math.min(tasks.length, current + CABINET_COMPLETION_ROWS_BATCH);
    completedDashboardShowAll = completedDashboardVisibleCount >= tasks.length;
    rerenderCabinetCompletionPulse();
}

function setCabinetCompletionTab(tab = 'today') {
    completedDashboardTab = normalizeCabinetCompletionTab(tab);
    completedDashboardExpanded = true;
    completedDashboardShowAll = false;
    if (completedDashboardTab === 'history') {
        completedDashboardHistoryVisibleCount = Math.max(CABINET_COMPLETION_ROWS_INITIAL, Number(completedDashboardHistoryVisibleCount || 0));
        cabinetCompletionHistoryState();
    } else {
        completedDashboardVisibleCount = CABINET_COMPLETION_ROWS_INITIAL;
    }
    rerenderCabinetCompletionPulse();
}

function toggleCabinetCompletionDetails() {
    completedDashboardExpanded = !completedDashboardExpanded;
    if (!completedDashboardExpanded) {
        completedDashboardShowAll = false;
        completedDashboardVisibleCount = CABINET_COMPLETION_ROWS_INITIAL;
    } else if (!completedDashboardVisibleCount || completedDashboardVisibleCount < CABINET_COMPLETION_ROWS_INITIAL) {
        completedDashboardVisibleCount = CABINET_COMPLETION_ROWS_INITIAL;
    }
    rerenderCabinetCompletionPulse();
}

function normalizedCabinetTaskToken(value, fallback = '') {
    const token = String(value ?? '').trim().toLowerCase();
    return token || fallback;
}

function cabinetTaskMode(task = {}) {
    return window.TaskModePolicy.effectiveTaskMode(task);
}

function cabinetTaskKind(task = {}) {
    return window.TaskUiShared?.taskKind?.(task)
        || normalizedCabinetTaskToken(task.taskKind || task.task_kind || task.kind, 'action');
}

function cabinetTaskWorkflow(task = {}) {
    return window.TaskUiShared?.taskWorkflow?.(task)
        || normalizedCabinetTaskToken(task.workflowState || task.workflow_state || task.workflow, 'todo');
}

function cabinetTaskVisibility(task = {}) {
    return window.TaskUiShared?.taskVisibility?.(task)
        || normalizedCabinetTaskToken(task.visibility, cabinetTaskMode(task) === 'private' ? 'private' : 'team');
}

function cabinetTaskCategory(task = {}) {
    return normalizedCabinetTaskToken(task.category || task.taskCategory || task.task_category);
}

function cabinetTaskStatus(task = {}) {
    return normalizedCabinetTaskToken(task.status);
}

function cabinetCreateDefaultsForSegment(segment = myTasksSegment) {
    const defaults = {
        category: 'admin',
        mode: 'work',
        kind: '',
        placeholder: 'Що треба зробити?'
    };
    if (segment === 'actionable') {
        return { ...defaults, placeholder: 'Що треба виконати?' };
    }
    if (segment === 'idea') {
        return { ...defaults, category: 'improvement', kind: 'idea', placeholder: 'Ідея, яку треба не загубити' };
    }
    return defaults;
}

function normalizeCabinetDuePreset(preset = 'today') {
    const raw = String(preset || 'today');
    const normalized = CABINET_DUE_PRESET_ALIASES[raw] || raw;
    return CABINET_DUE_PRESET_VALUES.includes(normalized) ? normalized : 'today';
}

function cabinetMyDayBusinessPreferenceScope() {
    const timelineScope = typeof window !== 'undefined' && window.TimelineBusinessContext?.current
        ? window.TimelineBusinessContext.current()
        : null;
    const user = (typeof AppState !== 'undefined' && AppState.currentUser) ? AppState.currentUser : {};
    return String(timelineScope?.apiValue || timelineScope?.key || user.defaultBusinessContext || user.default_business_context || 'default').trim() || 'default';
}

function cabinetProjectionScopeKey() {
    const user = (typeof AppState !== 'undefined' && AppState.currentUser) ? AppState.currentUser : {};
    const userId = String(user.id || user.user_id || currentUserId || 'anonymous').trim() || 'anonymous';
    const business = cabinetMyDayBusinessPreferenceScope().replace(/[^a-zA-Z0-9:_-]/g, '_');
    return `${userId}:${business}`;
}

function isCabinetMyDayTaskExpanded(taskId) {
    const id = normalizeCabinetTaskId(taskId);
    return Boolean(id && expandedCabinetMyDayTaskIds.has(id));
}

function toggleCabinetMyDayTaskDetails(taskId, options = {}) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id) return false;
    const expanded = options.expanded ?? !expandedCabinetMyDayTaskIds.has(id);
    if (expanded) expandedCabinetMyDayTaskIds.add(id);
    else expandedCabinetMyDayTaskIds.delete(id);
    if (options.rerender === true && typeof document !== 'undefined' && typeof document.getElementById === 'function') {
        const card = options.card;
        const task = findCabinetTask(id);
        if (card?.isConnected && task && card.dataset.taskId === String(id)) {
            const markup = renderCabinetTaskCard(task, false, { surface: 'myday' });
            card.insertAdjacentHTML('beforebegin', markup);
            const updatedCard = card.previousElementSibling;
            card.remove();
            attachProfileListeners();
            updatedCard?.querySelector('[data-cabinet-task-action="toggle-my-day-details"]')?.focus({ preventScroll: true });
        }
    }
    return expandedCabinetMyDayTaskIds.has(id);
}

function cabinetDateKeyOffset(days = 0) {
    const base = new Date(`${cabinetKyivDateKey(profileServerNow())}T12:00:00Z`);
    base.setUTCDate(base.getUTCDate() + Number(days || 0));
    return base.toISOString().slice(0, 10);
}

function cabinetMonthEndDateKey() {
    const base = new Date(`${cabinetKyivDateKey(profileServerNow())}T12:00:00Z`);
    base.setUTCMonth(base.getUTCMonth() + 1, 0);
    return base.toISOString().slice(0, 10);
}

function cabinetManualDueDateValue() {
    return document.getElementById?.('cabinetTaskDate')?.value || '';
}

function cabinetDueDateForPreset(preset = cabinetCreateDuePreset, manualDate = cabinetManualDueDateValue()) {
    const normalized = normalizeCabinetDuePreset(preset);
    if (window.TaskCreate?.dateForDuePresetValue) {
        const resolvedDate = window.TaskCreate.dateForDuePresetValue(normalized, manualDate);
        return normalized === 'custom' ? cabinetTaskDateKeyFromValue(resolvedDate) : resolvedDate;
    }
    if (normalized === 'no_date') return '';
    if (normalized === 'custom') return cabinetTaskDateKeyFromValue(manualDate);
    if (normalized === 'tomorrow') return cabinetDateKeyOffset(1);
    if (normalized === 'day_after_tomorrow') return cabinetDateKeyOffset(2);
    if (normalized === 'plus_3_days') return cabinetDateKeyOffset(3);
    if (normalized === 'month_end') return cabinetMonthEndDateKey();
    return cabinetDateKeyOffset(0);
}

function cabinetSelectedDueDate() {
    return cabinetDueDateForPreset(cabinetCreateDuePreset);
}

function setCabinetTaskComposerExpanded(expanded = true) {
    cabinetTaskComposerExpanded = Boolean(expanded);
    const form = document.getElementById('cabinetTaskComposer');
    if (!form) return;
    if (form.hasAttribute?.('data-cabinet-composer-simple')) return;
    form.classList.toggle('is-expanded', cabinetTaskComposerExpanded);
    form.classList.toggle('is-collapsed', !cabinetTaskComposerExpanded);
    form.dataset.cabinetComposerState = cabinetTaskComposerExpanded ? 'expanded' : 'collapsed';
    const advanced = document.getElementById('cabinetTaskComposerAdvanced');
    if (advanced) advanced.hidden = !cabinetTaskComposerExpanded;
    form.querySelectorAll('[data-cabinet-composer-toggle]').forEach(button => {
        button.setAttribute('aria-expanded', cabinetTaskComposerExpanded ? 'true' : 'false');
        button.textContent = cabinetTaskComposerExpanded ? 'Згорнути' : 'Більше параметрів';
    });
}
window.setCabinetTaskComposerExpanded = setCabinetTaskComposerExpanded;

function rerenderCabinetMyDaySegmentPanel() {
    const panel = document.getElementById('cabinetMyDaySegmentPanel');
    if (!panel) return false;
    const restore = window.ProfileMyDay?.preservePosition(panel.parentElement);
    panel.outerHTML = renderParkMyDayWorkspace();
    attachProfileListeners();
    restore?.();
    return true;
}

function setCabinetDuePreset(preset = 'today', options = {}) {
    cabinetCreateDuePreset = normalizeCabinetDuePreset(preset);
    const date = document.getElementById?.('cabinetTaskDate');
    if (date && cabinetCreateDuePreset !== 'custom') date.value = cabinetDueDateForPreset(cabinetCreateDuePreset);
    syncCabinetTaskPeriod(date?.form);
    if (options.rerender === true) {
        rerenderCabinetMyDaySegmentPanel();
    }
    return cabinetCreateDuePreset;
}

function cabinetTaskVisibilityHint(visibility) {
    return visibility === 'team' ? '' : 'Видно власнику задачі та доданим спостерігачам.';
}

function validateCabinetPlainTaskTitle(title = '') {
    const normalized = String(title || '').trim();
    if (!normalized) return 'Заповніть назву задачі';
    if (normalized.length > CABINET_TASK_PLAIN_TITLE_MAX_LENGTH) {
        return `Скоротіть назву до ${CABINET_TASK_PLAIN_TITLE_MAX_LENGTH} символів.`;
    }
    return '';
}

function cabinetTaskCreateSignature(draft = {}) {
    return JSON.stringify({
        title: String(draft.title || '').trim(),
        ownerUserId: draft.ownerUserId || null,
        deadlineTime: draft.deadlineTime || '',
        durationMinutes: draft.durationMinutes || 30,
        sourceId: draft.sourceId || '',
        sourceEntityType: draft.sourceEntityType || '',
        sourceEntityId: draft.sourceEntityId || '',
        description: String(draft.description || '').trim(),
        category: String(draft.category || '').trim(),
        priority: String(draft.priority || '').trim(),
        mode: String(draft.mode || '').trim(),
        taskMode: String(draft.taskMode || '').trim(),
        structuralMode: String(draft.structuralMode || '').trim(),
        kind: String(draft.kind || '').trim(),
        visibility: String(draft.visibility || '').trim(),
        workflowState: String(draft.workflowState || '').trim(),
        duePreset: String(draft.duePreset || '').trim(),
        scheduleDate: String(draft.scheduleDate || '').trim(),
        ...(draft.dueMode === 'deadline' ? { dueMode: draft.dueMode } : {}),
        ...(draft.activeUntil && { activeUntil: draft.activeUntil }),
        sourceType: String(draft.sourceType || '').trim(),
        ...(draft.bookingOperation && { bookingOperation: draft.bookingOperation }),
        ...(draft.checklistItems?.length && { checklistItems: draft.checklistItems, inspectionPilot: draft.inspectionPilot }),
        sourceModule: draft.sourceModule || '',
        coAssigneeUserIds: (draft.coAssigneeUserIds || []).slice().sort((a, b) => a - b),
        ...(draft.shiftAssignment ? { shiftAssignment: draft.shiftAssignment } : {}),
        impactIds: Array.isArray(draft.impactIds) ? draft.impactIds.map(Number).filter(Number.isInteger).sort((a, b) => a - b) : [],
        allowReschedule: draft.allowReschedule !== false
    });
}

const cabinetAssignmentPickers = new WeakMap();
const cabinetComposerDraftKeys = new WeakMap();
const cabinetComposerDraftFields = [
    'cabinetTaskMode', 'cabinetTaskTitle', 'cabinetTaskDetails', 'cabinetTaskDate', 'cabinetDueMode', 'cabinetTaskActiveUntil',
    'cabinetTaskCategory', 'cabinetTaskRepairZone', 'cabinetTaskKind', 'cabinetTaskTime', 'cabinetTaskPriority',
    'cabinetTaskAllowReschedule'
];

function bindCabinetComposerDraft(form) {
    if (!form || activeTab !== 'myday' || !isOwnProfile || cabinetComposerDraftKeys.has(form)
        || cabinetCreateContext || cabinetCreateAssignment || cabinetLeadCollaboration) return;
    const user = AppState.currentUser;
    const api = window.ProfileMyDay;
    const key = api?.sessionDraftKey?.({ actor: user?.id, business: user?.activeBusinessContext }, 'composer');
    if (!key) return;
    cabinetComposerDraftKeys.set(form, key);
    const assignment = cabinetAssignmentPickers.get(form);
    const controls = cabinetComposerDraftFields.map(id => form.querySelector('#' + id)).filter(Boolean);
    const valueOf = control => control.type === 'checkbox' ? control.checked : control.value;
    const defaults = Object.fromEntries(controls.map(control => [control.id, valueOf(control)]));
    // A form filled from another page binds only after its save: never put an older draft over new text.
    const typed = ['cabinetTaskTitle', 'cabinetTaskDetails'].some(id => defaults[id]?.trim());
    defaults.cabinetTaskTitle = defaults.cabinetTaskDetails = '';
    const stored = typed ? null : api.readSessionDraft(key);
    if (stored) {
        for (const control of controls) {
            const value = stored.fields?.[control.id];
            if (control.type === 'checkbox') {
                if (typeof value === 'boolean') control.checked = value;
            } else if (typeof value === 'string'
                && (!control.options || [...control.options].some(option => !option.disabled && option.value === value))) {
                control.value = value;
            }
        }
        const mode = form.querySelector('#cabinetTaskMode');
        const legacyVisibility = stored.fields?.cabinetTaskVisibility;
        if (mode.value === 'work' && (legacyVisibility === 'private' || legacyVisibility === 'me_only')) {
            mode.value = 'personal';
            setCabinetTaskComposerStatus('Чернетку відновлено як особисту, щоб зберегти обмежений доступ.', '', form);
        }
        mode.dispatchEvent(new Event('change'));
        if (Object.hasOwn(stored.fields || {}, 'cabinetTaskDate')) {
            setCabinetDuePreset(cabinetManualDueDateValue() ? 'custom' : 'no_date');
        }
        if (stored.fields?.cabinetTaskPriority) setCabinetCreatePriority(stored.fields.cabinetTaskPriority);
        autoGrowCabinetTaskInput(form.querySelector('#cabinetTaskTitle'));
        if (stored.confirmAssignees && mode.value === 'work') {
            assignment?.requireSelection();
            setCabinetTaskComposerStatus('Чернетку відновлено. Оберіть виконавців перед створенням задачі.', 'warning');
        }
        if (controls.some(control => valueOf(control) !== defaults[control.id]
            && control.closest('[data-cabinet-composer-advanced]'))) {
            const options = form.querySelector('.park-composer-options');
            if (options) options.open = true;
            else setCabinetTaskComposerExpanded(true);
        }
    }
    const persist = event => {
        if (cabinetCreateContext || cabinetCreateAssignment || cabinetLeadCollaboration
            || api.sessionDraftKey({ actor: AppState.currentUser?.id, business: AppState.currentUser?.activeBusinessContext }, 'composer') !== key
            || (!controls.includes(event.target) && event.type !== 'cabinet-assignment-change')) return;
        const fields = Object.fromEntries(controls.map(control => [control.id, valueOf(control)])
            .filter(([id, value]) => value !== defaults[id]));
        const confirmAssignees = Boolean(assignment && form.querySelector('#cabinetTaskMode')?.value === 'work'
            && (assignment.ownerId !== Number(user.id) || assignment.selected.size > 1
                || assignment.shiftAssignment || assignment.needsShiftConfirmation));
        api.writeSessionDraft(key, Object.keys(fields).length || confirmAssignees ? { fields, confirmAssignees } : null);
    };
    for (const event of ['input', 'change', 'cabinet-assignment-change']) form.addEventListener(event, persist);
    if (stored?.createKey) void dropCreatedTaskDraft(form);
}

// A draft with createKey was sent, but the page was left before the answer. If the server saved the
// task, offering it again would create it twice. Any edit rewrites the draft without the key and keeps it.
async function dropCreatedTaskDraft(form = document.getElementById('cabinetTaskComposer')) {
    const key = cabinetComposerDraftKeys.get(form);
    const createKey = key && window.ProfileMyDay.readSessionDraft(key)?.createKey;
    if (!createKey) return;
    try {
        const result = await apiGetScopedJson(`/tasks/create-status?key=${encodeURIComponent(createKey)}`);
        if (!result?.taskId) return;
    } catch (error) {
        console.warn('Task draft check failed', error);
        return;
    }
    if (cabinetTaskCreatePending || window.ProfileMyDay.readSessionDraft(key)?.createKey !== createKey) return;
    const attempts = readCabinetTaskCreateIdempotencyStore();
    for (const [signature, attempt] of Object.entries(attempts)) {
        if (attempt?.idempotencyKey === createKey) clearCabinetTaskCreateAttempt(signature, createKey);
    }
    if (!form.isConnected) {
        window.ProfileMyDay.writeSessionDraft(key, null);
        return;
    }
    const open = Boolean(form.closest('.park-composer')?.open);
    discardMyDayTaskComposer(form, { focus: false });
    if (open) setMyDayTaskComposerOpen(document.getElementById('cabinetTaskComposer'), true);
}

function readCabinetOwner(form = document.getElementById('cabinetTaskComposer')) {
    const user = AppState.currentUser || {};
    const state = cabinetAssignmentPickers.get(form);
    return state ? state.ownerId : Number(user.id || user.user_id || currentUserId);
}

function readCabinetCreateCoAssignees(form) {
    const state = cabinetAssignmentPickers.get(form);
    return state ? [...state.selected.keys()].filter(id => id !== state.ownerId) : [];
}

function bindCabinetAssignmentPicker(form) {
    const picker = form?.querySelector('[data-cabinet-assignment]');
    if (!picker || cabinetAssignmentPickers.has(form)) return;
    const mode = form.querySelector('#cabinetTaskMode');
    const summary = picker.querySelector('summary');
    const search = picker.querySelector('input[type="search"]');
    const results = picker.querySelector('[data-assignment-results]');
    const status = picker.querySelector('[role="status"]');
    const shift = picker.querySelector('[data-assignment-shift]');
    const shiftDate = shift.querySelector('input');
    const shiftGroups = shift.querySelector('select');
    const confirmShift = shift.querySelector('button');
    const retryShift = shift.querySelector('[data-assignment-retry]');
    const manual = picker.querySelector('[data-assignment-manual]');
    const shiftButton = picker.querySelector('[data-assignment-shift-mode]');
    const peopleButton = picker.querySelector('[data-assignment-people-mode]');
    const morePeople = picker.querySelector('[data-assignment-more]');
    const self = readCabinetOwner(form);
    const state = { selected: new Map([[self, 'Я']]), ownerId: self, implicitSelf: true };
    state.requireSelection = () => {
        state.selected.clear();
        state.ownerId = null;
        state.implicitSelf = false;
        renderSelection();
    };
    cabinetAssignmentPickers.set(form, state);
    let canAssign = false;
    let accessRequest = null;
    let accessScope = null;
    const permissionScope = () => JSON.stringify([AppState.currentUser?.id || currentUserId, cabinetHrReminderScope()]);
    let requestNumber = 0;
    let scope = cabinetHrReminderScope();
    let groups = [];
    let candidates = [];
    const duplicateNames = new Set();
    let nextAfter = null;
    let debounce;
    // A reply that rebuilds the list between press and release would swallow the click.
    let listPress = null;
    results.addEventListener('pointerdown', () => {
        listPress = new Promise(resolve => {
            const release = () => {
                document.removeEventListener('pointerup', release, true);
                document.removeEventListener('pointercancel', release, true);
                setTimeout(resolve, 50); // touch screens send the click shortly after the release
            };
            document.addEventListener('pointerup', release, true);
            document.addEventListener('pointercancel', release, true);
        });
    });
    const assignmentLocked = () => cabinetLeadCollaboration?.request && cabinetLeadCollaboration.composer.contains(form);

    function reset() {
        accessRequest = null;
        duplicateNames.clear();
        clearTimeout(debounce);
        requestNumber++;
        state.selected = new Map([[self, 'Я']]);
        state.ownerId = self;
        state.implicitSelf = true;
        state.shiftAssignment = null;
        state.needsShiftConfirmation = false;
        peopleButton.textContent = 'Люди';
        showShift(false);
        search.value = '';
        picker.open = false;
        results.replaceChildren();
        morePeople.hidden = true;
        status.textContent = '';
        renderSelection();
    }

    function sync() {
        const team = mode.value === 'work';
        picker.hidden = !team;
        if (!team) reset();
    }

    function renderSelection() {
        syncCabinetTaskPeriod(form);
        form.dispatchEvent(new Event('cabinet-assignment-change'));
        if (state.needsShiftConfirmation) {
            summary.textContent = 'Кому · Підтвердьте склад зміни';
            return;
        }
        if (!state.selected.size) {
            summary.textContent = 'Кому · Оберіть виконавця';
            return;
        }
        const labels = window.TaskUiShared.taskParticipantLabels(state.selected, duplicateNames);
        const co = readCabinetCreateCoAssignees(form).map(id => labels.get(id));
        const parts = ['Кому · Відповідальний: ' + labels.get(state.ownerId)];
        if (co.length) parts.push('Співвиконавці: ' + co.slice(0, 2).join(', ') + (co.length > 2 ? ' +' + (co.length - 2) : ''));
        if (state.shiftAssignment) parts.push(shiftGroups.selectedOptions[0].textContent, state.shiftAssignment.date);
        summary.textContent = parts.join(' · ');
    }

    function showShift(visible) {
        shift.hidden = !visible;
        const preview = !visible && Boolean(state.shiftAssignment);
        manual.hidden = !preview;
        search.closest('label').hidden = visible || preview;
        peopleButton.setAttribute('aria-pressed', String(!visible));
        shiftButton.setAttribute('aria-pressed', String(visible));
        morePeople.hidden = visible || preview || !nextAfter;
    }

    function showShiftGroup() {
        const group = groups.find(item => item.key === shiftGroups.value);
        const available = group?.users.length || 0;
        const members = new Map((group?.users || []).map(person => [person.id, person.label]));
        const labels = window.TaskUiShared.taskParticipantLabels(members);
        confirmShift.disabled = !available || group.unavailableCount > 0 || available > 101;
        status.textContent = group?.unavailableCount
            ? 'Частині зміни призначити задачу неможливо. Оберіть людей вручну.'
            : available > 101 ? 'Зміна перевищує ліміт виконавців.'
                : available ? 'Побачать задачу: ' + [...labels.values()].join(', ') : 'На цю дату виконавців немає.';
    }

    async function loadShift() {
        const request = ++requestNumber;
        const context = cabinetHrReminderScope();
        if (state.shiftAssignment) state.needsShiftConfirmation = true;
        renderSelection();
        const previous = shiftGroups.value || state.shiftAssignment?.group;
        groups = [];
        shiftGroups.replaceChildren();
        results.replaceChildren();
        confirmShift.disabled = true;
        retryShift.hidden = true;
        peopleButton.textContent = 'Люди';
        if (!shiftDate.value) {
            status.textContent = 'Оберіть дату зміни.';
            return;
        }
        status.textContent = 'Завантаження зміни…';
        const params = new URLSearchParams({ date: shiftDate.value });
        const current = () => request === requestNumber && context === cabinetHrReminderScope() && form.isConnected && !shift.hidden;
        let data;
        try {
            data = await apiGetScopedJson('/tasks/shift-assignees?' + params);
            if (!Array.isArray(data?.groups)) throw new Error('Invalid shift roster');
        } catch (error) {
            if (!current()) return;
            const forbidden = error.status === 403;
            status.textContent = forbidden ? 'Немає доступу до графіка.' : 'Не вдалося завантажити графік. Спробуйте ще раз.';
            retryShift.hidden = forbidden;
            peopleButton.textContent = 'Обрати людей';
            return;
        }
        if (!current()) return;
        groups = data.groups;
        for (const group of groups) shiftGroups.add(new Option(group.label, group.key));
        if (groups.some(group => group.key === previous)) shiftGroups.value = previous;
        showShiftGroup();
    }

    function selectPeopleManually() {
        if (state.shiftAssignment && state.needsShiftConfirmation) {
            state.selected.clear();
            state.ownerId = null;
        }
        state.shiftAssignment = null;
        state.needsShiftConfirmation = false;
        peopleButton.textContent = 'Люди';
        showShift(false);
        renderSelection();
        renderCandidates([]);
        search.focus();
        void load();
    }
    manual.addEventListener('click', selectPeopleManually);
    retryShift.addEventListener('click', loadShift);
    peopleButton.addEventListener('click', () => {
        if (!state.shiftAssignment || state.needsShiftConfirmation) {
            selectPeopleManually();
            return;
        }
        showShift(false);
        renderCandidates([]);
        status.textContent = 'Склад прив’язаний до графіка.';
    });
    shiftButton.addEventListener('click', () => {
        clearTimeout(debounce);
        showShift(true);
        state.needsShiftConfirmation = true;
        shiftDate.value = state.shiftAssignment?.date || form.querySelector('#cabinetTaskDate').value || '';
        shiftDate.focus();
        void loadShift();
    });
    shiftDate.addEventListener('change', loadShift);
    shiftGroups.addEventListener('change', () => {
        peopleButton.textContent = 'Люди';
        state.needsShiftConfirmation = true;
        results.replaceChildren();
        renderSelection();
        showShiftGroup();
    });
    confirmShift.addEventListener('click', () => {
        const group = groups.find(item => item.key === shiftGroups.value);
        if (confirmShift.disabled || !group) return;
        const previousOwner = readCabinetOwner(form);
        const participants = group.users.map(person => [Number(person.id), Number(person.id) === self ? 'Я' : person.label]);
        state.selected = new Map(participants);
        state.ownerId = state.selected.has(previousOwner) ? previousOwner : participants[0][0];
        state.implicitSelf = false;
        state.shiftAssignment = { group: group.key, date: shiftDate.value };
        const taskDate = form.querySelector('#cabinetTaskDate');
        if (!taskDate.value) {
            taskDate.value = state.shiftAssignment.date;
            form.querySelector('#cabinetDueMode').value = 'scheduled';
            setCabinetDuePreset('custom');
        }
        peopleButton.textContent = 'Склад зміни';
        state.needsShiftConfirmation = false;
        renderSelection();
        renderCandidates([]);
        status.textContent = 'Зміна підтверджена. За потреби позначте іншого відповідального.';
    });
    state.reloadShift = () => {
        picker.open = true;
        showShift(true);
        shiftDate.value = state.shiftAssignment?.date || shiftDate.value;
        void loadShift();
    };

    function renderCandidates(people) {
        const rows = new Map(state.selected);
        const details = new Map();
        for (const person of people) {
            const id = Number(person.id);
            if (!(id > 0)) continue;
            rows.set(id, id === self ? 'Я' : window.TaskUiShared.taskPersonLabel(person));
            details.set(id, person);
        }
        if (shift.hidden && !state.shiftAssignment && matchesSelfSearch()) rows.set(self, 'Я');
        results.replaceChildren();
        const single = cabinetLeadCollaboration?.composer.contains(form);
        const primary = readCabinetOwner(form);
        const labels = window.TaskUiShared.taskParticipantLabels(rows, duplicateNames);
        renderSelection();
        for (const [id, label] of rows) {
            const row = document.createElement('div');
            row.className = 'cabinet-assignment-row';
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.disabled = !shift.hidden || Boolean(state.shiftAssignment);
            toggle.textContent = labels.get(id);
            const person = details.get(id);
            const subtitleValues = [person?.positionLabel, person?.departmentLabel];
            if (duplicateNames.has(label)) subtitleValues.unshift(person?.username);
            const subtitleText = subtitleValues.filter(Boolean).join(' · ');
            if (subtitleText) {
                const subtitle = document.createElement('small');
                subtitle.textContent = subtitleText;
                toggle.append(subtitle);
            }
            toggle.setAttribute('aria-pressed', String(state.selected.has(id)));
            toggle.addEventListener('click', () => {
                if (!shift.hidden || state.shiftAssignment || assignmentLocked()) return;
                state.shiftAssignment = null;
                state.needsShiftConfirmation = false;
                if (single || (state.implicitSelf && id !== self)) {
                    state.selected.clear();
                    state.ownerId = null;
                }
                state.implicitSelf = false;
                if (state.selected.has(id)) {
                    state.selected.delete(id);
                    if (state.ownerId === id) state.ownerId = state.selected.keys().next().value ?? null;
                } else if (state.selected.has(id) || state.selected.size < 101) {
                    state.selected.set(id, label);
                    state.ownerId ??= id;
                }
                else {
                    status.textContent = 'Можна вибрати до 101 виконавця.';
                    return;
                }
                renderSelection();
                renderCandidates(people);
                (results.querySelector('[data-assignment-user="' + id + '"]') || search).focus();
            });
            toggle.dataset.assignmentUser = String(id);
            row.append(toggle);
            if (state.selected.has(id) && !single) {
                const owner = document.createElement('button');
                owner.type = 'button';
                owner.className = 'cabinet-assignment-primary';
                owner.disabled = primary === id;
                owner.textContent = owner.disabled ? 'Відповідальний' : 'Зробити відповідальним';
                owner.setAttribute('aria-label', (owner.disabled ? 'Відповідальний: ' : 'Зробити відповідальним: ') + labels.get(id));
                owner.addEventListener('click', () => {
                    if (assignmentLocked()) return;
                    state.ownerId = id;
                    renderSelection();
                    renderCandidates(people);
                    if (!manual.hidden) manual.focus();
                    else if (shift.hidden) results.querySelector('[data-assignment-user="' + id + '"]')?.focus();
                    else confirmShift.focus();
                });
                row.append(owner);
            }
            results.append(row);
        }
    }

    function matchesSelfSearch() {
        const query = search.value.trim().toLocaleLowerCase('uk');
        const user = AppState.currentUser || {};
        return !query || query === 'я' || [user.name, user.username, String(self)].some(value =>
            String(value || '').toLocaleLowerCase('uk').includes(query));
    }

    async function load(append = false) {
        if (!shift.hidden || state.shiftAssignment || assignmentLocked()) return;
        clearTimeout(debounce);
        const request = ++requestNumber;
        const context = permissionScope();
        const current = () => request === requestNumber && form.isConnected && context === permissionScope()
            && shift.hidden && !assignmentLocked();
        if (!current()) return;
        status.textContent = 'Завантаження…';
        try {
            if (!accessRequest || accessScope !== context) {
                accessScope = context;
                accessRequest = apiGetScopedJson('/tasks/permissions');
            }
            const access = await accessRequest;
            if (!current()) return;
            if (!access?.permissions) throw new Error('Task permissions unavailable');
            const permissions = access.permissions;
            const canCreate = access?.capabilities?.create?.allowed ?? permissions?.canCreateTasks;
            if (canCreate === false) form.querySelectorAll('[data-cabinet-create-action]').forEach(button => { button.disabled = true; });
            canAssign = Boolean(permissions?.canAssignAnyone || ['all', 'department'].includes(permissions?.taskVisibility));
            shiftButton.hidden = !canAssign || Boolean(cabinetLeadCollaboration?.composer.contains(form));
            const query = new URLSearchParams({ q: search.value.trim() });
            if (append && nextAfter) query.set('after', nextAfter);
            const data = canAssign ? await apiGetScopedJson('/tasks/owners?' + query) : { users: [] };
            if (!current()) return;
            if (!Array.isArray(data?.users)) throw new Error('Owner directory unavailable');
            const assignment = cabinetCreateAssignment;
            if (state.implicitSelf && assignment) {
                const matches = person => String(person.id) === String(assignment.ownerUserId)
                    || (assignment.assignee && [person.name, person.username, person.label].includes(assignment.assignee));
                let preferred = data.users.find(matches);
                const knownAssignee = assignment.ownerUserId || assignment.assignee;
                if (!preferred && canAssign && knownAssignee && !search.value.trim()) {
                    const lookup = new URLSearchParams({ q: knownAssignee });
                    const exact = await apiGetScopedJson('/tasks/owners?' + lookup);
                    if (!current()) return;
                    preferred = exact?.users?.find(matches);
                }
                if (preferred && state.implicitSelf) {
                    state.ownerId = Number(preferred.id);
                    state.selected = new Map([[state.ownerId, state.ownerId === self ? 'Я' : window.TaskUiShared.taskPersonLabel(preferred)]]);
                    state.implicitSelf = false;
                    renderSelection();
                }
            }
            await listPress;
            if (!current()) return;
            candidates = append ? [...candidates, ...data.users] : data.users;
            nextAfter = data.nextAfter || null;
            morePeople.hidden = !nextAfter;
            renderCandidates(candidates);
            status.textContent = canAssign && search.value.trim() && candidates.length === 0 && !matchesSelfSearch() ? 'Нікого не знайдено.' : '';
        } catch (error) {
            await listPress;
            if (!current()) return;
            accessRequest = null;
            canAssign = false;
            shiftButton.hidden = true;
            morePeople.hidden = true;
            renderCandidates([]);
            status.textContent = 'Не вдалося завантажити виконавців. Повторіть пошук.';
        }
    }

    search.addEventListener('input', () => {
        requestNumber++;
        nextAfter = null;
        candidates = [];
        morePeople.hidden = true;
        renderCandidates(candidates);
        clearTimeout(debounce);
        debounce = setTimeout(load, 200);
    });
    morePeople.addEventListener('click', () => { if (nextAfter) void load(true); });
    picker.addEventListener('toggle', () => {
        if (!picker.open) return;
        if (!shift.hidden) return;
        if (state.shiftAssignment) {
            manual.focus();
            return;
        }
        search.focus();
        void load();
    });
    picker.addEventListener('keydown', event => {
        if (event.key === 'Escape' && picker.open) {
            event.stopPropagation();
            picker.open = false;
            summary.focus();
        }
        if (event.key === 'Enter' && event.target === search) event.preventDefault();
    });
    form.addEventListener('reset', reset);
    mode.addEventListener('change', sync);
    form.closest('.park-composer')?.addEventListener('toggle', event => {
        if (event.target !== form.closest('.park-composer')) return;
        if (!event.target.open) {
            if (shift.hidden) requestNumber++;
            accessRequest = null;
            return;
        }
        if (scope !== cabinetHrReminderScope()) {
            scope = cabinetHrReminderScope();
            reset();
        }
        void load();
    });
    sync();
    if (form.closest('.park-composer')?.open) void load();
}

function cabinetTaskCreateRetryBlockMessage(signature = '') {
    if (!cabinetTaskCreateAttempt || cabinetTaskCreateAttempt.signature !== signature) return '';
    if (cabinetTaskCreateAttempt.status !== 'unknown') return '';
    if (cabinetTaskCreateAttempt.idempotencyKey) return '';
    const ageMs = Date.now() - Number(cabinetTaskCreateAttempt.createdAt || 0);
    if (ageMs > CABINET_TASK_CREATE_UNKNOWN_TTL_MS) {
        cabinetTaskCreateAttempt = null;
        return '';
    }
    return 'Попередній запит із таким самим текстом ще не підтверджено. Щоб уникнути дубля, змініть текст або оновіть список перед повтором.';
}

function readCabinetTaskCreateIdempotencyStore() {
    try {
        if (typeof window === 'undefined' || !window.sessionStorage) return {};
        const parsed = JSON.parse(window.sessionStorage.getItem(CABINET_TASK_CREATE_IDEMPOTENCY_STORAGE_KEY) || '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function writeCabinetTaskCreateIdempotencyStore(store = {}) {
    try {
        if (typeof window === 'undefined' || !window.sessionStorage) return;
        window.sessionStorage.setItem(CABINET_TASK_CREATE_IDEMPOTENCY_STORAGE_KEY, JSON.stringify(store || {}));
    } catch {}
}

function randomCabinetTaskCreateIdempotencyKey() {
    if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
        return `direct_${window.crypto.randomUUID()}`;
    }
    return `direct_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function cabinetTaskCreateIdempotencyKeyForSignature(signature = '') {
    const normalized = String(signature || '').trim();
    if (!normalized) return '';
    if (cabinetTaskCreateAttempt?.signature === normalized && cabinetTaskCreateAttempt.idempotencyKey) {
        return cabinetTaskCreateAttempt.idempotencyKey;
    }
    const store = readCabinetTaskCreateIdempotencyStore();
    const existing = store[normalized];
    const ageMs = Date.now() - Number(existing?.createdAt || 0);
    if (existing?.idempotencyKey && ageMs >= 0 && ageMs <= CABINET_TASK_CREATE_UNKNOWN_TTL_MS) {
        return String(existing.idempotencyKey);
    }
    const idempotencyKey = randomCabinetTaskCreateIdempotencyKey();
    store[normalized] = { idempotencyKey, createdAt: Date.now() };
    writeCabinetTaskCreateIdempotencyStore(store);
    return idempotencyKey;
}

function rememberCabinetTaskCreateAttempt(signature = '', status = 'in_flight', idempotencyKey = '') {
    cabinetTaskCreateAttempt = { signature, status, idempotencyKey, createdAt: Date.now() };
    if (signature && idempotencyKey) {
        const store = readCabinetTaskCreateIdempotencyStore();
        store[signature] = { idempotencyKey, createdAt: cabinetTaskCreateAttempt.createdAt };
        writeCabinetTaskCreateIdempotencyStore(store);
    }
}

function clearCabinetTaskCreateAttempt(signature = '', idempotencyKey = '') {
    if (signature) {
        const store = readCabinetTaskCreateIdempotencyStore();
        if (!store[signature] || !idempotencyKey || store[signature].idempotencyKey === idempotencyKey) {
            delete store[signature];
            writeCabinetTaskCreateIdempotencyStore(store);
        }
    }
    if (!signature || cabinetTaskCreateAttempt?.signature === signature) cabinetTaskCreateAttempt = null;
}

function setCabinetTaskCreateBusy(busy = false, form = document.getElementById('cabinetTaskComposer')) {
    if (form) form.dataset.cabinetCreateBusy = busy ? 'true' : 'false';
    const cancel = form?.querySelector?.('[data-my-day-create-cancel]');
    if (cancel) cancel.disabled = Boolean(busy);
    form?.querySelectorAll?.('[data-cabinet-create-action]')
        .forEach(button => {
            button.disabled = Boolean(busy);
            button.setAttribute('aria-busy', busy ? 'true' : 'false');
        });
}

function setCabinetTaskComposerStatus(message = '', type = '', root = document) {
    const node = root === document ? document.getElementById('cabinetTaskComposerStatus') : root.querySelector('#cabinetTaskComposerStatus');
    if (!node) return;
    node.textContent = message;
    node.className = `cabinet-task-composer-status ${type || ''}`.trim();
}

function setCabinetTaskTitleGuidance(message = '', type = '') {
    const guidance = document.getElementById('cabinetTaskTitleGuidance');
    const input = document.getElementById('cabinetTaskTitle');
    if (guidance) {
        guidance.textContent = message;
        guidance.className = `cabinet-task-title-guidance ${type || ''}`.trim();
    }
    input?.setAttribute?.('aria-invalid', type === 'error' ? 'true' : 'false');
}

function autoGrowCabinetTaskInput(input = document.getElementById('cabinetTaskTitle')) {
    if (!input || String(input.tagName || '').toLowerCase() !== 'textarea') return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(Math.max(input.scrollHeight || 0, 46), 180)}px`;
}

function formatCabinetPulseCount(value) {
    const n = Number(value || 0);
    if (!Number.isFinite(n) || n <= 0) return '0';
    if (n > 99) return '99+';
    return String(Math.floor(n));
}

function formatCabinetExactCount(value) {
    const n = Number(value || 0);
    if (!Number.isFinite(n) || n <= 0) return '0';
    return String(Math.floor(n));
}

function taskModeLabel(task) {
    const mode = cabinetTaskMode(task);
    return { work: 'Робоча', personal: 'Особиста', private: 'Приватна', system: 'Системна' }[mode] || mode;
}

function taskKindLabel(task) {
    const kind = cabinetTaskKind(task);
    if (kind === 'action' || kind === 'followup') return '';
    return {
        reminder: 'Нагадування',
        deep_work: 'Глибока робота',
        checklist: 'Чеклист',
        routine: 'Рутина',
        waiting: 'Чекаю',
        idea: 'Ідея',
        decision: 'Рішення'
    }[kind] || kind;
}

function renderCabinetTaskKindLabel(task) {
    const label = taskKindLabel(task);
    return label ? `<span>${escapeHtml(label)}</span>` : '';
}

function normalizeCabinetTaskDate(value) {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function getCabinetTaskDueState(task, dueValue) {
    const now = profileServerNow();
    const workflow = task?.workflowState || task?.workflow_state || '';
    const kind = task?.taskKind || task?.task_kind || '';
    const snoozedUntil = normalizeCabinetTaskDate(task?.snoozedUntil || task?.snoozed_until);
    if (snoozedUntil && snoozedUntil > now) {
        return {
            key: 'snoozed',
            label: 'Відкладено',
            detail: `до ${snoozedUntil.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`
        };
    }
    if (workflow === 'waiting' || kind === 'waiting') {
        return { key: 'waiting', label: 'Чекаю', detail: 'потрібен наступний сигнал' };
    }
    const dueDate = normalizeCabinetTaskDate(dueValue);
    if (!dueDate) return { key: 'none', label: 'Без дати', detail: 'можна спланувати пізніше' };

    const todayKey = cabinetKyivDateKey(now);
    const dueKey = window.TaskUiShared?.taskDueDate(task, todayKey) || cabinetTaskDateKeyFromValue(dueValue);
    const dateDetail = window.TaskUiShared?.taskPeriodLabel?.(task) || formatDate(dueDate);
    const daysUntilDue = (Date.parse(dueKey) - Date.parse(todayKey)) / 86400000;
    if (daysUntilDue < 0) return { key: 'overdue', label: 'Прострочено', detail: dateDetail };
    if (daysUntilDue === 0) return { key: 'today', label: 'Сьогодні', detail: dateDetail };
    if (daysUntilDue === 1) return { key: 'tomorrow', label: 'Завтра', detail: dateDetail };
    return { key: 'planned', label: 'Заплановано', detail: dateDetail };
}

function getCabinetTaskRelationLabel(task) {
    const current = (typeof AppState !== 'undefined' && AppState.currentUser) ? AppState.currentUser : {};
    const currentId = Number(current.id || current.user_id || 0);
    const ownerId = Number(task?.ownerUserId || task?.owner_user_id || task?.assignedUserId || task?.assigned_user_id || 0);
    const creatorId = Number(task?.createdByUserId || task?.created_by_user_id || task?.creatorUserId || task?.creator_user_id || 0);
    if (currentId && ownerId === currentId && creatorId === currentId && window.TaskModePolicy.isPersonalTask(task)) return 'Собі';
    if (currentId && ownerId === currentId && creatorId && creatorId !== currentId) return 'Мені';
    if (currentId && creatorId === currentId && ownerId && ownerId !== currentId) return 'Я поставив';
    return '';
}

function renderCabinetTaskPriorityControl(task = {}, taskIdAttr = '', canEdit = true) {
    const selected = normalizeCabinetPriority(task.priority || 'normal');
    return `<select class="cabinet-task-priority-select cabinet-task-priority-select--${escapeHtml(selected)}" data-cabinet-task-priority-select data-task-id="${taskIdAttr}" aria-label="Пріоритет задачі" ${taskIdAttr && canEdit ? '' : 'disabled'}>
        ${CABINET_TASK_PRIORITIES.map(item => `<option value="${item.value}" ${item.value === selected ? 'selected' : ''}>${escapeHtml(item.label)}</option>`).join('')}
    </select>`;
}

function cabinetControlMeta(task = {}) {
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

function cabinetTaskAllowsReschedule(task = {}) {
    const meta = cabinetControlMeta(task);
    const explicitFalse = value => value === false || value === 'false' || value === '0' || value === 0 || value === 'off' || value === 'no';
    return !explicitFalse(task.canReschedule)
        && !explicitFalse(task.allowReschedule)
        && !explicitFalse(meta.canReschedule)
        && !explicitFalse(meta.allowReschedule)
        && !explicitFalse(meta.rescheduleAllowed);
}

function renderCabinetRescheduleMenu(taskIdAttr) {
    const options = [
        ['today', 'Сьогодні'],
        ['tomorrow', 'Завтра'],
        ['day_after', 'Післязавтра'],
        ['custom', 'Обрати дату']
    ];
    return `
        <div class="cabinet-snooze-menu cabinet-reschedule-menu" role="menu" hidden>
            ${options.map(([option, label]) => `<button type="button" role="menuitem" data-cabinet-task-action="reschedule-overdue" data-task-id="${taskIdAttr}" data-reschedule-option="${option}" ${taskIdAttr ? '' : 'disabled'}>${escapeHtml(label)}</button>`).join('')}
        </div>`;
}

function renderCabinetDueBadge(task = {}, taskIdAttr = '', dueState = {}, options = {}) {
    const label = `${dueState.label || ''}${dueState.detail ? ` · ${dueState.detail}` : ''}`;
    const className = `cabinet-task-due-badge cabinet-task-due-badge--${escapeHtml(dueState.key || 'none')}`;
    if (dueState.key !== 'overdue' || !taskIdAttr || options.suppressOverdueRescheduleMenu === true) {
        return `<span class="${className}">${escapeHtml(label)}</span>`;
    }
    const canReschedule = cabinetTaskAllowsReschedule(task);
    return `<span class="cabinet-reschedule-wrap">
        <button type="button" class="${className} cabinet-task-due-action" data-cabinet-task-action="reschedule-overdue-menu" data-task-id="${taskIdAttr}" aria-haspopup="menu" aria-expanded="false" ${canReschedule ? '' : 'disabled'} title="${canReschedule ? 'Перенести прострочену задачу' : 'Перенесення вимкнено для цієї задачі'}">${escapeHtml(label)}</button>
        ${canReschedule ? renderCabinetRescheduleMenu(taskIdAttr) : ''}
    </span>`;
}

function cabinetTaskMoveToTodayState(task = {}, dueState = null) {
    const taskId = Number(task.id || task.taskId || task.task_id || 0);
    const state = dueState || getCabinetTaskDueState(task, cabinetTaskDueValue(task));
    const status = String(task.status || '').toLowerCase();
    if (!Number.isInteger(taskId) || taskId <= 0) {
        return { canMove: false, reason: 'Не вдалося визначити задачу', key: state?.key || 'unknown' };
    }
    if (['done', 'cancelled', 'archived'].includes(status)) {
        return { canMove: false, reason: 'Закриті задачі не переносяться', key: state?.key || 'closed' };
    }
    if (!cabinetTaskAllowsReschedule(task)) {
        return { canMove: false, reason: 'Перенесення вимкнено для цієї задачі', key: state?.key || 'locked' };
    }
    if (state?.key === 'today') {
        return { canMove: false, reason: 'Ця задача вже у Мій день', key: 'today' };
    }
    if (state?.key === 'none') {
        return { canMove: false, reason: 'Задача без дати вже входить у денний зріз', key: 'none' };
    }
    return { canMove: true, reason: '', key: state?.key || 'unknown' };
}

function cabinetTaskCanMoveToToday(task = {}, dueState = null) {
    return cabinetTaskMoveToTodayState(task, dueState).canMove;
}

function renderCabinetMoveTodayAction(task = {}, taskIdAttr = '', dueState = {}) {
    if (!taskIdAttr || !cabinetTaskCanMoveToToday(task, dueState)) return '';
    return `<button type="button" class="cabinet-task-move-today" data-cabinet-task-action="move-to-today" data-task-id="${taskIdAttr}" title="Перенести задачу у Мій день">На сьогодні</button>`;
}

function renderCabinetTaskMoreAction(taskIdAttr = '', iconOnly = false) {
    if (!taskIdAttr) return '';
    const icon = '<svg class="cabinet-task-control-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></svg>';
    return `<button type="button" class="cabinet-task-more" data-cabinet-task-action="more" data-task-id="${taskIdAttr}" aria-haspopup="dialog" aria-label="Більше дій"${iconOnly ? ' title="Більше дій"' : ''}>${iconOnly ? icon : '...'}</button>`;
}

function cabinetTaskUpdatePayload(task = {}, patch = {}) {
    return {
        title: task.title || 'Без назви',
        description: task.description || '',
        date: task.date || null,
        status: task.status || 'todo',
        priority: task.priority || 'normal',
        assigned_to: task.assigned_to || task.assignedTo || null,
        owner: task.owner || task.assigned_to || task.assignedTo || null,
        owner_user_id: task.ownerUserId || task.owner_user_id || task.assignedUserId || task.assigned_user_id || null,
        category: cabinetTaskCategory(task) || 'admin',
        subcategory: task.subcategory || null,
        task_type: task.taskType || task.task_type || 'human',
        task_kind: cabinetTaskKind(task),
        visibility: cabinetTaskVisibility(task),
        workflow_state: cabinetTaskWorkflow(task),
        deadline: task.deadline || null,
        remind_at: task.remindAt || task.remind_at || null,
        pack_status: task.packStatus || task.pack_status || null,
        sourceSurface: 'profile_my_cabinet',
        ...patch
    };
}

async function updateCabinetTaskFields(taskId, patch = {}, options = {}) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id) throw new Error('Invalid task id');
    const task = options.task || findCabinetTask(id) || {};
    const result = await apiPut(`/tasks/${id}`, cabinetTaskUpdatePayload(task, patch));
    if (!result?.success) throw new Error(result?.error || 'Task update failed');
    notifyTaskWidgetsChanged({ action: options.action || 'task_update', taskId: id });
    if (typeof showNotification === 'function' && options.notify !== false) {
        showNotification(options.message || 'Задачу оновлено', 'success');
    }
    await refreshMyCabinetTab();
    return result.task || result;
}

async function submitMyDayTaskAction(task, kind, fields, operationId) {
    const id = normalizeCabinetTaskId(task?.id);
    const version = Number(task?.version);
    if (!id || !Number.isSafeInteger(version) || version < 1) {
        throw Object.assign(new Error('Версію задачі не підтверджено. Перевірте актуальні дані.'), { status: 409 });
    }
    const body = { ...fields, version, sourceSurface: 'profile_my_cabinet', myDayOperationId: operationId };
    const path = '/tasks/' + id;
    const result = kind === 'editor' ? await apiPut(path, body)
        : await apiPost(path + (kind === 'complete' ? '/complete' : '/reschedule'), body);
    if (!result?.success) {
        const status = Number(result?.status) || null;
        throw Object.assign(new Error(result?.error || 'Не вдалося зберегти задачу.'), {
            status, outcomeUnknown: !status || status >= 500
        });
    }
    onMyDayTaskActionConfirmed(kind, id);
    return result.task || result;
}

function onMyDayTaskActionConfirmed(kind, id) {
    const actions = { editor: 'task_update', complete: 'task_status', cancel: 'task_status', schedule: 'task_reschedule' };
    const status = { complete: 'done', cancel: 'cancelled' }[kind];
    notifyTaskWidgetsChanged({ action: actions[kind], taskId: id, ...(status && { status }) });
    void refreshMyCabinetTab({ force: true, silent: true }).catch(error => console.error('My Day projection refresh', error));
    if (activeTab === 'control') void loadProfileControlTasks();
}

function cabinetTaskMoveTargets(task = {}) {
    const taskId = Number(task.id || task.taskId || task.task_id || 0);
    const dueState = getCabinetTaskDueState(task, cabinetTaskDueValue(task));
    const canMove = cabinetTaskMoveToTodayState(task, dueState).canMove;
    const canReschedule = cabinetTaskAllowsReschedule(task) && taskId > 0;
    const hasFixedSchedule = Boolean(task.scheduledStartAt || task.scheduled_start_at || task.schedule?.startAt);
    return [
        { id: 'today', label: 'Сьогодні', detail: 'перенести у головну зону дня', enabled: canMove },
        { id: 'tomorrow', label: 'Завтра', detail: 'перепланувати на завтра', enabled: canReschedule },
        { id: 'snooze_hour', label: 'Відкласти... +1 год', detail: 'через наявний snooze', enabled: canReschedule },
        { id: 'snooze_custom', label: 'Відкласти... інша дата', detail: 'обрати дату вручну', enabled: canReschedule },
        { id: 'no_date', label: 'Без дати', detail: hasFixedSchedule ? 'недоступно для задачі зі слотом' : 'прибрати дату і дедлайн', enabled: canReschedule && !hasFixedSchedule }
    ];
}

function renderCabinetMoveMenuItems(task = {}) {
    const taskId = Number(task.id || task.taskId || task.task_id || 0);
    const attrs = target => ({
        'data-cabinet-task-action': 'move-target',
        'data-cabinet-move-target': target.id,
        'data-task-id': taskId
    });
    return window.TaskUI?.renderMenuItems(cabinetTaskMoveTargets(task).map(target => ({
        label: target.label,
        detail: target.detail,
        disabled: target.enabled === false,
        tone: target.id === 'today' ? 'primary' : '',
        attrs: attrs(target)
    }))) || '';
}

function openCabinetTaskActionMenu(button) {
    const taskId = normalizeCabinetTaskId(button?.dataset?.taskId);
    const task = findCabinetTask(taskId) || {};
    const menuHtml = renderCabinetMoveMenuItems(task);
    const root = window.TaskUI?.openActionMenu(button, menuHtml, { title: 'Дії із задачею' });
    root?.querySelectorAll('[data-cabinet-task-action]').forEach(actionButton => {
        actionButton.addEventListener('click', handleCabinetTaskActionClick);
    });
}

function stableCabinetTaskSurfaceAnchor(button, taskId, preferredAction = 'more') {
    if (button?.isConnected && !button.closest?.('#taskUiActionSurface')) return button;
    const safeTaskId = String(normalizeCabinetTaskId(taskId) || '').replace(/"/g, '');
    if (!safeTaskId) return button || null;
    const selectors = [
        `.cabinet-task-card[data-task-id="${safeTaskId}"] [data-cabinet-task-action="${preferredAction}"]`,
        `.cabinet-overdue-triage-row[data-task-id="${safeTaskId}"] [data-cabinet-task-action="${preferredAction}"]`,
        `.cabinet-task-card[data-task-id="${safeTaskId}"] [data-cabinet-task-action="more"]`,
        `.cabinet-overdue-triage-row[data-task-id="${safeTaskId}"] [data-cabinet-task-action="more"]`,
        `.cabinet-task-card[data-task-id="${safeTaskId}"]`,
        `.cabinet-overdue-triage-row[data-task-id="${safeTaskId}"]`
    ];
    return document.querySelector(selectors.join(',')) || button || null;
}

function cabinetTaskCreatedTime(task = {}) {
    const raw = task.created_at || task.createdAt || task.created || '';
    const parsed = raw ? Date.parse(raw) : NaN;
    if (!Number.isNaN(parsed)) return parsed;
    const id = Number(task.id || task.taskId || task.task_id || 0);
    return Number.isFinite(id) ? id : 0;
}

function cabinetTaskDueKey(task = {}) {
    if (window.TaskUiShared?.taskDueDate) return window.TaskUiShared.taskDueDate(task);
    const raw = task.scheduledStartAt || task.scheduled_start_at || task.snoozedUntil || task.snoozed_until || task.date || task.deadline || task.remindAt || task.remind_at || '';
    const key = String(raw || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(key) ? key : '';
}

function cabinetTaskDueValue(task = {}) {
    if (window.TaskUiShared?.taskDueValue) return window.TaskUiShared.taskDueValue(task) || '';
    return task.scheduledStartAt
        || task.scheduled_start_at
        || task.schedule?.startAt
        || task.snoozedUntil
        || task.snoozed_until
        || task.date
        || task.deadline
        || task.remindAt
        || task.remind_at
        || '';
}

function cabinetTaskScheduleStartTime(task = {}) {
    const raw = window.TaskUiShared?.taskScheduledStart?.(task)
        || task.scheduledStartAt || task.scheduled_start_at || task.schedule?.scheduledStartAt || task.schedule?.startAt || '';
    const parsed = raw ? Date.parse(raw) : NaN;
    return Number.isNaN(parsed) ? null : parsed;
}

function cabinetTaskFocusRank(task = {}) {
    const rank = Number(task.focusRank || task.focus_rank || 0);
    return Number.isFinite(rank) && rank > 0 ? rank : 0;
}

function compareCabinetTasksForDisplay(a = {}, b = {}) {
    const aIsNew = lastCabinetCreatedTaskId && String(a.id || a.taskId || a.task_id) === String(lastCabinetCreatedTaskId);
    const bIsNew = lastCabinetCreatedTaskId && String(b.id || b.taskId || b.task_id) === String(lastCabinetCreatedTaskId);
    if (aIsNew !== bIsNew) return aIsNew ? -1 : 1;
    const aBlocked = Boolean(a.isBlocked);
    const bBlocked = Boolean(b.isBlocked);
    if (aBlocked !== bBlocked) return aBlocked ? 1 : -1;

    const priorityDiff = cabinetTaskPriorityRank(a) - cabinetTaskPriorityRank(b);
    if (priorityDiff) return priorityDiff;


    const aFocus = cabinetTaskFocusRank(a);
    const bFocus = cabinetTaskFocusRank(b);
    if (Boolean(aFocus) !== Boolean(bFocus)) return aFocus ? -1 : 1;
    if (aFocus && bFocus && aFocus !== bFocus) return aFocus - bFocus;

    const aDue = cabinetTaskDueKey(a);
    const bDue = cabinetTaskDueKey(b);
    if (aDue && bDue && aDue !== bDue) return aDue.localeCompare(bDue);
    if (aDue !== bDue) return aDue ? -1 : 1;

    const aSchedule = cabinetTaskScheduleStartTime(a);
    const bSchedule = cabinetTaskScheduleStartTime(b);
    if ((aSchedule !== null) !== (bSchedule !== null)) return aSchedule === null ? -1 : 1;
    if (aSchedule !== null && bSchedule !== null && aSchedule !== bSchedule) return aSchedule - bSchedule;

    const createdDiff = cabinetTaskCreatedTime(b) - cabinetTaskCreatedTime(a);
    if (createdDiff) return createdDiff;

    return 0;
}

function sortCabinetTasksForDisplay(list = []) {
    return [...list].sort(compareCabinetTasksForDisplay);
}

function cabinetTaskPostponementCount(task = {}) {
    return Math.max(0, Number(task.postponementCount ?? task.postponement_count ?? 0) || 0);
}

function cabinetTaskAttentionLevel(task = {}) {
    const explicit = task.attentionLevel;
    const normalized = Number(explicit);
    return explicit !== null && explicit !== undefined && Number.isFinite(normalized)
        ? Math.max(0, Math.min(3, Math.trunc(normalized)))
        : Math.min(3, cabinetTaskPostponementCount(task));
}

function cabinetTaskPostponementWord(count = 0) {
    const absolute = Math.abs(Number(count) || 0);
    const lastTwo = absolute % 100;
    const last = absolute % 10;
    if (last === 1 && lastTwo !== 11) return 'раз';
    if (last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14)) return 'рази';
    return 'разів';
}

function cabinetTaskPostponementBadgeLabel(task = {}) {
    const count = cabinetTaskPostponementCount(task);
    if (!count) return '';
    return count + ' ' + (cabinetTaskPostponementWord(count) === 'разів' ? 'перенесень' : 'перенесення');
}

function cabinetPostponementReasonLabel(value = '') {
    const reason = String(value || '').trim().toLowerCase();
    return {
        overdue_to_today: 'Прострочену задачу перенесено на сьогодні',
        move_to_today: 'Прострочену задачу перенесено на сьогодні',
        overdue_to_tomorrow: 'Прострочену задачу перенесено на завтра',
        overdue_reschedule: 'Прострочену задачу переплановано',
        missed_slot: 'Пропущений часовий слот переплановано',
        manual_reschedule: 'Задачу переплановано користувачем',
        manual_schedule: 'Задачу переплановано користувачем',
        bot_reschedule: 'Бот перепланував прострочену задачу',
        hermes_reschedule: 'Hermes перепланував прострочену задачу',
        second_postponement: 'Задачу повторно перенесено після прострочення',
        watchdog_auto_reschedule: 'Система автоматично перепланувала прострочену задачу'
    }[reason] || '';
}

function cabinetPostponementActorLabel(explanation = {}) {
    const actorType = String(explanation.actorType || '').trim().toLowerCase();
    const actorName = String(explanation.actorName || '').trim();
    if (actorType === 'system') return 'Система';
    if (actorType === 'bot') {
        return explanation.sourceSurface === 'hermes' ? 'Hermes' : actorName || 'Бот';
    }
    if (actorType === 'manual') return actorName || 'Користувач';
    return '';
}

function cabinetPostponementDateLabel(value, includeTime = false) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw)
        ? new Date(raw + 'T12:00:00Z')
        : new Date(raw);
    if (Number.isNaN(date.getTime())) return '';
    const options = {
        timeZone: 'Europe/Kyiv',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric'
    };
    if (includeTime) {
        options.hour = '2-digit';
        options.minute = '2-digit';
    }
    return date.toLocaleString('uk-UA', options);
}

function cabinetPostponementActionPermissions(task = {}) {
    const source = task.actionPermissions && typeof task.actionPermissions === 'object'
        ? task.actionPermissions
        : {};
    return {
        canReassign: source.canReassign === true,
        canReschedule: source.canReschedule === true,
        canArchive: source.canArchive === true
    };
}

function renderCabinetPostponementActions(task = {}) {
    const count = cabinetTaskPostponementCount(task);
    if (count < 3) return '';
    const taskId = normalizeCabinetTaskId(task.id || task.taskId || task.task_id);
    const permissions = cabinetPostponementActionPermissions(task);
    const definitions = [
        permissions.canReassign && ['reassign', 'Змінити виконавця', 'Передати задачу іншому доступному виконавцю'],
        permissions.canReschedule && ['reschedule', 'Перепланувати', 'Обрати нову дату через канонічний reschedule flow'],
        permissions.canArchive && ['archive', 'Архівувати задачу', 'Перемістити в архів із можливістю відновлення']
    ].filter(Boolean);
    const actions = taskId && definitions.length
        ? '<div class="cabinet-postponement-actions" aria-label="Рекомендовані дії">'
            + definitions.map(([action, label, detail]) => '<button type="button" class="cabinet-postponement-action cabinet-postponement-action--'
                + escapeHtml(action) + '" data-cabinet-postponement-action="' + escapeHtml(action)
                + '" data-task-id="' + escapeHtml(taskId) + '"><span>' + escapeHtml(label)
                + '</span><small>' + escapeHtml(detail) + '</small></button>').join('')
            + '</div>'
        : '';
    return '<section class="cabinet-postponement-decision" aria-label="Рішення для повторно перенесеної задачі">'
        + '<p class="cabinet-postponement-recommendation">Задачу переносять уже втретє. Можливо, її потрібно уточнити або передати іншому виконавцю.</p>'
        + actions
        + '<p class="cabinet-postponement-action-status" data-cabinet-postponement-action-status role="status" aria-live="polite"></p>'
        + '</section>';
}

function renderCabinetPostponementExplanation(task = {}) {
    const count = cabinetTaskPostponementCount(task);
    if (!count) return '';
    const explanation = task.postponementExplanation && typeof task.postponementExplanation === 'object'
        ? task.postponementExplanation
        : {};
    const oldDue = cabinetPostponementDateLabel(explanation.oldDue);
    const newDue = cabinetPostponementDateLabel(explanation.newDue);
    const postponedAt = cabinetPostponementDateLabel(
        explanation.lastPostponedAt || task.lastPostponedAt || task.last_postponed_at,
        true
    );
    const actor = cabinetPostponementActorLabel(explanation);
    const reason = cabinetPostponementReasonLabel(explanation.reason);
    const priorityBefore = explanation.priorityBefore ? cabinetTaskPriorityLabel(explanation.priorityBefore) : '';
    const priorityAfter = explanation.priorityAfter ? cabinetTaskPriorityLabel(explanation.priorityAfter) : '';
    const priorityText = explanation.priorityEscalated === true
        ? priorityBefore && priorityAfter
            ? 'Пріоритет автоматично змінено з ' + priorityBefore + ' на ' + priorityAfter + '.'
            : 'Пріоритет автоматично підвищено.'
        : '';
    const facts = [];
    if (oldDue && newDue) {
        facts.push('<div class="cabinet-postponement-fact"><dt>Остання зміна дати</dt><dd><span>' + escapeHtml(oldDue) + '</span><span class="cabinet-postponement-arrow" aria-hidden="true">→</span><span>' + escapeHtml(newDue) + '</span></dd></div>');
    } else if (newDue) {
        facts.push('<div class="cabinet-postponement-fact"><dt>Нова дата</dt><dd><span>' + escapeHtml(newDue) + '</span></dd></div>');
    }
    if (postponedAt) {
        facts.push('<div class="cabinet-postponement-fact"><dt>Коли</dt><dd><time datetime="' + escapeHtml(explanation.lastPostponedAt || task.lastPostponedAt || task.last_postponed_at || '') + '">' + escapeHtml(postponedAt) + '</time></dd></div>');
    }
    if (actor) {
        facts.push('<div class="cabinet-postponement-fact"><dt>Хто переніс</dt><dd>' + escapeHtml(actor) + '</dd></div>');
    }
    if (reason) {
        facts.push('<div class="cabinet-postponement-fact"><dt>Причина</dt><dd>' + escapeHtml(reason) + '</dd></div>');
    }
    const taskId = normalizeCabinetTaskId(task.id || task.taskId || task.task_id);
    const historyLink = taskId
        ? '<a class="cabinet-postponement-history-link" href="/tasks?view=my&amp;open=' + encodeURIComponent(taskId) + '">Переглянути всю історію</a>'
        : '';
    return '<div class="cabinet-postponement-popover" data-cabinet-postponement-popover>'
        + '<p class="cabinet-postponement-summary">Задачу було перенесено після прострочення ' + count + ' ' + cabinetTaskPostponementWord(count) + '.</p>'
        + (priorityText ? '<p class="cabinet-postponement-priority">' + escapeHtml(priorityText) + '</p>' : '')
        + (facts.length ? '<dl class="cabinet-postponement-facts">' + facts.join('') + '</dl>' : '')
        + historyLink
        + renderCabinetPostponementActions(task)
        + '</div>';
}

function renderCabinetPostponementBadge(task = {}) {
    const count = cabinetTaskPostponementCount(task);
    if (!count) return '';
    const level = count >= 3 ? 3 : count === 2 ? 2 : 1;
    const label = cabinetTaskPostponementBadgeLabel(task);
    const canDecide = level === 3 && Object.values(cabinetPostponementActionPermissions(task)).some(Boolean);
    const action = canDecide ? 'Вирішити' : 'Переглянути перенесення';
    const title = label + '. ' + action;
    const taskId = normalizeCabinetTaskId(task.id || task.taskId || task.task_id);
    return '<button type="button" class="cabinet-postponement-badge cabinet-postponement-badge--level-' + level
        + '" data-cabinet-task-action="postponement-explanation" data-task-id="' + escapeHtml(taskId || '')
        + '" aria-haspopup="dialog" aria-expanded="false" aria-controls="taskUiActionSurface" title="' + escapeHtml(title)
        + '" aria-label="' + escapeHtml(title) + '" ' + (taskId ? '' : 'disabled') + '>' + escapeHtml(label)
        + (canDecide ? '<span class="cabinet-postponement-action-label">Вирішити</span>' : '') + '</button>';
}

function setCabinetPostponementActionState(root, activeButton, options = {}) {
    if (!root) return;
    const busy = options.busy === true;
    root.setAttribute?.('aria-busy', busy ? 'true' : 'false');
    root.querySelectorAll?.('[data-cabinet-postponement-action]').forEach(button => {
        button.disabled = busy;
        button.classList?.toggle('is-busy', busy && button === activeButton);
    });
    const status = root.querySelector?.('[data-cabinet-postponement-action-status]');
    if (status) {
        status.textContent = options.message || '';
        status.dataset.tone = options.tone || '';
    }
}

async function reassignCabinetPostponementTask(taskId, task = {}) {
    if (typeof formModal !== 'function') throw new Error('Форма вибору виконавця тимчасово недоступна.');
    const ownersResult = await apiGet('/tasks/owners');
    const owners = ownersResult?.users;
    if (!Array.isArray(owners)) throw new Error(ownersResult?.error || 'Не вдалося завантажити список виконавців. Спробуйте ще раз.');
    if (!owners.length) throw new Error('Немає доступних виконавців для цієї задачі.');
    const values = await formModal('Змінити виконавця', [
        {
            key: 'ownerUserId',
            label: 'Новий виконавець',
            type: 'select',
            required: true,
            defaultValue: String(task.ownerUserId || task.owner_user_id || ''),
            options: [
                { value: '', label: 'Оберіть виконавця' },
                ...owners.map(owner => ({
                    value: String(owner.id),
                    label: window.TaskUiShared?.taskPersonLabel?.(owner) || owner.label || owner.name || owner.username || `Користувач №${owner.id}`
                }))
            ]
        }
    ], { icon: '👤', okText: 'Змінити виконавця', cancelText: 'Скасувати' });
    if (!values?.ownerUserId) return { cancelled: true };
    const executePrivateTaskHandoff = window.TaskUiShared?.executePrivateTaskHandoff;
    if (typeof executePrivateTaskHandoff !== 'function') {
        throw new Error('\u041f\u0456\u0434\u0442\u0432\u0435\u0440\u0434\u0436\u0435\u043d\u043d\u044f \u043f\u0435\u0440\u0435\u0434\u0430\u0447\u0456 \u043f\u0440\u0438\u0432\u0430\u0442\u043d\u043e\u0457 \u0437\u0430\u0434\u0430\u0447\u0456 \u0442\u0438\u043c\u0447\u0430\u0441\u043e\u0432\u043e \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u043d\u0435.');
    }
    const result = await executePrivateTaskHandoff(confirmed => {
        const payload = {
            ownerUserId: Number(values.ownerUserId),
            sourceSurface: 'profile_my_cabinet_postponement_action'
        };
        if (confirmed === true) payload.confirmPrivateHandoff = true;
        return apiPost(`/tasks/${taskId}/reassign`, payload);
    });
    if (result?.cancelled) return result;
    if (!result?.success) throw new Error(result?.error || 'Не вдалося змінити виконавця.');
    return result;
}

async function archiveCabinetPostponementTask(taskId) {
    if (typeof confirmModal !== 'function') throw new Error('Підтвердження архівування тимчасово недоступне.');
    const confirmed = await confirmModal('Архівувати задачу? Її можна буде відновити.', {
        type: 'danger',
        okText: 'Перемістити в архів',
        cancelText: 'Залишити задачу'
    });
    if (!confirmed) return { cancelled: true };
    const result = await apiPost('/tasks/bulk', { ids: [taskId], action: 'archive' });
    if (!result?.success) throw new Error(result?.error || 'Не вдалося перемістити задачу в архів.');
    return result;
}

async function runCabinetPostponementAction(action, taskId, task = {}) {
    if (action === 'reassign') return reassignCabinetPostponementTask(taskId, task);
    if (action === 'reschedule') {
        return rescheduleCabinetTask(taskId, 'custom', {
            sourceSurface: 'profile_my_cabinet_postponement_action',
            notify: false,
            refresh: false
        });
    }
    if (action === 'archive') return archiveCabinetPostponementTask(taskId);
    throw new Error('Невідома дія для задачі.');
}

async function handleCabinetPostponementActionClick(event) {
    event.preventDefault();
    event.stopPropagation();
    const button = event.currentTarget;
    const action = String(button?.dataset?.cabinetPostponementAction || '');
    const taskId = normalizeCabinetTaskId(button?.dataset?.taskId);
    const task = findCabinetTask(taskId) || {};
    const permissions = cabinetPostponementActionPermissions(task);
    const permissionKey = { reassign: 'canReassign', reschedule: 'canReschedule', archive: 'canArchive' }[action];
    const root = button?.closest?.('#taskUiActionSurface') || document.getElementById?.('taskUiActionSurface');
    if (!taskId || !permissionKey || permissions[permissionKey] !== true) {
        setCabinetPostponementActionState(root, button, { message: 'Ця дія недоступна для вашої ролі.', tone: 'error' });
        return;
    }
    if (button.dataset.pending === 'true') return;
    button.dataset.pending = 'true';
    const pendingLabel = { reassign: 'Змінюю виконавця...', reschedule: 'Переплановую...', archive: 'Переміщую в архів...' }[action];
    setCabinetPostponementActionState(root, button, { busy: true, message: pendingLabel });
    try {
        const result = await runCabinetPostponementAction(action, taskId, task);
        if (result?.cancelled) {
            setCabinetPostponementActionState(root, button, { message: '' });
            button.focus?.({ preventScroll: true });
            return;
        }
        notifyTaskWidgetsChanged({ action: `task_${action}`, taskId });
        await refreshMyCabinetTab({ silent: true });
        const remainsVisible = Boolean(findCabinetTask(taskId));
        window.TaskUI?.closeActionMenu?.();
        renderCabinetActiveTab();
        const successMessage = {
            reassign: 'Виконавця змінено',
            reschedule: 'Задачу переплановано',
            archive: 'Задачу переміщено в архів. Її можна відновити.'
        }[action];
        if (typeof showNotification === 'function') showNotification(successMessage, 'success');
        if (remainsVisible) {
            window.requestAnimationFrame?.(() => {
                document.querySelector?.(`[data-cabinet-task-action="postponement-explanation"][data-task-id="${taskId}"]`)?.focus?.({ preventScroll: true });
            });
        }
    } catch (error) {
        console.error('Profile postponement decision action failed', error);
        setCabinetPostponementActionState(root, button, {
            message: error?.message || 'Не вдалося виконати дію. Спробуйте ще раз.',
            tone: 'error'
        });
    } finally {
        delete button.dataset.pending;
        if (root?.isConnected) setCabinetPostponementActionState(root, button, {
            busy: false,
            message: root.querySelector?.('[data-cabinet-postponement-action-status]')?.textContent || '',
            tone: root.querySelector?.('[data-cabinet-postponement-action-status]')?.dataset?.tone || ''
        });
    }
}

function openCabinetPostponementExplanation(button) {
    const taskId = normalizeCabinetTaskId(button?.dataset?.taskId);
    const task = findCabinetTask(taskId);
    if (!taskId || !task) {
        if (typeof showNotification === 'function') showNotification('Не вдалося відкрити пояснення перенесення', 'error');
        return null;
    }
    const root = window.TaskUI?.openActionMenu?.(
        button,
        renderCabinetPostponementExplanation(task),
        {
            title: 'Історія перенесень',
            surfaceClassName: 'task-ui-action-surface--postponement'
        }
    );
    root?.querySelectorAll?.('[data-cabinet-postponement-action]').forEach(actionButton => {
        actionButton.addEventListener('click', handleCabinetPostponementActionClick);
    });
    if (!root && typeof showNotification === 'function') {
        showNotification('Не вдалося відкрити пояснення перенесення', 'error');
    }
    return root || null;
}

function cabinetTaskVisibleBadge(key = '', html = '') {
    if (!html) return null;
    return `<span class="cabinet-task-visible-badge cabinet-task-visible-badge--${escapeHtml(key)}" data-cabinet-visible-badge="${escapeHtml(key)}">${html}</span>`;
}

function renderCabinetMyDayDetailToggle(taskIdAttr = '', expanded = false, buttonClassName = 'cabinet-task-action-btn') {
    const label = expanded ? 'Сховати деталі задачі' : 'Показати деталі задачі';
    return `<button type="button" class="${escapeHtml(buttonClassName)} cabinet-task-action-details" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" aria-expanded="${expanded ? 'true' : 'false'}" data-cabinet-task-action="toggle-my-day-details" data-task-id="${escapeHtml(taskIdAttr)}" ${taskIdAttr ? '' : 'disabled'}>
        <svg class="cabinet-task-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6"/></svg>
    </button>`;
}

function renderCabinetTaskCard(task, compact = false, options = {}) {
    if (options.surface === 'myday' && activeTab === 'myday' && window.ProfileMyDay) {
        const id = normalizeCabinetTaskId(task.id || task.taskId || task.task_id);
        const due = getCabinetTaskDueState(task, cabinetTaskDueValue(task));
        const title = task.title || 'Без назви';
        const taskBlocked = task.isBlocked || (Array.isArray(task.dependencies)
            && task.dependencies.some(item => item?.isOpen !== false && !['done', 'archived', 'cancelled'].includes(item?.status)));
        const blocked = taskBlocked ? (task.blockedByTitles || task.blocked_by_titles || 'Спочатку виконайте задачу, від якої залежить ця.') : '';
        const canEdit = task.actionPermissions?.canMutate ?? window.ProfileMyDay.taskRole(task) === 'executor';
        return window.ProfileMyDay.renderCard({
            id, title, status: cabinetTaskStatus(task), due: cabinetTaskFocusDateKey(task),
            periodLabel: window.TaskUiShared?.taskPeriodLabel?.(task),
            period: cabinetTaskPeriodInfo(task),
            overdueDays: window.TaskUiShared?.daysBetweenTaskDates(cabinetTaskFocusDateKey(task), cabinetDateKeyOffset(0)),
            time: window.TaskUiShared?.taskExplicitTime(task),
            canComplete: task.actionPermissions?.canChangeStatus !== false,
            priority: normalizeCabinetPriority(task.priority),
            mode: cabinetTaskMode(task), modeLabel: taskModeLabel(task),
            blocked,
            postponementBadge: renderCabinetPostponementBadge(task),
            substitution: task.substitution,
            isAi: window.TaskUiShared?.isAiTask?.(task) === true,
            role: window.ProfileMyDay.taskRole(task),
            executor: task.ownerLabel || task.owner_name || task.owner_username,
            dueState: due.key,
            canReschedule: cabinetTaskAllowsReschedule(task),
            canMoveToToday: cabinetTaskCanMoveToToday(task, due),
            canEdit
        });
    }
    const taskId = Number(task.id || task.taskId || task.task_id || 0);
    const taskIdAttr = Number.isInteger(taskId) && taskId > 0 ? String(taskId) : '';
    const due = cabinetTaskDueValue(task);
    const scheduleStatus = task.scheduleStatus || task.schedule_status || task.schedule?.status || '';
    const taskStatus = task.status || 'todo';
    const canEditTask = task.actionPermissions?.canMutate !== false;
    const priority = normalizeCabinetPriority(task.priority || 'normal');
    const attentionLevel = cabinetTaskAttentionLevel(task);
    const dueState = getCabinetTaskDueState(task, due);
    const relationLabel = getCabinetTaskRelationLabel(task);
    const moveToTodayState = cabinetTaskMoveToTodayState(task, dueState);
    const canMoveToToday = moveToTodayState.canMove;
    const dragKind = dueState.key === 'overdue' ? 'overdue' : 'to-today';
    const dragAttrs = canMoveToToday
        ? ` draggable="true" data-cabinet-task-drag="${dragKind}" data-cabinet-task-drag-target="today" aria-grabbed="false" title="Перетягніть у колонку Сьогодні, щоб перенести задачу на сьогодні"`
        : '';
    const doneActionLabel = 'Виконати задачу';
    const isMyDayCard = options.surface === 'myday' || activeTab === 'myday';
    const suppressMoveTodayAction = options.suppressMoveTodayAction === true;
    const suppressOverdueRescheduleMenu = options.suppressOverdueRescheduleMenu === true;
    const cardDetailsExpanded = isCabinetMyDayTaskExpanded(taskId);
    const showMyDayDetails = isMyDayCard && cardDetailsExpanded;
    const myDayFactsHtml = isMyDayCard ? [
        cabinetTaskVisibleBadge('viewer-role', `<span>${escapeHtml(window.TaskUiShared?.taskViewerRoleLabel(task) || '')}</span>`),
        cabinetTaskVisibleBadge('due', renderCabinetDueBadge(task, taskIdAttr, dueState, { suppressOverdueRescheduleMenu: suppressOverdueRescheduleMenu || showMyDayDetails })),
        cabinetTaskVisibleBadge('priority', showMyDayDetails ? '' : renderCabinetTaskPriorityControl(task, taskIdAttr, canEditTask)),
        cabinetTaskVisibleBadge('postponement', renderCabinetPostponementBadge(task)),
        suppressMoveTodayAction || showMyDayDetails ? null : cabinetTaskVisibleBadge('move-today', renderCabinetMoveTodayAction(task, taskIdAttr, dueState)),
        scheduleStatus === 'proposal' ? cabinetTaskVisibleBadge('schedule', '<span>потрібне підтвердження часу</span>') : null,
        scheduleStatus === 'missed' ? cabinetTaskVisibleBadge('schedule', '<span>слот пропущено</span>') : null
    ].filter(Boolean).join('') : '';
    const myDayDetailsHtml = isMyDayCard && showMyDayDetails ? [
        relationLabel ? cabinetTaskVisibleBadge('relation', `<span class="cabinet-task-relation-badge">${escapeHtml(relationLabel)}</span>`) : null,
        cabinetTaskVisibleBadge('mode', `<span>${escapeHtml(taskModeLabel(task))}</span>`),
        cabinetTaskVisibleBadge('kind', renderCabinetTaskKindLabel(task))
    ].filter(Boolean).join('') : '';
    const metadataHtml = !isMyDayCard ? `
                    ${renderCabinetDueBadge(task, taskIdAttr, dueState)}
                    ${renderCabinetMoveTodayAction(task, taskIdAttr, dueState)}
                    ${renderCabinetTaskPriorityControl(task, taskIdAttr, canEditTask)}
                    ${relationLabel ? `<span class="cabinet-task-relation-badge">${escapeHtml(relationLabel)}</span>` : ''}
                    <span>${taskModeLabel(task)}</span>
                    ${renderCabinetTaskKindLabel(task)}
                    ${scheduleStatus === 'proposal' ? '<span>потрібне підтвердження часу</span>' : ''}
                    ${scheduleStatus === 'missed' ? '<span>слот пропущено</span>' : ''}
                ` : '';
    const cardClass = [
        'cabinet-task-card',
        'is-personal-day-card',
        isMyDayCard ? 'is-my-day-compact-card' : '',
        options.cardClassName || '',
        attentionLevel ? 'attention-level-' + attentionLevel : '',
        `priority-${priority}`,
    ].filter(Boolean).join(' ');
    const isAiCreated = window.TaskUiShared?.isAiTask?.(task) === true;
    const aiCreatedMarker = isAiCreated
        ? '<span class="task-ai-created-marker" aria-label="Створено з допомогою AI">✨ AI</span>'
        : '';
    const taskTitleHtml = `<div class="cabinet-task-title" title="${escapeHtml(task.title || 'Без назви')}">${aiCreatedMarker}${escapeHtml(task.title || 'Без назви')}</div>`;
    const detailToggleHtml = isMyDayCard ? renderCabinetMyDayDetailToggle(taskIdAttr, cardDetailsExpanded) : '';
    const extraCommandsHtml = options.extraCommandsHtml || '';
    const extraAttrs = options.cardAttrs || '';
    const doneIcon = '<svg class="cabinet-task-control-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m5 12 4 4L19 6"/></svg>';
    const doneButton = `<button type="button" class="cabinet-task-action-btn cabinet-task-action-done" title="${escapeHtml(doneActionLabel)}" aria-label="${escapeHtml(doneActionLabel)}" data-tooltip="${escapeHtml(doneActionLabel)}" data-cabinet-task-action="done" data-task-id="${taskIdAttr}" ${!taskIdAttr ? 'disabled' : ''}>${isMyDayCard ? doneIcon : '✓'}${showMyDayDetails ? 'Виконати' : ''}</button>`;
    const taskActionsHtml = `<div class="cabinet-task-actions">
                ${showMyDayDetails ? '' : detailToggleHtml}
                ${doneButton}
                ${renderCabinetTaskMoreAction(taskIdAttr, isMyDayCard)}
            </div>`;
    const hasBlocker = isMyDayCard && (task.isBlocked || (Array.isArray(task.dependencies)
        && task.dependencies.some(item => item?.isOpen !== false && !['done', 'archived', 'cancelled'].includes(item?.status))));
    const blocker = hasBlocker ? 'Є незавершена передумова' : '';
    const visibility = cabinetTaskVisibility(task);
    if (isMyDayCard) {
        return `
        <div class="${cardClass}${isAiCreated ? ' is-ai-created' : ''}" data-task-id="${taskIdAttr}" data-task-status="${escapeHtml(taskStatus)}" data-task-priority="${escapeHtml(priority)}" data-task-attention-level="${attentionLevel}" data-task-due-state="${escapeHtml(dueState.key)}" data-my-day-details-expanded="${showMyDayDetails ? 'true' : 'false'}"${isAiCreated ? ' data-ai-created="true" aria-label="Задача створена з допомогою AI"' : ''}${dragAttrs}${extraAttrs ? ` ${extraAttrs}` : ''}>
            <div class="cabinet-task-main cabinet-task-main--my-day">
                <div class="cabinet-task-zone cabinet-task-zone--header">
                    ${taskTitleHtml}
                    ${showMyDayDetails ? detailToggleHtml : taskActionsHtml}
                </div>
                ${myDayFactsHtml ? `<div class="cabinet-task-zone cabinet-task-zone--facts">${myDayFactsHtml}</div>` : ''}
                ${showMyDayDetails && task.description?.trim() ? `<p class="cabinet-task-description">${escapeHtml(task.description)}</p>` : ''}
                ${showMyDayDetails || blocker ? `<div class="cabinet-task-zone cabinet-task-zone--completion">${blocker}${showMyDayDetails ? taskActionsHtml : ''}</div>` : ''}
                ${myDayDetailsHtml ? `<div class="cabinet-task-zone cabinet-task-zone--details">${myDayDetailsHtml}</div>` : ''}
                ${showMyDayDetails && visibility !== 'team' ? `<p class="cabinet-task-visibility">${escapeHtml(cabinetTaskVisibilityHint(visibility))}</p>` : ''}
                ${extraCommandsHtml && !showMyDayDetails ? `<div class="cabinet-task-zone cabinet-task-zone--commands">${extraCommandsHtml}</div>` : ''}
            </div>
        </div>`;
    }
    return `
        <div class="${cardClass}${isAiCreated ? ' is-ai-created' : ''}" data-task-id="${taskIdAttr}" data-task-status="${escapeHtml(taskStatus)}" data-task-priority="${escapeHtml(priority)}" data-task-attention-level="${attentionLevel}" data-task-due-state="${escapeHtml(dueState.key)}"${isAiCreated ? ' data-ai-created="true" aria-label="Задача створена з допомогою AI"' : ''}${dragAttrs}>
            <div class="cabinet-task-main">
                ${taskTitleHtml}
                <div class="cabinet-task-meta">
                    ${metadataHtml}
                </div>
            </div>
            ${taskActionsHtml}
        </div>`;
}

function renderCabinetSection(title, tasks, emptyText, options = {}) {
    const body = tasks.length
        ? tasks.map(task => renderCabinetTaskCard(task, false, options.cardOptions)).join('')
        : `<div class="cabinet-empty">${escapeHtml(emptyText)}</div>`;
    return `
        <section class="cabinet-task-section ${options.className || ''}${tasks.length ? '' : ' is-compact-empty'}" ${options.sectionAttrs || ''}>
            <div class="cabinet-section-head"><h3>${escapeHtml(title)}</h3><span>${escapeHtml(options.countLabel || tasks.length)}</span></div>
            <div class="cabinet-section-body">${body}${options.footer || ''}</div>
        </section>`;
}

function readCabinetCreatePriority() {
    const selectValue = document.getElementById('cabinetTaskPriority')?.value;
    return normalizeCabinetPriority(selectValue || cabinetCreatePriority);
}

function setCabinetCreatePriority(priority = 'normal') {
    cabinetCreatePriority = normalizeCabinetPriority(priority);
    const select = document.getElementById('cabinetTaskPriority');
    if (select) select.value = cabinetCreatePriority;
}

function setMyDayTaskComposerOpen(composer, open) {
    const disclosure = composer.closest('.park-composer');
    const trigger = disclosure.parentElement.querySelector('[data-my-day-create-open]');
    disclosure.open = open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) syncMyDayDraftNotice(composer);
    if (open) composer.querySelector('#cabinetTaskTitle').focus();
    else trigger.focus();
}

// MD-09: «Скасувати» keeps the session draft, so a reopened form says it was
// restored and offers to start clean.
function syncMyDayDraftNotice(composer) {
    const restored = Boolean(composer.querySelector('#cabinetTaskTitle')?.value.trim());
    let notice = composer.querySelector('[data-my-day-draft-notice]');
    if (!restored) {
        notice?.remove();
        return;
    }
    if (notice) return;
    notice = document.createElement('p');
    notice.className = 'park-draft-notice';
    notice.dataset.myDayDraftNotice = '';
    notice.innerHTML = 'Відновлено чернетку · <button type="button" data-my-day-draft-clear>Очистити</button>';
    notice.querySelector('button').addEventListener('click', () => {
        discardMyDayTaskComposer(composer);
        const fresh = document.getElementById('cabinetTaskComposer');
        if (fresh && fresh !== composer) setMyDayTaskComposerOpen(fresh, true);
    });
    composer.prepend(notice);
}

// «Очистити» in the restored-draft line: drop the session draft and paint an
// empty form. A form opened from another page (handoff, lead) keeps its context.
function discardMyDayTaskComposer(composer, { focus = true } = {}) {
    const disclosure = composer.closest('.park-composer');
    const key = cabinetComposerDraftKeys.get(composer);
    if (key) window.ProfileMyDay?.writeSessionDraft(key, null);
    if (!disclosure || cabinetCreateContext || cabinetCreateAssignment || cabinetLeadCollaboration) {
        setMyDayTaskComposerOpen(composer, false);
        return;
    }
    cabinetCreateDuePreset = 'today';
    cabinetCreatePriority = 'normal';
    disclosure.open = false;
    disclosure.innerHTML = `<summary hidden>Нова задача</summary>${renderCabinetTaskComposer({ segment: 'all', simple: true })}`;
    attachProfileListeners();
    const trigger = disclosure.parentElement.querySelector('[data-my-day-create-open]');
    trigger?.setAttribute('aria-expanded', 'false');
    if (focus) trigger?.focus();
}

function bindMyDayTaskNavigation(composer) {
    const workspace = document.getElementById('myDayDayPanel');
    if (!workspace || !composer) return;
    workspace.querySelectorAll('.park-task-menu:not([data-bound])').forEach(menu => {
        menu.dataset.bound = 'true';
        menu.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !menu.open) return;
            event.preventDefault();
            menu.open = false;
            menu.querySelector('summary').focus();
        });
    });
    if (!workspace.dataset.parkBoardBound) {
        workspace.dataset.parkBoardBound = 'true';
        workspace.addEventListener('click', event => {
            const showAll = event.target.closest('[data-park-show-all]');
            if (showAll) {
                const bucket = showAll.dataset.parkShowAll;
                const expanding = !myDayExpandedBuckets.has(bucket);
                if (expanding) myDayExpandedBuckets.add(bucket);
                else myDayExpandedBuckets.delete(bucket);
                rerenderCabinetMyDaySegmentPanel();
                const section = workspace.querySelector(`[data-park-task-group="${CSS.escape(bucket)}"]`);
                const target = expanding
                    ? section?.querySelectorAll('.park-task-title')[MY_DAY_COLLAPSED_LIMIT]
                    : section?.querySelector('[data-park-show-all]');
                (target || section)?.focus({ preventScroll: !expanding });
                if (!expanding) section?.scrollIntoView({ block: 'start' });
                return;
            }
            const switchBusiness = event.target.closest('[data-park-switch-business]');
            if (switchBusiness) {
                switchBusiness.disabled = true;
                Promise.resolve(window.CrmBusinessContext?.switchTo?.(switchBusiness.dataset.parkSwitchBusiness))
                    .catch(() => showNotification('Не вдалося перемкнути бізнес. Оберіть його в бічному меню.', 'error'))
                    .finally(() => { if (switchBusiness.isConnected) switchBusiness.disabled = false; });
                return;
            }
            const jump = event.target.closest('[data-park-jump]');
            if (!jump) return;
            const key = jump.dataset.parkJump;
            const target = key === 'completed'
                ? workspace.querySelector('[data-cabinet-completion-pulse]')
                : workspace.querySelector(`[data-park-period="${CSS.escape(key)}"] [data-park-task-group]`);
            if (!target) return;
            if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
            target.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
            target.focus({ preventScroll: true });
        });
    }
    const undated = workspace.querySelector('.park-undated');
    if (undated && !undated.dataset.bound) {
        undated.dataset.bound = 'true';
        undated.addEventListener('toggle', () => { myDayUndatedOpen = undated.open; });
    }
    const businessContext = window.CrmBusinessContext?.scope?.()?.activeContext;
    const disclosure = composer.closest('.park-composer');
    const trigger = workspace.querySelector('[data-my-day-create-open]');
    trigger.setAttribute('aria-expanded', String(disclosure.open));
    if (!trigger.dataset.bound) {
        trigger.dataset.bound = 'true';
        // Look the form up on click: «Скасувати» replaces it with a fresh one.
        trigger.addEventListener('click', () => setMyDayTaskComposerOpen(document.getElementById('cabinetTaskComposer') || composer, true));
    }
    if (composer.dataset.creationBound) return;
    composer.dataset.creationBound = 'true';
    composer.dataset.creationScope = cabinetHrReminderScope();
    composer.querySelector('[data-my-day-create-cancel]').addEventListener('click', () => setMyDayTaskComposerOpen(composer, false));
    const url = new URL(window.location.href);
    const token = url.searchParams.get('create');
    if (!token || !isOwnProfile) return;
    let handoff = null;
    try { handoff = window.TaskLinks?.takeCreationDraft(token); } catch (error) { console.warn('Task draft handoff unavailable', error); }
    url.searchParams.delete('create');
    window.history.replaceState(window.history.state, '', url);
    if (handoff?.businessContext && handoff.businessContext !== businessContext) {
        setCabinetTaskComposerStatus('Оберіть бізнес, з якого відкрили створення задачі.', 'warning');
    } else if (handoff) {
        cabinetCreateAssignment = { ownerUserId: handoff.ownerUserId, assignee: handoff.assignee };
        if (handoff.sourceType) {
            cabinetCreateContext = {
                sourceType: handoff.sourceType,
                sourceId: handoff.sourceId ? String(handoff.sourceId) : null,
                sourceModule: handoff.sourceModule || 'profile_my_cabinet',
                sourceEntityType: handoff.sourceEntityType || handoff.sourceType,
                sourceEntityId: handoff.sourceEntityId || handoff.sourceId || null,
                ...(handoff.sourceType === 'booking' && handoff.bookingOperation && { bookingOperation: handoff.bookingOperation })
            };
            const contextLabel = composer.querySelector('[data-cabinet-create-context]');
            contextLabel.textContent = `Джерело: ${handoff.sourceLabel || handoff.sourceType}${handoff.sourceId ? ` · ${handoff.sourceId}` : ''}`;
            contextLabel.hidden = false;
        }
        if (handoff.kind === 'followup') {
            composer.querySelector('#cabinetTaskKind')?.add(new Option('Follow-up', 'followup'));
        }
        const fields = { cabinetTaskTitle: 'title', cabinetTaskDetails: 'description', cabinetTaskCategory: 'category',
            cabinetTaskKind: 'kind', cabinetTaskTime: 'time' };
        Object.entries(fields).forEach(([id, key]) => {
            const field = composer.querySelector('#' + id);
            if (field && handoff[key] && (!field.options || [...field.options].some(option => option.value === handoff[key]))) {
                field.value = handoff[key];
            }
        });
        syncCabinetTaskPeriod(composer);
        if (handoff.priority) setCabinetCreatePriority(handoff.priority);
        if (handoff.mode === 'personal') {
            const mode = composer.querySelector('#cabinetTaskMode');
            mode.value = 'personal';
            mode.dispatchEvent(new Event('change'));
        }
        if (handoff.date === 'undated') {
            setCabinetDuePreset('no_date');
        } else if (handoff.date) {
            composer.querySelector('#cabinetTaskDate').value = handoff.date;
            setCabinetDuePreset('custom');
        }
        const leadId = handoff.sourceType === 'lead' && window.TaskLinks.taskId(handoff.sourceId);
        if (handoff.workflow === 'lead_collaboration' && leadId) {
            configureCabinetLeadCollaboration(composer, workspace, leadId, handoff);
        }
        composer.querySelector('.park-composer-options').open = true;
    }
    window.requestAnimationFrame(() => {
        if (composer.isConnected) setMyDayTaskComposerOpen(composer, true);
    });
}

function configureCabinetLeadCollaboration(form, workspace, leadId, handoff) {
    cabinetLeadCollaboration = {
        leadId,
        businessContext: handoff.businessContext,
        pendingLeadEdits: handoff.pendingLeadEdits || {},
        scope: cabinetHrReminderScope(),
        composer: form.closest('.park-composer')
    };
    const status = form.querySelector('[data-cabinet-create-context]');
    status.textContent = `Лід №${leadId} · після створення задачі тип ліда зміниться на «Співпраця».`;
    status.hidden = false;
    form.querySelector('[data-cabinet-create-action="plain"]').textContent = 'Оформити співпрацю';
    form.querySelector('#cabinetTaskPriority option[value="urgent"]')?.remove();
    ['cabinetTaskMode', 'cabinetTaskKind', 'cabinetTaskCategory', 'cabinetTaskAllowReschedule', 'cabinetDueMode'].forEach(id => {
        const label = form.querySelector('#' + id)?.closest('label');
        if (label) label.hidden = true;
    });
}

async function submitCabinetLeadCollaboration(form) {
    const workflow = cabinetLeadCollaboration;
    if (!workflow || workflow.scope !== cabinetHrReminderScope()) return;
    const path = `/leads/${workflow.leadId}`;
    cabinetTaskCreatePending = true;
    setCabinetTaskCreateBusy(true, form);
    try {
        if (!workflow.createdTask && !workflow.request) {
            const titleField = form.querySelector('#cabinetTaskTitle');
            const dateField = form.querySelector('#cabinetTaskDate');
            const timeField = form.querySelector('#cabinetTaskTime');
            const ownerField = form.querySelector('[data-cabinet-assignment] summary');
            const title = titleField.value.trim();
            const date = dateField.value;
            const time = timeField.value;
            const ownerUserId = readCabinetOwner(form);
            const titleError = validateCabinetPlainTaskTitle(title);
            if (titleError || !date || !time || !ownerUserId) {
                setCabinetTaskComposerStatus(titleError || 'Оберіть відповідального, дату й час.', 'error', form);
                (titleError ? titleField : !date ? dateField : !time ? timeField : ownerField).focus();
                return;
            }
            workflow.request = {
                title, date, deadline: window.ProfileMyDay.kyivDateTimeToIso(`${date}T${time}`), ownerUserId,
                description: form.querySelector('#cabinetTaskDetails').value.trim(),
                priority: readCabinetCreatePriority(),
                businessContext: workflow.businessContext,
                idempotencyKey: randomCabinetTaskCreateIdempotencyKey()
            };
            workflow.lockedFields = [...form.querySelectorAll('input:enabled, select:enabled, textarea:enabled, [data-cabinet-assignment] button:enabled')];
            workflow.lockedFields.forEach(field => { field.disabled = true; });
        }
        if (!workflow.createdTask) {
            setCabinetTaskComposerStatus('Зберігаю співпрацю…', '', form);
            const result = await apiPost(`${path}/collaboration-task`, workflow.request);
            if (workflow !== cabinetLeadCollaboration || workflow.scope !== cabinetHrReminderScope()) return;
            if (!result?.success || !result.task?.id) {
                if (result?.status >= 400 && result.status < 500) {
                    workflow.request = null;
                    workflow.lockedFields.forEach(field => { field.disabled = false; });
                    setCabinetTaskComposerStatus(result.message || result.error || 'Не вдалося оформити співпрацю.', 'error', form);
                } else {
                    setCabinetTaskComposerStatus('Не вдалося підтвердити створення задачі. Повторіть збереження.', 'error', form);
                }
                return;
            }
            workflow.createdTask = result.task;
            notifyTaskWidgetsChanged({ action: 'create', taskId: result.task.id });
        }
        if (workflow.scope !== cabinetHrReminderScope()) return;
        if (Object.keys(workflow.pendingLeadEdits).length) {
            form.querySelector('[data-cabinet-create-action="plain"]').textContent = 'Зберегти зміни ліда';
            setCabinetTaskComposerStatus('Задачу створено. Зберігаю решту змін ліда…', '', form);
            const saved = await apiPatch(path, { ...workflow.pendingLeadEdits, businessContext: workflow.businessContext });
            if (workflow !== cabinetLeadCollaboration || workflow.scope !== cabinetHrReminderScope()) return;
            if (!saved?.success) {
                setCabinetTaskComposerStatus('Задачу створено. Повторіть збереження решти змін ліда.', 'error', form);
                return;
            }
        }
        const params = new URLSearchParams({ lead: String(workflow.leadId), businessContext: workflow.businessContext });
        window.location.assign(`/sales-funnel?${params}`);
    } finally {
        cabinetTaskCreatePending = false;
        setCabinetTaskCreateBusy(false, form);
    }
}

function syncCabinetTaskPeriod(form) {
    const mode = form?.querySelector('#cabinetDueMode');
    const start = form?.querySelector('#cabinetTaskDate');
    const end = form?.querySelector('#cabinetTaskActiveUntil');
    // A list refresh can replace the composer while a save finishes; a detached
    // form has no labels in WebKit and nothing to sync.
    if (!mode || !start || !end || !form.isConnected) return;
    // Clarify the native date in Ukrainian without changing its value or locale.
    const displayDate = form.querySelector('#parkStartLabel');
    if (displayDate) displayDate.textContent = start.value ? start.value.split('-').reverse().join('.') : '';
    const allowed = !cabinetCreateContext && !cabinetAssignmentPickers.get(form)?.shiftAssignment;
    mode.querySelector('option[value="period"]').disabled = !allowed;
    if (!allowed && mode.value === 'period') mode.value = 'scheduled';
    const period = mode.value === 'period';
    start.required = period;
    const startLabel = start.labels?.[0]?.querySelector('span');
    if (startLabel) startLabel.textContent = period ? 'Початок' : 'Термін';
    end.min = start.value;
    end.disabled = !period;
    end.required = period;
    if (end.labels?.[0]) end.labels[0].hidden = !period;
    // A period task has no exact time (KT-15): hide the field instead of dropping the value silently.
    const time = form.querySelector('#cabinetTaskTime');
    if (time) {
        if (period) time.value = '';
        time.disabled = period;
        if (time.labels?.[0]) time.labels[0].hidden = period;
    }
}

function renderCabinetTaskComposer(options = {}) {
    const segment = options.segment || myTasksSegment || 'all';
    const defaults = cabinetCreateDefaultsForSegment(segment);
    const simple = options.simple === true;
    const expanded = simple || Boolean(cabinetTaskComposerExpanded);
    const dateValue = cabinetSelectedDueDate();
    const categories = CABINET_TASK_CATEGORIES.filter(([value]) => value !== 'personal').map(([value, label]) =>
        `<option value="${value}" ${defaults.category === value ? 'selected' : ''}>${escapeHtml(label)}</option>`
    ).join('');
    // My Day keeps save and cancel under the checklist and parameters (MD-10).
    const actions = `<div class="park-composer-actions">
                    <button type="submit" class="cabinet-task-create-submit" data-cabinet-create-action="plain" aria-busy="false">Додати задачу</button>
                    <button type="button" class="park-composer-cancel" data-my-day-create-cancel>Скасувати</button>
                </div>`;
    const selectedPriority = normalizeCabinetPriority(cabinetCreatePriority);
    const priorityOptions = CABINET_TASK_PRIORITIES.map(item =>
        `<option value="${item.value}" ${selectedPriority === item.value ? 'selected' : ''}>${escapeHtml(item.label)}</option>`
    ).join('');

    return `
        <form class="cabinet-capture cabinet-task-composer ${expanded ? 'is-expanded' : 'is-collapsed'}" id="cabinetTaskComposer" data-source-surface="profile_${escapeHtml(activeTab)}" data-cabinet-composer-state="${expanded ? 'expanded' : 'collapsed'}"${simple ? ' data-cabinet-composer-simple' : ''} aria-label="Нова задача" aria-describedby="cabinetTaskComposerStatus" onsubmit="createCabinetTask(event)">
            <div class="cabinet-task-composer-main">
                <label class="cabinet-task-title-field" for="cabinetTaskTitle">
                    <span>Назва задачі</span>
                    <textarea id="cabinetTaskTitle" name="title" rows="1" autocomplete="off" enterkeyhint="done" placeholder="Що потрібно зробити?" aria-required="true" aria-describedby="cabinetTaskTitleGuidance cabinetTaskComposerStatus" aria-invalid="false"></textarea>
                    <span id="cabinetTaskTitleGuidance" class="cabinet-task-title-guidance" aria-live="polite"></span>
                </label>
                <details class="cabinet-assignment" data-cabinet-assignment>
                    <summary>Кому · Відповідальний: Я</summary>
                    <button type="button" data-assignment-people-mode aria-pressed="true">Люди</button>
                    <button type="button" data-assignment-shift-mode aria-pressed="false" hidden>Відділ на зміні</button>
                    <button type="button" data-assignment-manual hidden>Змінити склад вручну</button>
                    <label>Пошук виконавців <input type="search" placeholder="Ім’я, посада або відділ"></label>
                    <div data-assignment-shift hidden>
                        <label>Дата зміни <input type="date"></label>
                        <div><label for="cabinetShiftGroup">Відділ</label><select id="cabinetShiftGroup"></select></div>
                        <button type="button" disabled>Підтвердити склад</button>
                        <button type="button" data-assignment-retry hidden>Повторити</button>
                    </div>
                    <p role="status"></p>
                    <div data-assignment-results></div>
                    <button type="button" data-assignment-more hidden>Показати ще</button>
                </details>
                <div class="cabinet-task-create-date">
                    <label for="cabinetTaskDate">
                        <span>Термін</span>
                        <input id="cabinetTaskDate" name="date" type="date" value="${escapeHtml(dateValue)}"${simple ? ' aria-describedby="parkStartLabel"' : ''}>
                        ${simple ? '<small id="parkStartLabel" class="park-date-label" aria-live="polite"></small>' : ''}
                    </label>
                    <label for="cabinetDueMode">
                        <span>Тип терміну</span>
                        <select id="cabinetDueMode">
                            <option value="scheduled">На дату</option>
                            <option value="deadline">До дати</option>
                            <option value="period">На період</option>
                        </select>
                    </label>
                    <label for="cabinetTaskActiveUntil" hidden>
                        <span>Останній день включно</span>
                        <input id="cabinetTaskActiveUntil" name="activeUntil" type="date" disabled>
                    </label>
                </div>
                <label class="park-task-mode" for="cabinetTaskMode">
                    <span>Вид задачі</span>
                    <select id="cabinetTaskMode">
                        <option value="work" ${defaults.mode === 'work' ? 'selected' : ''}>Робоча</option>
                        <option value="personal" ${defaults.mode === 'personal' ? 'selected' : ''}>Особиста</option>
                    </select>
                </label>
                ${simple ? '' : actions}
            </div>
            ${simple ? '' : `<div class="cabinet-task-composer-actions"><button type="button" class="cabinet-task-composer-toggle" data-cabinet-composer-toggle aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="cabinetTaskComposerAdvanced">${expanded ? 'Згорнути' : 'Більше параметрів'}</button></div>`}
            ${window.TaskInspection?.composerMarkup() || ''}
            <p data-cabinet-create-context hidden></p>
            <p id="cabinetTaskComposerStatus" class="cabinet-task-composer-status" role="status" aria-live="polite"></p>
            ${simple ? '<details class="park-composer-options"><summary>Параметри задачі</summary>' : ''}
            <div id="cabinetTaskComposerAdvanced" data-cabinet-composer-advanced ${expanded ? '' : 'hidden'}>
                <label class="cabinet-task-description-field" for="cabinetTaskDetails">
                    <span>Опис</span>
                    <textarea id="cabinetTaskDetails" name="description" rows="3"></textarea>
                </label>
                <div class="cabinet-task-composer-main-advanced">
                    <label for="cabinetTaskCategory">
                        <span>Категорія</span>
                        <select id="cabinetTaskCategory">${categories}</select>
                    </label>
                    <label for="cabinetTaskRepairZone" data-repair-zone hidden>
                        <span>Зона ремонту</span>
                        <select id="cabinetTaskRepairZone" disabled><option value="">Не вказано</option></select>
                    </label>
                    <label for="cabinetTaskKind">
                        <span>Сценарій</span>
                        <select id="cabinetTaskKind">
                            <option value="">Звичайна</option>
                            <option value="reminder" ${defaults.kind === 'reminder' ? 'selected' : ''}>Нагадування</option>
                            <option value="idea" ${defaults.kind === 'idea' ? 'selected' : ''}>Ідея</option>
                        </select>
                    </label>
                    <label for="cabinetTaskTime"><span>Час</span><input type="time" id="cabinetTaskTime"></label>
                    <label for="cabinetTaskPriority">
                        <span>Пріоритет</span>
                        <select id="cabinetTaskPriority">${priorityOptions}</select>
                    </label>
                    <label class="cabinet-task-reschedule-toggle" for="cabinetTaskAllowReschedule">
                        <input id="cabinetTaskAllowReschedule" type="checkbox" checked>
                        <span>Дозволити перенесення</span>
                    </label>
                </div>
            </div>
            ${simple ? `</details>${actions}` : ''}
        </form>`;
}

function cabinetTaskDateKeyFromValue(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const plainDate = raw.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    if (/^\d{4}-\d{2}-\d{2}$/.test(plainDate) && !/[tz]|[+-]\d{2}:?\d{2}$/i.test(raw)) return plainDate;
    const parsed = normalizeCabinetTaskDate(raw);
    return parsed ? cabinetKyivDateKey(parsed) : '';
}

function cabinetTaskFocusDateKey(task = {}) {
    return window.TaskUiShared?.taskDueDate(task) || cabinetTaskDateKeyFromValue(cabinetTaskDueValue(task));
}

function cabinetTaskIsOpenForMyDay(task = {}) {
    return !['done', 'archived', 'cancelled'].includes(cabinetTaskStatus(task));
}

function isCabinetDeferredTask(task = {}, now = new Date()) {
    const snoozedUntil = normalizeCabinetTaskDate(task?.snoozedUntil || task?.snoozed_until);
    return Boolean(snoozedUntil && snoozedUntil > now);
}

function cabinetActiveMyDaySourceTasks() {
    const seen = new Set();
    const merged = [];
    const addTask = (bucket, task, index) => {
        const key = cabinetProjectionTaskId(task) || `${bucket}:${index}:${task.title || ''}:${cabinetTaskFocusDateKey(task)}`;
        if (seen.has(key)) return;
        seen.add(key);
        merged.push(task);
    };
    cabinetPlanningList('all').forEach((task, index) => addTask('planning.all', task, index));
    cabinetList('all').forEach((task, index) => addTask('all', task, index));
    if (merged.length) return merged;
    ['today', 'next', 'overdue', 'private', 'waiting'].forEach(bucket => {
        cabinetList(bucket).forEach((task, index) => {
            addTask(bucket, task, index);
        });
    });
    return merged;
}

function renderCabinetLoadNotice() {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (!offline && !myCabinetData && !myCabinetLoadError) {
        return `<div class="cabinet-load-notice is-loading">
            <span>Завантажую Мій день…</span>
        </div>`;
    }
    if (!offline && myCabinetLoadState === 'refreshing' && myCabinetData) {
        return `<div class="cabinet-load-notice is-loading is-refreshing">
            <span>${myCabinetData.isFirstPage
        ? 'Показую перші задачі, решта ще завантажується.'
        : 'Оновлюю задачі, поточні дані залишаються на екрані.'}</span>
        </div>`;
    }
    if (!myCabinetLoadError && !offline) return '';
    const message = offline ? 'Немає з’єднання. Після підключення повторіть завантаження.' : myCabinetLoadError;
    return `
        <div class="cabinet-load-notice">
            <span>${escapeHtml(message)}</span>
            <button type="button" data-cabinet-refresh>Спробувати знову</button>
        </div>`;
}

function refreshCabinetConnectivityNotice() {
    const notice = document.querySelector('[data-park-my-day-notice]');
    if (!notice) return;
    const restoreFocus = notice.contains(document.activeElement);
    notice.innerHTML = renderCabinetLoadNotice();
    bindCabinetRefreshButton(notice);
    if (restoreFocus) {
        (notice.querySelector('button') || document.querySelector('[data-park-task-group]'))?.focus({ preventScroll: true });
    }
}

function cabinetHrReminderScope() {
    const scope = window.CrmBusinessContext?.scope?.();
    return JSON.stringify([scope?.mode, scope?.activeContext, scope?.selectedContexts || []]);
}

function renderProfileControlNewBadge() {
    const count = window.getUnreadControlCompletionCount?.() || 0;
    return `<span class="profile-control-new"><span data-profile-control-new${count ? '' : ' hidden'}>${count ? `Нових: ${count}` : ''}</span></span>`;
}

let profileControlCompletionSignature = '';

function markProfileControlCompletionsSeen() {
    if (profileControlSeenPending || activeTab !== 'control' || profileControlView !== 'controlCompleted') return;
    if (!(window.getUnreadControlCompletionCount?.() > 0) || typeof window.markControlCompletionsRead !== 'function') return;
    profileControlSeenPending = true;
    void window.markControlCompletionsRead().finally(() => { profileControlSeenPending = false; });
}

function syncProfileControlNewBadge(event) {
    const completions = event?.detail?.alerts?.filter(alert => alert.type === 'control_completion');
    if (completions) {
        const signature = completions.map(alert => alert.id).sort().join('|');
        if (signature !== profileControlCompletionSignature) {
            profileControlCompletionSignature = signature;
            refreshProfileControlInBackground();
        }
    }
    const count = window.getUnreadControlCompletionCount?.() || 0;
    const label = count ? `Нових: ${count}` : '';
    document.querySelectorAll('[data-profile-control-new]').forEach(badge => {
        if (badge.textContent === label) return;
        badge.hidden = !count;
        badge.textContent = label;
    });
    markProfileControlCompletionsSeen();
}

const PROFILE_CONTROL_VIEWS = ['control', 'controlCompleted'];

function profileControlState(view) {
    const state = profileControlTasks?.[view];
    return state?.scope === cabinetHrReminderScope() ? state : null;
}

function profileControlCount() {
    return profileControlTotal?.scope === cabinetHrReminderScope() ? profileControlTotal.value : null;
}

// Other tabs do not load My Day, so ask the control bucket for its total alone.
async function loadProfileControlCount() {
    if (!isOwnProfile || profileControlCount() != null) return;
    const scope = cabinetHrReminderScope();
    const isCurrent = () => scope === cabinetHrReminderScope() && profileControlCount() == null;
    for (let attempt = 0; attempt < 2 && isCurrent(); attempt += 1) {
        try {
            const payload = await apiGetScopedJson('/tasks/my-cabinet?bucket=control&offset=0&limit=1');
            const total = payload?.meta?.bucketPage?.total;
            if (!Number.isInteger(total)) throw new Error('Control total is missing');
            if (!isCurrent()) return;
            profileControlTotal = { scope, value: total };
            syncProfileControlCount();
            return;
        } catch (error) {
            console.warn('Profile control count failed', error);
        }
    }
    if (!isCurrent()) return;
    profileControlCountFailedScope = scope;
    syncProfileControlCount();
}

// An unknown count is «…», never a missing badge that reads as «nothing to control».
function profileControlBadge() {
    const count = profileControlCount();
    if (count != null) return { text: String(count), title: '' };
    return profileControlCountFailedScope === cabinetHrReminderScope()
        ? { text: '…', title: 'Кількість не завантажилась' }
        : null;
}

function syncProfileControlCount() {
    const badge = document.querySelector?.('[data-profile-control-count]');
    if (!badge) return;
    const state = profileControlBadge();
    badge.hidden = !state;
    badge.title = state?.title || '';
    const text = state?.text || '';
    if (badge.textContent === text) return;
    badge.textContent = text;
    // The number widens its tab and can push the open section out of the narrow strip.
    revealActiveProfileTab();
}

// PRF-03: automatic task titles carry ISO dates (2026-12-01 – 2026-12-15); show them as dd.mm.
function profileReadableTaskTitle(title) {
    return String(title || '').replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (_, year, month, day) => `${day}.${month}`);
}

function renderProfileControlList(view) {
    const completed = view === 'controlCompleted';
    const state = profileControlState(view);
    const tasks = state?.tasks || [];
    const meta = state?.meta;
    const remaining = meta?.nextCursor ? Math.max(0, Number(meta.total) - tasks.length) : 0;
    return `${completed ? '<p class="profile-control-window">Показано за 30 днів</p>' : ''}
        ${tasks.length ? `<ul>${tasks.map(task => {
            const id = cabinetProjectionTaskId(task);
            const date = completed
                ? cabinetTaskDateKeyFromValue(task.completedAt || task.completed_at)
                : cabinetTaskFocusDateKey(task);
            const overdue = !completed && date && date < cabinetDateKeyOffset();
            const datePrefix = completed ? 'Завершено · ' : (overdue ? 'Прострочено · ' : '');
            return `<li>
                <a href="/profile?tab=control${completed ? '&amp;controlView=completed' : ''}&amp;open=${id}" data-profile-control-task="${id}">${escapeHtml(profileReadableTaskTitle(task.title) || 'Без назви')}</a>
                <span>${task.ownerLabel ? `Виконує ${escapeHtml(task.ownerLabel)}` : 'Виконавця не призначено'}</span>
                ${date ? `<span${overdue ? ' class="is-overdue"' : ''}>${datePrefix}<time datetime="${escapeHtml(date)}">${escapeHtml(profileEmployeeDateText(date))}</time></span>` : '<span>Без дати</span>'}
            </li>`;
        }).join('')}</ul>` : ''}
        ${!state || (state.loading && !tasks.length) ? '<p>Завантажуємо задачі…</p>' : ''}
        ${state?.error ? `<p role="alert">${escapeHtml(state.error)}</p>` : ''}
        ${meta && !tasks.length && !state.loading && !state.error ? `<p>${completed ? 'За 30 днів немає завершених задач на контролі.' : 'Зараз немає відкритих задач на контролі.'}</p>` : ''}
        ${state?.error || meta?.nextCursor ? `<button type="button" class="cabinet-bucket-more" data-profile-control-offset="${state.error ? state.offset : Number(meta.nextCursor.offset)}"${state.loading ? ' disabled' : ''}>${state.error ? 'Спробувати знову' : `Показати ще${remaining ? ` (${remaining})` : ''}`}</button>` : ''}`;
}

function renderProfileControlTasks() {
    const active = profileControlView;
    return `<section class="profile-work-panel profile-control-tasks" aria-label="На контролі" data-profile-control-panel>
        <div class="profile-control-tabs" role="tablist" aria-label="Задачі на контролі">
            <button id="profile-control-active" type="button" role="tab" aria-controls="profile-control-panel-control" aria-selected="${active === 'control'}" tabindex="${active === 'control' ? 0 : -1}" data-profile-control-view="control">Активні</button>
            <button id="profile-control-completed" type="button" role="tab" aria-controls="profile-control-panel-controlCompleted" aria-selected="${active === 'controlCompleted'}" tabindex="${active === 'controlCompleted' ? 0 : -1}" data-profile-control-view="controlCompleted">Завершені ${renderProfileControlNewBadge()}</button>
        </div>
        ${PROFILE_CONTROL_VIEWS.map(view => `<div id="profile-control-panel-${view}" role="tabpanel" aria-labelledby="profile-control-${view === 'control' ? 'active' : 'completed'}" data-profile-control-list="${view}"${view === active ? ' tabindex="0"' : ' hidden'}>${renderProfileControlList(view)}</div>`).join('')}
    </section>`;
}

function bindProfileControlTabs() {
    const panel = document.querySelector('[data-profile-control-panel]');
    if (!panel || panel.dataset.bound) return;
    panel.dataset.bound = 'true';
    const tabs = [...panel.querySelectorAll('[data-profile-control-view]')];
    panel.addEventListener('click', event => {
        const tab = event.target.closest('[data-profile-control-view]');
        const taskLink = event.target.closest('[data-profile-control-task]');
        if (taskLink && window.ProfileMyDay && event.button === 0
            && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            const taskId = Number(taskLink.dataset.profileControlTask);
            const url = new URL(window.location.href);
            url.searchParams.set('open', String(taskId));
            url.searchParams.delete('mode');
            url.searchParams.delete('date');
            window.history.pushState({ ...window.history.state, myDayTask: taskId }, '', url);
            syncMyDayTaskDialog(taskLink);
            return;
        }
        if (tab && profileControlView !== tab.dataset.profileControlView) {
            profileControlView = tab.dataset.profileControlView;
            const url = new URL(window.location.href);
            if (profileControlView === 'controlCompleted') url.searchParams.set('controlView', 'completed');
            else url.searchParams.delete('controlView');
            window.history.replaceState(window.history.state, '', url);
            markProfileControlCompletionsSeen();
            for (const button of tabs) {
                const selected = button === tab;
                const list = document.getElementById(button.getAttribute('aria-controls'));
                button.setAttribute('aria-selected', String(selected));
                button.tabIndex = selected ? 0 : -1;
                list.hidden = !selected;
                if (selected) list.tabIndex = 0;
                else list.removeAttribute('tabindex');
            }
            void loadProfileControlTasks();
        }
        const more = event.target.closest('[data-profile-control-offset]');
        if (more) void loadProfileControlTasks(Number(more.dataset.profileControlOffset));
    });
    panel.addEventListener('keydown', event => {
        const tab = event.target.closest('[data-profile-control-view]');
        const index = tabs.indexOf(tab);
        if (index < 0) return;
        const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
            ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
        if (!Number.isInteger(next)) return;
        event.preventDefault();
        tabs.forEach((button, i) => { button.tabIndex = i === next ? 0 : -1; });
        tabs[next].focus();
    });
    panel.addEventListener('focusout', event => {
        if (!event.target.closest('[data-profile-control-view]') || event.relatedTarget?.closest?.('[data-profile-control-view]')) return;
        tabs.forEach(button => { button.tabIndex = button.dataset.profileControlView === profileControlView ? 0 : -1; });
    });
}

// Background signals (ws:alert, then the alert list it refreshes, tab visibility,
// online) often arrive together: wait briefly and reload once for all of them,
// and never more often than once per PROFILE_CONTROL_BACKGROUND_REFRESH_MS.
const PROFILE_CONTROL_BACKGROUND_DEBOUNCE_MS = 600;
const PROFILE_CONTROL_BACKGROUND_REFRESH_MS = 2000;
let profileControlRefreshTimer = null;

function refreshProfileControlInBackground() {
    if (document.hidden || activeTab !== 'control' || profileControlRefreshTimer) return;
    const state = profileControlState(profileControlView);
    const since = state?.loadedAt ? Date.now() - state.loadedAt : Infinity;
    const wait = Math.max(PROFILE_CONTROL_BACKGROUND_DEBOUNCE_MS, PROFILE_CONTROL_BACKGROUND_REFRESH_MS - since);
    profileControlRefreshTimer = setTimeout(() => {
        profileControlRefreshTimer = null;
        if (document.hidden || activeTab !== 'control') return;
        // A load still running started before the signal: check again after it.
        if (profileControlState(profileControlView)?.loading) refreshProfileControlInBackground();
        else void loadProfileControlTasks();
    }, wait);
}

async function loadProfileControlTasks(offset = 0) {
    if (!isOwnProfile || activeTab !== 'control') return;
    const view = profileControlView;
    const scope = cabinetHrReminderScope();
    const previous = profileControlState(view);
    // A load already running may have started before the latest change (for example a
    // task created a moment ago): ask it to reload once it finishes instead of dropping this.
    if (previous?.loading) {
        if (!offset) previous.reloadAfter = true;
        return;
    }
    profileControlTasks ||= {};
    const state = { scope, offset, tasks: previous?.tasks || [], meta: previous?.meta || null, loading: true };
    const limit = offset ? CABINET_BUCKET_PAGE_LIMIT
        : Math.min(Math.max(CABINET_BUCKET_PAGE_LIMIT, previous?.tasks?.length || 0), 200);
    profileControlTasks[view] = state;
    const repaint = () => {
        if (state !== profileControlState(view) || activeTab !== 'control') return;
        const list = document.getElementById(`profile-control-panel-${view}`);
        if (!list) return;
        const focused = list.contains(document.activeElement);
        if (focused) list.focus({ preventScroll: true });
        list.setAttribute('aria-busy', String(state.loading));
        list.innerHTML = renderProfileControlList(view);
    };
    repaint();
    try {
        const payload = await apiGetScopedJson(`/tasks/my-cabinet?bucket=${view}&offset=${offset}&limit=${limit}`);
        if (!Array.isArray(payload?.tasks) || !payload.meta?.bucketPage) throw new Error('Missing task control projection');
        const existing = offset ? state.tasks : [];
        const seen = new Set(existing.map(cabinetProjectionTaskId));
        state.tasks = [...existing, ...payload.tasks.filter(task => !seen.has(cabinetProjectionTaskId(task)))];
        state.meta = payload.meta.bucketPage;
        if (view === 'control' && state === profileControlState(view) && Number.isInteger(state.meta.total)) {
            profileControlTotal = { scope, value: state.meta.total };
            syncProfileControlCount();
        }
    } catch (error) {
        state.error = 'Не вдалося завантажити задачі на контролі.';
    } finally {
        state.loading = false;
        state.loadedAt = Date.now();
        repaint();
        if (state.reloadAfter && state === profileControlState(view) && activeTab === 'control') {
            state.reloadAfter = false;
            void loadProfileControlTasks();
        }
    }
}

// Covers answers that were already on their way when the employee hid the reminders.
let hrRemindersHiddenUntil = 0;

async function hideMyDayHrReminders(button) {
    if (button.disabled) return;
    button.disabled = true;
    const result = await apiPost('/tasks/hr-reminders/hide', {});
    const hiddenUntil = Date.parse(result?.hiddenUntil);
    if (!result?.success || !hiddenUntil) {
        button.disabled = false;
        showNotification(result?.error || 'Не вдалося сховати нагадування. Спробуйте ще раз.', 'error');
        return;
    }
    hrRemindersHiddenUntil = hiddenUntil;
    const container = document.querySelector('[data-park-my-day-reminders]');
    if (container) {
        const hadFocus = container.contains(document.activeElement);
        container.innerHTML = renderMyDayHrReminders();
        if (hadFocus) document.querySelector('[data-my-day-create-open]')?.focus({ preventScroll: true });
    }
    showNotification('Нагадування HR сховано на 2 дні', 'success');
    if (typeof loadAlertBell === 'function') void loadAlertBell();
}

function renderMyDayHrReminders() {
    if (!isOwnProfile) return '';
    if (Date.now() < hrRemindersHiddenUntil) return '';
    if (myCabinetData?.hrReminderScope !== cabinetHrReminderScope()) return '';
    const reminders = myCabinetData?.hrReminders;
    if (reminders === null) return '<p role="status">Не вдалося завантажити нагадування HR. Оновіть сторінку.</p>';
    if (!Array.isArray(reminders) || !reminders.length) return '';
    const stages = { overdue: 'Прострочено', today: 'Сьогодні', upcoming: 'Наближається строк' };
    return `<section id="hr-personal-reminders" class="profile-work-panel" aria-label="Нагадування HR">
        <div class="hr-reminders-header">
            <h2>Нагадування HR</h2>
            <button type="button" data-hr-reminders-hide>Сховати на 2 дні</button>
        </div>
        <ul>${reminders.map(item => `<li>
            <strong>${escapeHtml(item.title)}</strong> · ${escapeHtml(stages[item.stage] || '')}
            <time datetime="${escapeHtml(item.dueDate)}">${escapeHtml(String(item.dueDate).split('-').reverse().join('.'))}</time>
            <div>${escapeHtml(item.message)}</div>
        </li>`).join('')}</ul>
    </section>`;
}

function cabinetTaskIsMultiDay(task) {
    const end = window.TaskUiShared?.taskActiveUntil?.(task);
    return Boolean(end) && end > window.TaskUiShared.taskDateKey(task.date);
}

// A multi-day task with time left is not urgent: it sinks below single-day work,
// including postponed and overdue tasks. On its last day it ranks like any other task.
function cabinetTaskIsRelaxedPeriod(task, today = cabinetDateKeyOffset(0)) {
    return cabinetTaskIsMultiDay(task) && window.TaskUiShared.taskActiveUntil(task) > today;
}

function cabinetTaskPeriodInfo(task) {
    if (!cabinetTaskIsMultiDay(task)) return null;
    return {
        start: window.TaskUiShared.taskDateKey(task.date),
        end: window.TaskUiShared.taskActiveUntil(task),
        today: myCabinetData?.meta?.calendar?.today || cabinetDateKeyOffset(0)
    };
}

// TLB-08: an empty board in another business looks like lost tasks. Name the business
// and offer the way back to the Park tasks.
const MY_DAY_HOME_BUSINESS = 'event_genix';

function renderMyDayOtherBusinessNotice(empty) {
    const business = window.CrmBusinessContext;
    const scope = business?.scope?.();
    const active = scope?.activeContext;
    if (!empty || !active || active === MY_DAY_HOME_BUSINESS || (scope.mode && scope.mode !== 'single')) return '';
    const user = typeof AppState !== 'undefined' ? AppState.currentUser : null;
    const option = business.options?.(user)?.find?.(item => item.key === active);
    const label = option?.label || option?.name || business.contexts?.[active]?.label || active;
    const canSwitch = business.canAccess?.(user, MY_DAY_HOME_BUSINESS) && business.policy?.(user)?.canSwitch !== false;
    return `<div class="park-my-day-business-note" role="note">
        <p>Зараз відкрито бізнес «${escapeHtml(label)}». Тут показано лише його задачі.</p>
        ${canSwitch ? `<button type="button" data-park-switch-business="${MY_DAY_HOME_BUSINESS}">Показати задачі Парку</button>` : ''}
    </div>`;
}

function renderParkMyDayWorkspace() {
    const today = myCabinetData?.meta?.calendar?.today || cabinetDateKeyOffset(0);
    const activeTasks = cabinetActiveMyDaySourceTasks();
    const currentFocusProjection = myCabinetData?.meta?.calendar?.focusDate === myDayLinkedDate;
    const listFor = bucket => {
        const projected = bucket !== 'focusDate' || currentFocusProjection ? myCabinetData?.planning?.[bucket] : null;
        const tasks = Array.isArray(projected) ? projected : activeTasks.filter(task => {
            if (!cabinetTaskIsOpenForMyDay(task) || isCabinetDeferredTask(task)) return false;
            const due = cabinetTaskFocusDateKey(task);
            return bucket === 'overdue' ? due && due < today
                : bucket === 'future' ? due > today
                : bucket === 'focusDate' ? due === myDayLinkedDate
                : bucket === 'noDate' ? !due : due === today;
        });
        const visible = tasks.filter(task => window.ProfileMyDay?.taskRole(task) !== 'author');
        // Multi-day tasks repeat every day of their period, so single-day work stays on top
        // until the period's last day (stable sort keeps the projection order otherwise).
        const relaxedOn = bucket === 'focusDate' ? myDayLinkedDate : today;
        return bucket === 'today' || bucket === 'focusDate'
            ? visible.sort((a, b) => cabinetTaskIsRelaxedPeriod(a, relaxedOn) - cabinetTaskIsRelaxedPeriod(b, relaxedOn))
            : visible;
    };
    const totalFor = bucket => cabinetBucketMeta(bucket)?.total ?? listFor(bucket).length;
    const countFor = (bucket, count) => formatCabinetExactCount(count)
        + (myCabinetData?.isFirstPage && MY_DAY_PERIODS.includes(bucket) && cabinetBucketMeta(bucket)?.hasMore ? '+' : '');
    const group = (bucket, title, empty) => {
        const list = listFor(bucket);
        const metadata = bucket !== 'focusDate' || currentFocusProjection ? cabinetBucketMeta(bucket) : null;
        const isMainPeriod = MY_DAY_PERIODS.includes(bucket);
        const total = isMainPeriod ? list.length : metadata?.total ?? list.length;
        const sectionOptions = {
            className: 'park-period-section',
            cardOptions: { surface: 'myday' },
            countLabel: countFor(bucket, total),
            footer: !isMainPeriod && metadata ? renderCabinetBucketMore(bucket) : '',
            sectionAttrs: `data-park-task-group="${bucket}" aria-label="${escapeHtml(title)}" tabindex="-1"`
        };
        if (!list.length || !window.ProfileMyDay) {
            const message = metadata?.hasMore ? 'Задачі цієї групи ще не завантажено.' : empty;
            return renderCabinetSection(title, list, message, sectionOptions);
        }
        const collapsible = (bucket === 'overdue' || bucket === 'future') && list.length > MY_DAY_COLLAPSED_LIMIT;
        const collapsed = collapsible && !myDayExpandedBuckets.has(bucket);
        // Every card stays in the page (search, focus restore, tests); past the first
        // five the cards are hidden until «Показати всі».
        const hiddenCards = new Set(collapsed ? list.slice(MY_DAY_COLLAPSED_LIMIT) : []);
        const toggle = collapsible ? `<button type="button" class="park-show-all" data-park-show-all="${bucket}" aria-expanded="${collapsed ? 'false' : 'true'}">${
            collapsed ? `Показати всі · ${countFor(bucket, list.length)}` : `Показати перші ${MY_DAY_COLLAPSED_LIMIT}`}</button>` : '';
        const roleGroups = ['executor', 'participant', 'viewer'].map(role => ({
            role, tasks: list.filter(task => window.ProfileMyDay.taskRole(task) === role)
        })).filter(item => item.tasks.length);
        return `<section class="cabinet-task-section park-period-section" ${sectionOptions.sectionAttrs}>
            <div class="cabinet-section-head"><h3>${escapeHtml(title)}</h3><span>${escapeHtml(sectionOptions.countLabel)}</span></div>
            <div class="cabinet-section-body">${roleGroups.map(({ role, tasks }) => `
                <div class="park-my-day-role-group"${tasks.every(task => hiddenCards.has(task)) ? " hidden" : ""}><h4>${escapeHtml(window.ProfileMyDay.roleLabel(role))}</h4>
                    ${tasks.map(task => hiddenCards.has(task)
                        ? `<div class="park-collapsed-card" hidden>${renderCabinetTaskCard(task, false, sectionOptions.cardOptions)}</div>`
                        : renderCabinetTaskCard(task, false, sectionOptions.cardOptions)).join('')}
                </div>`).join('')}${toggle}${sectionOptions.footer || ''}</div></section>`;
    };
    let content;
    let jumpNav = '';
    let businessNote = '';
    // Without data there is nothing to count: an error (the notice explains it) or still loading.
    if (!myCabinetData) content = myCabinetLoadError ? '' : renderCabinetLoadingSkeleton();
    else {
        const linkedPeriod = myDayLinkedDate && myDayLinkedDate !== today
            ? (myDayLinkedDate < today ? 'overdue' : 'future') : null;
        const noDate = `<details class="park-undated"${myDayUndatedOpen ? ' open' : ''}>
            <summary>Без дати · ${totalFor('noDate')}</summary>
            ${group('noDate', 'Без дати', 'Задач без дати немає.')}
        </details>`;
        const periods = [
            ['today', group('today', 'Сьогодні', 'На сьогодні задач немає.') + noDate],
            ['overdue', group('overdue', 'Прострочені', 'Немає прострочених задач.')],
            ['future', group('future', 'Майбутні', 'Немає майбутніх задач.')]
        ];
        const jumpCount = key => key === 'completed'
            ? cabinetCompletedTodayMetrics(cabinetCompletedTodayTasksList()).parentTasks
            : key === linkedPeriod ? totalFor('focusDate') : listFor(key).length;
        const jumps = [['today', 'Сьогодні'], ['overdue', 'Прострочені'], ['future', 'Майбутні'], ['completed', 'Виконано сьогодні']];
        // On one-column screens the board is long: a row of counters jumps to each block (MD-01, MD-02).
        jumpNav = `<nav class="park-my-day-jump" aria-label="Перейти до блоку задач">${jumps.map(([key, label]) =>
            `<button type="button" data-park-jump="${key}">${label} <b>${countFor(key === linkedPeriod ? 'focusDate' : key, jumpCount(key))}</b></button>`).join('')}</nav>`;
        businessNote = renderMyDayOtherBusinessNotice(['today', 'overdue', 'future', 'noDate'].every(key => !totalFor(key)));
        content = periods.map(([key, sections]) => `<div class="park-period-column" data-park-period="${key}">${
            key === linkedPeriod ? group('focusDate', `Задачі на ${profileEmployeeDateText(myDayLinkedDate)}`, 'На цю дату немає активних задач.') : sections
        }</div>`).join('');
    }
    return `
        <section id="cabinetMyDaySegmentPanel" class="park-my-day-workspace" aria-label="Список задач">
            ${businessNote}${jumpNav}
            <div class="park-my-day-groups">${content}</div>
        </section>`;
}

function renderMyDayCommandCenterTab() {
    return `
        <div class="cabinet-shell cabinet-command-center park-my-day" id="myDayDayPanel">
            <div data-park-my-day-reminders>${renderMyDayHrReminders()}</div>
            <header class="park-task-list-header">
                <h2>Список задач</h2>
                <button type="button" data-my-day-create-open aria-controls="parkTaskComposer" aria-expanded="false">+ Нова задача</button>
            </header>
            <details class="park-composer" id="parkTaskComposer">
                <summary hidden>Нова задача</summary>
                ${renderCabinetTaskComposer({ segment: 'all', simple: true })}
            </details>
            <div data-park-my-day-notice role="status">${renderCabinetLoadNotice()}</div>
            <div class="park-day-board">
                ${renderParkMyDayWorkspace()}
                ${renderCabinetCompletionPulse()}
            </div>
        </div>`;
}

function renderMyDayTab() {
    return renderMyDayCommandCenterTab();
}

function focusMyDayTaskDate(due) {
    if (myDayLinkedDate === due) return;
    myDayLinkedDate = due;
    const today = cabinetDateKeyOffset(0);
    if (activeTab === 'myday') rerenderCabinetMyDaySegmentPanel();
    if (due && due !== today) {
        // A deep link can supersede the initial board request. Paint its result
        // even if the dialog has closed while the projection was loading.
        void refreshMyCabinetTab({ keepExistingOnError: true, focusDate: due });
    }
}

// AC-22: same registry rights as routes/banquet-deposits.js (reads: view_revenue;
// confirm: view_revenue + finance.deposits.confirm). Extra roles count, as on the server.
function canViewMyDayTaskDeposit() {
    return getPermissionLifecycle()?.status === 'ready' && canAccess('view_revenue') === true;
}

function canConfirmMyDayTaskDeposit() {
    return canViewMyDayTaskDeposit() && canAccess('finance.deposits.confirm') === true;
}

function myDayTaskDetailActions(taskId) {
    const taskPath = '/tasks/' + taskId;
    async function mutate(request, message) {
        const result = await request;
        if (!result?.success) {
            const status = Number(result?.status) || null;
            throw Object.assign(new Error(result?.error || 'Не вдалося зберегти зміни.'), {
                status, outcomeUnknown: !status || status >= 500
            });
        }
        showNotification(typeof message === 'function' ? message(result) : message, 'success');
        onMyDayTaskActionConfirmed('editor', taskId);
    }
    return {
        review: fields => mutate(apiPost(taskPath + '/review', fields), 'Оцінку збережено'),
        people: fields => mutate(apiPut(taskPath + '/co-assignees', fields), 'Співвиконавців збережено'),
        observers: fields => mutate(apiPut(taskPath + '/observers', fields), 'Доступ спостерігачів збережено'),
        advanced: (fields, version) => mutate(apiPut(taskPath, { ...fields, version }), 'Параметри задачі збережено'),
        schedule: (schedule, idempotencyKey) => mutate(apiPost(taskPath + '/schedule', {
            schedule, idempotencyKey, sourceSurface: 'profile_my_cabinet'
        }), result => result.proposals?.length || result.task?.scheduleStatus === 'proposal'
            ? 'Слот зайнятий. Збережено пропозицію часу' : 'Розклад задачі збережено'),
        status: status => mutate(apiPatch(taskPath + '/status', { status, sourceSurface: 'profile_my_cabinet' }), 'Стан задачі збережено'),
        pinataOrdered: () => mutate(apiPost(taskPath + '/pinata-ordered', { sourceSurface: 'profile_my_cabinet' }), 'Замовлення друку підтверджено'),
        bookingOutcome: outcome => mutate(apiPost(taskPath + '/booking-outcome', { outcome, sourceSurface: 'profile_my_cabinet' }), 'Результат перевірки збережено'),
        taskOutcome: (outcome, reason) => mutate(apiPost(taskPath + '/outcome', { outcome, reason, sourceSurface: 'profile_my_cabinet' }), 'Задачу закрито'),
        requestExcuse: reason => mutate(apiPost(taskPath + '/excuse', { reason, sourceSurface: 'profile_my_cabinet' }), 'Причину надіслано на розгляд'),
        decideExcuse: (decision, reason) => mutate(apiPost(taskPath + '/excuse-decision', { decision, reason, sourceSurface: 'profile_my_cabinet' }), 'Рішення збережено'),
        // «Відкрити період» (Г21): the first approver's decision wins; the server closes the other tasks.
        scheduleUnlockDecision(requestId, decision) {
            return mutate(apiPost('/schedule-unlock/requests/' + encodeURIComponent(requestId) + '/decision', { decision }),
                decision === 'approve' ? 'Період відкрито на 24 години' : 'Запит відхилено');
        },
        async reassign(ownerUserId, dialog) {
            const result = await window.TaskUiShared.executePrivateTaskHandoff(confirmed =>
                apiPost(taskPath + '/reassign', {
                    ownerUserId, sourceSurface: 'profile_my_cabinet', ...(confirmed && { confirmPrivateHandoff: true })
                }), { confirm: (message, options) => confirmModal(message, { ...options, container: dialog }) });
            if (!result?.cancelled) await mutate(result, 'Відповідального змінено');
        },
        categories: CABINET_TASK_CATEGORIES,
        loadRepairZones: () => apiGetScopedJson('/tasks/repairs'),
        findPeople(query, after, signal) {
            const params = new URLSearchParams({ q: query });
            if (after) params.set('after', after);
            return apiGetScopedJson('/tasks/owners?' + params, { signal });
        },
        canViewDeposit: canViewMyDayTaskDeposit,
        canConfirmDeposit: canConfirmMyDayTaskDeposit,
        loadDeposit(id, signal) {
            if (!canViewMyDayTaskDeposit()) throw Object.assign(new Error('Фінансові дані недоступні.'), { status: 403 });
            return apiGetScopedJson('/banquet-deposits/' + id, { signal, cache: 'no-store' });
        },
        deposit(id, fields) {
            if (!canConfirmMyDayTaskDeposit()) throw Object.assign(new Error('Підтвердження завдатку недоступне.'), { status: 403 });
            return mutate(apiPost('/banquet-deposits/' + id + '/confirm', {
                ...fields, sourcePayload: { taskId, sourceSurface: 'task_detail_deposit_form' }
            }), 'Завдаток підтверджено');
        },
        today: () => cabinetDateKeyOffset(0)
    };
}

function syncMyDayTaskDialog(opener = null, { initialize = false } = {}) {
    const current = document.querySelector('.park-task-dialog[open]');
    const url = new URL(window.location.href);
    if (initialize && isOwnProfile && profileTaskDialogTab() && url.searchParams.has('taskContextChanged')) {
        url.searchParams.delete('taskContextChanged');
        window.history.replaceState(window.history.state, '', url);
        showNotification('Активний бізнес змінився. Задача з попереднього бізнесу не відкрилася.', 'info');
    }
    const rawId = url.searchParams.get('open');
    const taskId = isOwnProfile && profileTaskDialogTab() && /^[1-9]\d*$/.test(rawId || '')
        ? Number(rawId) : null;
    if (current && Number(current.dataset.myDayTask) === taskId
        && current.dataset.myDayMode === (url.searchParams.get('mode') || '')) return;
    if (current?.canLeave && !current.canLeave()) {
        window.history.pushState({ ...window.history.state, myDayTask: Number(current.dataset.myDayTask) }, '', current.taskLocation);
        return;
    }
    current?.close();
    if (!Number.isSafeInteger(taskId) || !window.ProfileMyDay) {
        if (rawId && isOwnProfile && profileTaskDialogTab()) {
            window.ProfileMyDay?.openTaskDialog({ taskId: '—', opener,
                load: () => Promise.reject(Object.assign(new Error('Некоректне посилання на задачу.'), { status: 400 })),
                onClose: dialog => {
                    if (dialog.dataset.keepTaskIntent === 'true') return;
                    url.searchParams.delete('open'); window.history.replaceState(window.history.state, '', url);
                }
            });
        }
        focusMyDayTaskDate(null);
        return;
    }
    const returnTo = window.TaskLinks?.taskCenterReturnUrl(url.searchParams.get('returnTo'));
    if (initialize && !returnTo && window.history.state?.myDayTask !== taskId) {
        const base = new URL(url);
        base.searchParams.delete('open');
        base.searchParams.delete('date');
        base.searchParams.delete('mode');
        window.history.replaceState(window.history.state, '', base);
        window.history.pushState({ ...window.history.state, myDayTask: taskId }, '', url);
    }
    const date = url.searchParams.get('date');
    if (date === 'undated') focusMyDayTaskDate('');
    else if (/^\d{4}-\d{2}-\d{2}$/.test(date || '')) focusMyDayTaskDate(date);
    window.ProfileMyDay.openTaskDialog({
        taskId, opener, mode: url.searchParams.get('mode'),
        showChecklist: Boolean(returnTo),
        inspection: {
            links: signal => apiGetScopedJson(`/tasks/${taskId}/inspection`, { signal, cache: 'no-store' }),
            people: (itemId, signal) => apiGetScopedJson(`/tasks/${taskId}/inspection/${itemId}/owners`, {
                signal, cache: 'no-store'
            }),
            save: (itemId, fields) => apiPatch(`/tasks/${taskId}/inspection/${itemId}`, fields),
            link: (itemId, fields) => apiPost(`/tasks/${taskId}/inspection/${itemId}/repairs`, fields),
            create: (itemId, fields, idempotencyKey) => window.TaskCreate.createTask({
                title: fields.title.trim(),
                task_mode: 'work',
                visibility: 'team',
                task_kind: 'action',
                ownerUserId: Number(fields.owner),
                date: cabinetDateKeyOffset(0),
                category: 'repair',
                source_module: 'task_checklist_repair',
                inspectionIssue: { taskId, itemId, kind: fields.kind, note: fields.note, stepsTaken: fields.stepsTaken, nextSteps: fields.nextSteps }
            }, { idempotencyKey })
        },
        load: signal => apiGetScopedJson(`/tasks/${taskId}`, { signal, cache: 'no-store' }),
        loadHistory: signal => apiGetScopedJson(`/tasks/${taskId}/history`, { signal, cache: 'no-store' }),
        detailActions: myDayTaskDetailActions(taskId),
        draftScope: { actor: AppState.currentUser?.id, business: AppState.currentUser?.activeBusinessContext },
        save: (task, patch, operationId) => submitMyDayTaskAction(task, 'editor', patch, operationId),
        complete: (task, operationId) => submitMyDayTaskAction(task, 'complete', {}, operationId),
        cancel: async reason => {
            const result = await apiPost(`/tasks/${taskId}/cancel`, { sourceSurface: 'profile_my_cabinet', ...(reason && { reason }) });
            if (!result?.success) throw Object.assign(new Error(result?.error || 'Не вдалося скасувати задачу.'), {
                outcomeUnknown: !result || Number(result.status) >= 500
            });
            onMyDayTaskActionConfirmed('cancel', taskId);
        },
        reschedule: (date, task, operationId) => submitMyDayTaskAction(task, 'schedule',
            window.TaskUiShared.taskReschedulePayload(task, date), operationId),
        onReconciled: kind => onMyDayTaskActionConfirmed(kind, taskId),
        selectDate: task => {
            const due = cabinetTaskFocusDateKey(task);
            if (!opener && activeTab === 'myday' && due !== date) focusMyDayTaskDate(due);
            return due;
        },
        statusLabel: task => ({ todo: 'До виконання', in_progress: 'У роботі', waiting: 'Очікує',
            review: 'На перевірці', done: 'Виконано', cancelled: 'Скасовано', archived: 'Архівна' })[cabinetTaskStatus(task)] || 'Відкрита',
        onClose: dialog => {
            if (dialog.dataset.keepTaskIntent === 'true') return;
            if (document.querySelector('.park-task-dialog[open]')) return;
            const location = new URL(window.location.href);
            if (location.searchParams.get('open') !== dialog.dataset.myDayTask) return;
            if (returnTo) {
                window.location.replace(returnTo);
                return;
            }
            if (window.history.state?.myDayTask === taskId && profileTaskDialogTab()) {
                window.history.back();
                return;
            }
            location.searchParams.delete('open');
            location.searchParams.delete('date');
            location.searchParams.delete('mode');
            window.history.replaceState(window.history.state, '', location);
            focusMyDayTaskDate(null);
        }
    });
}

function normalizeCabinetTaskId(value) {
    const id = Number.parseInt(value, 10);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function rerenderCabinetTaskTabs() {
    const tabContent = document.getElementById('tabContent');
    if (!tabContent || !isProfileTaskProjectionTab(activeTab)) return;
    tabContent.innerHTML = renderTabContent();
    attachProfileListeners();
}

function normalizeCabinetRestoreStatus(value) {
    return ['todo', 'in_progress'].includes(value) ? value : 'todo';
}

function closeCabinetSnoozeMenus(exceptWrap = null) {
    document.querySelectorAll('.cabinet-reschedule-wrap.is-open').forEach(wrap => {
        if (exceptWrap && wrap === exceptWrap) return;
        wrap.classList.remove('is-open');
        wrap.querySelectorAll('[data-cabinet-task-action="reschedule-overdue-menu"]').forEach(btn => {
            btn.setAttribute('aria-expanded', 'false');
        });
        wrap.querySelectorAll('.cabinet-reschedule-menu').forEach(menu => {
            menu.hidden = true;
        });
    });
}

function toggleCabinetRescheduleMenu(button) {
    const wrap = button.closest('.cabinet-reschedule-wrap');
    const menu = wrap?.querySelector('.cabinet-reschedule-menu');
    if (!wrap || !menu) return;
    const willOpen = menu.hidden;
    closeCabinetSnoozeMenus(wrap);
    wrap.classList.toggle('is-open', willOpen);
    menu.hidden = !willOpen;
    button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
}

function clearCabinetTaskDragState() {
    document.querySelectorAll('.cabinet-task-card.is-dragging').forEach(card => {
        card.classList.remove('is-dragging');
        card.setAttribute('aria-grabbed', 'false');
    });
    document.querySelectorAll('.cabinet-task-section--drop-target.is-drag-over').forEach(section => {
        section.classList.remove('is-drag-over');
    });
    document.body?.classList.remove('cabinet-task-dragging');
    window.TaskUI?.closeDropDock?.();
    cabinetTaskDragState = null;
}

function isCabinetTaskDragInteractiveTarget(target) {
    return Boolean(target?.closest?.('button, a, input, select, textarea, label, [role="menu"], .cabinet-snooze-menu'));
}

function handleCabinetTaskDragStart(event) {
    const card = event.target?.closest?.('[data-cabinet-task-drag]');
    if (!card || !card.closest('.cabinet-shell')) return;
    if (card.dataset.cabinetTaskDragTarget && card.dataset.cabinetTaskDragTarget !== 'today') return;
    if (isCabinetTaskDragInteractiveTarget(event.target)) {
        event.preventDefault();
        return;
    }
    const taskId = normalizeCabinetTaskId(card.dataset.taskId);
    if (!taskId) {
        event.preventDefault();
        return;
    }
    cabinetTaskDragState = { taskId };
    card.classList.add('is-dragging');
    card.setAttribute('aria-grabbed', 'true');
    document.body?.classList.add('cabinet-task-dragging');
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(taskId));
    }
    const task = findCabinetTask(taskId) || {};
    window.TaskUI?.showDropDock?.({
        title: 'Перенести в',
        targets: cabinetTaskMoveTargets(task),
        onSelect: async target => {
            const currentTaskId = cabinetTaskDragState?.taskId || taskId;
            clearCabinetTaskDragState();
            try {
                await executeCabinetMoveTarget(currentTaskId, target, { method: 'drag' });
            } catch (error) {
                console.error('Profile cabinet DropDock move failed', error);
                if (typeof showNotification === 'function') {
                    showNotification(error?.message || 'Не вдалося перенести задачу', 'error');
                }
            }
        }
    });
}

function handleCabinetTaskDragOver(event) {
    if (!cabinetTaskDragState) return;
    const section = event.target?.closest?.('[data-cabinet-task-drop-target="today"]');
    if (!section) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    section.classList.add('is-drag-over');
}

function handleCabinetTaskDragLeave(event) {
    const section = event.target?.closest?.('[data-cabinet-task-drop-target="today"]');
    if (!section || section.contains(event.relatedTarget)) return;
    section.classList.remove('is-drag-over');
}

async function handleCabinetTaskDrop(event) {
    const section = event.target?.closest?.('[data-cabinet-task-drop-target="today"]');
    if (!section || !cabinetTaskDragState) return;
    event.preventDefault();
    const taskId = normalizeCabinetTaskId(event.dataTransfer?.getData('text/plain') || cabinetTaskDragState.taskId);
    clearCabinetTaskDragState();
    if (!taskId) return;
    try {
        await moveCabinetTaskToToday(taskId, 'drag');
    } catch (error) {
        console.error('Profile cabinet overdue drop failed', error);
        if (typeof showNotification === 'function') {
            showNotification(error?.message || 'Не вдалося перенести задачу на сьогодні', 'error');
        }
    }
}

function bindCabinetTaskDragDrop() {
    if (cabinetTaskDragDropBound) return;
    cabinetTaskDragDropBound = true;
    document.addEventListener('dragstart', handleCabinetTaskDragStart);
    document.addEventListener('dragover', handleCabinetTaskDragOver);
    document.addEventListener('dragleave', handleCabinetTaskDragLeave);
    document.addEventListener('drop', handleCabinetTaskDrop);
    document.addEventListener('dragend', clearCabinetTaskDragState);
}

function showCabinetTaskUndoToast(taskId, restoreStatus = 'todo', options = {}) {
    const existing = document.querySelector('.cabinet-task-undo-toast');
    if (existing) existing.remove();
    if (cabinetUndoToastTimer) clearTimeout(cabinetUndoToastTimer);

    const toast = document.createElement('div');
    toast.className = 'cabinet-task-undo-toast';
    toast.setAttribute('role', 'status');
    toast.innerHTML = `
        <span>${escapeHtml(options.message || 'Задачу виконано')}</span>
        <button type="button" data-cabinet-undo-task="${taskId}">Скасувати</button>`;
    const undoBtn = toast.querySelector('[data-cabinet-undo-task]');
    let remaining = 12000;
    let expiresAt = 0;
    let busy = false;
    const pause = () => {
        if (cabinetUndoToastTimer) clearTimeout(cabinetUndoToastTimer);
        cabinetUndoToastTimer = null;
        if (expiresAt) remaining = Math.max(0, expiresAt - Date.now());
        expiresAt = 0;
    };
    const scheduleDismiss = () => {
        if (busy || toast.matches(':hover') || toast.contains(document.activeElement) || !toast.isConnected) return;
        if (cabinetUndoToastTimer) clearTimeout(cabinetUndoToastTimer);
        expiresAt = Date.now() + remaining;
        cabinetUndoToastTimer = setTimeout(() => {
            toast.classList.remove('is-visible');
            setTimeout(() => toast.remove(), 240);
            cabinetUndoToastTimer = null;
        }, remaining);
    };
    toast.addEventListener('pointerenter', pause);
    toast.addEventListener('pointerleave', scheduleDismiss);
    toast.addEventListener('focusin', pause);
    toast.addEventListener('focusout', () => queueMicrotask(scheduleDismiss));
    undoBtn?.addEventListener('click', async () => {
        busy = true;
        pause();
        undoBtn.disabled = true;
        undoBtn.setAttribute('aria-busy', 'true');
        try {
            if (options.restore) await options.restore();
            else await setCabinetTaskStatus(taskId, normalizeCabinetRestoreStatus(restoreStatus), { silent: true, allowUndo: false });
            if (typeof showNotification === 'function') showNotification('Задачу повернуто', 'success');
            toast.remove();
            document.querySelector(`.park-task-card[data-task-id="${taskId}"] [data-cabinet-task-action="open"]`)?.focus();
        } catch (error) {
            undoBtn.disabled = false;
            undoBtn.removeAttribute('aria-busy');
            busy = false;
            remaining = 12000;
            scheduleDismiss();
            if (typeof showNotification === 'function') showNotification(error?.message || 'Не вдалося скасувати дію', 'error');
        }
    });
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    scheduleDismiss();
    return undoBtn;
}

function unlockCabinetTaskCompletionSound() {
    try {
        window.SoundEngine?.unlock?.();
    } catch {}
}

function playCabinetTaskCompletionFeedback() {
    try {
        window.SoundEngine?.playTask?.('task-complete');
    } catch {}
}

async function patchCabinetTaskPriority(taskId, priority) {
    const result = await apiPatch(`/tasks/${taskId}/priority`, {
        priority,
        sourceSurface: 'profile_my_cabinet'
    });
    return normalizeCabinetTaskMutationResult(result, 'Не вдалося змінити пріоритет');
}

async function updateCabinetTaskPriority(select) {
    const taskId = normalizeCabinetTaskId(select?.dataset?.taskId);
    const priority = normalizeCabinetPriority(select?.value);
    if (!taskId || !select) return;
    const previous = normalizeCabinetPriority(findCabinetTask(taskId)?.priority || 'normal');
    setCabinetPrioritySelectBusy(select, true);
    const result = await patchCabinetTaskPriority(taskId, priority);
    setCabinetPrioritySelectBusy(select, false);
    if (result?.success) {
        applyCabinetTaskPriorityToProjection(taskId, priority, result.task || {});
        applyCabinetTaskPriorityVisualState(taskId, priority, select);
        notifyTaskWidgetsChanged({ action: 'task_priority', taskId, priority });
        try {
            await refreshMyCabinetTab({ silent: true });
        } catch (error) {
            console.warn('Profile cabinet priority refresh failed', error);
        }
        renderCabinetActiveTab();
        if (typeof showNotification === 'function') showNotification('Пріоритет оновлено', 'success');
        return;
    }
    applyCabinetTaskPriorityVisualState(taskId, previous, select);
    if (typeof showNotification === 'function') showNotification(result?.error || 'Не вдалося змінити пріоритет', 'error');
}

function waitForCabinetCompletionAnimation(card) {
    if (!card?.isConnected || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
    card.classList.remove('is-updating');
    card.classList.add('is-completed-feedback');
    return new Promise(resolve => setTimeout(resolve, 340));
}

async function handleCabinetTaskActionClick(event) {
    event.preventDefault();
    event.stopPropagation();
    const button = event.currentTarget;
    const action = button?.dataset?.cabinetTaskAction || '';
    const taskId = normalizeCabinetTaskId(button?.dataset?.taskId);
    if (!taskId) {
        if (typeof showNotification === 'function') showNotification('Не вдалося визначити задачу', 'error');
        return;
    }
    const parkMenu = button.closest('.park-task-menu');
    const menuTrigger = parkMenu?.querySelector('summary');
    if (parkMenu) {
        parkMenu.open = false;
        menuTrigger?.focus({ preventScroll: true });
    }

    if (action === 'postponement-explanation') {
        openCabinetPostponementExplanation(button);
        return;
    }

    if (action === 'toggle-my-day-details') {
        const expanded = toggleCabinetMyDayTaskDetails(taskId, { rerender: true, card: button.closest('.cabinet-task-card') });
        const task = findCabinetTask(taskId);
        return;
    }

    if (action === 'priority-menu') {
        const task = findCabinetTask(taskId) || {};
        const anchor = stableCabinetTaskSurfaceAnchor(button, taskId);
        const root = window.TaskUI?.openActionMenu(anchor, renderCabinetTaskPriorityControl(task, String(taskId)), { title: 'Пріоритет задачі' });
        root?.querySelector('[data-cabinet-task-priority-select]')?.addEventListener('change', event => {
            const select = event.currentTarget;
            void updateCabinetTaskPriority(select).finally(() => window.TaskUI?.closeActionMenu?.());
        });
        return;
    }

    if (action === 'more') {
        openCabinetTaskActionMenu(button);
        return;
    }

    if (action === 'move-target') {
        const target = button.dataset.cabinetMoveTarget || '';
        button.disabled = true;
        button.classList.add('is-busy');
        window.TaskUI?.closeActionMenu?.();
        try {
            await executeCabinetMoveTarget(taskId, target, { method: button.dataset.cabinetMoveMethod || 'menu' });
        } catch (error) {
            console.error('Profile cabinet move menu failed', error);
            if (typeof showNotification === 'function') {
                showNotification(error?.message || 'Не вдалося перенести задачу', 'error');
            }
        } finally {
            if (button.isConnected) {
                button.disabled = false;
                button.classList.remove('is-busy');
            }
        }
        return;
    }


    if (action === 'reschedule-overdue-menu') {
        toggleCabinetRescheduleMenu(button);
        return;
    }

    if (action === 'restore-completed') {
        try { await setCabinetTaskStatus(taskId, 'todo'); }
        catch (error) { window.showNotification?.(error.message, 'error'); }
        return;
    }

    const shouldConfirmDeposit = action === 'done' && window.TaskUiShared?.taskBanquetDepositRef?.(findCabinetTask(taskId) || {});
    if (action === 'open' || action === 'edit' || shouldConfirmDeposit) {
        const mode = action === 'edit' ? 'edit' : '';
        if (activeTab === 'myday' && window.ProfileMyDay) {
            const url = new URL(window.location.href);
            url.searchParams.set('open', String(taskId));
            url.searchParams.delete('date');
            if (mode) url.searchParams.set('mode', mode);
            else url.searchParams.delete('mode');
            window.history.pushState({ ...window.history.state, myDayTask: taskId }, '', url);
            syncMyDayTaskDialog(menuTrigger || button);
        } else if (window.TaskDetailDrawer?.open) {
            window.TaskDetailDrawer.open(taskId, { view: 'my', mode, sourceSurface: 'profile_my_day' });
        } else {
            const task = findCabinetTask(taskId) || {};
            window.location.href = TaskLinks.taskUrl(taskId, { businessContext: task.business_context || task.businessContext, mode });
        }
        return;
    }

    if (action === 'move-to-today') {
        const quickAction = button.dataset.cabinetMoveUndo === 'true';
        button.disabled = true;
        button.classList.add('is-busy');
        const card = button.closest('.cabinet-task-card, .cabinet-overdue-triage-row');
        card?.classList.add('is-updating');
        try {
            await moveCabinetTaskToToday(taskId, 'button', { undo: quickAction, focusUndo: event.detail === 0 });
        } catch (error) {
            console.error('Profile cabinet move to today failed', error);
            if (typeof showNotification === 'function') {
                showNotification(error?.message || 'Не вдалося перенести задачу на сьогодні', 'error');
            }
        } finally {
            if (button.isConnected) {
                button.disabled = false;
                button.classList.remove('is-busy');
            }
            if (card?.isConnected) card.classList.remove('is-updating');
        }
        return;
    }

    const card = button.closest('.cabinet-task-card, .cabinet-overdue-triage-row');
    const previousStatus = normalizeCabinetRestoreStatus(card?.dataset?.taskStatus || 'todo');
    const restore = action === 'done' && document.activeElement === button
        ? window.ProfileMyDay?.preservePosition(document.getElementById('tabContent')) : null;
    button.disabled = true;
    button.classList.add('is-busy');
    card?.classList.add('is-updating');
    try {
        if (action === 'done') {
            unlockCabinetTaskCompletionSound();
            await setCabinetTaskStatus(taskId, 'done', {
                previousStatus, task: findCabinetTask(taskId) || {}, card, restore, focusUndo: event.detail === 0
            });
        } else if (action === 'snooze') {
            closeCabinetSnoozeMenus();
            let minutes = button.dataset.minutes || 60;
            if (minutes === 'custom') {
                const raw = typeof promptModal === 'function' ? await promptModal('На скільки хвилин відкласти задачу?', { inputType: 'number', defaultValue: '60' }) : null;
                if (raw === null) return;
                minutes = raw;
            }
            await snoozeCabinetTask(taskId, minutes);
        } else if (action === 'reschedule-date') {
            if (cabinetTaskAllowsReschedule(findCabinetTask(taskId) || {})) {
                await rescheduleCabinetTask(taskId, 'custom', { sourceSurface: 'profile_my_cabinet' });
            }
        } else if (action === 'reschedule-overdue') {
            closeCabinetSnoozeMenus();
            const sourceSurface = button.dataset.sourceSurface || '';
            await rescheduleCabinetTask(taskId, button.dataset.rescheduleOption || 'tomorrow', sourceSurface ? { sourceSurface } : {});
        }
    } catch (error) {
        console.error('Profile cabinet task action failed', error);
        if (typeof showNotification === 'function') {
            showNotification(error?.message || 'Не вдалося виконати дію із задачею', 'error');
        }
    } finally {
        if (button.isConnected) {
            button.disabled = false;
            button.classList.remove('is-busy');
        }
        if (card?.isConnected) card.classList.remove('is-updating');
    }
}

function bindCabinetTaskActions(root = document) {
    root?.querySelectorAll?.('[data-cabinet-task-action]').forEach(button => {
        if (button.dataset.cabinetActionBound === 'true') return;
        button.dataset.cabinetActionBound = 'true';
        button.addEventListener('click', handleCabinetTaskActionClick);
    });
}

function bindCabinetCompletionPulse(root = document) {
    root?.querySelectorAll?.('[data-cabinet-completion-toggle]').forEach(button => {
        if (button.dataset.cabinetCompletionToggleBound === 'true') return;
        button.dataset.cabinetCompletionToggleBound = 'true';
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            toggleCabinetCompletionDetails();
        });
    });
    root?.querySelectorAll?.('[data-cabinet-completion-tab]').forEach(button => {
        if (button.dataset.cabinetCompletionTabBound === 'true') return;
        button.dataset.cabinetCompletionTabBound = 'true';
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            setCabinetCompletionTab(button.dataset.cabinetCompletionTab || 'today');
            document.getElementById(button.id)?.focus({ preventScroll: true });
        });
        button.addEventListener('keydown', event => {
            const current = button.dataset.cabinetCompletionTab;
            const arrow = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
            if (!arrow && event.key !== 'Home' && event.key !== 'End') return;
            event.preventDefault();
            const tab = arrow ? (current === 'today' ? 'history' : 'today') : (event.key === 'Home' ? 'today' : 'history');
            setCabinetCompletionTab(tab);
            document.getElementById(tab === 'today' ? 'cabinetCompletionTabToday' : 'cabinetCompletionTabHistory')?.focus({ preventScroll: true });
        });
    });
    root?.querySelectorAll?.('[data-cabinet-completion-all]').forEach(button => {
        if (button.dataset.cabinetCompletionAllBound === 'true') return;
        button.dataset.cabinetCompletionAllBound = 'true';
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            showMoreCabinetCompletionDetails().catch(error => {
                console.error('Completion history pagination failed', error);
                const state = cabinetCompletionHistoryState();
                state.loading = false;
                state.error = error?.message || 'Не вдалося завантажити історію виконань.';
                rerenderCabinetCompletionPulse();
            });
        });
    });
}

function bindCabinetCompletedTodayDashboard(root = document) {
    bindCabinetCompletionPulse(root);
}

async function refreshMyCabinetTab(options = {}) {
    const projection = await loadMyCabinetProjection({
        keepExistingOnError: options.keepExistingOnError !== false,
        focusDate: options.focusDate || '',
        force: options.force === true
    });
    applyCabinetTaskSoundPreferences(myCabinetData?.preferences || {});

    if (!options.silent) renderCabinetActiveTab();
    return projection;
}

async function verifyCabinetCreatedTask(result = {}, focusDate = '', allowOutsideProjection = false) {
    const taskId = createdCabinetTaskId(result);
    if (!taskId) {
        return {
            ok: false,
            reason: 'missing_id',
            message: 'Сервер не повернув ID створеної задачі. Успіх не підтверджено.'
        };
    }

    const projection = await refreshMyCabinetTab({ silent: true, force: true, focusDate });
    if (cabinetTaskProjectionContainsId(projection, taskId)) {
        return { ok: true, taskId };
    }

    const canonical = await apiGet(`/tasks/${encodeURIComponent(taskId)}`);
    const canonicalId = createdCabinetTaskId({ task: canonical?.task || canonical });
    if (canonicalId === taskId) {
        if (allowOutsideProjection) return { ok: true, taskId };
        const refreshed = await refreshMyCabinetTab({ silent: true, force: true, focusDate });
        if (cabinetTaskProjectionContainsId(refreshed, taskId)) return { ok: true, taskId };
        return {
            ok: false, taskId, reason: 'projection_missing',
            message: `Сервер створив задачу #${taskId}, але Мій день її ще не показує. Оновіть список.`
        };
    }

    return {
        ok: false,
        taskId,
        reason: 'canonical_missing',
        message: `CRM не підтвердила задачу #${taskId} після створення. Оновіть сторінку і перевірте список задач.`
    };
}

function showCabinetTaskCreateSuccessToast(result = {}, draft = {}, verification = {}, postCreateWarningCount = 0) {
    const taskId = verification.taskId || createdCabinetTaskId(result);
    const task = result.task || { id: taskId, title: draft.title, category: draft.category, priority: draft.priority };
    const payload = window.TaskCreate?.buildCreateNotification
        ? window.TaskCreate.buildCreateNotification([task], [draft], { postCreateWarningCount })
        : {
            type: postCreateWarningCount > 0 ? 'warning' : 'success',
            title: 'Задачу створено',
            message: draft.title ? `«${draft.title}»` : 'Задачу додано в основний список',
            details: postCreateWarningCount > 0 ? [`Потрібно перевірити: ${postCreateWarningCount}`] : [],
            durationMs: 8000,
            fadeDurationMs: 850,
            pauseOnInteract: true,
            closeButton: true
        };
    payload.title = 'Задачу створено';
    if (taskId) {
        payload.actions = [
            {
                label: 'Відкрити',
                href: TaskLinks.taskUrl(taskId, { businessContext: task.business_context || task.businessContext })
            },
            {
                label: 'Редагувати',
                href: TaskLinks.taskUrl(taskId, { businessContext: task.business_context || task.businessContext, mode: 'edit' })
            }
        ];
    }
    showNotification(payload, payload.type || 'success');
}

async function setCabinetTaskStatus(taskId, status, options = {}) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id) throw new Error('Invalid task id');
    const isDone = status === 'done';
    if (isDone) cabinetCompletionGate.begin();
    let gateOpen = isDone;
    try {
        let result;
        if (isDone) {
            const sourceSurface = 'profile_my_cabinet';
            result = await apiPost(`/tasks/${id}/complete`, { sourceSurface });
        } else {
            const sourceSurface = 'profile_my_cabinet';
            result = await apiPatch(`/tasks/${id}/status`, { status, sourceSurface });
        }
        const mutation = normalizeCabinetTaskMutationResult(result, 'Task status update failed');
        if (!mutation.success) throw new Error(mutation.error || 'Task status update failed');
        notifyTaskWidgetsChanged({ action: 'task_status', taskId: id, status });
        noteCabinetLocalMutation(id, status);
        const updatedTask = result.task || result.data?.task || {};
        const appliedLocal = isDone
            ? applyCabinetTaskStatusToProjection(id, status, updatedTask, options.task || {})
            : false;
        let undo;
        const feedback = !options.silent && isDone && options.allowUndo !== false;
        if (feedback) {
            playCabinetTaskCompletionFeedback();
        } else if (!options.silent && typeof showNotification === 'function') {
            showNotification(isDone ? 'Задачу виконано' : 'Статус задачі оновлено', 'success');
        }
        if (isDone) {
            if (!appliedLocal) await refreshMyCabinetTab({ silent: true, force: true });
            // Only the card being completed is locked; it keeps its place (invisible after the
            // animation) so the cards below do not jump under a following tap.
            const card = options.card;
            if (card?.isConnected) { card.inert = true; card.setAttribute('aria-hidden', 'true'); }
            const showUndo = () => { if (feedback) undo = showCabinetTaskUndoToast(id, options.previousStatus || 'todo'); };
            const update = () => {
                showUndo();
                renderCabinetActiveTab();
                options.restore?.();
                if (options.focusUndo) undo?.focus();
            };
            const lastOfBurst = cabinetCompletionGate.pending() === 1;
            // A view transition swallows taps for its whole duration (hit-testing goes to the root),
            // so touch devices use the plain fade: following taps always reach their card.
            const touchInput = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
            if (feedback && lastOfBurst && !touchInput && window.ProfileMyDay?.transitionCompletion(card, () => {
                gateOpen = false;
                if (cabinetCompletionGate.finish()) update();
                else showUndo();
            })) {
                // view transition runs update()
            } else {
                if (feedback) await waitForCabinetCompletionAnimation(card);
                gateOpen = false;
                if (cabinetCompletionGate.finish()) {
                    update();
                } else {
                    showUndo();
                }
            }
            scheduleCabinetProjectionRefresh();
        } else {
            await refreshMyCabinetTab({ silent: true, force: true });
            renderCabinetActiveTab();
        }
        return { ...result, appliedLocal };
    } catch (error) {
        if (gateOpen) {
            gateOpen = false;
            if (cabinetCompletionGate.abort()) renderCabinetActiveTab();
        }
        throw error;
    } finally {
        if (gateOpen) {
            gateOpen = false;
            if (cabinetCompletionGate.abort()) renderCabinetActiveTab();
        }
    }
}

async function snoozeCabinetTask(taskId, minutes) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id) throw new Error('Invalid task id');
    const delay = Math.max(5, parseInt(minutes, 10) || 60);
    const reason = await window.TaskUiShared.askRepairHoldReason(findCabinetTask(id), 'Чому відкладаєте цей ремонт?');
    if (reason === null) return;
    const result = await apiPost(`/tasks/${id}/snooze`, {
        minutes: delay,
        ...(reason && { reason }),
        sourceSurface: 'profile_my_cabinet'
    });
    if (!result?.success) throw new Error(result?.error || 'Task snooze failed');
    notifyTaskWidgetsChanged({ action: 'task_snooze', taskId: id });
    if (typeof showNotification === 'function') showNotification(`Задачу відкладено на ${delay} хв`, 'success');
    await refreshMyCabinetTab();
}

async function rescheduleCabinetTask(taskId, option = 'tomorrow', options = {}) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id) throw new Error('Invalid task id');
    let dateText = '';
    if (options.date) {
        dateText = options.date;
    } else if (option === 'today') {
        dateText = cabinetDateKeyOffset();
    } else if (option === 'day_after') {
        dateText = profileDateOffsetStr(2);
    } else if (option === 'custom') {
        dateText = typeof promptModal === 'function'
            ? await promptModal('Нова дата для задачі:', { inputType: 'date', defaultValue: profileDateOffsetStr(1) })
            : null;
        if (dateText && cabinetTaskDateKeyFromValue(dateText) < cabinetDateKeyOffset(0)) {
            showNotification('Нова дата не може бути в минулому. Оберіть сьогодні або пізніше.', 'warning');
            return { cancelled: true };
        }
    } else {
        dateText = profileDateOffsetStr(1);
    }
    if (!dateText) return { cancelled: true };
    const sourceSurface = options.sourceSurface || 'profile_my_cabinet_overdue_badge';
    const result = await apiPost(`/tasks/${id}/reschedule`, {
        ...window.TaskUiShared.taskReschedulePayload(findCabinetTask(id), dateText),
        sourceSurface
    });
    if (!result?.success) throw new Error(result?.error || 'Task reschedule failed');
    notifyTaskWidgetsChanged({ action: 'task_reschedule', taskId: id, option });
    if (typeof showNotification === 'function' && options.notify !== false) {
        const label = option === 'today' ? 'сьогодні' : dateText.split('-').reverse().join('.');
        showNotification(`Задачу перенесено на ${label}`, 'success');
    }
    if (options.refresh !== false) await refreshMyCabinetTab({ force: true });
    return result;
}

async function moveCabinetTaskToToday(taskId, method = 'button', options = {}) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id) throw new Error('Invalid task id');
    const task = findCabinetTask(id) || {};
    const dueState = getCabinetTaskDueState(task, cabinetTaskDueValue(task));
    const moveState = cabinetTaskMoveToTodayState(task, dueState);
    if (!moveState.canMove) {
        if (dueState.key === 'today' && typeof showNotification === 'function') {
            showNotification('Ця задача вже у Мій день', 'info');
            return;
        }
        if (dueState.key === 'none' && typeof showNotification === 'function') {
            showNotification('Задача без дати вже входить у денний зріз', 'info');
            return;
        }
        throw new Error(moveState.reason || 'Цю задачу не можна перенести');
    }
    const sourceSurface = method === 'drag'
        ? (dueState.key === 'overdue'
            ? 'profile_my_cabinet_overdue_to_today_drop'
            : 'profile_my_cabinet_move_to_today_drop')
        : (dueState.key === 'overdue'
            ? 'profile_my_cabinet_overdue_to_today_button'
            : 'profile_my_cabinet_move_to_today_button');
    const scope = cabinetHrReminderScope();
    const result = await rescheduleCabinetTask(id, 'today', { sourceSurface, notify: !options.undo });
    if (!options.undo || scope !== cabinetHrReminderScope()) return result;
    const eventId = normalizeCabinetTaskId(result?.historyEvent?.id);
    if (!eventId || !result?.historyEvent?.meta?.undo) {
        window.showNotification?.('Задачу перенесено на сьогодні', 'success');
        return result;
    }
    const undo = showCabinetTaskUndoToast(id, null, {
        message: 'Задачу перенесено на сьогодні',
        restore: async () => {
            if (scope !== cabinetHrReminderScope()) throw new Error('Поверніться до бізнесу, в якому перенесли задачу.');
            const restored = await apiPost(`/tasks/${id}/reschedule/undo`, { eventId });
            if (!restored?.success) throw new Error(restored?.error || 'Не вдалося скасувати перенесення.');
            notifyTaskWidgetsChanged({ action: 'task_reschedule', taskId: id });
            await refreshMyCabinetTab({ force: true });
        }
    });
    if (options.focusUndo && activeTab === 'myday') undo?.focus();
    return result;
}

async function executeCabinetMoveTarget(taskId, target, options = {}) {
    const id = normalizeCabinetTaskId(taskId);
    if (!id) throw new Error('Invalid task id');
    if (target === 'today') {
        await moveCabinetTaskToToday(id, options.method || 'button');
        return;
    }
    if (target === 'tomorrow') {
        await rescheduleCabinetTask(id, 'tomorrow', { sourceSurface: 'profile_my_cabinet' });
        return;
    }
    if (target === 'snooze_hour') {
        await snoozeCabinetTask(id, 60);
        return;
    }
    if (target === 'snooze_custom') {
        await rescheduleCabinetTask(id, 'custom', { sourceSurface: 'profile_my_cabinet' });
        return;
    }
    if (target === 'no_date') {
        await updateCabinetTaskFields(id, {
            date: null,
            deadline: null,
            remind_at: null,
            scheduled_start_at: null,
            scheduled_end_at: null,
            snoozed_until: null,
            workflow_state: 'inbox'
        }, {
            action: 'task_no_date',
            message: 'Дату задачі прибрано'
        });
        return;
    }
    throw new Error('Невідома дія перенесення');
}

async function createCabinetTask(event) {
    event.preventDefault();
    if (cabinetTaskCreatePending) return;
    const input = document.getElementById('cabinetTaskTitle');
    let kind = document.getElementById('cabinetTaskKind')?.value || undefined;
    const selectedMode = window.TaskModePolicy.normalizeExplicitTaskMode(document.getElementById('cabinetTaskMode')?.value)
        ?? window.TaskModePolicy.DEFAULT_TASK_MODE;
    const selectedDate = document.getElementById('cabinetTaskDate')?.value || '';
    const current = (typeof AppState !== 'undefined' && AppState.currentUser) ? AppState.currentUser : {};
    const title = String(input?.value || '').trim();
    const composer = document.getElementById('cabinetTaskComposer');
    if (cabinetLeadCollaboration?.composer.contains(composer)) {
        await submitCabinetLeadCollaboration(composer);
        return;
    }
    const assignmentState = cabinetAssignmentPickers.get(composer);
    if (assignmentState?.needsShiftConfirmation) {
        setCabinetTaskComposerStatus('Підтвердьте склад зміни перед створенням задачі.', 'error');
        return;
    }
    if (assignmentState?.ownerId === null) {
        setCabinetTaskComposerStatus('Оберіть виконавця.', 'error');
        composer.querySelector('[data-cabinet-assignment] summary')?.focus();
        return;
    }
    const coAssigneeUserIds = readCabinetCreateCoAssignees(composer);
    let checklistItems;
    try {
        checklistItems = window.TaskInspection?.readComposer(composer) || [];
    } catch (error) {
        setCabinetTaskComposerStatus(error.message, 'error');
        return;
    }
    if (checklistItems.length) kind = 'checklist';
    const titleError = validateCabinetPlainTaskTitle(title);
    if (titleError) {
        input?.focus();
        setCabinetTaskTitleGuidance(titleError, 'error');
        setCabinetTaskComposerStatus('');
        return;
    }
    const activeUntil = composer?.querySelector?.('#cabinetTaskActiveUntil');
    const draft = {
        title,
        activeUntil: activeUntil?.disabled ? '' : activeUntil?.value,
        description: document.getElementById('cabinetTaskDetails')?.value.trim() || '',
        ownerUserId: readCabinetOwner(composer),
        deadlineTime: document.getElementById('cabinetTaskTime')?.disabled ? '' : document.getElementById('cabinetTaskTime')?.value || '',
        dateOnly: true,
        ...(coAssigneeUserIds.length && { coAssigneeUserIds }),
        dueMode: composer?.querySelector?.('#cabinetDueMode')?.value,
        ...(assignmentState?.shiftAssignment ? { shiftAssignment: assignmentState.shiftAssignment } : {}),
        category: document.getElementById('cabinetTaskCategory')?.value || cabinetCreateDefaultsForSegment(myTasksSegment).category,
        repairZoneId: document.getElementById('cabinetTaskRepairZone')?.value || '',
        priority: readCabinetCreatePriority(),
        taskType: 'human',
        mode: selectedMode,
        taskMode: selectedMode,
        structuralMode: 'simple',
        kind,
        visibility: window.TaskCreate?.defaultVisibilityForTaskMode?.(selectedMode)
            ?? (selectedMode === 'personal' ? 'me_only' : 'team'),
        workflowState: kind === 'waiting' ? 'waiting' : 'inbox',
        duePreset: cabinetCreateDuePreset,
        scheduleDate: selectedDate,
        durationMinutes: 30,
        scheduleSlot: 'morning',
        sourceType: 'manual',
        sourceModule: 'profile_my_cabinet',
        sourceSurface: 'profile_my_cabinet',
        ...cabinetCreateContext,
        scheduleConfirmed: cabinetCreateDuePreset !== 'no_date',
        allowReschedule: document.getElementById('cabinetTaskAllowReschedule')?.checked !== false,
        ...(checklistItems.length && {
            checklistItems, inspectionPilot: Boolean(composer.querySelector('[data-inspection-pilot]')?.checked)
        }),
        captureIntent: { waiting: kind === 'waiting' }
    };
    let payload;
    if (window.TaskCreate?.buildPayload) {
        payload = window.TaskCreate.buildPayload(draft, {
            sourceModule: 'profile_my_cabinet',
            sourceSurface: 'profile_my_cabinet',
            scheduleSlot: 'morning'
        });
    } else {
        const dueDate = cabinetDueDateForPreset(draft.duePreset, draft.scheduleDate);
        payload = {
            title,
            ownerUserId: draft.ownerUserId,
            category: draft.category,
            priority: draft.priority,
            task_mode: draft.mode,
            task_kind: draft.kind,
            visibility: draft.visibility,
            workflow_state: draft.workflowState,
            source_type: 'manual',
            source_module: 'profile_my_cabinet',
            allowReschedule: draft.allowReschedule,
            controlMeta: {
                canReschedule: draft.allowReschedule,
                allowReschedule: draft.allowReschedule
            }
        };
        if (dueDate) payload.date = dueDate;
        if (dueDate && draft.activeUntil) payload.activeUntil = draft.activeUntil;
        if (dueDate && draft.deadlineTime && !draft.activeUntil) {
            const start = `${dueDate}T${draft.deadlineTime}`;
            payload.deadline = `${start}:00`;
            payload.schedule = { date: dueDate, scheduledStartAt: start, durationMinutes: draft.durationMinutes };
            payload.effort_minutes = draft.durationMinutes;
        }
    }
    if (draft.shiftAssignment) payload.shiftAssignment = draft.shiftAssignment;
    if (draft.checklistItems) {
        payload.checklistItems = draft.checklistItems;
        if (draft.inspectionPilot) payload.inspectionPilot = true;
    }
    if (draft.bookingOperation) {
        payload.bookingOperation = draft.bookingOperation;
        payload.source_type = 'booking';
        payload.source_id = draft.sourceId;
    }
    if (!cabinetCreateContext && draft.dueMode === 'deadline') {
        const deadlineDate = cabinetDueDateForPreset(draft.duePreset, draft.scheduleDate);
        delete payload.date;
        delete payload.schedule;
        if (deadlineDate) payload.deadline = window.ProfileMyDay.kyivDateTimeToIso(`${deadlineDate}T${draft.deadlineTime || '23:59'}`);
    }
    const createSignature = cabinetTaskCreateSignature(draft);
    const directCreateIdempotencyKey = cabinetTaskCreateIdempotencyKeyForSignature(createSignature);
    const retryBlockMessage = cabinetTaskCreateRetryBlockMessage(createSignature);
    if (retryBlockMessage) {
        input?.focus();
        setCabinetTaskComposerStatus(retryBlockMessage, 'warning');
        if (typeof showNotification === 'function') showNotification(retryBlockMessage, 'warning');
        return;
    }
    cabinetTaskCreatePending = true;
    rememberCabinetTaskCreateAttempt(createSignature, 'in_flight', directCreateIdempotencyKey);
    const sessionDraftKey = cabinetComposerDraftKeys.get(composer);
    const sessionDraft = sessionDraftKey && window.ProfileMyDay.readSessionDraft(sessionDraftKey);
    if (sessionDraft) window.ProfileMyDay.writeSessionDraft(sessionDraftKey, { ...sessionDraft, createKey: directCreateIdempotencyKey });
    setCabinetTaskCreateBusy(true);
    setCabinetTaskComposerStatus('Створюю задачу...', '');
    let result;
    try {
        result = window.TaskCreate?.createTask
            ? await window.TaskCreate.createTask(payload, {
                idempotencyKey: directCreateIdempotencyKey,
                onDuplicate: err => {
                    if (typeof showNotification === 'function') showNotification(err.message || 'Активний дубль не створено', 'warning');
                }
            })
            : await apiPost('/tasks', { ...payload, idempotencyKey: directCreateIdempotencyKey });
    } catch (error) {
        result = { success: false, networkError: true, error: error?.message || 'Не вдалося створити задачу' };
    }
    if (!result?.success) {
        if (result?.code === 'TASK_SHIFT_ROSTER_CHANGED') cabinetAssignmentPickers.get(composer)?.reloadShift();
        if (result?.networkError || !result || result.status >= 500) rememberCabinetTaskCreateAttempt(createSignature, 'unknown', directCreateIdempotencyKey);
        else clearCabinetTaskCreateAttempt(createSignature, directCreateIdempotencyKey);
        cabinetTaskCreatePending = false;
        setCabinetTaskCreateBusy(false);
        setCabinetTaskComposerStatus(result?.error || 'Не вдалося створити задачу', 'error');
        return;
    }
    // Saved: the draft goes now, not after the checks below, which the person may not wait for.
    if (sessionDraft) window.ProfileMyDay.writeSessionDraft(sessionDraftKey, null);
    const postCreateWarningCount = Array.isArray(result.postCreateWarnings) ? result.postCreateWarnings.length : 0;
    const delegated = Number(draft.ownerUserId) !== Number(current.id || current.user_id);
    const verification = await verifyCabinetCreatedTask(result, draft.duePreset === 'custom' ? draft.scheduleDate : '', delegated);
    if (!verification.ok) {
        rememberCabinetTaskCreateAttempt(createSignature, 'unknown', directCreateIdempotencyKey);
        cabinetTaskCreatePending = false;
        setCabinetTaskCreateBusy(false);
        setCabinetTaskComposerStatus(verification.message || 'Створення задачі не підтверджено', 'warning');
        if (typeof showNotification === 'function') {
            showNotification(verification.message || 'Створення задачі не підтверджено', 'warning');
        }
        return;
    }

    lastCabinetCreatedTaskId = verification.taskId || lastCabinetCreatedTaskId;
    notifyTaskWidgetsChanged({ action: 'create', taskId: verification.taskId });
    // The new task may belong in «На контролі»: the cached list is stale, and the
    // control tab reloads it on open (or right away when it is open).
    if (profileControlTasks) {
        for (const state of Object.values(profileControlTasks)) if (state?.loading) state.reloadAfter = true;
    }
    profileControlTotal = null;
    if (activeTab === 'control') void loadProfileControlTasks();
    else void loadProfileControlCount();
    clearCabinetTaskCreateAttempt(createSignature, directCreateIdempotencyKey);
    cabinetCreateContext = null;
    cabinetCreateAssignment = null;
    composer?.querySelector?.('[data-cabinet-create-context]')?.setAttribute('hidden', '');
    // The list refresh keeps the composer mounted. Restore its defaults after a confirmed save.
    composer?.querySelector('#cabinetTaskKind option[value="followup"]')?.remove();
    composer?.reset?.();
    composer?.querySelector('.park-composer-options')?.removeAttribute('open');
    if (input) input.value = '';
    setCabinetTaskTitleGuidance('');
    const details = document.getElementById('cabinetTaskDetails');
    if (details) details.value = '';
    setCabinetCreatePriority('normal');
    setCabinetDuePreset('today');
    setCabinetTaskComposerExpanded(false);
    composer?.querySelector('#cabinetTaskMode')?.dispatchEvent(new Event('change'));
    window.ProfileMyDay?.writeSessionDraft?.(cabinetComposerDraftKeys.get(composer), null);
    if (typeof showNotification === 'function') {
        showCabinetTaskCreateSuccessToast(result, draft, verification, postCreateWarningCount);
    }
    try {
        await refreshMyCabinetTab();
        setCabinetTaskComposerStatus('Задачу створено.', 'success');
        if (activeTab === 'myday') document.getElementById('cabinetTaskTitle')?.focus({ preventScroll: true });
    } finally {
        cabinetTaskCreatePending = false;
        setCabinetTaskCreateBusy(false);
    }
}

// ==========================================
// ACTIONS
// ==========================================

function closeProfileWorkingRolePanel() {
    const panel = document.getElementById('profileWorkingRolePanel');
    const trigger = document.getElementById('profileWorkingRoleTrigger');
    if (panel) panel.hidden = true;
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
}

function setProfileWorkingRolePanelOpen(open) {
    const panel = document.getElementById('profileWorkingRolePanel');
    const trigger = document.getElementById('profileWorkingRoleTrigger');
    if (!panel || !trigger) return;
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function refreshProfileWorkingRoleSurface() {
    renderProfile();
}

function setProfileWorkingRole(role) {
    const ok = window.WorkingRole?.setActiveRole?.(role);
    if (!ok) {
        if (typeof showNotification === 'function') showNotification('Цю робочу роль не надано цьому акаунту', 'error');
        return;
    }
    refreshProfileWorkingRoleSurface();
}

function bindCabinetRefreshButton(root = document) {
    root.querySelectorAll('[data-cabinet-refresh]').forEach(button => {
        if (button.dataset.cabinetRefreshBound === 'true') return;
        button.dataset.cabinetRefreshBound = 'true';
        button.addEventListener('click', async event => {
            event.preventDefault();
            event.stopPropagation();
            button.disabled = true;
            button.classList.add('is-busy');
            try {
                await refreshMyCabinetTab({ force: true, silent: false, keepExistingOnError: true });
            } finally {
                button.disabled = false;
                button.classList.remove('is-busy');
            }
        });
    });
}

let profileWorkAccessEpoch = 0;
for (const event of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crm:auth-cleared']) {
    window.addEventListener(event, () => {
        profileWorkAccessEpoch++;
        const status = document.getElementById('profileWorkAccessStatus');
        const list = document.getElementById('profileWorkAccessResults');
        if (status) status.textContent = '';
        if (list) { list.replaceChildren(); list.hidden = true; }
    });
}

async function checkProfileWorkAccess() {
    const button = document.getElementById('profileWorkAccessCheck');
    const status = document.getElementById('profileWorkAccessStatus');
    const list = document.getElementById('profileWorkAccessResults');
    const progress = document.getElementById('profileWorkAccessProgress');
    if (!isOwnProfile || !button || button.disabled) return;
    const session = captureApiAuthSessionSnapshot();
    const epoch = profileWorkAccessEpoch;
    const context = JSON.stringify(getCrmBusinessScope());
    const current = () => epoch === profileWorkAccessEpoch && button.isConnected && document.getElementById('profileWorkAccessCheck') === button
        && isApiAuthSessionSnapshotCurrent(session) && JSON.stringify(getCrmBusinessScope()) === context;
    button.disabled = true;
    progress.hidden = false;
    list.hidden = true;
    list.replaceChildren();
    status.textContent = '';
    try {
        const response = await safeFetch('/api/work-access/check', { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: '{}', cache: 'no-store' });
        const result = response ? await response.json() : null;
        if (!current()) return;
        if (!response?.ok || !result?.success || !result.readiness?.checks) {
            status.textContent = result?.error || 'Не вдалося завершити перевірку. Повторіть пізніше.';
            return;
        }
        const labels = { profile: 'Картка працівника', active: 'Активність акаунта й картки',
            membership: 'Членство в Парку', role: 'Робоча роль', pages: 'Робочі розділи',
            modules: 'Модулі Парку', data: 'Читання базових розділів' };
        for (const [key, label] of Object.entries(labels)) {
            const item = document.createElement('li');
            item.textContent = label + ': ' + (result.readiness.checks[key]?.passed ? 'підтверджено' : 'потребує перевірки');
            list.appendChild(item);
        }
        const journeys = result.readiness.checks.data?.journeys;
        if (journeys) {
            const eventLabels = { assigned_tasks: 'Події в призначених задачах', timeline: 'Події в таймлайні', kitchen: 'Черга видачі' };
            for (const [key, label] of Object.entries({
                ownShifts: 'Власні зміни', ownTasks: 'Призначені задачі',
                events: eventLabels[journeys.events?.channel] || 'Робочі події'
            })) {
                const item = document.createElement('li');
                const check = journeys[key];
                const outcome = check?.status === 'no_data' ? 'доступ підтверджено, записів поки немає'
                    : check?.passed ? 'підтверджено' : 'потребує перевірки';
                item.textContent = `${label} — ${outcome}`;
                list.appendChild(item);
            }
        }
        list.hidden = false;
        status.textContent = result.readiness.ready ? 'Робочий доступ підтверджено на час цієї перевірки.'
            : result.readiness.nextStep;
    } catch {
        if (current()) status.textContent = 'Не вдалося завершити перевірку. Повторіть пізніше.';
    } finally {
        if (button.isConnected) { button.disabled = false; progress.hidden = true; }
    }
}

function attachProfileListeners() {
    profileEmployeeRenderers?.bindMonthlyTaskChart?.(document.getElementById('profileEmployeeMonthBody'));
    if (cabinetLeadCollaboration && cabinetLeadCollaboration.scope !== cabinetHrReminderScope()) {
        cabinetLeadCollaboration = null;
    }
    const collaborationComposer = cabinetLeadCollaboration?.composer;
    const newComposer = document.querySelector('.park-composer');
    if (collaborationComposer && newComposer && collaborationComposer !== newComposer) {
        newComposer.replaceWith(collaborationComposer);
    }
    const workAccessCheck = document.getElementById('profileWorkAccessCheck');
    if (workAccessCheck && !workAccessCheck.dataset.bound) {
        workAccessCheck.dataset.bound = 'true';
        workAccessCheck.addEventListener('click', checkProfileWorkAccess);
    }
    bindProfileControlTabs();
    const hrReminders = document.querySelector('[data-park-my-day-reminders]');
    if (hrReminders && !hrReminders.dataset.bound) {
        hrReminders.dataset.bound = 'true';
        hrReminders.addEventListener('click', event => {
            const button = event.target.closest('[data-hr-reminders-hide]');
            if (button) void hideMyDayHrReminders(button);
        });
    }
    const soundSection = isOwnProfile ? document.querySelector('[data-sound-settings]') : null;
    if (soundSection) window.SoundSettingsUI?.mount(soundSection);
    const menuCounters = isOwnProfile ? document.querySelector('[data-menu-counters]') : null;
    if (menuCounters) mountProfileMenuCounters(menuCounters);
    const telegramSection = isOwnProfile ? document.querySelector('[data-telegram-crm-profile]') : null;
    if (telegramSection) {
        void window.TelegramCrmProfile?.mount(telegramSection)?.then(() => {
            if (profileTelegramAnchorDone || window.location.hash !== '#telegram-crm') return;
            profileTelegramAnchorDone = true;
            if (telegramSection.isConnected && !telegramSection.hidden) telegramSection.scrollIntoView({ block: 'start' });
        });
    }
    if (!profileControlLinkBound) {
        // One delegated handler: the header link is re-rendered, and a link that
        // missed its own binding would reload the page instead of switching tabs.
        profileControlLinkBound = true;
        // Capture phase: a handler on the way that stops propagation must not turn
        // the click into a full page navigation.
        document.addEventListener('click', event => {
            if (!event.target.closest?.('[data-profile-control-link]')) return;
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            void switchTab('control');
        }, true);
    }
    if (!cabinetSnoozeOutsideBound) {
        cabinetSnoozeOutsideBound = true;
        document.addEventListener('click', event => {
            if (!event.target.closest('.cabinet-task-actions, .cabinet-reschedule-wrap')) closeCabinetSnoozeMenus();
            if (!event.target.closest('.profile-working-role-wrap')) closeProfileWorkingRolePanel();
        });
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape') closeCabinetSnoozeMenus();
            if (event.key === 'Escape') closeProfileWorkingRolePanel();
        });
    }

    const workingRoleTrigger = document.getElementById('profileWorkingRoleTrigger');
    if (workingRoleTrigger && workingRoleTrigger.dataset.profileWorkingRoleBound !== 'true') {
        workingRoleTrigger.dataset.profileWorkingRoleBound = 'true';
        workingRoleTrigger.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            setProfileWorkingRolePanelOpen(document.getElementById('profileWorkingRolePanel')?.hidden !== false);
        });
    }

    document.querySelectorAll('[data-profile-working-role]').forEach(button => {
        if (button.dataset.profileWorkingRoleBound === 'true') return;
        button.dataset.profileWorkingRoleBound = 'true';
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            setProfileWorkingRole(button.dataset.profileWorkingRole || '');
        });
    });

    const workingRoleReset = document.querySelector('[data-profile-working-role-reset]');
    if (workingRoleReset && workingRoleReset.dataset.profileWorkingRoleBound !== 'true') {
        workingRoleReset.dataset.profileWorkingRoleBound = 'true';
        workingRoleReset.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            if (window.WorkingRole?.resetToBase?.()) refreshProfileWorkingRoleSurface();
        });
    }

    const workingRoleClose = document.querySelector('[data-profile-working-role-close]');
    if (workingRoleClose && workingRoleClose.dataset.profileWorkingRoleBound !== 'true') {
        workingRoleClose.dataset.profileWorkingRoleBound = 'true';
        workingRoleClose.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            closeProfileWorkingRolePanel();
        });
    }

    bindCabinetTaskActions(document);
    bindCabinetCompletedTodayDashboard(document);

    document.querySelectorAll('[data-cabinet-task-priority-select]').forEach(select => {
        if (select.dataset.cabinetPriorityQuickBound === 'true') return;
        select.dataset.cabinetPriorityQuickBound = 'true';
        select.addEventListener('click', event => event.stopPropagation());
        select.addEventListener('change', event => {
            event.stopPropagation();
            updateCabinetTaskPriority(select);
        });
    });



    bindCabinetRefreshButton();
    bindCabinetBucketButtons(document);
    const cabinetPriority = document.getElementById('cabinetTaskPriority');
    if (cabinetPriority && cabinetPriority.dataset.cabinetPrioritySelectBound !== 'true') {
        cabinetPriority.dataset.cabinetPrioritySelectBound = 'true';
        cabinetPriority.addEventListener('change', () => setCabinetCreatePriority(cabinetPriority.value));
    }
    const cabinetDate = document.getElementById('cabinetTaskDate');
    if (cabinetDate && cabinetDate.dataset.cabinetDateBound !== 'true') {
        cabinetDate.dataset.cabinetDateBound = 'true';
        cabinetDate.addEventListener('change', () => {
            // Native date inputs report an empty value while a segment is incomplete.
            if (cabinetDate.validity.badInput) return;
            const hasRequiredDate = cabinetLeadCollaboration?.composer.contains(cabinetDate);
            setCabinetDuePreset(cabinetDate.value || hasRequiredDate ? 'custom' : 'no_date');
        });
    }
    const taskTitle = document.getElementById('cabinetTaskTitle');
    if (taskTitle && taskTitle.dataset.cabinetTitleBound !== 'true') {
        taskTitle.dataset.cabinetTitleBound = 'true';
        taskTitle.addEventListener('input', () => {
            autoGrowCabinetTaskInput(taskTitle);
            if (taskTitle.getAttribute('aria-invalid') === 'true' && !validateCabinetPlainTaskTitle(taskTitle.value)) {
                setCabinetTaskTitleGuidance('');
                setCabinetTaskComposerStatus('');
            }
        });
        autoGrowCabinetTaskInput(taskTitle);
    }
    document.querySelectorAll('[data-cabinet-composer-toggle]').forEach(button => {
        if (button.dataset.cabinetComposerToggleBound === 'true') return;
        button.dataset.cabinetComposerToggleBound = 'true';
        button.addEventListener('click', () => setCabinetTaskComposerExpanded(!cabinetTaskComposerExpanded));
    });
    bindCabinetTaskDragDrop();

    const composer = document.getElementById('cabinetTaskComposer');
    bindMyDayTaskNavigation(composer);
    bindCabinetAssignmentPicker(composer);
    window.TaskInspection?.bindComposer(composer);
    // After the navigation above: it turns ?create= into a create context, and then no draft is restored.
    // Binding must not wait for a later refresh, which would put the draft over typed text.
    bindCabinetComposerDraft(composer);
    if (composer && !composer.dataset.periodBound) {
        composer.dataset.periodBound = 'true';
        composer.querySelector('#cabinetDueMode')?.addEventListener('change', () => syncCabinetTaskPeriod(composer));
        const category = composer.querySelector('#cabinetTaskCategory');
        const zone = composer.querySelector('#cabinetTaskRepairZone');
        if (category && zone) {
            window.TaskUiShared.bindRepairZoneField({ category, zone, loadZones: () => apiGetScopedJson('/tasks/repairs') });
        }
        composer.querySelector('#cabinetTaskDate')?.addEventListener('input', () => syncCabinetTaskPeriod(composer));
    }
    syncCabinetTaskPeriod(composer);
}

// ==========================================
// INIT
// ==========================================
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    let profileTaskProjectionRefreshTimer = null;
    for (const eventName of ['online', 'offline']) {
        window.addEventListener(eventName, refreshCabinetConnectivityNotice);
    }
    window.addEventListener('workingRoleChanged', () => {
        if (profileData && isOwnProfile) renderProfile();
    });
    window.addEventListener('crm:chat-app-mode', () => { void syncProfileChatAppMode(); });
    window.addEventListener('rolePreviewChanged', () => {
        if (profileData && isOwnProfile) renderProfile();
    });
    window.addEventListener('crm:tasks-updated', (event) => {
        const detail = event?.detail || {};
        const localOrigin = window.TaskUiShared?.TaskMutationSync?.originId?.();
        if (detail.originId ? detail.originId === localOrigin : detail.source === 'profile_my_cabinet') return;
        if (!profileData || !isOwnProfile || !isProfileTaskProjectionTab(activeTab)) return;
        window.clearTimeout(profileTaskProjectionRefreshTimer);
        profileTaskProjectionRefreshTimer = window.setTimeout(() => {
            refreshMyCabinetTab({ silent: false }).catch(error => {
                console.warn('Profile task projection refresh failed', error);
            });
        }, 300);
    });
    window.addEventListener('task-ai-draft-bundle-committed', (event) => {
        if (!profileData || !isOwnProfile || !isProfileTaskProjectionTab(activeTab)) return;
        const taskIds = Array.isArray(event?.detail?.taskIds) ? event.detail.taskIds : [];
        taskIds.forEach(taskId => notifyTaskWidgetsChanged({ action: 'create', taskId }));
        refreshMyCabinetTab({ silent: false, force: true }).catch(error => {
            console.warn('Profile AI bundle refresh failed', error);
        });
    });
}

document.addEventListener('DOMContentLoaded', initProfilePage);
