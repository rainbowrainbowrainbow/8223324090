/**
 * hr-page.js — HR module frontend (v30.7)
 *
 * Grouped sections: company pulse, people, structure, salary/KPI, temporary leftovers.
 * API: /api/hr/*
 */

// ==========================================
// CONSTANTS
// ==========================================

const ROLE_LABELS = {
    creator: 'Творець', director: 'Директор', vice_director: 'Зам. директора',
    senior_manager: 'Старший менеджер', manager: 'Менеджер',
    accountant: 'Бухгалтер', art_director: 'Арт-директор', marketer: 'Маркетолог',
    it_specialist: 'IT-спеціаліст', hr: 'HR', hr_manager: 'HR',
    admin: 'Адмін', security: 'Охорона',
    senior_instructor: 'Адміністратор ігрових зон', instructor: 'Інструктор батутів',
    trampoline_instructor: 'Інструктор батутів',
    head_chef: 'Кухар', head_cook: 'Кухар', cook: 'Кухар',
    head_pastry: 'Шеф-кондитер', pastry_chef: 'Шеф-кондитер', confectioner: 'Кондитер',
    animator: 'Аніматор', host: 'Ведуча', technician: 'Технічний директор',
    reception: 'Рецепція', barista: 'Бариста', bartender: 'Бариста',
    waiter: 'Офіціант', wardrobe: 'Гардеробник',
    cleaning: 'Прибиральник', cleaner: 'Прибиральник', maintenance: 'Технічний директор',
    pizzaiolo: 'Кухар піци',
    dishwasher: 'Посудомийник', intern: 'Стажер'
};

const STATUS_LABELS = {
    present: 'На роботі', late: 'Запізнився', absent: 'Відсутній',
    clocked_in: 'На роботі', early_leave: 'Пішов раніше', no_show: 'Не з\'явився',
    sick: 'Лікарняний', vacation: 'Відпустка', day_off: 'Вихідний',
    auto_closed: 'Авто-закрито', unscheduled: 'Без розкладу'
};

const DAYS_UK = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const MONTHS_UK = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня',
    'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
const MONTHS_SHORT = ['Січ', 'Лют', 'Бер', 'Кві', 'Тра', 'Чер', 'Лип', 'Сер', 'Вер', 'Жов', 'Лис', 'Гру'];
const HR_ATTENDANCE_GRACE_MINUTES = Object.freeze({ late: 5, overtime: 15 });
const HR_POOL_LABELS = {
    core: 'Основна команда',
    reserve: 'Резерв',
    blacklisted: 'Чорний список'
};

const STAFF_RATE_UNIT_LABELS = {
    hour: 'За годину',
    day: 'За день',
    month: 'За місяць'
};

const STAFF_SHIFT_PREFERENCE_DAY_TYPES = [
    { key: 'weekday', label: 'Будні' },
    { key: 'weekend', label: 'Вихідні' }
];

const STAFF_SHIFT_PREFERENCE_DEFAULTS = {
    default: {
        weekday: { startTime: '10:00', endTime: '20:00' },
        weekend: { startTime: '10:00', endTime: '20:00' }
    },
    animator: {
        weekday: { startTime: '12:00', endTime: '20:00' },
        weekend: { startTime: '10:00', endTime: '20:00' }
    },
    instructor: {
        weekday: { startTime: '11:00', endTime: '20:00' },
        weekend: { startTime: '09:00', endTime: '20:00' }
    },
    trampoline_instructor: {
        weekday: { startTime: '11:00', endTime: '20:00' },
        weekend: { startTime: '09:00', endTime: '20:00' }
    },
    senior_instructor: {
        weekday: { startTime: '11:00', endTime: '20:00' },
        weekend: { startTime: '09:00', endTime: '20:00' }
    }
};

const STAFF_DOCUMENT_TYPE_LABELS = {
    passport: 'Паспорт',
    tax_id: 'ІПН',
    contract: 'Договір',
    medical_book: 'Медкнижка',
    certificate: 'Сертифікат',
    training: 'Навчання',
    other: 'Інше'
};

const STAFF_DOCUMENT_STATUS_LABELS = {
    active: 'Активний',
    archived: 'В архіві',
    expired: 'Прострочений',
    revoked: 'Відкликаний'
};

const STAFF_MEDICAL_BOOK_STATUS_LABELS = {
    active: 'Активна',
    expired: 'Прострочена',
    revoked: 'Відкликана'
};
const STAFF_RESOURCE_KIND_LABELS = {
    warehouse_stock: 'Склад',
    costume: 'Костюм',
    custom: 'Ручний ресурс'
};

const STAFF_RESOURCE_STATUS_LABELS = {
    issued: 'Видано',
    returned: 'Повернуто',
    lost: 'Втрачено',
    written_off: 'Списано'
};

const STAFF_ROLE_STATUS_LABELS = {
    active: 'Активна',
    inactive: 'Неактивна',
    suspended: 'Призупинена'
};

const STAFF_ROLE_ADMISSION_LABELS = {
    pending: 'Очікує допуск',
    approved: 'Допущено',
    blocked: 'Заблоковано'
};

const STAFF_ROLE_INTERNSHIP_LABELS = {
    none: 'Без стажування',
    in_progress: 'Стажування',
    completed: 'Завершено'
};

const STAFF_OFFBOARDING_ACCOUNT_LABELS = {
    none: 'Акаунт не змінювався',
    review: 'Потрібна ручна перевірка акаунту',
    disable: 'Автоматична деактивація активних CRM-акаунтів'
};

const STAFF_OFFBOARDING_DOC_SOURCE_LABELS = {
    document: 'Документ',
    certification: 'Сертифікація'
};

const STAFF_DEPARTMENT_LABELS = {
    animators: 'Аніматори',
    trampoline: 'Батутисти',
    admin: 'Адміністрація',
    cafe: 'Кафе',
    kitchen: 'Кухня',
    tech: 'Технічний відділ',
    cleaning: 'Прибирання',
    security: 'Охорона'
};

const STAFF_DISPLAY_GROUP_LABELS = {
    animators: 'Аніматори',
    trampoline: 'Батутисти',
    reception: 'Рецепшен',
    admin: 'Адміністрація',
    cafe: 'Кафе',
    tech: 'Технічний відділ',
    cleaning: 'Прибирання',
    ungrouped: 'Без групи'
};
const STAFF_DISPLAY_GROUP_ORDER = ['animators', 'trampoline', 'reception', 'admin', 'cafe', 'tech', 'cleaning', 'ungrouped'];
const COMPANY_STRUCTURE_DEFAULT_DISPLAY_GROUPS = {
    director: 'admin',
    deputy_director: 'admin',
    top_manager: 'admin',
    managers: 'reception',
    hr: 'admin',
    accountant: 'admin',
    art_director: 'admin',
    admins: 'admin',
    marketer: 'admin',
    it_specialist: 'tech',
    senior_trampoline: 'trampoline',
    trampoline_instructors: 'trampoline',
    animators: 'animators',
    waiters: 'cafe',
    barista: 'cafe',
    reception: 'reception',
    chef: 'cafe',
    cooks: 'cafe',
    dishwash: 'cafe',
    pastry_chef: 'cafe',
    pastry_team: 'cafe',
    pastry_wash: 'cafe',
    technical_staff: 'tech',
    wardrobe: 'cleaning',
    cleaning: 'cleaning',
    facilities: 'tech'
};

function hrPulseSwitcher() {
    return typeof window !== 'undefined' ? window.HrPulseSwitcher : null;
}

function hrPulseNavItems() {
    const switcher = hrPulseSwitcher();
    if (!switcher || typeof switcher.items !== 'function') return [];
    return switcher.items({ user: getHrCurrentUser() }).map(item => ({
        ...item,
        href: item.hrHref || ''
    }));
}

function renderHrPulseNavButton(item) {
    const switcher = hrPulseSwitcher();
    if (!switcher || typeof switcher.renderTab !== 'function') return '';
    const visualDetails = item.bucket ? HR_PEOPLE_NAV_DETAILS[item.bucket] : null;
    return switcher.renderTab({ ...visualDetails, ...item }, {
        tag: 'button',
        className: 'hr-tab hr-pulse-card ui-tab-card',
        classPrefix: 'hr-pulse-card',
        attrs: pulseItem => ({
            'data-nav-id': pulseItem.id,
            'data-tab': pulseItem.tab || pulseItem.id,
            'data-bucket': pulseItem.bucket || '',
            'data-href': pulseItem.href || ''
        }),
        titleTrailing: pulseItem => pulseItem.bucket
            ? `<span class="hr-nav-count hidden" data-nav-count="${escapeHtml(pulseItem.bucket)}">0</span>`
            : ''
    });
}

const HR_PEOPLE_NAV_DETAILS = Object.freeze({
    workers: Object.freeze({ subtitle: 'Основна команда', icon: 'users', tone: 'people' }),
    interns: Object.freeze({ subtitle: 'Навчання та адаптація', icon: 'graduation', tone: 'people' }),
    blacklist: Object.freeze({ subtitle: 'Обмежений доступ', icon: 'shield', tone: 'people' }),
    reserve: Object.freeze({ subtitle: 'Кадровий резерв', icon: 'reserve', tone: 'people' }),
    dismissed: Object.freeze({ subtitle: 'Завершили співпрацю', icon: 'archive', tone: 'people' })
});
const HR_NAV_GROUPS = [
    {
        id: 'pulse',
        label: 'Пульс компанії',
        items: hrPulseNavItems
    },
    {
        id: 'people',
        label: 'Команда',
        items: [
            { id: 'workers', label: 'Працівники', tab: 'team', bucket: 'workers', visible: () => canSeeHrTeamBucket('workers') },
            { id: 'interns', label: 'Стажери', tab: 'team', bucket: 'interns', visible: () => canSeeHrTeamBucket('interns') },
            { id: 'blacklist', label: 'Чорний список', tab: 'team', bucket: 'blacklist', visible: () => canSeeHrTeamBucket('blacklist') },
            { id: 'reserve', label: 'Резерв', tab: 'team', bucket: 'reserve', visible: () => canSeeHrTeamBucket('reserve') },
            { id: 'dismissed', label: 'Архів', tab: 'team', bucket: 'dismissed', visible: () => canSeeHrTeamBucket('dismissed') }
        ]
    },
    {
        id: 'structure',
        label: 'Структура компанії',
        items: [
            { id: 'structure', label: 'Структура' },
            { id: 'professions', label: 'Професії' },
            { id: 'checklists', label: 'Чеклисти' },
            { id: 'accounts', label: 'Акаунти', visible: () => canManageAccountSecurity() }
        ]
    },
    {
        id: 'payroll',
        label: 'ЗП та KPI',
        items: [
            { id: 'salary', label: 'Зарплата', visible: () => canViewPayrollWorkspace() },
            { id: 'zrs', label: 'ЗРС', visible: () => canViewPayrollWorkspace() },
            { id: 'kpi', label: 'KPI', visible: () => canViewPayrollWorkspace() },
            { id: 'profiles', label: 'Профілі', visible: () => canViewPayrollWorkspace() }
        ]
    },
    {
        id: 'other',
        label: 'Вакансії',
        note: 'найм, відгуки, співбесіди, шаблони платформ',
        items: [
            { id: 'vacancies', label: 'Вакансії' }
        ]
    }
];

const HR_STRUCTURE_WORKSPACE_TABS = new Set(['structure', 'professions', 'checklists', 'accounts']);
const HR_PAYROLL_WORKSPACE_TABS = new Set(['salary', 'zrs', 'kpi', 'profiles']);
const HR_OTHER_WORKSPACE_TABS = new Set(['vacancies']);
const HR_PULSE_WORKSPACE_TABS = new Set(['today', 'schedule', 'reports']);
const HR_PEOPLE_WORKSPACE_TABS = new Set(['team']);
const HR_TAB_CAPABILITIES = Object.freeze({
    today: 'hr.today.view',
    schedule: 'hr.schedule.view',
    reports: 'hr.reports.view',
    team: 'hr.staff.view',
    structure: 'hr.staff.view',
    professions: 'hr.staff.view',
    checklists: 'hr.staff.view',
    vacancies: 'hr.staff.view',
    salary: 'hr.payroll.view',
    profiles: 'hr.payroll.view',
    zrs: 'hr.payroll.view',
    kpi: 'hr.payroll.view'
});
const HR_TAB_FALLBACK_ORDER = Object.freeze([
    'today', 'schedule', 'team', 'structure', 'professions', 'checklists',
    'reports', 'salary', 'profiles', 'zrs', 'kpi', 'vacancies', 'accounts'
]);

const HR_TAB_ALIASES = {
    other: { tab: 'vacancies' },
    payroll: { tab: 'salary' },
    workers: { tab: 'team', bucket: 'workers' },
    rating: { tab: 'kpi' },
    ratings: { tab: 'kpi' },
    leaves: { tab: 'schedule' },
    reserve: { tab: 'team', bucket: 'reserve' },
    blacklist: { tab: 'team', bucket: 'blacklist' },
    dismissed: { tab: 'team', bucket: 'dismissed' },
    fired: { tab: 'team', bucket: 'dismissed' },
    terminated: { tab: 'team', bucket: 'dismissed' },
    interns: { tab: 'team', bucket: 'interns' },
    'ai-team': { tab: 'today' }
};

const PEOPLE_BUCKETS = [
    {
        id: 'workers',
        title: 'Працівники',
        note: 'Основна команда без стажерів'
    },
    {
        id: 'interns',
        title: 'Стажери',
        note: 'Активні стажери та працівники у навчальному статусі'
    },
    {
        id: 'blacklist',
        title: 'Чорний список',
        note: 'Сервісний список із причинами та діями повернення'
    },
    {
        id: 'reserve',
        title: 'Резерв',
        note: 'Кандидати та працівники резервного пулу'
    },
    {
        id: 'dismissed',
        title: 'Архів',
        note: 'Працівники, з якими завершили співпрацю'
    }
];

const HR_TEAM_MOVE_TARGETS = [
    {
        id: 'workers',
        label: 'Працівники',
        hint: 'Основна команда. Якщо це стажер, треба вибрати нову основну професію.'
    },
    {
        id: 'interns',
        label: 'Стажери',
        hint: 'Профіль стане стажером, а попередня професія збережеться як додаткова.'
    },
    {
        id: 'reserve',
        label: 'Резерв',
        hint: 'Заплановані виходи від сьогодні без відміток відвідування й погоджених умов фрілансу буде прибрано.'
    },
    {
        id: 'blacklist',
        label: 'Чорний список',
        hint: 'Заплановані виходи від сьогодні без відміток відвідування й погоджених умов фрілансу буде прибрано.'
    },
    {
        id: 'dismissed',
        label: 'Завершити співпрацю',
        hint: 'Відкриється форма завершення співпраці з перевіркою наслідків і підтвердженням.'
    }
];

function getHrCurrentUser() {
    try {
        return typeof AppState !== 'undefined' ? AppState.currentUser : null;
    } catch {
        return null;
    }
}

function canUseHrCapability(capability, user = getHrCurrentUser()) {
    if (typeof resolveCapability === 'function') return resolveCapability(user, capability, { type: 'action' }).allowed === true;
    return typeof canAccess === 'function' && canAccess(capability) === true;
}

// AC-12: the domain right alone gates HR report export (no global export_data).
function canExportHrReports() {
    return canUseHrCapability('hr.reports.export');
}

// R-09: say why export is off instead of one generic hint for every case.
function reportExportUnavailableReason(state = reportState) {
    if (!state) return 'Експорт стане доступним після завантаження звіту';
    if (state.exportBlocked) return 'У кабінеті Парку експорт вимкнено: звіт доступний лише для перегляду';
    if (state.loadState === 'loading') return 'Зачекайте: звіт ще завантажується';
    if (state.loadState === 'empty') return 'За цей період немає даних для експорту';
    if (state.loadState === 'restricted') return 'Немає доступу до цього звіту, тому експорт вимкнено';
    if (state.loadState === 'error') return 'Звіт не завантажився. Оновіть його, щоб експортувати';
    return 'Експорт стане доступним після завантаження звіту';
}

function setReportExportAvailability(enabled = false) {
    const reportExport = document.getElementById('reportExport');
    if (!reportExport) return;
    // R-10: no right to export for this business (the Park read) → no button at all.
    reportExport.hidden = !canExportHrReports() || reportState?.exportBlocked === true;
    reportExport.disabled = reportExport.hidden || enabled !== true;
    reportExport.setAttribute('aria-disabled', reportExport.disabled ? 'true' : 'false');
    reportExport.title = !reportExport.hidden && enabled !== true ? reportExportUnavailableReason() : '';
}

function canViewPayrollWorkspace() {
    return canUseHrCapability('hr.payroll.view');
}

function canManageHrSchedule() {
    return canUseHrCapability('hr.schedule.manage');
}

function canViewHrTab(target) {
    if (target === 'accounts') return canManageAccountSecurity();
    const capability = HR_TAB_CAPABILITIES[target];
    return Boolean(capability && canUseHrCapability(capability));
}

function firstAllowedHrTab() {
    return HR_TAB_FALLBACK_ORDER.find(target => canViewHrTab(target) && document.getElementById(`tab-${target}`)) || null;
}

function canManageZrsAdjustments() {
    return canUseHrCapability('hr.payroll.manage') && hrCanUsePayrollAction('manage_payroll_accrual');
}

function getHrTeamBucketAccess() {
    return typeof window !== 'undefined' ? window.HrTeamBucketAccess : null;
}

function canSeeHrTeamBucket(bucketId, user = getHrCurrentUser()) {
    // AC-25: the server drops blacklisted rows without hr.staff.blacklist.view; the UI follows it.
    if (bucketId === 'blacklist' && !canUseHrCapability('hr.staff.blacklist.view', user)) return false;
    const access = getHrTeamBucketAccess();
    if (access && typeof access.canSeeBucket === 'function') {
        return access.canSeeBucket(bucketId, user) !== false;
    }
    return PEOPLE_BUCKETS.some(bucket => bucket.id === bucketId);
}

function canManageHrTeamBucketVisibility(user = getHrCurrentUser()) {
    const access = getHrTeamBucketAccess();
    return Boolean(access && typeof access.canManage === 'function' && access.canManage(user));
}

function visiblePeopleBuckets(user = getHrCurrentUser()) {
    return PEOPLE_BUCKETS.filter(bucket => canSeeHrTeamBucket(bucket.id, user));
}

function firstVisiblePeopleBucketId(user = getHrCurrentUser()) {
    return visiblePeopleBuckets(user)[0]?.id || 'workers';
}

function normalizeVisiblePeopleBucket(bucketId, user = getHrCurrentUser()) {
    const requested = String(bucketId || '').trim();
    if (requested && canSeeHrTeamBucket(requested, user)) return requested;
    return firstVisiblePeopleBucketId(user);
}

function peopleBucketById(bucketId) {
    return PEOPLE_BUCKETS.find(bucket => bucket.id === bucketId) || null;
}

function peopleBucketTitle(bucketId) {
    return peopleBucketById(bucketId)?.title || bucketId || 'Команда';
}

// ==========================================
// STATE
// ==========================================

let canManage = false;
let todayData = null;
let todayRequestSeq = 0;
const todayClockPending = new Set();
let todayFilters = { query: '', department: 'all', reviewOnly: false };
let todayReviewDate = '';
let todayCorrection = null;
let todayActiveMetric = null;
let todayPendingMetric = null;
let todayBoardTab = '';
let todayUnscheduledExpanded = false;
let todayFiltersPanelOpen = false;
let todayUnclosedPrevious = { key: '', date: '', loadedAt: 0, items: [] };
const payrollViewState = {
    salary: { allRows: [], query: '', department: 'all', expandedGroups: new Set() },
    kpi: { allRows: [], query: '', department: 'all', expandedGroups: new Set() }
};
const payrollProfilesState = {
    profiles: [],
    staff: [],
    selectedProfileId: null,
    loading: false,
    loadStatus: 'idle',
    loadError: '',
    requestSeq: 0,
    context: null,
    query: '',
    profession: 'all',
    kind: 'all',
    status: 'all',
    usage: 'all',
    readiness: 'all',
    compare: null,
    pendingVersionDraft: null
};
let staffDisplayGroupsContract = [];
let todayDisplayGroups = [];
let scheduleWeekStart = null;
let scheduleView = 'week'; // week | month
let scheduleShifts = [];
let scheduleStaff = [];
let shiftTemplates = [];
let editingShift = null; // { staffId, date, existing? }
let pollTimer = null;
let hrProfessions = [];
let professionCatalogStructureNodes = [];
let professionCatalogInventory = null;
let professionCatalogAccess = null;
let professionCatalogLoadState = 'idle';
let professionCatalogRequestSeq = 0;
let professionCatalogPending = null;
let professionReadContext = null;
let professionCatalogLoadError = '';
let reportRequestSeq = 0;
let reportContextKey = '';
// Set only while the first business profile is still hydrating: what the server
// answers for (user, rights, session, business, scope). See reportRequestIdentity().
let reportRequestKey = '';
// Context of the report reload started by an event in the current task (R-14 dedupe).
let reportEventReloadKey = '';
let reportRows = [];
let reportSort = { key: 'staff_name', direction: 1 };
let reportDetailsOpener = null;
let reportState = {
    loadState: 'idle',
    month: '',
    error: '',
    exportReady: false
};
let professionWorkspaceRequestSeq = 0;
let professionWorkspaceState = {
    open: false,
    loadState: 'idle',
    data: null,
    tab: 'main',
    isNew: false,
    returnContext: null,
    error: ''
};
const professionConditionRowStates = new Map();
const professionConditionSavePromises = new Map();
const professionWorkspacePeopleFilters = { query: '', status: 'all' };
const professionCatalogFilters = {
    query: '',
    status: 'active',
    department: 'all',
    structureNode: 'all',
    staff: 'all',
    checklist: 'all'
};
let professionChecklistDashboardRequestSeq = 0;
let professionChecklistDashboardContext = null;
let professionChecklistDashboardScope = null;
let professionChecklistDashboardSearchTimer = null;
let professionChecklistDashboardState = {
    loadState: 'idle',
    data: null,
    error: ''
};
const professionChecklistDashboardFilters = {
    search: '',
    professionKey: '',
    department: '',
    status: '',
    staffId: ''
};
let professionChecklistShowArchived = false;
let professionChecklistMutationPromise = null;
const professionChecklistPendingControls = new WeakMap();
const professionChecklistDrafts = new Map();
let professionChecklistDraftOwner = null;
let activePeopleBucket = null;
let pendingPeopleBucket = null;
let draggedTeamStaffId = null;
let staffFoundationLoadSeq = 0;
let staffWorkspaceSectionLoadSeq = new Map();
let staffOffboardingLoadSeq = 0;
let staffResourceOptionsLoadSeq = 0;
let staffRoleAssignmentsLoadSeq = 0;
let staffPayrollProfilesLoadSeq = 0;
let staffPayrollProfilePreviewSeq = 0;
let staffPayrollProfileState = {
    staffId: null,
    profiles: [],
    assignments: [],
    history: null,
    preview: null,
    error: ''
};
let staffShiftPreferencesLoadSeq = 0;
let staffShiftPreferencesByStaffId = new Map();
let staffOffboardingReadiness = null;
let staffOffboardingLifecycle = null;
let staffOffboardingSchedulePreview = null;
let staffOffboardingCompleted = null;
let staffLifecycleLoadSeq = 0;
let staffProfileHistoryLoadSeq = 0;
let staffEditOpenSeq = 0;
let staffProfileRevision = null;
let hrRealtimeRefreshTimer = null;
let hrRealtimeSubscribedDate = null;

// ==========================================
// HELPERS
// ==========================================


function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeJsString(value) {
    return String(value ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\r/g, '')
        .replace(/\n/g, '\\n');
}

function normalizeProfessionKey(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '_')
        .replace(/[^a-z0-9_:-]/g, '')
        .slice(0, 64);
}

function normalizeProfessionList(value, exclude = []) {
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
    const blocked = new Set(exclude.map(normalizeProfessionKey).filter(Boolean));
    const seen = new Set();
    const result = [];
    source.forEach(item => {
        const key = normalizeProfessionKey(item);
        if (!key || blocked.has(key) || seen.has(key)) return;
        seen.add(key);
        result.push(key);
    });
    return result;
}

function professionTitle(key) {
    const normalized = normalizeProfessionKey(key);
    const profession = hrProfessions.find(item => normalizeProfessionKey(item.key) === normalized);
    return professionDisplayTitle(normalized, profession?.title);
}

function professionDisplayTitle(key, title) {
    if (key === 'pizzaiolo' && ['піцайоло', 'піцейола', 'pizzaiolo'].includes(String(title || '').trim().toLowerCase())) {
        return ROLE_LABELS.pizzaiolo;
    }
    return title || ROLE_LABELS[key] || key;
}

function staffSecondaryProfessions(staff = {}) {
    return normalizeProfessionList(staff.secondary_professions || staff.secondaryProfessions, [staff.role_type]);
}

function staffProfessionKeys(staff = {}) {
    return normalizeProfessionList([
        staff.role_type,
        ...staffSecondaryProfessions(staff)
    ]);
}

function staffHasProfession(staff = {}, key = '') {
    const normalized = normalizeProfessionKey(key);
    if (!normalized) return true;
    return normalizeProfessionKey(staff.role_type) === normalized || staffSecondaryProfessions(staff).includes(normalized);
}

function staffProfessionOptions(staff = {}, current = '') {
    const selected = normalizeProfessionKey(current);
    const keys = normalizeProfessionList([
        staff.role_type,
        ...staffSecondaryProfessions(staff),
        selected
    ]);
    return keys.map(key => ({
        value: key,
        label: professionTitle(key),
        selected: selected ? key === selected : key === normalizeProfessionKey(staff.role_type)
    }));
}

function normalizeSearchText(value) {
    return String(value || '')
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/['`\u2019\u02bc]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

const APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLES = Object.freeze([
    'Керівництво',
    'Адміністративно-операційний відділ',
    'Відділ продажів / CRM',
    'Арт-відділ',
    'Ігрові зони',
    'Кухня',
    'Кондитерський цех',
    'Технічний відділ',
    'Бухгалтерія',
    'HR',
    'Маркетинг',
    'IT'
]);

const APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLE_KEYS = Object.freeze(
    APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLES.map(normalizeSearchText)
);

const APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLE_SET = new Set(
    APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLE_KEYS
);

function approvedCompanyStructureSubdivisionOrder(node = {}) {
    const title = normalizeSearchText(node.title || node.label || node.name);
    const index = APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLE_KEYS.indexOf(title);
    return index >= 0 ? index : APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLE_KEYS.length;
}

function sortApprovedCompanyStructureSubdivisionNodes(nodes = []) {
    return [...(nodes || [])].sort((a, b) => {
        const approvedDelta = approvedCompanyStructureSubdivisionOrder(a) - approvedCompanyStructureSubdivisionOrder(b);
        if (approvedDelta) return approvedDelta;
        return (Number(a?.order) || 0) - (Number(b?.order) || 0)
            || String(a?.title || '').localeCompare(String(b?.title || ''), 'uk');
    });
}

function companyStructureNodeIsArchivedOrInactive(node = {}) {
    return node.archived === true
        || node.is_archived === true
        || node.isArchived === true
        || node.active === false
        || node.is_active === false
        || node.isActive === false
        || Boolean(node.archived_at || node.archivedAt);
}

function isApprovedCompanyStructureSubdivisionNode(node = {}) {
    const title = normalizeSearchText(node.title || node.label || node.name);
    return Boolean(
        title
        && APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLE_SET.has(title)
        && !companyStructureNodeIsArchivedOrInactive(node)
    );
}

function visibleCompanyStructureSubdivisionNodes(nodes = []) {
    const seenTitles = new Set();
    return sortApprovedCompanyStructureSubdivisionNodes((Array.isArray(nodes) ? nodes : [])
        .filter(isApprovedCompanyStructureSubdivisionNode)
        .filter(node => {
            const title = normalizeSearchText(node.title || node.label || node.name);
            if (!title || seenTitles.has(title)) return false;
            seenTitles.add(title);
            return true;
        }));
}

function normalizeDepartmentKey(value) {
    const normalized = String(value || '').trim().toLowerCase().replace(/\s+/g, '_');
    return normalized ? normalized.slice(0, 80) : 'none';
}

function normalizeStaffDisplayGroupKey(value) {
    const key = String(value || '').trim().toLowerCase().replace(/\s+/g, '_');
    return STAFF_DISPLAY_GROUP_ORDER.includes(key) ? key : '';
}

function normalizeStaffDisplayGroups(groups = []) {
    if (!Array.isArray(groups)) return [];
    return groups
        .map((group, index) => {
            const source = group && typeof group === 'object' ? group : {};
            const key = normalizeStaffDisplayGroupKey(source.key || source.value || source.id);
            if (!key) return null;
            return {
                key,
                label: String(source.label || source.name || STAFF_DISPLAY_GROUP_LABELS[key] || key).trim(),
                order: Number.isFinite(Number(source.order)) ? Number(source.order) : index
            };
        })
        .filter(Boolean)
        .sort((a, b) => a.order - b.order || STAFF_DISPLAY_GROUP_ORDER.indexOf(a.key) - STAFF_DISPLAY_GROUP_ORDER.indexOf(b.key));
}

function setStaffDisplayGroupsContract(groups = [], options = {}) {
    const normalized = normalizeStaffDisplayGroups(groups);
    if (normalized.length || options.clear) {
        staffDisplayGroupsContract = normalized;
        todayDisplayGroups = normalized;
    }
    return staffDisplayGroupsContract;
}

function activeStaffDisplayGroups(groups = staffDisplayGroupsContract) {
    const normalized = normalizeStaffDisplayGroups(groups);
    if (normalized.length) return normalized;
    if (staffDisplayGroupsContract.length) return staffDisplayGroupsContract;
    return STAFF_DISPLAY_GROUP_ORDER.map((key, index) => ({
        key,
        label: STAFF_DISPLAY_GROUP_LABELS[key] || key,
        order: index
    }));
}

function staffDisplayGroupLabel(key, groups = staffDisplayGroupsContract) {
    const normalized = normalizeStaffDisplayGroupKey(key);
    const apiGroup = activeStaffDisplayGroups(groups).find(group => group.key === normalized);
    return apiGroup?.label || STAFF_DISPLAY_GROUP_LABELS[normalized] || normalized || '';
}

function departmentLabel(value) {
    const raw = String(value || '').trim();
    if (!raw) return 'Без відділу';
    const key = normalizeDepartmentKey(raw);
    if (STAFF_DEPARTMENT_LABELS[key]) return STAFF_DEPARTMENT_LABELS[key];
    return raw
        .split(/[_-]+/)
        .filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

function companyStructureApprovedFallbackNode(nodeId = '') {
    const selected = String(nodeId || '').trim();
    if (!selected) return null;
    const fromLoaded = companyStructureNodeById(selected);
    if (fromLoaded && isApprovedCompanyStructureSubdivisionNode(fromLoaded)) return fromLoaded;
    return DEFAULT_COMPANY_STRUCTURE_NODES.find(node => String(node.id || '') === selected) || null;
}

function staffCardApprovedCompanyStructureSelectNodes() {
    const byTitle = new Map();
    visibleCompanyStructureSubdivisionNodes(DEFAULT_COMPANY_STRUCTURE_NODES)
        .forEach(node => {
            const title = normalizeSearchText(node.title || node.label || node.name);
            if (title) byTitle.set(title, node);
        });
    visibleCompanyStructureSubdivisionNodes(companyStructureNodes || [])
        .forEach(node => {
            const title = normalizeSearchText(node.title || node.label || node.name);
            if (!title || !APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLE_SET.has(title)) return;
            const fallback = byTitle.get(title) || {};
            byTitle.set(title, {
                ...fallback,
                ...node,
                title: node.title || fallback.title,
                meta: node.meta ?? fallback.meta ?? null
            });
        });
    return APPROVED_COMPANY_STRUCTURE_SUBDIVISION_TITLE_KEYS
        .map(title => byTitle.get(title))
        .filter(Boolean);
}

function staffCardCompanyStructureSelectNodes(current = '') {
    const selected = String(current || '').trim();
    const candidates = [...staffCardApprovedCompanyStructureSelectNodes()];
    const currentNode = companyStructureApprovedFallbackNode(selected);
    if (currentNode && !candidates.some(node => String(node.id || '') === selected)) {
        candidates.push(currentNode);
    }
    const seenIds = new Set();
    const seenTitles = new Set();
    return sortApprovedCompanyStructureSubdivisionNodes(candidates.filter(node => {
        const id = String(node.id || '').trim();
        const title = normalizeSearchText(node.title || node.label || node.name);
        if (!id || !title) return false;
        if (seenIds.has(id) || seenTitles.has(title)) return false;
        seenIds.add(id);
        seenTitles.add(title);
        return true;
    }));
}

function companyStructureSelectOptions(current = '') {
    const selected = String(current || '').trim();
    const visibleNodes = staffCardCompanyStructureSelectNodes(selected);
    const options = visibleNodes.map(node => ({
        value: node.id,
        label: `${node.title}${node.meta ? ' - ' + node.meta : ''}`,
        selected: node.id === selected
    }));
    return [{ value: '', label: 'Без привʼязки', selected: !selected }, ...options];
}

function renderSelectOptions(options = [], selected = '') {
    const selectedValue = String(selected || '');
    return options.map(option => {
        const value = String(option.value ?? '');
        const isSelected = option.selected || value === selectedValue;
        return `<option value="${escapeHtml(value)}"${isSelected ? ' selected' : ''}>${escapeHtml(option.label ?? value)}</option>`;
    }).join('');
}

function companyStructureNodeTitle(nodeId = '') {
    const normalized = String(nodeId || '').trim();
    if (!normalized) return '';
    const node = companyStructureNodeById(normalized);
    return node?.title || normalized;
}

// The Park schedule projection of GET /api/hr/professions keeps only the
// snake_case `structure_node_id`, so catalog consumers must accept both forms.
function professionCatalogRowStructureNodeId(profession) {
    return profession?.structure_node_id || profession?.structureNodeId || null;
}

function professionStructureNodeId(professionKey = '') {
    const key = normalizeProfessionKey(professionKey);
    const profession = hrProfessions.find(item => normalizeProfessionKey(item.key) === key);
    return professionCatalogRowStructureNodeId(profession) || '';
}

function staffStructureNodeId(staff = {}) {
    return staff.company_structure_node_id || staff.companyStructureNodeId || professionStructureNodeId(staff.role_type);
}

function staffStructureNodeTitle(staff = {}) {
    return companyStructureNodeTitle(staffStructureNodeId(staff));
}

function staffProfessionRateRows(staff = {}) {
    return Array.isArray(staff.profession_rates || staff.professionRates)
        ? (staff.profession_rates || staff.professionRates)
        : [];
}

function normalizeStaffRateUnit(value) {
    const unit = String(value || '').trim().toLowerCase();
    if (['day', 'daily', 'per_day', 'per-day'].includes(unit)) return 'day';
    if (['month', 'monthly', 'per_month', 'per-month'].includes(unit)) return 'month';
    return 'hour';
}

function staffRateUnit(staff = {}) {
    return normalizeStaffRateUnit(staff.rate_unit || staff.rateUnit);
}

function currentEditRateUnit(staff = {}) {
    return normalizeStaffRateUnit(document.getElementById('editRateUnit')?.value || staffRateUnit(staff));
}

function staffRateUnitSuffix(unit = 'hour') {
    const normalized = normalizeStaffRateUnit(unit);
    if (normalized === 'day') return 'день';
    if (normalized === 'month') return 'міс';
    return 'год';
}

function formatStaffRate(rate, unit = 'hour') {
    return `${Number(rate || 0)} ₴/${staffRateUnitSuffix(unit)}`;
}

function staffProfessionRateMap(staff = {}) {
    const map = new Map();
    staffProfessionRateRows(staff).forEach(row => {
        const key = normalizeProfessionKey(row.profession_key || row.professionKey || row.key);
        const rate = Number(row.hourly_rate ?? row.hourlyRate ?? row.rate);
        if (key && Number.isFinite(rate) && rate > 0) map.set(key, rate);
    });
    return map;
}

function staffProfessionRateFor(staff = {}, professionKey = '') {
    const key = normalizeProfessionKey(professionKey);
    const override = staffProfessionRateMap(staff).get(key);
    return Number.isFinite(override) && override > 0 ? override : Number(staff.hourly_rate || 0);
}

function staffProfileCompleteness(staff = {}) {
    const checks = [
        staff.name,
        staff.role_type,
        staff.phone,
        staff.emergency_contact || staff.emergency_phone,
        staff.birth_date,
        staff.address,
        Number(staff.hourly_rate || 0) > 0 || staffProfessionRateRows(staff).length > 0
    ];
    const done = checks.filter(Boolean).length;
    return { done, total: checks.length, percent: Math.round((done / checks.length) * 100) };
}

function staffHasProfilePhoto(staff = {}) {
    return Boolean(String(staff.photo_url || staff.photoUrl || '').trim());
}

function staffHasFaceDescriptor(staff = {}) {
    return staffUiBoolean(staff.has_face_descriptor ?? staff.hasFaceDescriptor, false);
}

function staffHasCrmAccount(staff = {}) {
    return staffUiBoolean(staff.has_account ?? staff.hasAccount, false);
}

function staffHasStructureLink(staff = {}) {
    return Boolean(
        staff.company_structure_node_id ||
        staff.companyStructureNodeId ||
        staff.structure_node_id ||
        staff.structureNodeId ||
        staffStructureNodeTitle(staff)
    );
}

function syncStaffProfileHeaderName(value, staff = null) {
    const header = document.getElementById('editStaffHeaderName');
    if (header) header.textContent = String(value || '').trim() || 'ПІБ';
    const avatar = document.getElementById('editStaffHeaderAvatar');
    if (avatar && staff) {
        avatar.innerHTML = renderPersonAvatar(staff.profile_avatar_url || staff.photo_url, value);
    }
    const role = document.getElementById('editStaffHeaderRole');
    if (role && staff) role.textContent = staffTeamPrimaryProfessionLabel(staff);
}

function teamSearchHaystack(staff = {}) {
    const professionTexts = normalizeProfessionList([staff.role_type, ...staffSecondaryProfessions(staff)])
        .flatMap(key => [key, professionTitle(key)]);
    return normalizeSearchText([
        staff.name,
        staff.phone,
        staff.position,
        staff.department,
        staff.address,
        staff.telegram_username,
        staffStructureNodeTitle(staff),
        HR_POOL_LABELS[staffPoolStatus(staff)],
        ...professionTexts
    ].filter(Boolean).join(' '));
}

function staffPoolStatus(staff = {}) {
    return String(staff.hr_pool_status || staff.hrPoolStatus || 'core').trim().toLowerCase() || 'core';
}

function staffUiBoolean(value, fallback = false) {
    if (value === true || value === 1 || value === '1') return true;
    if (value === false || value === 0 || value === '0') return false;
    const text = String(value ?? '').trim().toLowerCase();
    if (['true', 'yes', 'y'].includes(text)) return true;
    if (['false', 'no', 'n'].includes(text)) return false;
    return fallback;
}

function staffUiDate(value) {
    if (!value) return '';
    if (value instanceof Date) return formatDate(value);
    const match = String(value).match(/^\d{4}-\d{2}-\d{2}/);
    return match ? match[0] : '';
}

function isHrScheduleableStaffForDate(staff = {}, date = '') {
    if (!staff) return false;
    if (!staffUiBoolean(staff.is_active ?? staff.isActive, true)) return false;
    if (staffPoolStatus(staff) !== 'core') return false;
    if (staffUiBoolean(staff.is_freelance ?? staff.isFreelance, false)) return false;
    const targetDate = staffUiDate(date) || todayStr();
    const terminationDate = staffUiDate(staff.termination_date || staff.terminationDate);
    if (terminationDate && targetDate && terminationDate <= targetDate) return false;
    return true;
}

function hrScheduleableStaffForUi(staffList = [], date = '') {
    return (Array.isArray(staffList) ? staffList : [])
        .filter(staff => isHrScheduleableStaffForDate(staff, date));
}

function hrScheduleableStaffErrorMessage(result = {}, fallback = 'Помилка') {
    const code = String(result?.code || '').trim();
    if (code === 'STAFF_INACTIVE') return 'Працівник неактивний і не може бути доданий в активний графік.';
    if (code === 'STAFF_BLACKLISTED') return 'Працівник у чорному списку і не може бути доданий в активний графік.';
    if (code === 'STAFF_NOT_CORE_POOL') return 'Працівник не в основній команді і не може бути доданий в активний графік.';
    if (code === 'STAFF_FREELANCE_NOT_ALLOWED') return 'Фріланс-працівник не може бути доданий без explicit режиму.';
    if (code === 'STAFF_TERMINATED') return 'Працівник звільнений на дату цієї зміни.';
    if (code === 'STAFF_NOT_SCHEDULEABLE') return 'Працівник не доступний для активного графіка на цю дату.';
    return result?.error || fallback;
}

async function refreshHrOperationalViews() {
    const jobs = [];
    if (!hasHrStaffScheduleModule() && scheduleWeekStart instanceof Date && !Number.isNaN(scheduleWeekStart.getTime())) {
        jobs.push(loadSchedule().catch(err => console.warn('refresh schedule after staff lifecycle failed', err)));
    }
    if (todayData) {
        jobs.push(loadToday().catch(err => console.warn('refresh today after staff lifecycle failed', err)));
    }
    await Promise.all(jobs);
}

window.addEventListener('staff-substitution:changed', () => {
    void refreshHrOperationalViews();
});

function isInternStaff(staff = {}) {
    return normalizeProfessionKey(staff.role_type) === 'intern' || staffSecondaryProfessions(staff).includes('intern');
}

function bucketForStaff(staff = {}) {
    if (staff.is_active === false) return 'dismissed';
    const pool = staffPoolStatus(staff);
    if (pool === 'blacklisted') return 'blacklist';
    if (pool === 'reserve') return 'reserve';
    return isInternStaff(staff) ? 'interns' : 'workers';
}

function isStaffInPeopleBucket(staff, bucketId) {
    return bucketForStaff(staff) === bucketId
        || (bucketId === 'blacklist' && staff.is_active === false
            && staffPoolStatus(staff) === 'blacklisted' && canSeeHrTeamBucket('dismissed'));
}

function monthOptionLabel(date) {
    return `${MONTHS_SHORT[date.getMonth()]} ${date.getFullYear()}`;
}

function professionOptionsFromCatalog(current = '') {
    const currentKey = normalizeProfessionKey(current);
    const active = hrProfessions.filter(item => item.is_active !== false || normalizeProfessionKey(item.key) === currentKey);
    const catalogOptions = active.map(item => ({
        value: item.key,
        label: `${item.title}${item.department ? ' · ' + item.department : ''}`
    }));
    const known = new Set(catalogOptions.map(item => item.value));
    if (currentKey && !known.has(currentKey)) {
        catalogOptions.push({ value: currentKey, label: ROLE_LABELS[currentKey] || currentKey });
    }
    return catalogOptions.sort((a, b) => a.label.localeCompare(b.label, 'uk'));
}

function renderProfessionChips(keys = []) {
    const normalized = normalizeProfessionList(keys);
    if (!normalized.length) return '';
    return `<div class="hr-secondary-profession-row">${normalized.map(key => `<span class="hr-secondary-profession-chip">${escapeHtml(professionTitle(key))}</span>`).join('')}</div>`;
}

function staffTeamPrimaryProfessionLabel(staff = {}) {
    const roleKey = normalizeProfessionKey(staff.role_type);
    const roleLabel = ROLE_LABELS[roleKey] || staff.role_type || '';
    return professionTitle(roleKey) || roleLabel || 'Професія не задана';
}

function staffTeamLegacyPositionMeta(staff = {}) {
    const position = String(staff.position || '').trim();
    if (!position) return '';
    return normalizeProfessionKey(staff.role_type) ? '' : position;
}

function staffTrainingReadiness(staff = {}) {
    const readiness = staff.training_readiness || staff.trainingReadiness || {};
    const total = Number(readiness.total || 0);
    const completed = Number(readiness.completed || 0);
    const percent = total ? Math.max(0, Math.min(100, Number(readiness.percent || Math.round((completed / total) * 100)))) : 0;
    return {
        ...readiness,
        total,
        completed,
        percent,
        professions: Array.isArray(readiness.professions) ? readiness.professions : []
    };
}

function trainingTone(percent, total = 0) {
    if (!total) return 'is-muted';
    if (percent >= 85) return 'is-ok';
    if (percent >= 45) return 'is-info';
    return 'is-warn';
}

function onboardingStatusLabel(status) {
    const labels = {
        not_started: 'не стартував',
        in_progress: 'у процесі',
        blocked: 'блок',
        ready: 'готовий',
        cancelled: 'скасовано',
        completed: 'завершено'
    };
    return labels[status] || labels.in_progress;
}

function formatDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getMonday(d) {
    const date = new Date(d);
    const day = date.getDay();
    const diff = date.getDate() - day + (day === 0 ? -6 : 1);
    date.setDate(diff);
    date.setHours(0, 0, 0, 0);
    return date;
}

function getWeekDates(monday) {
    const dates = [];
    for (let i = 0; i < 7; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        dates.push(d);
    }
    return dates;
}

function getMonthDates(year, month) {
    const dates = [];
    const d = new Date(year, month, 1);
    while (d.getMonth() === month) {
        dates.push(new Date(d));
        d.setDate(d.getDate() + 1);
    }
    return dates;
}

function todayStr() { return formatDate(new Date()); }

function fmtTime(t) {
    if (!t) return '';
    return String(t).substring(0, 5);
}

let hrKyivTimeFormatter;
let hrKyivBreakFormatter;

function fmtTimeFromISO(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return date.toLocaleTimeString('uk-UA');
    hrKyivTimeFormatter ??= new Intl.DateTimeFormat('uk-UA', {
        hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv'
    });
    return hrKyivTimeFormatter.format(date);
}

function formatTodayBreakInterval({ startedAt, endedAt }) {
    const start = new Date(startedAt);
    const end = new Date(endedAt);
    if (hrTodayKyivDate(start) === hrTodayKyivDate(end)) {
        return `${fmtTimeFromISO(start)}–${fmtTimeFromISO(end)}`;
    }
    hrKyivBreakFormatter ??= new Intl.DateTimeFormat('uk-UA', {
        timeZone: 'Europe/Kyiv', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
    });
    return `${hrKyivBreakFormatter.format(start)}–${hrKyivBreakFormatter.format(end)}`;
}

function fmtMinutes(min) {
    if (!min || min <= 0) return '';
    const h = Math.floor(min / 60);
    const m = min % 60;
    if (h === 0) return `${m}хв`;
    return m > 0 ? `${h}г ${m}хв` : `${h}г`;
}

function fmtMoney(n) {
    return new Intl.NumberFormat('uk-UA').format(n) + ' ₴';
}

function formatTodayDuration(minutes) {
    if (!Number.isSafeInteger(minutes) || minutes < 0) return '';
    const hours = Math.floor(minutes / 60);
    return hours ? `${hours} год ${String(minutes % 60).padStart(2, '0')} хв` : `${minutes} хв`;
}

// Г27: js/ui.js owns the one lateness text. hr.html always loads it first; harnesses that run
// this file alone fall back to the page's own duration text.
function hrLatenessText(minutes, options = {}) {
    if (typeof window.formatLatenessMinutes === 'function') return window.formatLatenessMinutes(minutes, options);
    const value = Math.round(Number(minutes));
    const text = value > 0 ? formatTodayDuration(value) : '';
    return text && options.plus ? `+${text}` : text;
}

function formatResumeFileSize(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} Б`;
    if (value < 1024 * 1024) return `${Math.round(value / 1024)} КБ`;
    return `${(value / 1024 / 1024).toFixed(1)} МБ`;
}

async function hrFetch(path, options = {}, legacyBody = undefined) {
    let allowForbiddenResponse = false;
    if (options && typeof options === 'object' && !(options instanceof String)) {
        allowForbiddenResponse = options.allowForbiddenResponse === true;
        if (Object.prototype.hasOwnProperty.call(options, 'allowForbiddenResponse')) {
            const { allowForbiddenResponse: _allowForbiddenResponse, ...cleanOptions } = options;
            options = cleanOptions;
        }
    }
    const isFormData = typeof FormData !== 'undefined' && options?.body instanceof FormData;
    const headers = isFormData ? {} : { 'Content-Type': 'application/json' };
    if (typeof options === 'string') {
        options = {
            method: options,
            body: legacyBody !== undefined ? JSON.stringify(legacyBody) : undefined
        };
    } else if (options && options.body && typeof options.body !== 'string' && !(typeof FormData !== 'undefined' && options.body instanceof FormData)) {
        options = { ...options, body: JSON.stringify(options.body) };
    }
    const request = { ...options, headers: { ...headers, ...(options.headers || {}) } };
    const resp = typeof apiFetchWithAuthRetry === 'function'
        ? await apiFetchWithAuthRetry(`/api/hr${path}`, request)
        : await fetch(`/api/hr${path}`, request);
    if (!resp) return null;
    if (resp.status === 401) {
        localStorage.removeItem('pzp_token');
        location.href = '/';
        return null;
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) return { ...data, success: false, status: resp.status, error: data.error || `HTTP ${resp.status}` };
    return data;
}

async function crmApiFetch(path, options = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (options && options.body && typeof options.body !== 'string') {
        options = { ...options, body: JSON.stringify(options.body) };
    }
    const request = { ...options, headers: { ...headers, ...(options.headers || {}) } };
    const resp = typeof apiFetchWithAuthRetry === 'function'
        ? await apiFetchWithAuthRetry(path, request)
        : await fetch(path, request);
    if (!resp) return null;
    if (resp.status === 401) {
        localStorage.removeItem('pzp_token');
        location.href = '/';
        return null;
    }
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) return { ...data, success: false, status: resp.status, error: data.error || `HTTP ${resp.status}` };
    return data;
}

async function confirmHrAction(message, options = {}) {
    if (typeof confirmModal === 'function') {
        return confirmModal(message, {
            type: options.type || 'warning',
            okText: options.okText || 'Підтвердити',
            cancelText: options.cancelText || 'Скасувати',
            initialFocus: options.initialFocus
        });
    }
    showNotification('Підтвердження дії недоступне. Оновіть сторінку і повторіть дію.', 'error');
    return false;
}

// ==========================================
// HR ATTENDANCE DOCUMENTS V27
// ==========================================

// ==========================================
// PAGE INIT
// ==========================================

async function initPage() {
    bindHrStaffCreation();
    bindHrStaffImport();
    try {
    initDarkMode();
    const user = await apiVerifyToken();
    if (!user) {
        if (typeof handleTransientAuthSessionBootstrap === 'function'
            && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload(), containerId: 'tab-today' })) {
            return;
        }
        window.location.href = '/';
        return;
    }

    const permissions = typeof hydrateActionPermissions === 'function'
        ? await hydrateActionPermissions(user)
        : null;
    if (!permissions) {
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        if (typeof renderPermissionBootstrapError === 'function') {
            renderPermissionBootstrapError({ containerId: 'tab-today', target: document.getElementById('tab-today'), retry: initPage });
        }
        return;
    }
    AppState.currentUser = user;
    const userEl = document.getElementById('currentUser');
    if (userEl) userEl.textContent = user.name;
    if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
    else if (typeof Sidebar !== 'undefined' && Sidebar.initUserCard) Sidebar.initUserCard();
    canManage = canUseHrCapability('hr.staff.manage', user);

    if (typeof bindLogoutButton === 'function') bindLogoutButton();

    bindHrNavClicks();
    initContextMenu();
    const initialTab = getInitialHrTab();
    await activateHrTab(initialTab, { updateHash: false });
    const organizationLink = document.getElementById('hrOrganizationMembersLink');
    if (organizationLink) organizationLink.hidden = !canOpenOrganizationSettings(user);
    if (new URLSearchParams(window.location.search).get('open') === 'organization-members' && canOpenOrganizationSettings(user)) {
        void openOrganizationSettings({ members: true });
    }
    await openStaffEditFromLocation();
    await syncProfessionWorkspaceFromLocation({ initial: true });
    window.addEventListener('hashchange', () => syncHrLocationState());
    initHrRealtime();
    startPolling();
    } catch (err) {
        if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
        if (typeof handleStandaloneInitError === 'function') {
            handleStandaloneInitError('hr', err, (failure) => {
                renderStandaloneFatalError({
                    moduleName: 'hr',
                    containerId: 'tab-today',
                    title: 'Не вдалося відкрити HR',
                    message: 'Авторизація пройшла, але ініціалізація HR-модуля впала.',
                    error: failure
                });
            });
        } else {
            console.error('HR initPage failed:', err);
        }
    }
}

function bindHrTabControls(target, panel) {
    if (panel.dataset.hrControlsBound === 'true') return;
    switch (target) {
        case 'salary':
            hydratePayrollExpandedGroups('salary');
            bindPayrollFilterControls('salary');
            document.getElementById('salaryMonth')?.addEventListener('change', () => {
                syncSalaryPeriodInputsToMonth();
                loadSalary();
            });
            document.getElementById('salaryDateFrom')?.addEventListener('change', applySalaryPeriodFilter);
            document.getElementById('salaryDateTo')?.addEventListener('change', applySalaryPeriodFilter);
            document.getElementById('btnApplySalaryPeriod')?.addEventListener('click', applySalaryPeriodFilter);
            document.getElementById('btnResetSalaryPeriod')?.addEventListener('click', () => {
                syncSalaryPeriodInputsToMonth();
                loadSalary();
            });
            document.getElementById('btnCommitSalary')?.addEventListener('click', () => window.commitSalaries?.());
            document.getElementById('btnRefreshSalaryReconciliation')?.addEventListener('click', refreshSalaryReconciliation);
            document.getElementById('btnLockSalaryPeriod')?.addEventListener('click', () => setSalaryPeriodLock(true));
            document.getElementById('btnUnlockSalaryPeriod')?.addEventListener('click', () => setSalaryPeriodLock(false));
            document.getElementById('btnReverseSalary')?.addEventListener('click', reverseSalaryPeriod);
            break;
        case 'profiles':
            bindPayrollProfileCatalogControls();
            break;
        case 'zrs':
            document.getElementById('zrsMonth')?.addEventListener('change', () => loadZrs({ forceSalary: true }));
            document.getElementById('zrsSearch')?.addEventListener('input', scheduleZrsLoad);
            document.getElementById('zrsStatusFilter')?.addEventListener('change', () => loadZrs({ journalOnly: true }));
            document.getElementById('zrsRetry')?.addEventListener('click', () => loadZrs({ retry: true }));
            document.getElementById('zrsLoadMore')?.addEventListener('click', loadMoreZrsJournal);
            document.getElementById('btnAddZrs')?.addEventListener('click', showZrsForm);
            break;
        case 'kpi':
            hydratePayrollExpandedGroups('kpi');
            bindPayrollFilterControls('kpi');
            document.getElementById('kpiMonth')?.addEventListener('change', loadKpi);
            document.getElementById('btnAddAdjustment')?.addEventListener('click', showAdjustmentForm);
            break;
        case 'onboarding':
            document.getElementById('btnStartOnboarding')?.addEventListener('click', showStartOnboarding);
            break;
        case 'vacancies':
            document.getElementById('btnFormatVacancyPlatform')?.addEventListener('click', formatVacancyPlatformText);
            document.getElementById('btnCopyVacancyTemplate')?.addEventListener('click', copyVacancyTemplateOutput);
            document.getElementById('vacancyTemplateSource')?.addEventListener('change', renderVacancyTemplateStudio);
            break;
        case 'professions':
            document.getElementById('btnAddProfession')?.addEventListener('click', () => {
                if (canEditProfessionCatalog()) openProfessionWorkspace({ initialTab: 'main' });
            });
            break;
        default:
            return;
    }
    panel.dataset.hrControlsBound = 'true';
}

// ==========================================
// TABS
// ==========================================

function isHrNavItemVisible(item) {
    const target = item.tab || item.id;
    if (!canViewHrTab(target)) return false;
    return typeof item.visible === 'function' ? item.visible(getHrCurrentUser()) : true;
}

function hrNavGroupItems(group) {
    const items = typeof group?.items === 'function' ? group.items() : group?.items;
    return Array.isArray(items) ? items : [];
}

function isHrStructureWorkspaceTab(target) {
    return HR_STRUCTURE_WORKSPACE_TABS.has(target);
}

function isHrPayrollWorkspaceTab(target) {
    return HR_PAYROLL_WORKSPACE_TABS.has(target);
}

function isHrOtherWorkspaceTab(target) {
    return HR_OTHER_WORKSPACE_TABS.has(target);
}

function isHrPulseWorkspaceTab(target) {
    return HR_PULSE_WORKSPACE_TABS.has(target);
}

function isHrPeopleWorkspaceTab(target) {
    return HR_PEOPLE_WORKSPACE_TABS.has(target);
}

function hrWorkspaceGroupId(target) {
    if (isHrPeopleWorkspaceTab(target)) return 'people';
    if (isHrStructureWorkspaceTab(target)) return 'structure';
    if (isHrPayrollWorkspaceTab(target)) return 'payroll';
    if (isHrOtherWorkspaceTab(target)) return 'other';
    return '';
}

function updateHrPageTitle(target) {
    const title = document.getElementById('hrPageTitle');
    if (!title) return;
    const header = title.closest('.page-header');
    const pulseMode = isHrPulseWorkspaceTab(target);
    const peopleMode = isHrPeopleWorkspaceTab(target);
    if (header) header.hidden = pulseMode || peopleMode;
    if (pulseMode || peopleMode) {
        title.textContent = '';
        document.title = pulseMode ? 'Event Genix | Пульс компанії' : 'Event Genix | Команда';
        return;
    }
    if (isHrStructureWorkspaceTab(target)) title.textContent = 'Структура';
    else if (isHrPayrollWorkspaceTab(target)) title.textContent = 'ЗП та KPI';
    else if (isHrOtherWorkspaceTab(target)) title.textContent = 'Вакансії';
    else if (target === 'team') title.textContent = 'Команда';
    else title.textContent = 'HR';
    document.title = `Event Genix | ${title.textContent}`;
}

function bindHrNavClicks() {
    const nav = document.getElementById('hrNav');
    if (!nav || nav.dataset.bound === 'true') return;
    nav.dataset.bound = 'true';
    nav.addEventListener('click', (event) => {
        const tab = event.target.closest('.hr-tab');
        if (!tab || !nav.contains(tab)) return;
        if (tab.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]')) return;
        if (tab.dataset.href) {
            window.location.href = tab.dataset.href;
            return;
        }
        activateHrTab(tab.dataset.tab, {
            updateHash: true,
            bucket: tab.dataset.bucket || null
        });
    });
}

function renderHrNav(activeTarget = requestedHrTarget()) {
    const nav = document.getElementById('hrNav');
    if (!nav) return;
    const permissionState = typeof getPermissionLifecycle === 'function' ? getPermissionLifecycle() : null;
    if (permissionState && permissionState.status !== 'ready') {
        nav.innerHTML = '<div class="hr-nav-loading" data-permission-state="loading">Завантаження прав доступу...</div>';
        return;
    }
    const resolved = resolveHrTabTarget(activeTarget);
    const target = resolved.tab || activeTarget;
    const workspaceGroupId = hrWorkspaceGroupId(target);
    const workspaceMode = Boolean(workspaceGroupId);
    const peopleMode = workspaceGroupId === 'people';
    const pulseMode = !workspaceMode && isHrPulseWorkspaceTab(target);
    const cardMode = pulseMode || peopleMode;
    nav.classList.toggle('hr-nav--structure-only', workspaceMode && !peopleMode);
    nav.classList.toggle('hr-nav--pulse', cardMode);
    nav.classList.toggle('hr-nav--people', peopleMode);
    nav.setAttribute('aria-label', workspaceGroupId === 'people' ? 'Навігація команди' : workspaceGroupId === 'structure' ? 'Навігація структури' : workspaceGroupId === 'payroll' ? 'Навігація ЗП та KPI' : workspaceGroupId === 'other' ? 'Навігація вакансій' : pulseMode ? 'Навігація пульсу компанії' : 'Навігація HR');
    const groups = HR_NAV_GROUPS
        .filter(group => workspaceGroupId ? group.id === workspaceGroupId : group.id === 'pulse')
        .map(group => ({
            ...group,
            items: hrNavGroupItems(group).filter(isHrNavItemVisible)
        }))
        .filter(group => group.items.length > 0);
    const groupTitleHidden = workspaceMode || pulseMode ? ' hidden' : '';
    nav.innerHTML = groups.length ? groups.map(group => `
        <section class="hr-nav-group" data-hr-nav-group="${escapeHtml(group.id)}">
            <div class="hr-nav-group-title"${peopleMode ? ' hidden' : groupTitleHidden}>
                <span>${escapeHtml(group.label)}</span>
                ${group.note ? `<small>${escapeHtml(group.note)}</small>` : ''}
            </div>
            <div class="hr-nav-items">
                ${group.items.map(item => {
                    const tabId = item.tab || item.id;
                    const countBadge = item.bucket ? `<span class="hr-nav-count hidden" data-nav-count="${escapeHtml(item.bucket)}">0</span>` : '';
                    if (cardMode) return renderHrPulseNavButton(item);
                    const isPayrollProfilesBeta = group.id === 'payroll' && item.id === 'profiles';
                    const betaBadge = isPayrollProfilesBeta
                        ? '<span class="hr-nav-beta-badge" aria-hidden="true">Beta</span>'
                        : '';
                    const content = `${escapeHtml(item.label)}${countBadge}${betaBadge ? ` ${betaBadge}` : ''}`;
                    const ariaLabel = isPayrollProfilesBeta ? ' aria-label="Профілі, Beta"' : '';
                    return `
                    <button type="button" class="hr-tab" data-nav-id="${escapeHtml(item.id)}" data-tab="${escapeHtml(tabId)}"${item.bucket ? ` data-bucket="${escapeHtml(item.bucket)}"` : ''}${item.href ? ` data-href="${escapeHtml(item.href)}"` : ''}${ariaLabel}>${content}</button>
                `;
                }).join('')}
            </div>
        </section>
    `).join('') : '<div class="hr-nav-empty">Немає доступних HR-розділів</div>';
}

function hashForHrTarget(target, bucket = null) {
    if (target === 'team') {
        if (bucket === 'workers') return 'workers';
        if (bucket === 'interns') return 'interns';
        if (bucket === 'blacklist') return 'blacklist';
        if (bucket === 'reserve') return 'reserve';
        if (bucket === 'dismissed') return 'dismissed';
    }
    return target;
}

function cssEscapeValue(value) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(String(value));
    return String(value).replace(/["\\]/g, '\\$&');
}

function syncHrNavActive(target, bucket = null) {
    if (target === 'team' && !document.getElementById('hrNav')?.classList.contains('hr-nav--people')) return;
    document.querySelectorAll('.hr-tab.active').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.hr-nav--pulse .hr-tab[aria-current]').forEach(t => t.removeAttribute('aria-current'));
    document.querySelectorAll('.hr-tab[data-bucket]').forEach(t => t.setAttribute('aria-pressed', 'false'));
    const effectiveBucket = target === 'team'
        ? (bucket || activePeopleBucket || firstVisiblePeopleBucketId())
        : bucket;
    const tabSelector = cssEscapeValue(target);
    const bucketSelector = effectiveBucket ? `[data-bucket="${cssEscapeValue(effectiveBucket)}"]` : ':not([data-bucket])';
    const tab = document.querySelector(`.hr-tab[data-tab="${tabSelector}"]${bucketSelector}`)
        || document.querySelector(`.hr-tab[data-tab="${tabSelector}"]`);
    tab?.classList.add('active');
    if (tab?.classList.contains('hr-pulse-card')) tab.setAttribute('aria-current', 'page');
    if (target === 'team' && tab?.dataset.bucket) tab.setAttribute('aria-pressed', 'true');
    scrollActiveHrPulseCardIntoView(tab);
}

let hrPulseScrollObserver = null;

function scrollActiveHrPulseCardIntoView(activeCard) {
    hrPulseScrollObserver?.disconnect();
    hrPulseScrollObserver = null;
    const scroller = activeCard?.closest('#hrNav.hr-nav--pulse .hr-nav-items');
    if (!scroller || typeof window.IntersectionObserver !== 'function') return;

    // Use the browser's rendered bounds after the tab and shell DOM updates.
    hrPulseScrollObserver = new window.IntersectionObserver(([entry], observer) => {
        if (hrPulseScrollObserver !== observer) return;
        observer.disconnect();
        hrPulseScrollObserver = null;
        const { boundingClientRect: card, rootBounds: strip } = entry;
        if (!activeCard.isConnected || !activeCard.classList.contains('active') || !strip?.width) return;
        if (card.left >= strip.left - 4 && card.right <= strip.right + 4) return;

        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        activeCard.scrollIntoView({
            block: 'nearest',
            inline: 'center',
            behavior: reduceMotion ? 'auto' : 'smooth'
        });
    }, { root: scroller });
    hrPulseScrollObserver.observe(activeCard);
}

function setHrNavTeamMode(target) {
    const nav = document.getElementById('hrNav');
    if (!nav) return;
    const isTeam = target === 'team';
    nav.hidden = false;
    nav.setAttribute('aria-hidden', 'false');
    nav.classList.toggle('hr-nav--team-hidden', false);
    nav.dataset.teamWorkspace = isTeam ? 'true' : 'false';
}

function updatePeopleNavCounts(grouped = []) {
    const counts = new Map(grouped.map(bucket => [bucket.id,
        Number.isFinite(bucket.totalCount) ? bucket.totalCount
            : Array.isArray(bucket.staff) ? bucket.staff.length : null]));
    document.querySelectorAll('[data-nav-count]').forEach(badge => {
        const knownBucket = counts.has(badge.dataset.navCount);
        const value = knownBucket ? counts.get(badge.dataset.navCount) : null;
        badge.textContent = value === null ? '—' : String(value);
        badge.classList.toggle('hidden', !knownBucket);
    });
}

function requestedHrTarget() {
    if (parseProfessionWorkspaceLocation()) return 'professions';
    const hashTab = window.location.hash ? window.location.hash.slice(1) : '';
    const queryTab = new URLSearchParams(window.location.search).get('tab') || '';
    return queryTab || hashTab || 'today';
}

function resolveHrTabTarget(rawTarget) {
    const requested = String(rawTarget || 'today').trim() || 'today';
    if (requested === 'costumes') {
        return { tab: 'today', href: '/warehouse#costumes', alias: true };
    }
    if (requested === 'onboarding') {
        return { tab: 'today', href: '/training#onboarding', alias: true };
    }
    const mapped = HR_TAB_ALIASES[requested] || { tab: requested };
    const target = mapped.tab || 'today';
    const fallback = firstAllowedHrTab();
    if (!fallback) return { tab: null, alias: true, denied: true };
    if (!canViewHrTab(target) || !document.getElementById(`tab-${target}`)) {
        return { tab: fallback, alias: true, denied: true };
    }
    return {
        tab: target,
        bucket: mapped.bucket || null,
        alias: target !== requested || !!mapped.bucket
    };
}

function getInitialHrTab() {
    const target = requestedHrTarget();
    if (target === 'costumes') {
        window.location.replace('/warehouse#costumes');
        return 'today';
    }
    if (target === 'onboarding') {
        window.location.replace('/training#onboarding');
        return 'today';
    }
    const resolved = resolveHrTabTarget(target);
    if (resolved.bucket) {
        pendingPeopleBucket = normalizeVisiblePeopleBucket(resolved.bucket);
        if (pendingPeopleBucket !== resolved.bucket) {
            const hashTarget = hashForHrTarget('team', pendingPeopleBucket);
            history.replaceState(null, '', `${window.location.pathname}#${hashTarget}`);
        }
    }
    return resolved.tab;
}

async function activateHrTab(target, options = {}) {
    const resolved = resolveHrTabTarget(target);
    if (resolved.href) {
        window.location.href = resolved.href;
        return;
    }
    target = resolved.tab;
    if (!target) return;
    let requestedBucket = target === 'team'
        ? (options.bucket || resolved.bucket || pendingPeopleBucket || activePeopleBucket || firstVisiblePeopleBucketId())
        : (options.bucket || resolved.bucket || null);
    if (target === 'team') {
        requestedBucket = normalizeVisiblePeopleBucket(requestedBucket);
        clearTeamSearchOnBucketChange(requestedBucket);
        activePeopleBucket = requestedBucket;
    }
    if (requestedBucket) pendingPeopleBucket = requestedBucket;
    const panel = document.getElementById(`tab-${target}`);
    if (!panel) return;
    if (!canViewHrTab(target)) return activateHrTab(firstAllowedHrTab(), { updateHash: true });
    const shouldRestoreNavFocus = document.getElementById('hrNav')?.contains(document.activeElement) === true;
    document.querySelectorAll('.hr-tab-content.active').forEach(activePanel => {
        if (activePanel !== panel) activePanel.classList.remove('active');
    });
    renderHrNav(target);
    updateHrPageTitle(target);
    setHrNavTeamMode(target);
    syncHrNavActive(target, requestedBucket);
    if (shouldRestoreNavFocus) {
        document.querySelector('#hrNav .hr-tab.active')?.focus({ preventScroll: true });
    }
    if (!panel.classList.contains('active')) panel.classList.add('active');
    if (options.updateHash || resolved.alias) {
        const hashTarget = hashForHrTarget(target, requestedBucket);
        const next = hashTarget === 'today' ? window.location.pathname : `${window.location.pathname}#${hashTarget}`;
        history.replaceState(null, '', next);
    }
    const loaders = {
        today: loadToday, schedule: loadHrScheduleModule, team: loadTeam, structure: loadCompanyStructure,
        professions: loadProfessions, checklists: loadProfessionChecklists,
        reports: loadReports, salary: loadSalary, profiles: loadPayrollProfilesCatalog, zrs: loadZrs, kpi: loadKpi, onboarding: loadOnboarding,
        vacancies: loadVacancies, accounts: loadAccountCenter
    };
    bindHrTabControls(target, panel);
    return loaders[target]?.(target === 'schedule' ? options : undefined);
}

// ==========================================
// TAB 1: TODAY
// ==========================================

function isTodayFilterActive() {
    return !!normalizeSearchText(todayFilters.query) || todayFilters.department !== 'all' || todayFilters.reviewOnly
        || Boolean(todayActiveMetric);
}

function staffDisplayGroupKeyForStaff(staff = {}) {
    const backendGroup = normalizeStaffDisplayGroupKey(staff.display_group || staff.displayGroup);
    if (backendGroup) return backendGroup;
    return legacyStaffDisplayGroupKeyForStaff(staff);
}

function legacyStaffDisplayGroupKeyForStaff(staff = {}) {
    const roleKey = normalizeProfessionKey(staff.role_type || staff.roleType);
    if (['reception', 'manager', 'senior_manager'].includes(roleKey)) return 'reception';
    const departmentKey = normalizeDepartmentKey(staff.department);
    if (departmentKey === 'security') return 'tech';
    return normalizeStaffDisplayGroupKey(departmentKey) || 'admin';
}

// №84: a department chip counts people of that group who have a shift on the selected day.
function todayDepartmentOptions(items = [], groups = staffDisplayGroupsContract) {
    const counts = new Map();
    items.forEach(item => {
        const key = staffDisplayGroupKeyForStaff(item);
        if (!counts.has(key)) counts.set(key, 0);
        if (item.shift) counts.set(key, counts.get(key) + 1);
    });
    const ordered = activeStaffDisplayGroups(groups).map(group => ({
        key: group.key,
        label: group.label || staffDisplayGroupLabel(group.key, groups),
        count: counts.get(group.key) || 0
    }));
    const seen = new Set(ordered.map(group => group.key));
    for (const [key, count] of counts.entries()) {
        if (seen.has(key)) continue;
        ordered.push({ key, label: staffDisplayGroupLabel(key, groups) || key, count });
    }
    return ordered;
}

// One absence rule for «Сьогодні» (№81/№84): planned start + 5 min, Europe/Kyiv.
// TODO(sched-server): prefer item.attendance_state once handoff/sched-server.md publishes it.
const TODAY_ABSENCE_GRACE_MINUTES = 5;
const TODAY_ATTENDANCE_STATES = new Set(['expected', 'absent', 'on_shift', 'left', 'unclosed', 'excused', 'unscheduled']);
// №91 S-1: «Закрити всі за планом» writes clock-out times used by payroll (Red).
// Keep it hidden until the coordinator forwards the owner's «Дозволяю блок …».
// №91 S-1 A: owner approved block RED-SCHEDULE-ABSENCE (2026-12-11). Kept as a kill switch.
const HR_TODAY_BULK_CLOSE_ENABLED = true;
const HR_TODAY_BULK_CLOSE_NOTE = 'Закрито за планом: масове закриття незакритих змін';

const TODAY_METRIC_DEFINITIONS = Object.freeze({
    absent: { label: 'Не вийшли', empty: 'Немає людей, які мали вже прийти.' },
    waiting: { label: 'Чекаємо', empty: 'Більше нікого не чекаємо.' },
    shift: { label: 'На зміні', empty: 'Зараз немає людей з відкритою зміною.' },
    late: { label: 'Запізнилися', empty: 'Немає зафіксованих запізнень.' },
    left: { label: 'Пішли', empty: 'Ще ніхто не завершив зміну.' },
    leave: { label: 'Поважні', empty: 'Немає хвороб, відпусток чи вихідних.' },
    unclosed: { label: 'Не закрито', empty: 'Усі зміни закрито.' }
});

function isTodayItemOnShift(item = {}) {
    return !item.record?.auto_closed && isTodayItemAwaitingDeparture(item);
}

function isTodayItemAwaitingDeparture(item = {}) {
    return HrAttendanceState.isAttendanceRecordOpen(item.record);
}

function todayAttendanceFactNumber(value) {
    const num = Number(value || 0);
    return Number.isFinite(num) ? Math.max(0, num) : 0;
}

function todayAttendanceFacts(record = {}) {
    const grace = typeof HR_ATTENDANCE_GRACE_MINUTES === 'object'
        ? HR_ATTENDANCE_GRACE_MINUTES
        : { late: 5, overtime: 15 };
    const serverFacts = record?.attendance_facts || record?.attendanceFacts || {};
    const lateRaw = todayAttendanceFactNumber(serverFacts.lateMinutes ?? serverFacts.late_minutes ?? record?.late_minutes);
    const earlyLeaveMinutes = todayAttendanceFactNumber(serverFacts.earlyLeaveMinutes ?? serverFacts.early_leave_minutes ?? record?.early_leave_minutes);
    const overtimeRaw = todayAttendanceFactNumber(serverFacts.overtimeMinutes ?? serverFacts.overtime_minutes ?? record?.overtime_minutes);
    return {
        lateMinutes: lateRaw > grace.late ? lateRaw : 0,
        earlyLeaveMinutes,
        overtimeMinutes: overtimeRaw > grace.overtime ? overtimeRaw : 0
    };
}

function todayClockToMinutes(value) {
    const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    if (!match) return null;
    const minutes = Number(match[1]) * 60 + Number(match[2]);
    return Number.isFinite(minutes) && minutes >= 0 && minutes < 24 * 60 ? minutes : null;
}

function todayKyivNowMinutes(now = new Date()) {
    return todayClockToMinutes(fmtTimeFromISO(now)) ?? 0;
}

function todayListDate(data = todayData) {
    return data?.date || hrTodayKyivDate();
}

function isTodayViewingCurrentDay(data = todayData) {
    return !todayReviewDate && todayListDate(data) === hrTodayKyivDate();
}

function todayPlannedRange(item = {}) {
    const start = item.record?.planned_start || item.shift?.planned_start || '';
    const end = item.record?.planned_end || item.shift?.planned_end || '';
    return { start: fmtTime(start), end: fmtTime(end) };
}

function todayMinutesSincePlanStart(item = {}, now = new Date()) {
    const start = todayClockToMinutes(todayPlannedRange(item).start);
    if (start === null) return null;
    return todayKyivNowMinutes(now) - start;
}

function todayShiftStartPassed(item = {}, date = todayListDate(), now = new Date()) {
    const current = hrTodayKyivDate(now);
    if (date < current) return true;
    if (date > current) return false;
    const since = todayMinutesSincePlanStart(item, now);
    return since !== null && since > TODAY_ABSENCE_GRACE_MINUTES;
}

function todayPlanEndPassed(item = {}, now = new Date()) {
    const { start, end } = todayPlannedRange(item);
    const startMin = todayClockToMinutes(start);
    const endMin = todayClockToMinutes(end);
    if (endMin === null || (startMin !== null && endMin <= startMin)) return false;
    return todayKyivNowMinutes(now) > endMin;
}

function todayItemState(item = {}, { date = todayListDate(), now = new Date() } = {}) {
    const serverState = item.attendance_state || item.attendanceState;
    if (TODAY_ATTENDANCE_STATES.has(serverState)) return serverState;
    const record = item.record;
    if (record) {
        if (isTodayItemOnShift(item)) return date < hrTodayKyivDate(now) ? 'unclosed' : 'on_shift';
        if (isTodayItemAwaitingDeparture(item)) return 'unclosed';
        if (record.clock_out) return 'left';
        const status = String(record.status || '');
        if (['sick', 'vacation', 'day_off'].includes(status)) return 'excused';
        if (status === 'no_show') return 'absent';
        if (record.clock_in) return 'left';
    }
    if (!item.shift) return 'unscheduled';
    return todayShiftStartPassed(item, date, now) ? 'absent' : 'expected';
}

function isTodayItemUnclosed(item = {}, options = {}) {
    const state = todayItemState(item, options);
    if (state === 'unclosed') return true;
    return state === 'on_shift' && isTodayViewingCurrentDay() && todayPlanEndPassed(item, options.now);
}

function todayMetricMatchesItem(item = {}, metric = '') {
    const state = todayItemState(item);
    if (metric === 'shift') return state === 'on_shift';
    if (metric === 'late') return todayAttendanceFacts(item.record).lateMinutes > 0;
    if (metric === 'absent') return state === 'absent';
    if (metric === 'waiting') return state === 'expected';
    if (metric === 'left') return state === 'left' || state === 'unclosed';
    if (metric === 'leave') return state === 'excused';
    if (metric === 'unclosed') return isTodayItemUnclosed(item);
    return false;
}

function todayMetricItems(metric, items = []) {
    return (Array.isArray(items) ? items : []).filter(item => todayMetricMatchesItem(item, metric));
}

function summarizeTodayItems(items = []) {
    const rows = Array.isArray(items) ? items : [];
    const summary = {
        total_staff: rows.length, scheduled: 0, present: 0, late: 0, absent: 0, waiting: 0,
        left: 0, unclosed: 0, on_vacation: 0, sick: 0, day_off: 0
    };
    rows.forEach(item => {
        const rec = item.record;
        const state = todayItemState(item);
        if (item.shift) summary.scheduled++;
        if (state === 'on_shift') {
            summary.present++;
        } else if (state === 'absent') {
            summary.absent++;
        } else if (state === 'expected') {
            summary.waiting++;
        } else if (state === 'left' || state === 'unclosed') {
            summary.left++;
        } else if (rec?.status === 'vacation') {
            summary.on_vacation++;
        } else if (rec?.status === 'sick') {
            summary.sick++;
        } else if (rec?.status === 'day_off') {
            summary.day_off++;
        }
        if (isTodayItemUnclosed(item)) summary.unclosed++;
        if (rec && todayAttendanceFacts(rec).lateMinutes > 0) summary.late++;
    });
    return summary;
}

const TODAY_ARRIVED_STATUSES = new Set(['present', 'clocked_in', 'late', 'unscheduled', 'early_leave', 'auto_closed']);

function isTodayItemArrived(item = {}) {
    const rec = item.record;
    if (!rec) return false;
    if (rec.clock_in) return true;
    return TODAY_ARRIVED_STATUSES.has(String(rec.status || ''));
}

function todayItemSortMinutes(item = {}) {
    const clockIn = item.record?.clock_in ? todayClockToMinutes(fmtTimeFromISO(item.record.clock_in)) : null;
    const plan = todayClockToMinutes(todayPlannedRange(item).start);
    return plan ?? clockIn ?? 24 * 60;
}

// Problems first, then by planned start time (№79).
function sortTodayItemsForReview(items = []) {
    const rank = { absent: 0, unclosed: 1, expected: 2, on_shift: 3, left: 4, excused: 5, unscheduled: 6 };
    return items
        .map((item, index) => ({ item, index, state: todayItemState(item) }))
        .sort((a, b) => {
            const stateDiff = (rank[a.state] ?? 9) - (rank[b.state] ?? 9);
            if (stateDiff !== 0) return stateDiff;
            const timeDiff = todayItemSortMinutes(a.item) - todayItemSortMinutes(b.item);
            if (timeDiff !== 0) return timeDiff;
            return a.index - b.index;
        })
        .map(entry => entry.item);
}

function todaySearchHaystack(item = {}) {
    const roleLabel = ROLE_LABELS[item.role_type] || item.role_type || '';
    const displayGroup = staffDisplayGroupKeyForStaff(item);
    const displayGroupLabel = staffDisplayGroupLabel(displayGroup);
    const status = item.record?.status || (item.shift ? 'absent' : '');
    const statusLabel = STATUS_LABELS[status] || status;
    const shiftText = item.shift
        ? `${fmtTime(item.shift.planned_start)} ${fmtTime(item.shift.planned_end)}`
        : '';
    return normalizeSearchText([
        item.staff_name,
        item.position,
        item.role_type,
        roleLabel,
        displayGroup,
        displayGroupLabel,
        item.department,
        departmentLabel(item.department),
        statusLabel,
        shiftText
    ].filter(Boolean).join(' '));
}

// Search + department scope; KPI counts use this scope so a metric card never hides its own number.
function scopedTodayItems(items = []) {
    const query = normalizeSearchText(todayFilters.query);
    const department = todayFilters.department;
    return items.filter(item => {
        if (department !== 'all' && staffDisplayGroupKeyForStaff(item) !== department) return false;
        if (query && !todaySearchHaystack(item).includes(query)) return false;
        return true;
    });
}

function filteredTodayItems(items = []) {
    const filtered = scopedTodayItems(items).filter(item => {
        if (todayFilters.reviewOnly && !todayReviewReason(item)) return false;
        if (todayActiveMetric && !todayMetricMatchesItem(item, todayActiveMetric)) return false;
        return true;
    });
    return sortTodayItemsForReview(filtered);
}

function todayReviewReason(item) {
    const record = item.record;
    if (!record) return '';
    const lastBreak = record.break_intervals?.at(-1);
    if (lastBreak && !lastBreak.endedAt && !isTodayItemOnShift(item)) return 'Потрібно звірити завершення перерви';
    if (record.auto_closed || record.status === 'auto_closed') return 'Автоматичне завершення';
    if (record.status === 'manual_review' || record.compensation_manual_review) return 'Потрібне уточнення';
    if (isTodayItemOnShift(item)) return isTodayViewingCurrentDay() ? '' : 'Зміна відкрита';
    if (!record.clock_in || !record.clock_out) return '';
    if (record.allocation_source === 'proportional_fallback') return 'Потрібно уточнити тривалість';
    if (!(record.planned_end || item.shift?.planned_end)) return 'Плановий час не задано';
    const { lateMinutes, earlyLeaveMinutes, overtimeMinutes } = todayAttendanceFacts(record);
    if (lateMinutes || earlyLeaveMinutes || overtimeMinutes) return 'Відхилення від графіка';
    return '';
}

function todayAddDays(date, days) {
    const value = new Date(`${date}T12:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
}

// «пт, 11 грудня» — never ISO in titles (№86).
function formatTodayDayLabel(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return '';
    const value = new Date(`${date}T12:00:00Z`);
    const weekday = ['нд', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][value.getUTCDay()];
    return `${weekday}, ${value.getUTCDate()} ${MONTHS_UK[value.getUTCMonth()]}`;
}

function setTodayViewDate(date) {
    const current = hrTodayKyivDate();
    const next = !date || date >= current ? '' : date;
    if (next === todayReviewDate) return;
    todayReviewDate = next;
    todayBoardTab = '';
    todayActiveMetric = todayPendingMetric || null;
    todayPendingMetric = null;
    void loadToday();
}

function bindTodayDaySwitch() {
    const current = hrTodayKyivDate();
    const viewDate = todayReviewDate || current;
    const prev = document.getElementById('todayDayPrev');
    const next = document.getElementById('todayDayNext');
    const back = document.getElementById('todayDayToday');
    const picker = document.getElementById('todayDayPicker');
    if (prev) {
        const prevLabel = viewDate === current ? 'Учора' : formatTodayDayLabel(todayAddDays(viewDate, -1));
        prev.querySelector('span')?.replaceChildren(document.createTextNode(prevLabel));
        prev.setAttribute('aria-label', `Попередній день: ${formatTodayDayLabel(todayAddDays(viewDate, -1))}`);
        prev.onclick = () => setTodayViewDate(todayAddDays(viewDate, -1));
    }
    if (next) {
        next.disabled = viewDate >= current;
        next.setAttribute('aria-label', next.disabled ? 'Наступний день недоступний' : `Наступний день: ${formatTodayDayLabel(todayAddDays(viewDate, 1))}`);
        next.onclick = () => setTodayViewDate(todayAddDays(viewDate, 1));
    }
    if (back) {
        back.hidden = viewDate === current;
        back.onclick = () => setTodayViewDate('');
    }
    if (picker) {
        picker.max = current;
        picker.value = viewDate;
        picker.onchange = () => {
            if (/^\d{4}-\d{2}-\d{2}$/.test(picker.value)) setTodayViewDate(picker.value);
        };
    }
}

function bindTodayFilterControls() {
    bindTodayDaySwitch();
    const review = document.getElementById('todayReviewChip');
    if (review) {
        review.setAttribute('aria-pressed', todayFilters.reviewOnly ? 'true' : 'false');
        review.onclick = () => {
            todayFilters.reviewOnly = !todayFilters.reviewOnly;
            if (todayData) renderToday(todayData);
        };
    }
    const search = document.getElementById('todaySearch');
    if (search) {
        if (search.value !== todayFilters.query) search.value = todayFilters.query;
        search.oninput = () => {
            todayFilters.query = search.value;
            if (todayData) renderToday(todayData);
        };
    }
    const toggle = document.getElementById('todayFilterToggle');
    const panel = document.getElementById('todayFilterPanel');
    if (toggle && panel) {
        const activeFilters = (normalizeSearchText(todayFilters.query) ? 1 : 0) + (todayFilters.department !== 'all' ? 1 : 0);
        toggle.textContent = activeFilters ? `Фільтр (${activeFilters})` : 'Фільтр';
        toggle.setAttribute('aria-expanded', todayFiltersPanelOpen ? 'true' : 'false');
        panel.classList.toggle('is-open', todayFiltersPanelOpen);
        toggle.onclick = () => {
            todayFiltersPanelOpen = !todayFiltersPanelOpen;
            toggle.setAttribute('aria-expanded', todayFiltersPanelOpen ? 'true' : 'false');
            panel.classList.toggle('is-open', todayFiltersPanelOpen);
            if (todayFiltersPanelOpen) document.getElementById('todaySearch')?.focus();
        };
    }
    const reset = document.getElementById('todayFilterReset');
    if (reset) {
        reset.hidden = !isTodayFilterActive();
        reset.onclick = resetTodayFilters;
    }
}

function resetTodayFilters() {
    todayFilters = { query: '', department: 'all', reviewOnly: false };
    todayActiveMetric = null;
    if (todayData) renderToday(todayData);
}

function renderTodayDepartmentSegments(items = []) {
    const root = document.getElementById('todayDepartmentSegments');
    if (!root) return;
    const departments = todayDepartmentOptions(items, staffDisplayGroupsContract);
    if (todayFilters.department !== 'all' && !departments.some(dep => dep.key === todayFilters.department)) {
        todayFilters.department = 'all';
    }
    const segments = [{ key: 'all', label: 'Усі', count: items.filter(item => item.shift).length }, ...departments];
    root.innerHTML = segments.map(segment => {
        const active = todayFilters.department === segment.key;
        const hint = `${segment.label}: ${segment.count} за графіком на цей день`;
        return `<button type="button" class="hr-today-segment${active ? ' active' : ''}" data-department="${escapeHtml(segment.key)}" aria-pressed="${active ? 'true' : 'false'}" title="${escapeHtml(hint)}" aria-label="${escapeHtml(hint)}">
            <span>${escapeHtml(segment.label)}</span>
            <strong>${segment.count}</strong>
        </button>`;
    }).join('');
    root.querySelectorAll('[data-department]').forEach(button => {
        button.onclick = () => {
            todayFilters.department = button.dataset.department || 'all';
            if (todayData) renderToday(todayData);
        };
    });
}

function renderTodayFilterInfo(allItems = [], filteredItems = []) {
    const info = document.getElementById('todayFilterInfo');
    if (!info) return;
    const active = isTodayFilterActive();
    const metric = todayActiveMetric ? TODAY_METRIC_DEFINITIONS[todayActiveMetric]?.label : '';
    info.textContent = active
        ? `Показано ${filteredItems.length} з ${allItems.length}${metric ? ` · ${metric}` : ''}`
        : `${allItems.length} співробітників у пульсі`;
}

function setTodayHeaderMetricText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value === null || value === undefined || value === '' ? '-' : String(value);
}

function formatTodayHeaderDate(date = new Date()) {
    const dayName = ['Неділя', 'Понеділок', 'Вівторок', 'Середа', 'Четвер', 'П\'ятниця', 'Субота'][date.getDay()];
    return `${dayName}, ${date.getDate()} ${MONTHS_UK[date.getMonth()]} ${date.getFullYear()}`;
}

function updateTodayHeaderDate(date = new Date()) {
    setTodayHeaderMetricText('todayDate', formatTodayHeaderDate(date));
}

function todayMetricNumber(value) {
    const number = Number(value || 0);
    return Number.isFinite(number) ? number : 0;
}

function todayHeaderMetricsFromSummary(summary = {}) {
    const total = todayMetricNumber(summary.total_staff);
    const scheduled = todayMetricNumber(summary.scheduled);
    const present = todayMetricNumber(summary.present);
    const late = todayMetricNumber(summary.late);
    const absent = todayMetricNumber(summary.absent);
    const waiting = todayMetricNumber(summary.waiting);
    const left = todayMetricNumber(summary.left);
    const sick = todayMetricNumber(summary.sick);
    const vacation = todayMetricNumber(summary.on_vacation);
    const dayOff = todayMetricNumber(summary.day_off);
    const leave = sick + vacation + dayOff;

    return { total, scheduled, present, late, absent, waiting, left, sick, vacation, dayOff, leave };
}

function updateTodayHeaderMetrics(summary = {}) {
    // Today header cards own the status counters; a click filters the board (№88).
    const metrics = todayHeaderMetricsFromSummary(summary);

    setTodayHeaderMetricText('todayAbsentMetric', metrics.absent);
    setTodayHeaderMetricText('todayAbsentMeta', metrics.absent > 0 ? 'старт + 5 хв минув' : 'усі на місці');
    setTodayHeaderMetricText('todayWaitingMetric', metrics.waiting);
    setTodayHeaderMetricText('todayWaitingMeta', metrics.waiting > 0 ? 'зміна ще не почалась' : 'нікого не чекаємо');
    setTodayHeaderMetricText('todayOnShiftMetric', metrics.present);
    setTodayHeaderMetricText('todayOnShiftMeta', metrics.scheduled > 0 ? `з ${metrics.scheduled} за графіком` : 'графіка немає');
    setTodayHeaderMetricText('todayLateMetric', metrics.late);
    setTodayHeaderMetricText('todayLateMeta', metrics.late > 0 ? 'понад 5 хв' : 'без запізнень');
    setTodayHeaderMetricText('todayLeftMetric', metrics.left);
    setTodayHeaderMetricText('todayLeftMeta', metrics.left > 0 ? 'завершили зміну' : 'ще ніхто');
    setTodayHeaderMetricText('todayLeaveMetric', metrics.leave);
    setTodayHeaderMetricText('todayLeaveMeta', metrics.leave > 0
        ? [metrics.sick && `${metrics.sick} хвороба`, metrics.vacation && `${metrics.vacation} відпустка`, metrics.dayOff && `${metrics.dayOff} вихідний`].filter(Boolean).join(' · ')
        : 'немає');
}

function bindTodayMetricChips(items = [], { scheduleAvailable = true } = {}) {
    document.querySelectorAll('[data-today-metric]').forEach(chip => {
        const metric = chip.dataset.todayMetric;
        const definition = TODAY_METRIC_DEFINITIONS[metric];
        if (!definition) return;
        const needsSchedule = metric === 'absent' || metric === 'waiting';
        chip.disabled = needsSchedule && !scheduleAvailable;
        if (chip.disabled) {
            chip.setAttribute('aria-label', `${definition.label}: графік недоступний`);
            chip.setAttribute('aria-pressed', 'false');
            if (todayActiveMetric === metric) todayActiveMetric = null;
            return;
        }
        const count = todayMetricItems(metric, items).length;
        const active = todayActiveMetric === metric;
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
        chip.setAttribute('aria-label', `${definition.label}: ${count}. ${active ? 'Показати всіх' : 'Показати лише їх'}`);
        chip.onclick = () => {
            todayActiveMetric = todayActiveMetric === metric ? null : metric;
            todayBoardTab = todayActiveMetric ? todayTabForMetric(todayActiveMetric) : todayBoardTab;
            if (todayData) renderToday(todayData);
            document.querySelector(`[data-today-metric="${metric}"]`)?.focus({ preventScroll: true });
        };
        chip.onkeydown = event => {
            if (event.key !== 'Escape' || !todayActiveMetric) return;
            event.preventDefault();
            todayActiveMetric = null;
            if (todayData) renderToday(todayData);
        };
    });
}

function todayTabForMetric(metric) {
    if (metric === 'shift') return 'shift';
    if (['left', 'leave', 'unclosed'].includes(metric)) return 'left';
    if (metric === 'late') return '';
    return 'waiting';
}

function todayProfileActionTarget(staffId) {
    const id = Number(staffId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const recoveryReadOnly = isTodayRecoveryReadOnly();
    const parkScoped = isTodayParkScoped();
    if (recoveryReadOnly || parkScoped) {
        const user = getHrCurrentUser();
        const scope = typeof getCrmBusinessScope === 'function' ? getCrmBusinessScope(user) : null;
        const requestedScope = typeof crmBusinessScopeFromUrl === 'function' ? crmBusinessScopeFromUrl() : null;
        if (!canUseHrCapability('hr.staff.view') || scope?.mode !== 'single'
            || scope.activeContext !== 'event_genix' || (requestedScope && requestedScope.mode !== 'single')
            || (user?.activeBusinessContext && user.activeBusinessContext !== 'event_genix')
            || (user?.accessContext && user.accessContext.status !== 'ready')
            || todayData?.todayAccess?.businessContext !== 'event_genix') return null;
    }
    const links = !parkScoped && typeof getStaffLinksForCurrentContext === 'function' ? getStaffLinksForCurrentContext() : null;
    const link = Array.isArray(links) ? links.find(item => Number(item.id) === id) : null;
    const userId = Number(link?.user_id);
    if (!parkScoped && !recoveryReadOnly && Number.isInteger(userId) && userId > 0 && typeof openStaffProfile === 'function') {
        return { label: 'Робочий профіль', run: () => openStaffProfile(userId) };
    }
    return { label: 'HR-картка', run: () => openStaffEdit(id) };
}

function canOpenTodayStaffSchedule() {
    return !((isTodayRecoveryReadOnly() || isTodayParkScoped()) && !canUseHrCapability('hr.schedule.view'));
}

// Shared by the Team cards (profile icon).
function hrTodayActionIconSvg(type) {
    if (type === 'profile') {
        return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 21a8 8 0 0 0-16 0"/><circle cx="12" cy="7" r="4"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/></svg>';
}

function todayStaffScheduleHref(staffId, freelanceDate = '') {
    const id = Number(staffId);
    const params = freelanceDate
        ? new URLSearchParams({ scheduleFreelanceStaff: id, scheduleDate: freelanceDate })
        : new URLSearchParams({ scheduleStaff: id });
    return `/hr?${params.toString()}#schedule`;
}

async function openTodayStaffSchedule(staffId, freelanceDate = '') {
    if (!canOpenTodayStaffSchedule()) return;
    const id = Number(staffId);
    if (!Number.isInteger(id) || id <= 0) return;
    const opened = await activateHrTab('schedule', { updateHash: true, skipDraftRestore: Boolean(freelanceDate) });
    if (!opened || !document.getElementById('tab-schedule')?.classList.contains('active')) return;
    if (freelanceDate) {
        await window.StaffSchedulePage?.focusFreelance(id, freelanceDate);
    } else {
        await window.StaffSchedulePage?.focusStaff?.(id);
    }
}

function isTodayRecoveryReadOnly(data = todayData) {
    return data?.todayAccess?.readOnly === true;
}

function isTodayParkScoped(data = todayData) {
    return data?.todayAccess?.businessContext === 'event_genix';
}

function renderTodayStaffLinksState(message = '', { error = false } = {}) {
    let state = document.getElementById('todayStaffLinksStatus');
    const list = document.getElementById('todayList');
    if (!state && message && list) {
        state = document.createElement('div');
        state.id = 'todayStaffLinksStatus';
        state.className = 'hr-staff-workspace-state';
        state.setAttribute('aria-live', 'polite');
        list.before(state);
    }
    if (!state) return;
    state.textContent = message;
    state.hidden = !message;
    state.dataset.state = error ? 'error' : 'restricted';
    state.setAttribute('role', error ? 'alert' : 'status');
}

function todayPlural(count, one, few, many) {
    const n = Math.abs(Number(count) || 0);
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
}

// №91 S-1: count yesterday's shifts with an arrival and no departure.
// TODO(sched-server): read data.unclosed.previous from /today once the contract publishes it.
// sched-server contract (handoff/sched-server.md §1, §4a): /today → unclosed.rows with record_version and
// proposed_clock_out, written through POST /attendance/close-by-plan. Older servers: fetch yesterday's list.
function todayUnclosedRowsFromServer(data, date) {
    const rows = data?.unclosed?.rows;
    if (!Array.isArray(rows)) return null;
    return rows.filter(row => row?.date === date && row.record_id).map(row => ({
        staff_id: Number(row.staff_id),
        staff_name: row.staff_name,
        shift: { planned_start: row.planned_start || '', planned_end: row.planned_end || '' },
        proposed: row.proposed_clock_out || null,
        record: { id: Number(row.record_id), clock_in: row.clock_in, record_version: row.record_version,
            auto_closed: Boolean(row.auto_closed), clock_out: null }
    }));
}

async function loadTodayUnclosedPrevious(context, current = todayData) {
    if (todayReviewDate || isTodayRecoveryReadOnly() || !canManageHrSchedule()) return false;
    const date = todayAddDays(hrTodayKyivDate(), -1);
    const key = `${context}|${date}`;
    const serverRows = todayUnclosedRowsFromServer(current, date);
    if (serverRows) {
        todayUnclosedPrevious = { key, date, loadedAt: Date.now(), items: serverRows, bulkEndpoint: true };
        return true;
    }
    if (todayUnclosedPrevious.key === key && Date.now() - todayUnclosedPrevious.loadedAt < 5 * 60 * 1000) return false;
    try {
        const data = await hrFetch(`/today?${new URLSearchParams({ review_date: date })}`);
        if (context !== teamAccessContext() || !data?.success) return false;
        todayUnclosedPrevious = {
            key,
            date,
            loadedAt: Date.now(),
            items: (Array.isArray(data.data) ? data.data : []).filter(item => isTodayItemAwaitingDeparture(item))
        };
        return true;
    } catch (error) {
        console.warn('HR Today unclosed shifts request failed', error);
        return false;
    }
}

function renderTodayUnclosedBanner(data = todayData) {
    const banner = document.getElementById('todayUnclosedBanner');
    if (!banner) return;
    const rows = [];
    const items = Array.isArray(data?.data) ? data.data : [];
    if (data && todayReviewDate) {
        rows.push(`<div class="hr-today-banner-row hr-today-banner-row--info">
            <div class="hr-today-banner-copy"><strong>Перегляд за ${escapeHtml(formatTodayDayLabel(data.date))}</strong>
            <span>Показано людей з відмітками за цей день. Можна закрити зміну за вчора або виправити час.</span></div>
        </div>`);
    } else if (data && !isTodayRecoveryReadOnly(data) && canManageHrSchedule()) {
        const previousDate = todayAddDays(hrTodayKyivDate(), -1);
        const previous = todayUnclosedPrevious.date === previousDate ? todayUnclosedPrevious.items : [];
        if (previous.length) {
            const autoClosed = previous.every(item => item.record?.auto_closed);
            rows.push(`<div class="hr-today-banner-row">
                <div class="hr-today-banner-copy"><strong>Учора не закрито ${previous.length} ${todayPlural(previous.length, 'зміну', 'зміни', 'змін')}</strong>
                <span>${autoClosed ? 'Система закрила їх без часу виходу — години не пораховані.' : 'Немає часу виходу — години не пораховані.'}</span></div>
                <button type="button" class="btn-page-secondary" data-today-banner="previous">Переглянути</button>
                ${HR_TODAY_BULK_CLOSE_ENABLED ? '<button type="button" class="btn-page-primary" data-today-banner="bulk">Закрити всі за планом</button>' : ''}
            </div>`);
        }
        const evening = todayMetricItems('unclosed', items);
        if (evening.length && !(todayActiveMetric === 'unclosed')) {
            rows.push(`<div class="hr-today-banner-row">
                <div class="hr-today-banner-copy"><strong>Після кінця плану не закрито ${evening.length} ${todayPlural(evening.length, 'зміну', 'зміни', 'змін')}</strong>
                <span>Відмітьте вихід, коли людина піде, або вкажіть інший час.</span></div>
                <button type="button" class="btn-page-secondary" data-today-banner="evening">Переглянути</button>
            </div>`);
        }
    }
    banner.innerHTML = rows.join('');
    banner.hidden = rows.length === 0;
    banner.querySelectorAll('[data-today-banner]').forEach(button => {
        button.onclick = () => {
            const action = button.dataset.todayBanner;
            if (action === 'today') setTodayViewDate('');
            else if (action === 'previous') {
                todayPendingMetric = 'unclosed';
                setTodayViewDate(todayAddDays(hrTodayKyivDate(), -1));
            } else if (action === 'evening') {
                todayActiveMetric = 'unclosed';
                todayBoardTab = 'shift';
                renderToday(todayData);
            } else if (action === 'bulk' && HR_TODAY_BULK_CLOSE_ENABLED) {
                openTodayBulkClose();
            }
        };
    });
}

// «Закрити всі за планом» (№91 S-1 A). Exit defaults to the plan end and stays editable; nothing is saved
// until the admin confirms. With the sched-server contract the rows go to POST /attendance/close-by-plan (normal
// clock-out per row on the server); older servers get the record correction per row (the «Звірити зміну» write),
// because /clock-out places the time on today's date. Pay is recalculated by the existing server rules.
function todayBulkCloseOutDate(item, time) {
    const shiftDate = todayUnclosedPrevious.date;
    const start = todayClockToMinutes(todayPlannedRange(item).start);
    const end = todayClockToMinutes(todayPlannedRange(item).end);
    const exit = todayClockToMinutes(time);
    const overnight = start !== null && end !== null && end <= start;
    return overnight && exit !== null && exit < start ? todayAddDays(shiftDate, 1) : shiftDate;
}

function openTodayBulkClose() {
    const dialog = document.getElementById('hrTodayBulkCloseDialog');
    const items = todayUnclosedPrevious.items || [];
    if (!HR_TODAY_BULK_CLOSE_ENABLED || !dialog || dialog.open || !items.length || !canManageHrSchedule()) return;
    const list = dialog.querySelector('[data-bulk-list]');
    const submit = dialog.querySelector('[type="submit"]');
    const error = dialog.querySelector('[role="alert"]');
    dialog.querySelector('h2').textContent = `Закрити ${items.length} ${todayPlural(items.length, 'зміну', 'зміни', 'змін')} за ${formatTodayDayLabel(todayUnclosedPrevious.date)}`;
    list.innerHTML = items.map(item => {
        const plan = todayPlannedRange(item);
        return `<label class="hr-today-bulk-row" data-staff-id="${Number(item.staff_id)}" data-record-id="${Number(item.record?.id)}">
            <span>${escapeHtml(item.staff_name)}</span>
            <span>${escapeHtml(fmtTimeFromISO(item.record?.clock_in) || '—')}</span>
            <input type="time" value="${escapeHtml(item.proposed?.time || plan.end)}" aria-label="Вихід: ${escapeHtml(item.staff_name)}">
        </label>`;
    }).join('');
    const updateCount = () => {
        const filled = [...list.querySelectorAll('input')].filter(input => input.value).length;
        submit.textContent = `Закрити ${filled} ${todayPlural(filled, 'зміну', 'зміни', 'змін')}`;
        submit.disabled = filled === 0;
    };
    list.oninput = updateCount;
    updateCount();
    error.hidden = true;
    dialog.querySelector('[data-bulk-cancel]').onclick = () => dialog.close();
    dialog.querySelector('form').onsubmit = async event => {
        event.preventDefault();
        if (submit.dataset.saving === 'true') return;
        submit.dataset.saving = 'true';
        submit.disabled = true;
        let failed = 0;
        let firstError = '';
        const markFailed = (row, message) => {
            failed++;
            firstError ||= message || '';
            row.classList.add('is-error');
            row.querySelector('input').setAttribute('aria-invalid', 'true');
        };
        const rows = [...list.querySelectorAll('[data-record-id]')];
        const itemOf = row => items.find(candidate => Number(candidate.record?.id) === Number(row.dataset.recordId));
        if (todayUnclosedPrevious.bulkEndpoint) {
            const filled = rows.filter(row => row.querySelector('input').value && itemOf(row));
            const payload = filled.map(row => {
                const item = itemOf(row);
                const time = row.querySelector('input').value;
                return { record_id: Number(item.record.id), staff_id: Number(item.staff_id), clock_in: item.record.clock_in,
                    record_version: item.record.record_version, clock_out_date: todayBulkCloseOutDate(item, time), clock_out_time: time };
            });
            const result = await hrFetch('/attendance/close-by-plan', { method: 'POST', body: JSON.stringify({ items: payload }) })
                .catch(() => null);
            const results = Array.isArray(result?.results) ? result.results : [];
            for (const row of filled) {
                const outcome = results.find(entry => Number(entry.record_id) === Number(row.dataset.recordId));
                if (outcome?.ok) row.remove();
                else markFailed(row, outcome?.error || result?.error);
            }
        }
        for (const row of todayUnclosedPrevious.bulkEndpoint ? [] : rows) {
            const input = row.querySelector('input');
            const time = input.value;
            const item = items.find(candidate => Number(candidate.record?.id) === Number(row.dataset.recordId));
            if (!time || !item?.record?.id) continue;
            const result = await hrFetch(`/records/${Number(item.record.id)}/correct`, { method: 'PUT', body: JSON.stringify({
                clock_out_time: time, notes: HR_TODAY_BULK_CLOSE_NOTE,
                record_version: item.record.record_version, settlement_mode: 'actual_time'
            }) }).catch(() => null);
            if (result?.success) row.remove();
            else markFailed(row, result?.error);
        }
        delete submit.dataset.saving;
        todayUnclosedPrevious.loadedAt = 0;
        if (failed) {
            updateCount();
            error.textContent = `Не вдалося закрити ${failed} ${todayPlural(failed, 'зміну', 'зміни', 'змін')}${firstError ? `: ${firstError}` : ''}. Перевірте їх окремо.`;
            error.hidden = false;
            submit.disabled = false;
        } else {
            dialog.close();
            showNotification('Зміни закрито за планом', 'success');
        }
        await loadToday({ keepOnError: true });
    };
    dialog.showModal();
}

// T-02 (0.85.92): a failed background refresh keeps the last list and says how old it is.
let todayLoadedAt = null;

function formatTodayKyivTime(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .format(date);
}

function updateTodayRefreshInfo() {
    const label = document.getElementById('todayUpdatedAt');
    if (!label) return;
    const time = formatTodayKyivTime(todayLoadedAt);
    label.textContent = time ? `Оновлено о ${time}` : '';
    label.hidden = !time;
}

function renderTodayRefreshState(message = '') {
    const root = document.getElementById('todayRefreshStatus');
    if (!root) return;
    root.hidden = !message;
    if (!message) {
        root.replaceChildren();
        return;
    }
    root.innerHTML = `<span>${escapeHtml(message)}</span>
        <button type="button" class="btn-page-secondary hr-today-retry" data-today-retry>Повторити</button>`;
    root.querySelector('[data-today-retry]').onclick = event => {
        event.currentTarget.disabled = true;
        void loadToday({ keepOnError: true, retry: true });
    };
}

async function loadToday({ keepOnError = false, background = false, retry = false } = {}) {
    const requestSeq = ++todayRequestSeq;
    const pendingProfile = typeof Sidebar !== 'undefined' ? Sidebar.pendingBusinessProfile?.() : null;
    if (pendingProfile) {
        // Today uses the same business profile as the rest of the HR workspace.
        await pendingProfile;
        if (requestSeq !== todayRequestSeq || !getHrCurrentUser() || !canViewHrTab('today')) return;
    }
    const context = teamAccessContext();
    renderTodayStaffLinksState();
    let data;
    try {
        const path = todayReviewDate ? `/today?${new URLSearchParams({ review_date: todayReviewDate })}` : '/today';
        data = await hrFetch(path);
    } catch (error) {
        console.warn('HR Today request failed', error);
    }
    if (requestSeq !== todayRequestSeq) return;
    if (context !== teamAccessContext()) return reloadTodayForCurrentContext(requestSeq);
    if (!data || !data.success) {
        if ((keepOnError || background) && todayData && ![401, 403, 409].includes(data?.status)) {
            const shownAt = formatTodayKyivTime(todayLoadedAt);
            const suffix = shownAt ? ` Показано дані на ${shownAt}.` : '';
            renderTodayRefreshState(keepOnError && !background && !retry
                ? `Відмітку збережено, але список не оновився.${suffix}`
                : `Не вдалося оновити список.${suffix}`);
            return;
        }
        todayLoadedAt = null;
        updateTodayRefreshInfo();
        renderTodayRefreshState();
        todayData = null;
        todayActiveMetric = null;
        closeTodayRowMenu();
        updateTodayHeaderDate();
        updateTodayHeaderMetrics();
        bindTodayMetricChips([]);
        renderTodayDepartmentSegments([]);
        renderTodayFilterInfo([], []);
        renderTodayUnclosedBanner(null);
        document.getElementById('todaySummary').innerHTML = '';
        const list = document.getElementById('todayList');
        list.innerHTML = `<div role="alert" class="hr-today-empty hr-today-state hr-today-state--error"><p>Не вдалося завантажити дані за вибрану дату.</p>
            <button type="button" class="btn-page-secondary hr-today-retry" data-today-state-action>Повторити</button></div>`;
        const retryButton = list.querySelector('[data-today-state-action]');
        retryButton.onclick = () => {
            retryButton.disabled = true;
            void loadToday();
        };
        bindTodayFilterControls();
        return;
    }
    let staffLinksMessage = '';
    let staffLinksError = false;
    // A writable Park attendance response still uses the scoped HR card, not
    // the unsupported global account-link namespace from before the cutover.
    if (isTodayParkScoped(data)) {
        if (typeof clearStaffLinksCache === 'function') clearStaffLinksCache();
    } else if (!isTodayRecoveryReadOnly(data) && typeof _loadStaffLinks === 'function') {
        const availability = typeof getLegacyBusinessSurfaceAvailability === 'function'
            ? getLegacyBusinessSurfaceAvailability('staff')
            : { available: false, message: 'Доступ до бізнесу ще не підтверджено. Дочекайтеся завантаження профілю або оновіть сторінку.' };
        if (availability.available !== true) {
            if (typeof clearStaffLinksCache === 'function') clearStaffLinksCache();
            staffLinksMessage = availability.message || 'Робочі профілі недоступні в поточному бізнесі.';
        } else {
            try { await _loadStaffLinks(); }
            catch (error) {
                if (error?.code !== 'staff_links_context_changed') {
                    staffLinksMessage = error?.message || 'Не вдалося завантажити робочі профілі.';
                    staffLinksError = true;
                }
            }
        }
    }
    if (requestSeq !== todayRequestSeq) return;
    if (context !== teamAccessContext()) return reloadTodayForCurrentContext(requestSeq);
    setStaffDisplayGroupsContract(data.displayGroups || data.display_groups || staffDisplayGroupsContract);
    todayData = data;
    todayLoadedAt = new Date();
    renderTodayRefreshState();
    updateTodayRefreshInfo();
    renderToday(data);
    renderTodayStaffLinksState(staffLinksMessage, { error: staffLinksError });
    if (!todayReviewDate && !isTodayRecoveryReadOnly(data)) {
        void loadTodayUnclosedPrevious(context, data).then(changed => {
            if (changed && requestSeq === todayRequestSeq && todayData === data) renderTodayUnclosedBanner(data);
        });
    }
}

function reloadTodayForCurrentContext(requestSeq) {
    if (requestSeq !== todayRequestSeq) return;
    todayData = null;
    if (getHrCurrentUser() && canViewHrTab('today')
        && document.getElementById('tab-today')?.classList.contains('active')) return loadToday();
}

const TODAY_BOARD_COLUMNS = Object.freeze([
    { key: 'waiting', title: 'Чекаємо' },
    { key: 'shift', title: 'На зміні' },
    { key: 'left', title: 'Пішли' }
]);

function todayColumnForState(state) {
    if (state === 'absent' || state === 'expected') return 'waiting';
    if (state === 'on_shift') return 'shift';
    if (state === 'left' || state === 'unclosed' || state === 'excused') return 'left';
    return 'unscheduled';
}

// Phone: open the tab that needs action (№78 weakness: «не вийшли» must never hide).
function todayDefaultBoardTab(stats) {
    if (stats.absent > 0) return 'waiting';
    if (stats.unclosed > 0) return 'left';
    if (stats.shift > 0) return 'shift';
    if (stats.waiting > 0) return 'waiting';
    return stats.left > 0 ? 'left' : 'waiting';
}

function todayCardRoleText(item = {}) {
    const roleLabel = ROLE_LABELS[item.role_type] || item.role_type || '';
    const position = item.position && item.position !== roleLabel ? item.position : '';
    return position || roleLabel || staffDisplayGroupLabel(staffDisplayGroupKeyForStaff(item)) || '';
}

function todayVisibleBreaks(record = {}) {
    // №16 A-39: a 0-minute break («18:50–18:50») is noise — hide it.
    return (record?.break_intervals || []).filter(interval => {
        if (!interval?.startedAt) return false;
        if (!interval.endedAt) return true;
        return Math.round((new Date(interval.endedAt) - new Date(interval.startedAt)) / 60000) > 0;
    });
}

function todayCardFacts(item, state, ctx) {
    const record = item.record || null;
    const plan = todayPlannedRange(item);
    const facts = todayAttendanceFacts(record);
    const notes = [];
    let time = '—';
    let timeLabel = '';
    let stateText = '';
    let tone = 'none';
    const since = todayMinutesSincePlanStart(item);
    const arrival = record?.clock_in ? fmtTimeFromISO(record.clock_in) : '';
    if (state === 'absent') {
        time = plan.start || '—';
        timeLabel = 'план';
        tone = 'absent';
        if (ctx.historical || since === null || record?.status === 'no_show') stateText = 'немає відмітки';
        else stateText = since < 60 ? `запізнюється ${formatTodayDuration(since)}` : `немає вже ${formatTodayDuration(since)}`;
    } else if (state === 'expected') {
        time = plan.start || '—';
        timeLabel = 'план';
        tone = 'wait';
        stateText = since !== null && since >= 0 ? 'починає зараз' : `через ${formatTodayDuration(Math.abs(since ?? 0))}`;
    } else if (state === 'on_shift') {
        time = arrival || '—';
        timeLabel = 'прихід';
        tone = facts.lateMinutes > 0 ? 'late' : 'ok';
        stateText = facts.lateMinutes > 0 ? `запізнення ${hrLatenessText(facts.lateMinutes, { plus: true })}`
            : (plan.start ? 'вчасно' : 'без плану');
        const openBreak = record?.break_intervals?.at(-1) && !record.break_intervals.at(-1).endedAt;
        if (openBreak) {
            stateText = 'на перерві';
            tone = 'wait';
        }
        if (!ctx.historical && todayPlanEndPassed(item)) notes.push(`План завершився о ${plan.end} — відмітьте вихід`);
    } else if (state === 'left') {
        time = record?.clock_out ? fmtTimeFromISO(record.clock_out) : '—';
        timeLabel = 'вихід';
        const worked = record?.allocation_source === 'clock_interval'
            ? formatTodayDuration(record.actualMinutes ?? record.actual_minutes) : '';
        const verdict = facts.earlyLeaveMinutes > 15 ? `ранній вихід ${formatTodayDuration(facts.earlyLeaveMinutes)}`
            : facts.overtimeMinutes > 0 ? `понаднормово ${formatTodayDuration(facts.overtimeMinutes)}`
                : (plan.end ? 'вчасно' : '');
        stateText = [worked, verdict].filter(Boolean).join(' · ') || 'зміну завершено';
        if (!record?.auto_closed && record?.allocation_source === 'clock_interval' && Array.isArray(record.segment_allocations)) {
            const deductedBreak = record.segment_allocations.reduce((minutes, segment) => {
                if (!Number.isSafeInteger(segment.overlapMinutes) || !Number.isSafeInteger(segment.actualMinutes)) return minutes;
                return minutes + Math.max(0, segment.overlapMinutes - segment.actualMinutes);
            }, 0);
            if (deductedBreak > 0) notes.push(`Перерва за чинним розрахунком: ${formatTodayDuration(deductedBreak)}`);
        }
        const credited = formatTodayDuration(record?.total_worked_minutes);
        if (!record?.auto_closed && credited && credited !== worked) notes.push(`Зараховано до оплати: ${credited}`);
        if (facts.lateMinutes > 0) notes.push(`Запізнення ${hrLatenessText(facts.lateMinutes, { plus: true })}`);
        // Owner 2026-12-16: the night job closes forgotten shifts at the planned end; HR checks and fixes the exit.
        if (record?.auto_closed) notes.push('Закрито автоматично за планом — перевірте час виходу');
    } else if (state === 'unclosed') {
        time = '—';
        timeLabel = 'вихід';
        tone = 'absent';
        stateText = 'немає часу виходу';
        notes.push(record?.auto_closed ? 'Система закрила зміну без часу виходу — години не пораховані'
            : 'Зміна залишилась відкритою');
    } else if (state === 'excused') {
        tone = 'off';
        stateText = { sick: 'хвороба', vacation: 'відпустка', day_off: 'вихідний' }[record?.status] || 'поважна причина';
    } else {
        stateText = 'без зміни';
    }
    const planText = plan.start || plan.end ? `план ${plan.start}–${plan.end}` : 'без плану';
    const planLine = [todayCardRoleText(item), planText, (state === 'left' || state === 'unclosed') && arrival ? `прихід ${arrival}` : '',
        !ctx.historical && item.is_reserve ? 'резерв · фріланс' : ''].filter(Boolean).join(' · ');
    if (record?.plan_warning?.message) notes.push(`⚠ ${record.plan_warning.message}`);
    const breaks = todayVisibleBreaks(record);
    const completed = breaks.filter(interval => interval.endedAt);
    if (completed.length) notes.push(`Перерви: ${completed.map(formatTodayBreakInterval).join(', ')}`);
    const openBreakInterval = breaks.find(interval => !interval.endedAt);
    if (openBreakInterval && state === 'on_shift') notes.push(`Перерва триває з ${fmtTimeFromISO(openBreakInterval.startedAt)}`);
    else if (openBreakInterval) notes.push('Перерва відкрита. Підтвердьте час її завершення.');
    if (todayFilters.reviewOnly || ctx.historical) {
        const reason = todayReviewReason(item);
        if (reason && !notes.includes(reason)) notes.push(reason);
    }
    return { time, timeLabel, stateText, tone, planLine, notes };
}

function todayCardContext(data = todayData) {
    const recoveryReadOnly = isTodayRecoveryReadOnly(data);
    const historical = Boolean(todayReviewDate);
    return {
        data,
        historical,
        recoveryReadOnly,
        date: todayListDate(data),
        // Clock in/out and «Не прийде» stay available to every writable Today viewer, as before;
        // corrections, breaks and cancellations keep the schedule-manage capability.
        canClock: !recoveryReadOnly,
        canManageAttendance: !recoveryReadOnly && canManageHrSchedule()
    };
}

// №17 S-2 (c): a past day in the review list — mark why a planned person did not come.
function todayMarkAbsentPastDaysAllowed(date, data = todayData) {
    const days = Number(data?.capabilities?.markAbsentPastDays);
    if (!Number.isInteger(days) || days <= 0 || !date) return false;
    const today = hrTodayKyivDate();
    const earliest = new Date(`${today}T00:00:00Z`);
    earliest.setUTCDate(earliest.getUTCDate() - days);
    return date < today && date >= earliest.toISOString().slice(0, 10);
}

function todayCanMarkPastAbsence(item, ctx) {
    return ctx.historical && ctx.canManageAttendance && item.can_clock !== false && Boolean(item.shift)
        && !item.record && todayMarkAbsentPastDaysAllowed(ctx.date);
}

function todayCanFinishPrevious(item, ctx) {
    return ctx.historical && ctx.canManageAttendance && isTodayItemAwaitingDeparture(item)
        && Boolean(item.record?.id) && todayClockDateAllowed('out', ctx.date);
}

function renderTodayCard(item, ctx) {
    const state = todayItemState(item, { date: ctx.date });
    const facts = todayCardFacts(item, state, ctx);
    const staffId = Number(item.staff_id);
    const pending = todayClockPending.has(staffId);
    const name = escapeHtml(item.staff_name);
    const disabled = pending ? ' disabled' : '';
    const actions = [];
    // AC-05: the server says per row whether this person is inside the viewer's schedule scope.
    if (ctx.canClock && !ctx.historical && item.can_clock !== false) {
        if (['absent', 'expected', 'unscheduled'].includes(state)) {
            actions.push(`<button type="button" class="hr-clock-btn clock-in${state === 'absent' ? ' is-primary' : ''}"${disabled}
                aria-label="Відмітити прихід: ${name}" onclick="handleClock(${staffId}, 'in')">Прихід</button>`);
            actions.push(`<button type="button" class="hr-today-pick-time"${disabled} aria-haspopup="dialog"
                aria-label="Обрати час приходу: ${name}" onclick="openTodayClockTime(${staffId}, 'in')">інший час</button>`);
            if (item.shift && state !== 'unscheduled') {
                actions.push(`<button type="button" class="hr-today-absence-btn"${disabled} aria-haspopup="dialog"
                    aria-label="Не прийде: ${name}" onclick="openTodayAbsenceDialog(${staffId})">Не прийде…</button>`);
            }
        } else if (state === 'on_shift') {
            const late = todayAttendanceFacts(item.record).lateMinutes > 0;
            actions.push(`<button type="button" class="hr-clock-btn clock-out${late ? ' late' : ''}"${disabled}
                aria-label="Відмітити вихід: ${name}" onclick="handleClock(${staffId}, 'out')">Вихід</button>`);
            actions.push(`<button type="button" class="hr-today-pick-time"${disabled} aria-haspopup="dialog"
                aria-label="Обрати час виходу: ${name}" onclick="openTodayClockTime(${staffId}, 'out')">інший час</button>`);
        } else if (state === 'unclosed' && isTodayItemAwaitingDeparture(item)) {
            actions.push(`<button type="button" class="hr-clock-btn clock-out is-primary"${disabled} aria-haspopup="dialog"
                aria-label="Закрити зміну: ${name}" onclick="openTodayClockTime(${staffId}, 'out')">Закрити зміну</button>`);
        }
    } else if (todayCanFinishPrevious(item, ctx)) {
        actions.push(`<button type="button" class="hr-clock-btn clock-out is-primary"${disabled} aria-haspopup="dialog"
            aria-label="Закрити зміну: ${name}" onclick="openTodayClockTime(${staffId}, 'out')">Закрити зміну</button>`);
    } else if (todayCanMarkPastAbsence(item, ctx)) {
        actions.push(`<button type="button" class="hr-today-absence-btn"${disabled} aria-haspopup="dialog"
            aria-label="Не прийшов: ${name}" onclick="openTodayAbsenceDialog(${staffId})">Не прийшов…</button>`);
    }
    const hasMenu = todayRowMenuItems(item, ctx).length > 0;
    if (hasMenu) {
        actions.push(`<button type="button" class="hr-today-more"${disabled} aria-haspopup="menu" aria-expanded="false"
            aria-label="Ще дії: ${name}" onclick="openTodayRowMenu(${staffId}, this)">⋯</button>`);
    }
    const arrived = isTodayItemArrived(item);
    const contextMenu = hasMenu && !ctx.recoveryReadOnly ? ` oncontextmenu="openTodayRowMenuAt(event, ${staffId})"` : '';
    return `<article class="hr-staff-row hr-today-card hr-today-card--${facts.tone}${arrived ? ' hr-staff-row--arrived' : ''}" data-staff-id="${staffId}"
        data-today-state="${state}" data-attendance-state="${arrived ? 'arrived' : 'pending'}" tabindex="-1" aria-label="${name}: ${escapeHtml(facts.stateText)}"${contextMenu}>
        <div class="hr-today-card-main">
            <div class="hr-today-card-who">
                <span class="hr-staff-name-text">${name}</span>
                <span class="hr-today-card-plan">${escapeHtml(facts.planLine)}</span>
            </div>
            <div class="hr-today-card-fact">
                <strong class="hr-today-card-time"${facts.timeLabel ? ` title="${facts.timeLabel}"` : ''}>${escapeHtml(facts.time)}</strong>
                <span class="hr-today-card-state">${escapeHtml(facts.stateText)}</span>
            </div>
        </div>
        ${facts.notes.length ? `<p class="hr-today-card-notes">${facts.notes.map(escapeHtml).join(' · ')}</p>` : ''}
        ${actions.length ? `<div class="hr-today-clock-actions">${actions.join('')}</div>` : ''}
    </article>`;
}

function renderTodayBoard(items, ctx, { scheduleAvailable = true, stats }) {
    const byColumn = { waiting: [], shift: [], left: [], unscheduled: [] };
    items.forEach(item => {
        const column = scheduleAvailable ? todayColumnForState(todayItemState(item, { date: ctx.date })) : (item.record ? todayColumnForState(todayItemState(item, { date: ctx.date })) : 'unscheduled');
        byColumn[column].push(item);
    });
    let activeTab = TODAY_BOARD_COLUMNS.some(column => column.key === todayBoardTab) ? todayBoardTab : todayDefaultBoardTab(stats);
    // A search on the phone opens the tab that has the match instead of an empty one.
    if (normalizeSearchText(todayFilters.query) && !byColumn[activeTab].length) {
        activeTab = TODAY_BOARD_COLUMNS.find(column => byColumn[column.key].length)?.key || activeTab;
    }
    const columnCounts = {
        waiting: byColumn.waiting.length,
        shift: byColumn.shift.length,
        left: byColumn.left.length
    };
    const tabBadge = key => {
        if (key === 'waiting' && stats.absent > 0) return `<em class="hr-today-tab-alert">${stats.absent} не ${stats.absent === 1 ? 'вийшов' : 'вийшли'}</em>`;
        if (key === 'left' && stats.unclosed > 0) return `<em class="hr-today-tab-alert">${stats.unclosed} не закрито</em>`;
        return '';
    };
    const tabs = `<div class="hr-today-tabs" role="tablist" aria-label="Стан людей">${TODAY_BOARD_COLUMNS.map(column => `
        <button type="button" role="tab" id="todayTab-${column.key}" data-today-tab="${column.key}"
            aria-selected="${activeTab === column.key ? 'true' : 'false'}" aria-controls="todayCol-${column.key}"
            tabindex="${activeTab === column.key ? '0' : '-1'}">
            <span>${column.title}</span><strong>${columnCounts[column.key]}</strong>${tabBadge(column.key)}
        </button>`).join('')}</div>`;
    const section = (title, list, extraClass = '') => list.length ? `<div class="hr-today-col-group${extraClass}">
        ${title ? `<h4>${title} <span>${list.length}</span></h4>` : ''}${list.map(item => renderTodayCard(item, ctx)).join('')}</div>` : '';
    const splitBy = (list, predicate) => [list.filter(predicate), list.filter(item => !predicate(item))];
    const [absent, expected] = splitBy(byColumn.waiting, item => todayItemState(item, { date: ctx.date }) === 'absent');
    const [excused, departed] = splitBy(byColumn.left, item => todayItemState(item, { date: ctx.date }) === 'excused');
    const emptyText = {
        waiting: ctx.historical ? 'Немає людей без відмітки.' : 'Більше нікого не чекаємо.',
        shift: ctx.historical ? 'Відкритих змін немає.' : 'Зараз ніхто не на зміні.',
        left: 'Ще ніхто не пішов.'
    };
    const columnBody = key => {
        if (key === 'waiting') return section(absent.length && expected.length ? 'Не вийшли' : '', absent, ' hr-today-col-group--alert')
            + section(absent.length && expected.length ? 'Очікуються' : '', expected);
        if (key === 'left') return section('', departed) + section('Поважні', excused, ' hr-today-col-group--off');
        return section('', byColumn.shift);
    };
    const board = `<div class="hr-today-board" data-active-tab="${activeTab}">${TODAY_BOARD_COLUMNS.map(column => `
        <section class="hr-today-col${activeTab === column.key ? ' is-active' : ''}" id="todayCol-${column.key}" data-today-col="${column.key}"
            role="tabpanel" aria-labelledby="todayColTitle-${column.key}">
            <h3 id="todayColTitle-${column.key}"><span>${column.title}</span><span class="hr-today-col-count">${columnCounts[column.key]}</span></h3>
            ${columnCounts[column.key] ? columnBody(column.key) : `<p class="hr-today-col-empty">${emptyText[column.key]}</p>`}
        </section>`).join('')}</div>`;
    const unscheduled = byColumn.unscheduled;
    const expanded = todayUnscheduledExpanded || !scheduleAvailable || Boolean(normalizeSearchText(todayFilters.query));
    const unscheduledBlock = unscheduled.length ? `<section class="hr-today-unscheduled" aria-labelledby="todayUnscheduledTitle">
        <button type="button" class="hr-today-unscheduled-toggle" id="todayUnscheduledTitle" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="todayUnscheduledList">
            <span>${scheduleAvailable ? 'Без зміни сьогодні' : 'Усі працівники'} — ${unscheduled.length}</span>
            <span class="hr-today-unscheduled-hint">${expanded ? 'Сховати' : `Показати ${unscheduled.length}`}</span>
        </button>
        <div id="todayUnscheduledList" class="hr-today-unscheduled-list"${expanded ? '' : ' hidden'}>${unscheduled.map(item => renderTodayCard(item, ctx)).join('')}</div>
    </section>` : '';
    const hasBoardItems = columnCounts.waiting + columnCounts.shift + columnCounts.left > 0;
    return `${hasBoardItems || scheduleAvailable ? tabs + board : ''}${unscheduledBlock}`;
}

function bindTodayBoard(list) {
    list.querySelectorAll('[data-today-tab]').forEach(tab => {
        tab.onclick = () => {
            todayBoardTab = tab.dataset.todayTab;
            if (todayData) renderToday(todayData);
            document.getElementById(`todayTab-${todayBoardTab}`)?.focus({ preventScroll: true });
        };
        tab.onkeydown = event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const keys = TODAY_BOARD_COLUMNS.map(column => column.key);
            const index = keys.indexOf(tab.dataset.todayTab);
            const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? keys.length - 1
                : (index + (event.key === 'ArrowRight' ? 1 : -1) + keys.length) % keys.length;
            todayBoardTab = keys[nextIndex];
            if (todayData) renderToday(todayData);
            document.getElementById(`todayTab-${todayBoardTab}`)?.focus({ preventScroll: true });
        };
    });
    const toggle = list.querySelector('.hr-today-unscheduled-toggle');
    if (toggle) {
        toggle.onclick = () => {
            todayUnscheduledExpanded = toggle.getAttribute('aria-expanded') !== 'true';
            if (todayData) renderToday(todayData);
            list.querySelector('.hr-today-unscheduled-toggle')?.focus({ preventScroll: true });
        };
    }
    list.querySelectorAll('[data-today-reset]').forEach(button => { button.onclick = resetTodayFilters; });
}

function renderToday(data) {
    const historical = Boolean(todayReviewDate);
    const viewDate = todayListDate(data);
    updateTodayHeaderDate(new Date(`${viewDate}T12:00:00Z`));
    const yesterday = todayAddDays(hrTodayKyivDate(), -1);
    setTodayHeaderMetricText('todayTitle', !historical ? 'Сьогодні' : viewDate === yesterday ? 'Учора' : 'Інший день');
    setTodayHeaderMetricText('todayDescription', historical
        ? 'Перегляд дня: хто працював і які зміни треба звірити.'
        : 'Хто чекаємо, хто на зміні і хто пішов — у живому режимі.');
    const recoveryReadOnly = isTodayRecoveryReadOnly(data);
    if (recoveryReadOnly) closeTodayRowMenu();

    const allItems = Array.isArray(data.data) ? data.data : [];
    renderTodayDepartmentSegments(allItems);
    bindTodayFilterControls();
    const scoped = scopedTodayItems(allItems);
    const visibleItems = filteredTodayItems(allItems);
    renderTodayFilterInfo(allItems, visibleItems);
    const reviewChip = document.getElementById('todayReviewChip');
    if (reviewChip) {
        const reviewCount = scoped.filter(item => todayReviewReason(item)).length;
        reviewChip.querySelector('strong')?.replaceChildren(document.createTextNode(String(reviewCount)));
        reviewChip.hidden = reviewCount === 0 && !todayFilters.reviewOnly;
    }

    const scheduleAvailable = data.scheduleAvailable !== false;
    const summary = summarizeTodayItems(scoped);
    updateTodayHeaderMetrics(summary);
    if (!scheduleAvailable) {
        setTodayHeaderMetricText('todayAbsentMetric', '—');
        setTodayHeaderMetricText('todayAbsentMeta', 'графік недоступний');
        setTodayHeaderMetricText('todayWaitingMetric', '—');
        setTodayHeaderMetricText('todayWaitingMeta', 'графік недоступний');
    }
    bindTodayMetricChips(scoped, { scheduleAvailable });
    renderTodayUnclosedBanner(data);
    document.getElementById('todaySummary').innerHTML = scheduleAvailable ? ''
        : '<p class="hr-today-schedule-notice" role="status">Не вдалося завантажити графік. Відмітки присутності доступні.</p>';

    const list = document.getElementById('todayList');
    if (allItems.length === 0) {
        list.innerHTML = `<div class="hr-today-empty">${historical ? 'За цей день немає відміток.' : 'Немає активних співробітників'}</div>`;
        return;
    }
    if (visibleItems.length === 0) {
        list.innerHTML = '<div class="hr-today-empty">Нічого не знайдено за цим фільтром <button type="button" class="btn-page-secondary" data-today-reset>Скинути</button></div>';
        bindTodayBoard(list);
        return;
    }

    const ctx = todayCardContext(data);
    const focusedButton = document.activeElement;
    const focusedRow = focusedButton?.matches?.('.hr-today-clock-actions button')
        && list.contains(focusedButton) && focusedButton.closest('[data-staff-id]');
    const stats = {
        absent: todayMetricItems('absent', visibleItems).length,
        waiting: todayMetricItems('waiting', visibleItems).length,
        shift: todayMetricItems('shift', visibleItems).length,
        left: todayMetricItems('left', visibleItems).length,
        unclosed: visibleItems.filter(item => todayItemState(item) === 'unclosed').length
    };
    list.innerHTML = renderTodayBoard(visibleItems, ctx, { scheduleAvailable, stats });
    bindTodayBoard(list);
    if (focusedRow) {
        focusTodayClockControl(list.querySelector(`[data-staff-id="${Number(focusedRow.dataset.staffId)}"]`), focusedButton);
    }
}

function focusTodayClockControl(row, previousButton) {
    const control = ['hr-today-more', 'hr-today-absence-btn', 'hr-today-pick-time', 'hr-clock-btn']
        .find(className => previousButton?.classList?.contains(className));
    const preferred = `.${control || 'hr-clock-btn'}:not(:disabled)`;
    (row?.querySelector(preferred) || row?.querySelector('.hr-clock-btn:not(:disabled), .hr-today-more:not(:disabled)') || row)
        ?.focus({ preventScroll: true });
}

// ==========================================
// TODAY ROW MENU «⋯» (№17, №20: no right-click-only actions)
// ==========================================

function todayRowMenuItems(item, ctx = todayCardContext()) {
    const entries = [];
    const staffId = Number(item.staff_id);
    const record = item.record;
    const state = todayItemState(item, { date: ctx.date });
    const profile = todayProfileActionTarget(staffId);
    if (profile) entries.push({ label: profile.label, run: profile.run });
    if (canOpenTodayStaffSchedule()) {
        const freelanceDate = item.is_reserve ? ctx.date : '';
        entries.push({ label: 'Графік', ariaLabel: `Відкрити графік: ${item.staff_name}`,
            href: todayStaffScheduleHref(staffId, freelanceDate), run: () => openTodayStaffSchedule(staffId, freelanceDate) });
    }
    if (!ctx.canManageAttendance) return entries;
    const canFinishPrevious = todayCanFinishPrevious(item, ctx);
    const openBreak = record?.break_intervals?.at(-1) && !record.break_intervals.at(-1).endedAt;
    const canManageBreak = record?.id && record.clock_in && record.record_version && Array.isArray(record.break_intervals);
    const canRecordBreakNow = canManageBreak && isTodayItemOnShift(item) && (!ctx.historical || canFinishPrevious);
    if (canRecordBreakNow) {
        entries.push({ label: openBreak ? 'Завершити перерву' : 'Почати перерву', run: () => handleTodayBreak(staffId, openBreak ? 'finish' : 'start') });
    } else if (canManageBreak && openBreak) {
        entries.push({ label: 'Підтвердити завершення перерви', run: trigger => openTodayBreakConfirmation(staffId, trigger) });
    }
    const reviewRequired = todayFilters.reviewOnly || Boolean(record?.auto_closed && isTodayItemAwaitingDeparture(item));
    if (record?.id && record.clock_in && (!ctx.historical || reviewRequired || canFinishPrevious)) {
        entries.push({ label: reviewRequired ? 'Звірити зміну' : 'Виправити час', run: trigger => openCorrectionModal(staffId, trigger, reviewRequired) });
    }
    if (!ctx.historical && state === 'on_shift') {
        if (record?.can_cancel_arrival === true) {
            entries.push({ label: 'Скасувати прихід', run: () => handleClock(staffId, 'cancel') });
        } else if (todayVisibleBreaks(record).length || record?.break_intervals?.length) {
            // TODO(sched-server): use record.cancel_arrival_blocked_reason when published.
            entries.push({ label: 'Скасувати прихід', disabled: true, hint: record?.cancel_arrival_blocked_reason || 'Недоступно: є перерва — виправте час' });
        }
    }
    if (!ctx.historical && record?.can_cancel_departure === true && record.record_version) {
        entries.push({ label: 'Скасувати вихід', run: () => handleClock(staffId, 'cancel-out') });
    }
    return entries;
}

let todayRowMenuState = null;

function closeTodayRowMenu({ restoreFocus = false } = {}) {
    const menu = document.getElementById('todayRowMenu');
    const previous = todayRowMenuState;
    todayRowMenuState = null;
    if (menu) {
        menu.hidden = true;
        menu.replaceChildren();
    }
    previous?.anchor?.setAttribute?.('aria-expanded', 'false');
    if (restoreFocus && previous?.anchor?.isConnected) previous.anchor.focus({ preventScroll: true });
}

function ensureTodayRowMenu() {
    let menu = document.getElementById('todayRowMenu');
    if (menu) return menu;
    menu = document.createElement('div');
    menu.id = 'todayRowMenu';
    menu.className = 'hr-today-row-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    document.body.appendChild(menu);
    menu.addEventListener('keydown', event => {
        const items = [...menu.querySelectorAll('[role="menuitem"]')];
        const index = items.indexOf(document.activeElement);
        if (event.key === 'Escape') {
            event.preventDefault();
            closeTodayRowMenu({ restoreFocus: true });
        } else if (event.key === 'Tab') {
            closeTodayRowMenu();
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && items.length) {
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[next].focus();
        }
    });
    document.addEventListener('pointerdown', event => {
        if (!todayRowMenuState || menu.contains(event.target) || todayRowMenuState.anchor?.contains?.(event.target)) return;
        closeTodayRowMenu();
    });
    window.addEventListener('resize', () => closeTodayRowMenu());
    document.addEventListener('scroll', event => {
        // Ignore the scroll that the opening click itself may cause (scroll-into-view, focus).
        if (todayRowMenuState && !menu.contains(event.target) && Date.now() - todayRowMenuState.openedAt > 300) closeTodayRowMenu();
    }, true);
    return menu;
}

function openTodayRowMenu(staffId, anchor, point = null) {
    const item = todayData?.data?.find(row => Number(row.staff_id) === Number(staffId));
    if (!item) return;
    if (todayRowMenuState && todayRowMenuState.staffId === Number(staffId) && !point) {
        closeTodayRowMenu({ restoreFocus: true });
        return;
    }
    const entries = todayRowMenuItems(item);
    if (!entries.length) return;
    const menu = ensureTodayRowMenu();
    closeTodayRowMenu();
    menu.setAttribute('aria-label', `Дії: ${item.staff_name}`);
    menu.innerHTML = entries.map((entry, index) => {
        const body = `<span>${escapeHtml(entry.label)}</span>${entry.hint ? `<small>${escapeHtml(entry.hint)}</small>` : ''}`;
        const label = entry.ariaLabel ? ` aria-label="${escapeHtml(entry.ariaLabel)}"` : '';
        // Links keep «open in a new tab» (Ctrl/⌘/Shift/middle click); a plain click stays in place.
        return entry.href && !entry.disabled
            ? `<a role="menuitem" class="hr-today-row-menu-item" data-index="${index}" href="${escapeHtml(entry.href)}"${label} tabindex="-1">${body}</a>`
            : `<button type="button" role="menuitem" class="hr-today-row-menu-item" data-index="${index}"${label}
                ${entry.disabled ? 'aria-disabled="true"' : ''} tabindex="-1">${body}</button>`;
    }).join('');
    const trigger = anchor || document.querySelector(`#todayList [data-staff-id="${Number(staffId)}"] .hr-today-more`);
    menu.querySelectorAll('[role="menuitem"]').forEach(button => {
        button.onclick = event => {
            event.stopPropagation();
            const entry = entries[Number(button.dataset.index)];
            if (!entry || entry.disabled) return;
            if (entry.href && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) {
                closeTodayRowMenu();
                return;
            }
            event.preventDefault();
            closeTodayRowMenu();
            entry.run(trigger);
        };
    });
    todayRowMenuState = { staffId: Number(staffId), anchor: trigger, openedAt: Date.now() };
    trigger?.setAttribute?.('aria-expanded', 'true');
    menu.hidden = false;
    const rect = point ? { left: point.x, right: point.x, top: point.y, bottom: point.y } : trigger.getBoundingClientRect();
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, point ? rect.left : rect.right - width));
    const below = rect.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.querySelector('[role="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true })
        || menu.querySelector('[role="menuitem"]')?.focus({ preventScroll: true });
}

function openTodayRowMenuAt(event, staffId) {
    if (isTodayRecoveryReadOnly()) return;
    event.preventDefault();
    openTodayRowMenu(staffId, document.querySelector(`#todayList [data-staff-id="${Number(staffId)}"] .hr-today-more`), { x: event.clientX, y: event.clientY });
}

// Kept for the HR init sequence; the right-click menu is now the same «⋯» menu.
function initContextMenu() {
    ensureTodayRowMenu();
}

// ==========================================
// «НЕ ПРИЙДЕ…» (№17 S-2)
// ==========================================

const TODAY_ABSENCE_LABELS = Object.freeze({ sick: 'хвороба', vacation: 'відпустка', day_off: 'вихідний', no_show: 'без поважної причини' });

function openTodayAbsenceDialog(staffId) {
    const dialog = document.getElementById('hrTodayAbsenceDialog');
    const item = todayData?.data?.find(row => Number(row.staff_id) === Number(staffId));
    const pastDay = Boolean(todayReviewDate);
    if (!dialog || dialog.open || !item || item.record || isTodayRecoveryReadOnly()) return;
    if (pastDay && !todayMarkAbsentPastDaysAllowed(todayListDate())) return;
    const form = dialog.querySelector('form');
    const error = document.getElementById('hrTodayAbsenceError');
    const save = form.querySelector('[type="submit"]');
    const cancel = form.querySelector('[data-absence-cancel]');
    const trigger = document.activeElement;
    const context = teamAccessContext();
    const date = todayListDate();
    const reviewDate = todayReviewDate;
    const plan = todayPlannedRange(item);
    form.reset();
    error.hidden = true;
    const unexcused = form.querySelector('[data-absence-unexcused]');
    if (unexcused) unexcused.hidden = todayData?.capabilities?.markAbsentUnexcused !== true;
    const replace = form.querySelector('.hr-today-absence-replace');
    if (replace) replace.hidden = pastDay;
    document.getElementById('hrTodayAbsenceTitle').textContent = `${item.staff_name} ${pastDay ? 'не прийшов' : 'не прийде'}`;
    document.getElementById('hrTodayAbsenceMeta').textContent = [formatTodayDayLabel(date),
        plan.start ? `план ${plan.start}–${plan.end}` : ''].filter(Boolean).join(' · ');
    const showError = message => {
        error.textContent = message;
        error.hidden = false;
    };
    cancel.onclick = () => dialog.close();
    dialog.oncancel = event => { if (save.disabled) event.preventDefault(); };
    dialog.onclose = () => {
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
        else focusTodayClockControl(document.querySelector(`#todayList [data-staff-id="${Number(staffId)}"]`), trigger);
    };
    form.onsubmit = async event => {
        event.preventDefault();
        if (save.disabled) return;
        const status = form.elements.absenceStatus.value;
        if (!status) {
            showError('Оберіть причину.');
            return;
        }
        if (context !== teamAccessContext() || date !== todayListDate() || todayReviewDate !== reviewDate) {
            showError('Дата змінилася. Закрийте вікно й відкрийте його знову.');
            return;
        }
        save.disabled = cancel.disabled = true;
        error.hidden = true;
        try {
            const notes = form.elements.absenceNotes.value.trim();
            const result = await hrFetch('/mark-absent', {
                method: 'POST',
                body: JSON.stringify({ staff_id: Number(staffId), status, ...(pastDay ? { date } : {}), ...(notes ? { notes } : {}) })
            });
            if (context !== teamAccessContext()) return;
            if (!result?.success) {
                showError(result?.error || 'Не вдалося зберегти. Спробуйте ще раз.');
                return;
            }
            const findReplacement = !pastDay && form.elements.absenceReplace.checked;
            dialog.close();
            const label = TODAY_ABSENCE_LABELS[status] || status;
            const canUndo = todayData?.capabilities?.markAbsentCancel === true && result.data?.id && result.data.undo_available === true;
            showTodayActionToast(`${item.staff_name}: ${label}`, canUndo ? () => cancelTodayAbsence(staffId, result.data.id) : null);
            await loadToday({ keepOnError: true });
            if (findReplacement) await openTodayStaffSchedule(staffId, item.is_reserve ? date : '');
        } catch (requestError) {
            console.warn('HR mark absent failed', requestError);
            showError('Не вдалося зберегти. Перевірте звʼязок і спробуйте ще раз.');
        } finally {
            save.disabled = cancel.disabled = false;
        }
    };
    dialog.showModal();
}

// Undo removes only the record «Не прийде…» just created (server checks it is unchanged).
async function cancelTodayAbsence(staffId, recordId) {
    const result = await hrFetch(`/records/${Number(recordId)}/cancel-absence`, {
        method: 'POST', body: JSON.stringify({ staff_id: Number(staffId) })
    }).catch(() => null);
    showNotification(result?.success ? 'Позначку скасовано' : (result?.error || 'Не вдалося скасувати позначку'), result?.success ? 'success' : 'error');
    await loadToday({ keepOnError: true });
}

// №21 S-12: every change says what happened and offers «Скасувати» in the toast instead of a confirm dialog.
function showTodayActionToast(message, undo = null, type = 'success') {
    const options = { pauseOnInteract: true, durationMs: undo ? 10000 : 5000 };
    if (undo) options.actions = [{ label: 'Скасувати', onClick: () => { void undo(); } }];
    const toast = showNotification(message, type, options);
    toast?.classList?.add('hr-today-action-toast');
    return toast;
}

function showTodayDepartureNotification(message, type) {
    return showTodayActionToast(message, null, type);
}

// ==========================================
// TIME DIALOGS (№18 S-3, №19 S-4, №15 A-36, №22 S-13)
// ==========================================

function todayLatenessText(minutes) {
    if (minutes > TODAY_ABSENCE_GRACE_MINUTES) return `Запізнення ${hrLatenessText(minutes)}`;
    if (minutes < -TODAY_ABSENCE_GRACE_MINUTES) return `Раніше плану на ${formatTodayDuration(-minutes)}`;
    return 'Вчасно';
}

function todayBreakMinutes(record = {}) {
    return todayVisibleBreaks(record).reduce((sum, interval) => {
        if (!interval.endedAt) return sum;
        return sum + Math.max(0, Math.round((new Date(interval.endedAt) - new Date(interval.startedAt)) / 60000));
    }, 0);
}

// Browser preview of the outcome; the server stays the source of truth (thresholds 5 / 15 / 15 min).
function todayClockOutcome(item, action, time) {
    const value = todayClockToMinutes(time);
    if (value === null) return '';
    const plan = todayPlannedRange(item);
    if (action === 'in') {
        const start = todayClockToMinutes(plan.start);
        return start === null ? 'Без плану — запізнення не рахується' : todayLatenessText(value - start);
    }
    const arrival = item.record?.clock_in ? todayClockToMinutes(fmtTimeFromISO(item.record.clock_in)) : null;
    const parts = [];
    const end = todayClockToMinutes(plan.end);
    if (end !== null) {
        const diff = value - end;
        if (diff < -15) parts.push(`Ранній вихід ${formatTodayDuration(-diff)}`);
        else if (diff > 15) parts.push(`Понаднормово ${formatTodayDuration(diff)}`);
        else parts.push('Вчасно');
    }
    if (arrival !== null) {
        let worked = value - arrival;
        if (worked < 0) worked += 24 * 60;
        worked = Math.max(0, worked - todayBreakMinutes(item.record));
        parts.push(`відпрацьовано ${formatTodayDuration(worked)}`);
    }
    return parts.join(' · ');
}

function openTodayClockTime(staffId, action) {
    const dialog = document.getElementById('hrTodayClockDialog');
    const item = todayData?.data?.find(row => Number(row.staff_id) === staffId);
    if (!dialog || dialog.open || !item || isTodayRecoveryReadOnly() || todayClockPending.has(staffId)
        || !todayClockDateAllowed(action, todayData.date)) return;

    const form = document.getElementById('hrTodayClockForm');
    const time = document.getElementById('hrTodayClockTime');
    const error = document.getElementById('hrTodayClockError');
    const cancel = document.getElementById('hrTodayClockCancel');
    const outcome = document.getElementById('hrTodayClockOutcome');
    const quick = document.getElementById('hrTodayClockQuick');
    const save = form.querySelector('[type="submit"]');
    const date = todayData.date || hrTodayKyivDate();
    const actionDate = hrTodayKyivDate();
    const context = teamAccessContext();
    const clockIn = item.record?.clock_in;
    const isExit = action === 'out';
    const plan = todayPlannedRange(item);
    const trigger = document.activeElement?.closest?.(`#todayList [data-staff-id="${staffId}"]`) ? document.activeElement : null;
    document.getElementById('hrTodayClockTitle').textContent = isExit ? 'Завершити зміну' : 'Почати зміну';
    const facts = [
        item.staff_name,
        todayReviewDate ? `зміна за ${formatTodayDayLabel(date)}` : '',
        plan.start ? `план ${plan.start}–${plan.end}` : 'без плану',
        isExit && clockIn ? `прихід ${fmtTimeFromISO(clockIn)}` : ''
    ].filter(Boolean);
    document.getElementById('hrTodayClockStaff').textContent = facts.join(' · ');
    const nowValue = fmtTimeFromISO(new Date());
    const unclosed = isExit && (todayReviewDate || item.record?.auto_closed || todayPlanEndPassed(item));
    time.value = unclosed && plan.end ? plan.end : nowValue;
    const quickOptions = [{ label: 'Зараз', value: nowValue }];
    if (isExit && plan.end) quickOptions.push({ label: 'Кінець плану', value: plan.end });
    if (!isExit && plan.start) quickOptions.push({ label: 'Початок плану', value: plan.start });
    if (todayReviewDate) quickOptions.shift();
    quick.innerHTML = quickOptions.map(option => `<button type="button" class="hr-today-quick-time" data-value="${escapeHtml(option.value)}">
        ${escapeHtml(option.label)} <strong>${escapeHtml(option.value)}</strong></button>`).join('');
    const updateOutcome = () => { outcome.textContent = todayClockOutcome(item, action, time.value); };
    quick.querySelectorAll('[data-value]').forEach(button => {
        button.onclick = () => {
            time.value = button.dataset.value;
            updateOutcome();
        };
    });
    time.oninput = updateOutcome;
    updateOutcome();
    error.hidden = true;

    const showError = message => {
        error.textContent = message;
        error.hidden = false;
    };
    cancel.onclick = () => dialog.close();
    dialog.oncancel = event => {
        if (save.disabled) event.preventDefault();
    };
    dialog.onclose = () => {
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
        else focusTodayClockControl(document.querySelector(`#todayList [data-staff-id="${staffId}"]`), trigger);
    };
    form.onsubmit = async event => {
        event.preventDefault();
        if (save.disabled) return;
        const current = todayData?.data?.find(row => Number(row.staff_id) === staffId);
        if (!current || context !== teamAccessContext() || date !== (todayData.date || hrTodayKyivDate())
            || actionDate !== hrTodayKyivDate() || !todayClockDateAllowed(action, date, actionDate)
            || current.record?.id !== item.record?.id || current.record?.clock_in !== clockIn || isTodayRecoveryReadOnly()
            || (isExit ? !isTodayItemAwaitingDeparture(current) : Boolean(current.record?.clock_out))) {
            showError('Відмітка або дата змінилася. Закрийте вікно й відкрийте його знову.');
            return;
        }
        save.disabled = cancel.disabled = time.disabled = true;
        error.hidden = true;
        try {
            const saved = await handleClock(staffId, action, { time: time.value, showError });
            if (saved) dialog.close();
        } finally {
            save.disabled = cancel.disabled = time.disabled = false;
        }
    };
    dialog.showModal();
}

function openTodayBreakConfirmation(staffId, opener = null) {
    const dialog = document.getElementById('hrTodayBreakDialog');
    const item = todayData?.data?.find(row => Number(row.staff_id) === staffId);
    if (!dialog || dialog.open || !item?.record?.record_version || isTodayRecoveryReadOnly() || !canManageHrSchedule()) return;
    const form = dialog.querySelector('form');
    const offset = form.querySelector('[data-break-offset]');
    const error = document.getElementById('hrTodayBreakError');
    const cancel = form.querySelector('[type="button"]');
    const save = form.querySelector('[type="submit"]');
    // From the row «⋯» menu the opener is the «⋯» button; focus goes back there on close.
    const trigger = opener?.isConnected ? opener : document.activeElement;
    const context = teamAccessContext();
    const date = todayData.date;
    const rowSelector = `#todayList [data-staff-id="${staffId}"]`;
    form.reset();
    offset.hidden = error.hidden = true;
    document.getElementById('hrTodayBreakStaff').textContent = item.staff_name;
    const showError = message => {
        error.textContent = message;
        error.hidden = false;
    };
    cancel.onclick = () => dialog.close();
    dialog.oncancel = event => {
        if (save.disabled) event.preventDefault();
    };
    dialog.onclose = () => {
        if (trigger?.isConnected && trigger !== document.body) {
            trigger.focus({ preventScroll: true });
            return;
        }
        const row = document.querySelector(rowSelector);
        (row?.querySelector('.hr-today-more') || row)?.focus({ preventScroll: true });
    };
    form.onsubmit = async event => {
        event.preventDefault();
        if (save.disabled) return;
        const current = todayData?.data?.find(row => Number(row.staff_id) === staffId)?.record;
        if (context !== teamAccessContext() || date !== todayData?.date
            || current?.id !== item.record.id || current?.record_version !== item.record.record_version
            || isTodayRecoveryReadOnly() || !canManageHrSchedule()) {
            showError('Запис змінився. Закрийте вікно й відкрийте його знову.');
            return;
        }
        error.hidden = true;
        save.disabled = cancel.disabled = true;
        try {
            if (await handleTodayBreak(staffId, 'confirm', form, showError)) dialog.close();
        } finally {
            save.disabled = cancel.disabled = false;
        }
    };
    dialog.showModal();
}

async function handleTodayBreak(staffId, action, form = null, showError = message => showNotification(message, 'error')) {
    if (isTodayRecoveryReadOnly() || !canManageHrSchedule() || todayClockPending.has(staffId)) return;
    const record = todayData?.data?.find(item => Number(item.staff_id) === staffId)?.record;
    if (!record?.id || !record.record_version) return;
    const context = teamAccessContext();
    const date = todayData.date;
    const selectedRow = `#todayList [data-staff-id="${staffId}"]`;
    const button = document.activeElement;
    const body = { break_action: action, record_version: record.record_version };
    if (form) {
        body.break_ended_at_local = form.elements.endedAt.value;
        if (!form.querySelector('[data-break-offset]').hidden) body.break_offset = form.elements.offset.value;
        body.notes = form.elements.reason.value;
    }
    todayClockPending.add(staffId);
    document.querySelectorAll(`${selectedRow} .hr-today-clock-actions button`).forEach(control => {
        if (!control.disabled) {
            control.disabled = true;
            control.dataset.breakPending = 'true';
        }
    });
    try {
        const result = await hrFetch(`/records/${record.id}/correct`, { method: 'PUT', body: JSON.stringify(body) });
        if (context !== teamAccessContext() || date !== todayData?.date) return;
        if (!result?.success) {
            showError(result?.error || 'Не вдалося зберегти перерву.');
            if (form && result?.code === 'ATTENDANCE_BREAK_TIME_AMBIGUOUS') {
                form.querySelector('[data-break-offset]').hidden = false;
                form.elements.offset.focus();
            }
            if (result?.code === 'ATTENDANCE_BREAK_STALE') await loadToday({ keepOnError: true });
            return;
        }
        todayRequestSeq++;
        todayData = { ...todayData, data: todayData.data.map(item => Number(item.staff_id) === staffId
            ? { ...item, record: { ...item.record, ...result.data, can_cancel_arrival: false } } : item) };
        todayClockPending.delete(staffId);
        renderToday(todayData);
        if (!button?.isConnected) {
            const row = document.querySelector(selectedRow);
            (row?.querySelector('[data-today-break]') || row)?.focus();
        }
        showNotification(action === 'start' ? 'Перерву почато' : 'Завершення перерви збережено', 'success');
        return true;
    } catch (error) {
        console.warn('HR break request failed', error);
        showError('Не вдалося зберегти перерву.');
    } finally {
        todayClockPending.delete(staffId);
        document.querySelectorAll(`${selectedRow} [data-break-pending]`).forEach(control => {
            control.disabled = false;
            delete control.dataset.breakPending;
        });
    }
}

async function handleClock(staffId, action, manual = null) {
    if (isTodayRecoveryReadOnly() || todayClockPending.has(staffId)
        || !todayClockDateAllowed(action, todayData?.date)) return;
    const todayItem = todayData?.data?.find(item => Number(item.staff_id) === Number(staffId));
    if (!todayItem) return;
    const onShift = isTodayItemAwaitingDeparture(todayItem);
    const cancelOut = action === 'cancel-out';
    if (!cancelOut && (action === 'in') === onShift) return;
    const showError = manual?.showError || (message => showNotification(message, 'error'));
    if (action === 'cancel' && (!canManageHrSchedule() || todayItem.record?.can_cancel_arrival !== true)) return;
    if (cancelOut && (!canManageHrSchedule() || todayItem.record?.can_cancel_departure !== true
        || !todayItem.record.record_version)) return;
    const canStartToday = todayItem.is_reserve
        ? todayItem.shift?.segments?.some(segment => (segment.workMode ?? segment.work_mode) === 'freelance')
        : isHrScheduleableStaffForDate(todayItem, todayData.date || hrTodayKyivDate());
    if (action === 'in' && !canStartToday) {
        showError(hrScheduleableStaffErrorMessage({ code: 'STAFF_NOT_SCHEDULEABLE' }));
        return;
    }
    const context = teamAccessContext();
    const date = todayData.date;
    const actionDate = hrTodayKyivDate();
    const name = todayItem.staff_name;
    const clockIn = todayItem.record?.clock_in;
    const rowSelector = `#todayList [data-staff-id="${staffId}"]`;
    const focusedControl = document.activeElement;
    let saved = false;
    let feedback = null;
    todayClockPending.add(staffId);
    try {
        // №21 S-12: no confirm dialogs — the toast carries «Скасувати».
        // №22 S-13: the pay rule is not shown to the shift admin. RED-SCHEDULE-CLOCKOUT-ACTUAL (owner 2026-12-13): pay by actual time everywhere.
        const body = { staff_id: staffId };
        if (action !== 'cancel' && !cancelOut && date) body.date = todayReviewDate ? actionDate : date;
        if (manual) body.time = manual.time;
        let endpoint = '/clock-in';
        if (action === 'out') {
            endpoint = '/clock-out';
            body.settlement_mode = 'actual_time';
            body.clock_in = clockIn;
            body.record_version = todayItem.record.record_version;
            if (todayReviewDate) body.record_id = todayItem.record.id;
        } else if (action === 'cancel') {
            endpoint = '/clock-in/cancel';
            body.record_id = todayItem.record.id;
            body.clock_in = clockIn;
        } else if (cancelOut) {
            endpoint = '/clock-out';
            body.action = 'cancel';
            body.record_id = todayItem.record.id;
            body.record_version = todayItem.record.record_version;
        }
        if (context !== teamAccessContext() || date !== todayData?.date || actionDate !== hrTodayKyivDate()
            || isTodayRecoveryReadOnly()) return;
        document.querySelectorAll(`${rowSelector} .hr-today-clock-actions button`)
            .forEach(button => { button.disabled = true; });
        const result = await hrFetch(endpoint, { method: 'POST', body: JSON.stringify(body) });
        if (context !== teamAccessContext() || date !== todayData?.date) return;
        if (!result?.success) {
            const fallback = cancelOut ? 'Не вдалося скасувати вихід.' : 'Не вдалося зберегти відмітку';
            showError(result && !(result.status >= 500) ? hrScheduleableStaffErrorMessage(result, fallback) : fallback);
            if (cancelOut || result?.code === 'ATTENDANCE_DEPARTURE_STALE') await loadToday({ keepOnError: true });
            return;
        }
        // Invalidate earlier reads and show the committed response before the refresh.
        todayRequestSeq++;
        todayData = {
            ...todayData,
            summary: null,
            data: todayData.data.map(item => Number(item.staff_id) === staffId ? { ...item, record: result.data } : item)
        };
        saved = true;
        const actual = fmtTimeFromISO(action === 'out' ? result.data?.clock_out : result.data?.clock_in);
        if (cancelOut) {
            feedback = { message: `${name}: вихід скасовано, зміна знову відкрита` };
        } else if (action === 'cancel') {
            feedback = { message: `${name}: прихід скасовано` };
        } else if (action === 'out') {
            feedback = {
                message: `${name}: зміну завершено${actual ? ` о ${actual}` : ''}`,
                undo: result.data?.can_cancel_departure === true && !todayReviewDate && canManageHrSchedule()
                    ? () => undoTodayDeparture(staffId) : null
            };
        } else {
            feedback = {
                message: `${name}: зміну почато${actual ? ` о ${actual}` : ''}`,
                undo: result.data?.can_cancel_arrival === true && canManageHrSchedule() ? () => undoTodayArrival(staffId) : null
            };
        }
    } catch (error) {
        console.warn('HR attendance request failed', error);
        showError('Не вдалося зберегти відмітку. Оновіть дані та спробуйте ще раз.');
        if (cancelOut) await loadToday({ keepOnError: true });
    } finally {
        todayClockPending.delete(staffId);
        if (context === teamAccessContext() && todayData) {
            const restoreFocus = focusedControl?.matches?.(`${rowSelector} button`)
                && (!focusedControl.isConnected || document.activeElement === document.body || document.activeElement === focusedControl);
            renderToday(todayData);
            if (restoreFocus) focusTodayClockControl(document.querySelector(rowSelector), focusedControl);
        }
        if (feedback && context === teamAccessContext()) showTodayActionToast(feedback.message, feedback.undo || null);
    }
    if (saved) await loadToday({ keepOnError: true });
    return saved;
}

async function todayFreshRecord(staffId, predicate) {
    let item = todayData?.data?.find(row => Number(row.staff_id) === Number(staffId));
    if (!predicate(item)) {
        await loadToday({ keepOnError: true });
        item = todayData?.data?.find(row => Number(row.staff_id) === Number(staffId));
    }
    return predicate(item) ? item : null;
}

async function undoTodayArrival(staffId) {
    const item = await todayFreshRecord(staffId, row => row?.record?.can_cancel_arrival === true && isTodayItemOnShift(row));
    if (!item) {
        showNotification('Прихід уже змінився — скасувати не вийде. Скористайтеся «Виправити час».', 'error');
        return;
    }
    await handleClock(Number(staffId), 'cancel');
}

async function undoTodayDeparture(staffId) {
    const item = await todayFreshRecord(staffId, row => row?.record?.can_cancel_departure === true && row.record.record_version);
    if (!item) {
        showNotification('Вихід уже змінився — скасувати не вийде. Скористайтеся «Виправити час».', 'error');
        return;
    }
    await handleClock(Number(staffId), 'cancel-out');
}

function todayClockDateAllowed(action, listDate, currentDate = hrTodayKyivDate()) {
    if (!todayReviewDate) return true;
    if (action !== 'out' || !canManageHrSchedule() || !listDate) return false;
    const previous = new Date(`${currentDate}T00:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    return listDate === previous.toISOString().slice(0, 10);
}

function hrTodayKyivDate(now = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(now);
    const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${map.year}-${map.month}-${map.day}`;
}

function syncHrRealtimeDateSubscription(now = new Date()) {
    if (typeof ParkWS === 'undefined' || !ParkWS || typeof ParkWS.subscribeDate !== 'function') return null;
    const nextDate = hrTodayKyivDate(now);
    if (hrRealtimeSubscribedDate === nextDate) return nextDate;

    const previousDate = hrRealtimeSubscribedDate;
    ParkWS.subscribeDate(nextDate);
    hrRealtimeSubscribedDate = nextDate;
    if (previousDate && typeof ParkWS.unsubscribeDate === 'function') {
        ParkWS.unsubscribeDate(previousDate);
    }
    return nextDate;
}

// HR_BACKGROUND_REFRESH_START
// Coordinate optional reads only. Explicit post-mutation/manual loadToday calls
// keep their existing freshness and request-sequence guarantees.
function createHrReadRefreshController(options) {
    let flight = null;
    let trailing = false;
    let stopped = false;

    function request(reason = 'poll') {
        if (stopped || !options.isActive()) return Promise.resolve(null);
        const key = options.contextKey();
        if (flight && flight.key === key) {
            // A new attendance event can be newer than the running read.
            // Keep one trailing refresh; timer ticks can share that read.
            if (reason !== 'poll') trailing = true;
            return flight.promise;
        }
        const entry = { key, promise: null };
        flight = entry;
        trailing = false;
        entry.promise = Promise.resolve().then(() => {
            if (flight !== entry || stopped || !options.isActive()) return null;
            if (options.contextKey() !== key) { trailing = true; return null; }
            return options.read();
        }).catch(error => {
            try { options.onError?.(error); } catch { /* optional refresh */ }
            return null;
        }).finally(() => {
            if (flight !== entry) return;
            flight = null;
            const refreshAgain = trailing;
            trailing = false;
            if (refreshAgain && !stopped && options.isActive()) void request('followup');
        });
        return entry.promise;
    }

    return {
        request,
        stop() { stopped = true; trailing = false; }
    };
}

let hrTodayReadRefresh = null;
let hrRealtimeListenersInitialized = false;

function requestHrTodayAutoRefresh(reason) {
    if (!hrTodayReadRefresh) {
        hrTodayReadRefresh = createHrReadRefreshController({
            isActive: () => document.visibilityState !== 'hidden'
                && document.querySelector('.hr-tab.active')?.dataset.tab === 'today',
            contextKey: () => `${teamAccessContext()}|${hrTodayKyivDate()}`,
            read: () => loadToday({ background: true }),
            onError: () => console.warn('Не вдалося автоматично оновити HR за сьогодні')
        });
    }
    return hrTodayReadRefresh.request(reason);
}

function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
        if (document.visibilityState === 'hidden') return;
        syncHrRealtimeDateSubscription();
        void requestHrTodayAutoRefresh('poll');
    }, 30000);
}

function updateTodaySyncState(connected) {
    const state = document.getElementById('todaySyncState');
    if (!state) return;
    state.dataset.state = connected ? 'live' : 'reconnecting';
    state.textContent = connected ? 'оновлюється саме' : 'перепідключення…';
}

function initHrRealtime() {
    if (typeof window === 'undefined' || hrRealtimeListenersInitialized) return;
    hrRealtimeListenersInitialized = true;
    // №90 S-11: link state is a quiet dot in the Today header, not a toast over the row buttons.
    window.addEventListener('wsStatusChange', event => updateTodaySyncState(event.detail?.connected === true));
    window.addEventListener('ws:hr-attendance', () => {
        const activeTab = document.querySelector('.hr-tab.active');
        if (!activeTab || activeTab.dataset.tab !== 'today' || document.visibilityState === 'hidden') return;
        if (hrRealtimeRefreshTimer) clearTimeout(hrRealtimeRefreshTimer);
        hrRealtimeRefreshTimer = setTimeout(() => {
            hrRealtimeRefreshTimer = null;
            void requestHrTodayAutoRefresh('realtime');
        }, 150);
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') return;
        syncHrRealtimeDateSubscription();
        void requestHrTodayAutoRefresh('visible');
    });
    window.addEventListener('beforeunload', () => {
        if (pollTimer) clearInterval(pollTimer);
        if (hrRealtimeRefreshTimer) clearTimeout(hrRealtimeRefreshTimer);
        pollTimer = null;
        hrRealtimeRefreshTimer = null;
        hrTodayReadRefresh?.stop();
    });
    if (typeof ParkWS !== 'undefined' && ParkWS && typeof ParkWS.connect === 'function') {
        syncHrRealtimeDateSubscription();
        ParkWS.connect();
    }
}
// HR_BACKGROUND_REFRESH_END

// ==========================================
// CORRECTION «Виправити час» (№18 S-3, №86 A-26)
// ==========================================

function openCorrectionModal(staffId, trigger, reviewMode = false) {
    if (isTodayRecoveryReadOnly()) return;
    if (!todayData) return;
    const item = todayData.data.find(d => Number(d.staff_id) === Number(staffId));
    if (!item || !item.record || !item.record.id) {
        showNotification('Немає запису для корекції', 'error');
        return;
    }
    const record = item.record;
    const clockIn = record.clock_in ? fmtTimeFromISO(record.clock_in) : '';
    const clockOut = record.clock_out ? fmtTimeFromISO(record.clock_out) : '';
    const plan = todayPlannedRange(item);
    todayCorrection = { recordId: String(record.id), version: record.record_version, clockIn, clockOut, reviewMode,
        context: teamAccessContext(), date: todayData.date, saving: false };
    const title = document.getElementById('corrTitle');
    if (title) title.textContent = `${reviewMode ? 'Звірити зміну' : 'Виправити час'} · ${formatTodayDayLabel(todayData.date || hrTodayKyivDate())}`;
    const subtitle = document.getElementById('corrSubtitle');
    if (subtitle) subtitle.textContent = [item.staff_name, plan.start ? `план ${plan.start}–${plan.end}` : 'без плану'].join(' · ');
    document.getElementById('corrRecordId').value = record.id;
    const inInput = document.getElementById('corrClockIn');
    const outInput = document.getElementById('corrClockOut');
    const notes = document.getElementById('corrNotes');
    inInput.value = clockIn;
    outInput.value = clockOut;
    notes.value = '';
    const outcome = document.getElementById('corrOutcome');
    const startMinutes = todayClockToMinutes(plan.start);
    const describe = value => {
        const minutes = todayClockToMinutes(value);
        return minutes === null || startMinutes === null ? '' : todayLatenessText(minutes - startMinutes).toLowerCase();
    };
    const updateOutcome = () => {
        if (!outcome) return;
        const before = describe(clockIn);
        const after = describe(inInput.value);
        outcome.textContent = before && after ? (before === after ? `Прихід: ${after}` : `Прихід: ${before} → ${after}`) : '';
        outcome.hidden = !outcome.textContent;
    };
    inInput.oninput = updateOutcome;
    updateOutcome();
    document.querySelectorAll('#corrReasonChips [data-reason]').forEach(chip => {
        chip.setAttribute('aria-pressed', 'false');
        chip.onclick = () => {
            document.querySelectorAll('#corrReasonChips [data-reason]').forEach(other => other.setAttribute('aria-pressed', other === chip ? 'true' : 'false'));
            notes.value = chip.dataset.reason === 'other' ? '' : chip.dataset.reason;
            notes.focus();
        };
    });
    renderCorrectionBreaks(staffId);
    showHrEditableModal('correctionModal', { trigger });
}

// №18 S-3: closed breaks are listed with «Прибрати»; a removal is saved at once with the reason from the form.
function renderCorrectionBreaks(staffId) {
    const breaks = document.getElementById('corrBreaks');
    if (!breaks) return;
    const record = todayData?.data?.find(d => Number(d.staff_id) === Number(staffId))?.record;
    const visible = record ? todayVisibleBreaks(record).filter(interval => interval.endedAt) : [];
    const canDelete = todayData?.capabilities?.breakDelete === true && canManageHrSchedule() && !isTodayRecoveryReadOnly();
    breaks.replaceChildren();
    breaks.hidden = !visible.length;
    if (!visible.length) return;
    const label = document.createElement('span');
    label.textContent = 'Перерви:';
    breaks.appendChild(label);
    visible.forEach(interval => {
        const text = formatTodayBreakInterval(interval);
        const chip = document.createElement('span');
        chip.className = 'hr-corr-break';
        chip.textContent = text;
        if (canDelete) {
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'hr-corr-break-remove';
            remove.textContent = '×';
            remove.setAttribute('aria-label', `Прибрати перерву ${text}`);
            remove.title = 'Прибрати перерву';
            remove.addEventListener('click', () => { void deleteCorrectionBreak(staffId, interval, remove); });
            chip.appendChild(remove);
        }
        breaks.appendChild(chip);
    });
}

async function deleteCorrectionBreak(staffId, interval, button) {
    const edit = todayCorrection;
    const notesInput = document.getElementById('corrNotes');
    const reason = notesInput?.value.trim();
    if (!edit || edit.saving || edit.context !== teamAccessContext() || edit.date !== todayData?.date) return;
    if (!reason) {
        showNotification('Вкажіть причину, потім приберіть перерву', 'error');
        notesInput?.focus();
        return;
    }
    edit.saving = true;
    button.disabled = true;
    try {
        const result = await hrFetch(`/records/${edit.recordId}/correct`, {
            method: 'PUT',
            body: JSON.stringify({ break_action: 'delete', break_started_at: interval.startedAt,
                record_version: edit.version, notes: reason })
        });
        if (todayCorrection !== edit || edit.context !== teamAccessContext()) return;
        if (!result?.success) {
            showNotification(result?.error || 'Не вдалося прибрати перерву', 'error');
            return;
        }
        edit.version = result.data.record_version;
        todayRequestSeq++;
        todayData = { ...todayData, data: todayData.data.map(item => Number(item.staff_id) === Number(staffId)
            ? { ...item, record: { ...item.record, record_version: result.data.record_version,
                break_intervals: result.data.visible_break_intervals || result.data.break_intervals } } : item) };
        renderCorrectionBreaks(staffId);
        renderToday(todayData);
        showTodayActionToast(`Перерву ${formatTodayBreakInterval(interval)} прибрано`);
        document.getElementById('corrNotes')?.focus();
    } catch {
        showNotification('Не вдалося прибрати перерву. Спробуйте ще раз.', 'error');
    } finally {
        edit.saving = false;
        if (button.isConnected) button.disabled = false;
    }
}

// ==========================================
// TAB 2: SCHEDULE
// ==========================================

function hrStaffScheduleShell() {
    return document.getElementById('hrStaffScheduleShell');
}

function hasHrStaffScheduleModule() {
    return !!hrStaffScheduleShell();
}

async function loadHrScheduleModule({ skipDraftRestore = false } = {}) {
    const shell = hrStaffScheduleShell();
    if (!shell) return loadSchedule();
    const panel = shell.closest('#tab-schedule');
    const isActive = () => panel?.classList.contains('active') && canViewHrTab('schedule');
    let context = null;
    const isCurrent = () => isActive() && (context === null || context === teamAccessContext());
    panel?.querySelector('[data-hr-schedule-load-error]')?.remove();
    try {
        if (typeof window.loadStaffSchedulePageModule === 'function') await window.loadStaffSchedulePageModule();
        if (!isActive()) return false;
        context = teamAccessContext();
        await window.StaffSchedulePage.init({
            mode: 'hr',
            host: shell,
            user: AppState.currentUser,
            skipDraftRestore
        });
        return isCurrent();
    } catch (error) {
        if (!isCurrent() || panel.querySelector('[data-hr-schedule-load-error]')) return false;
        console.warn('HR schedule could not load', error);
        const state = document.createElement('div');
        state.dataset.hrScheduleLoadError = '';
        state.setAttribute('role', 'alert');
        state.textContent = 'Не вдалося завантажити графік. ';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn-page-secondary';
        retry.textContent = 'Повторити';
        retry.addEventListener('click', () => loadHrScheduleModule({ skipDraftRestore }));
        state.appendChild(retry);
        shell.before(state);
        return false;
    }
}

async function refreshHrStaffScheduleAfterWorkSave(staffId) {
    const schedulePage = window.StaffSchedulePage;
    if (!schedulePage || typeof schedulePage.refresh !== 'function') {
        return { success: false, skipped: true, reason: 'refresh_unavailable' };
    }
    try {
        const result = await schedulePage.refresh({ staffId });
        if (result?.success === false && !result?.skipped) {
            console.warn('Staff schedule refresh after work save was incomplete', result);
        }
        return result;
    } catch (err) {
        console.warn('Staff schedule refresh after work save failed', err);
        return { success: false, error: err?.message || 'refresh_failed' };
    }
}

function initScheduleControls() {
    if (scheduleWeekStart) return;
    scheduleWeekStart = getMonday(new Date());

    document.getElementById('schedPrev')?.addEventListener('click', () => {
        if (scheduleView === 'week') {
            scheduleWeekStart.setDate(scheduleWeekStart.getDate() - 7);
        } else {
            scheduleWeekStart.setMonth(scheduleWeekStart.getMonth() - 1);
            scheduleWeekStart.setDate(1);
        }
        loadSchedule();
    });

    document.getElementById('schedNext')?.addEventListener('click', () => {
        if (scheduleView === 'week') {
            scheduleWeekStart.setDate(scheduleWeekStart.getDate() + 7);
        } else {
            scheduleWeekStart.setMonth(scheduleWeekStart.getMonth() + 1);
            scheduleWeekStart.setDate(1);
        }
        loadSchedule();
    });

    document.getElementById('schedToday')?.addEventListener('click', () => {
        scheduleWeekStart = getMonday(new Date());
        loadSchedule();
    });

    document.getElementById('schedCopy')?.addEventListener('click', copyWeek);

    document.querySelectorAll('.hr-view-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.hr-view-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            scheduleView = btn.dataset.view;
            if (scheduleView === 'month') {
                scheduleWeekStart = new Date(scheduleWeekStart.getFullYear(), scheduleWeekStart.getMonth(), 1);
            } else {
                scheduleWeekStart = getMonday(scheduleWeekStart);
            }
            loadSchedule();
        });
    });
}

async function loadSchedule() {
    if (hasHrStaffScheduleModule()) return loadHrScheduleModule();
    initScheduleControls();
    // Load staff and templates
    const [staffData, tplData] = await Promise.all([
        hrFetch('/staff?active=true'),
        hrFetch('/shift-templates')
    ]);
    if (staffData && staffData.success) scheduleStaff = hrScheduleableStaffForUi(staffData.data || []);
    if (tplData && tplData.success) {
        shiftTemplates = tplData.data;
        renderTemplateSelect();
    }

    let dates;
    if (scheduleView === 'week') {
        dates = getWeekDates(scheduleWeekStart);
    } else {
        dates = getMonthDates(scheduleWeekStart.getFullYear(), scheduleWeekStart.getMonth());
    }

    const from = formatDate(dates[0]);
    const to = formatDate(dates[dates.length - 1]);

    const shiftsData = await hrFetch(`/shifts?from=${from}&to=${to}`);
    if (shiftsData && shiftsData.success) {
        const scheduleableIds = new Set(scheduleStaff.map(staff => Number(staff.id)).filter(Number.isFinite));
        scheduleShifts = (Array.isArray(shiftsData.data) ? shiftsData.data : [])
            .filter(shift => scheduleableIds.has(Number(shift.staff_id)));
    }

    renderSchedule(dates);
}

function renderTemplateSelect() {
    const sel = document.getElementById('templateSelect');
    sel.innerHTML = shiftTemplates.map(t =>
        `<option value="${t.id}">${escapeHtml(t.name)} (${fmtTime(t.planned_start)}–${fmtTime(t.planned_end)})</option>`
    ).join('');
}

function legacyHrShiftSegments(shift = null) {
    return Array.isArray(shift?.segments)
        ? shift.segments.filter(segment => segment && (segment.shiftStart || segment.planned_start))
        : [];
}

function legacyHrShiftHasMultipleSegments(shift = null) {
    return legacyHrShiftSegments(shift).length > 1;
}

function legacyHrShiftSegmentLabel(segment = {}) {
    const start = fmtTime(segment.shiftStart || segment.shift_start || segment.planned_start);
    const end = fmtTime(segment.shiftEnd || segment.shift_end || segment.planned_end);
    const profession = professionTitle(segment.professionKey || segment.profession_key) || 'Професія не задана';
    const nextDay = ' (+1 день)';
    return `${start}${(segment.startDayOffset ?? segment.start_day_offset) === 1 ? nextDay : ''}–${end}${(segment.endDayOffset ?? segment.end_day_offset) === 1 ? nextDay : ''} · ${profession}`;
}

function legacyHrShiftMutationErrorMessage(result = {}, fallback = 'Не вдалося зберегти зміну') {
    if (result?.code === 'SUBSTITUTION_SOURCE_FROZEN') {
        return result.error || 'Зміна має погоджену підміну.';
    }
    if (result?.status === 409 || result?.code === 'HR_SHIFT_PLAN_STALE') {
        return 'План дня вже змінив інший менеджер. Відкрийте його у «Графіку команди» та оновіть дані.';
    }
    if (result?.code === 'HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT') {
        return 'Для нічного плану з кількома блоками явно оберіть день кожного блоку.';
    }
    if (result?.code === 'HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION') {
        return 'Перерва має бути коротшою за тривалість сегмента';
    }
    return hrScheduleableStaffErrorMessage(result, result?.error || fallback);
}

async function openCanonicalShiftDayPlan() {
    const context = editingShift ? { staffId: editingShift.staffId, date: editingShift.date } : null;
    if (!context) return;
    await closeHrEditableModal('shiftModal', true);
    const scheduleReady = await activateHrTab('schedule', { updateHash: true });
    if (!scheduleReady || !document.getElementById('tab-schedule')?.classList.contains('active')) return;
    const opened = await window.StaffSchedulePage?.openDayPlan?.(context.staffId, context.date);
    if (!opened) showNotification('Не вдалося відкрити план дня у «Графіку команди».', 'error');
}

function renderLegacyHrShiftPlanGuard(shift = null) {
    const modal = document.querySelector('#shiftModal .hr-modal');
    if (!modal) return false;
    let guard = document.getElementById('legacyShiftMultiSegmentGuard');
    if (!guard) {
        guard = document.createElement('section');
        guard.id = 'legacyShiftMultiSegmentGuard';
        guard.className = 'hr-shift-multi-guard';
        guard.hidden = true;
        modal.querySelector('.form-group')?.before(guard);
    }

    const segments = legacyHrShiftSegments(shift);
    const isMultiSegment = segments.length > 1;
    const protectedFields = ['shiftProfession', 'shiftStart', 'shiftEnd', 'shiftType', 'shiftBreak', 'shiftNotes', 'shiftSave'];
    protectedFields.forEach(id => {
        const field = document.getElementById(id);
        if (!field) return;
        if (isMultiSegment) {
            if (!field.hasAttribute('data-disabled-before-multi-guard')) {
                field.setAttribute('data-disabled-before-multi-guard', field.disabled ? 'true' : 'false');
            }
            field.disabled = true;
        } else if (field.hasAttribute('data-disabled-before-multi-guard')) {
            field.disabled = field.getAttribute('data-disabled-before-multi-guard') === 'true';
            field.removeAttribute('data-disabled-before-multi-guard');
        }
    });

    guard.hidden = !isMultiSegment;
    if (!isMultiSegment) {
        guard.replaceChildren();
        return false;
    }

    guard.innerHTML = `
        <div class="hr-shift-multi-guard__title">Цей день має ${segments.length} часові блоки</div>
        <p>Поля нижче показують лише compatibility envelope і не є фактичним робочим інтервалом. Редагування тут вимкнено, щоб не втратити блоки.</p>
        <div class="hr-shift-multi-guard__segments">
            ${segments.map(segment => `<span>${escapeHtml(legacyHrShiftSegmentLabel(segment))}</span>`).join('')}
        </div>
        <button type="button" class="btn-primary hr-shift-multi-guard__open">Відкрити план дня у Графіку команди</button>`;
    guard.querySelector('.hr-shift-multi-guard__open')?.addEventListener('click', openCanonicalShiftDayPlan);
    return true;
}

function renderSchedule(dates) {
    const today = todayStr();

    // Update label
    if (scheduleView === 'week') {
        const sun = dates[6];
        document.getElementById('schedLabel').textContent =             `Тиждень ${dates[0].getDate()}–${sun.getDate()} ${MONTHS_UK[sun.getMonth()]} ${sun.getFullYear()}`;
    } else {
        document.getElementById('schedLabel').textContent =             `${MONTHS_SHORT[scheduleWeekStart.getMonth()]} ${scheduleWeekStart.getFullYear()}`;
    }

    // Build shift lookup: staffId_date → shift
    const shiftMap = {};
    for (const s of scheduleShifts) {
        const d = typeof s.shift_date === 'string' ? s.shift_date.substring(0, 10) : s.shift_date;
        shiftMap[`${s.staff_id}_${d}`] = s;
    }

    // Header
    const head = document.getElementById('schedHead');
    let headHtml = '<tr><th>Ім\'я</th>';
    for (const d of dates) {
        const ds = formatDate(d);
        const isToday = ds === today;
        const label = scheduleView === 'week'
            ? `${DAYS_UK[d.getDay()]} ${d.getDate()}`
            : `${d.getDate()}`;
        headHtml += `<th class="${isToday ? 'today' : ''}">${label}</th>`;
    }
    headHtml += '</tr>';
    head.innerHTML = headHtml;

    // Body
    const body = document.getElementById('schedBody');
    const visibleStaff = hrScheduleableStaffForUi(scheduleStaff);
    body.innerHTML = visibleStaff.map(staff => {
        let row = `<tr><td>${escapeHtml(staff.name)}</td>`;
        for (const d of dates) {
            const ds = formatDate(d);
            const isToday = ds === today;
            const isPast = ds < today;
            const shift = shiftMap[`${staff.id}_${ds}`];
            let cellContent;
            let cellExtra = '';
            if (shift) {
                const cls = isPast ? 'past ' + (shift.shift_type || 'regular') : (shift.shift_type || 'regular');
                const professionLabel = professionTitle(shift.profession_key || staff.role_type);
                cellExtra = professionLabel ? `<small class="hr-shift-profession">${escapeHtml(professionLabel)}</small>` : '';
                const segments = legacyHrShiftSegments(shift);
                cellContent = segments.length > 1
                    ? `<span class="hr-shift-cell ${cls} is-multi"><strong>${segments.length} блоки</strong>${segments.slice(0, 2).map(segment => `<small>${escapeHtml(legacyHrShiftSegmentLabel(segment))}</small>`).join('')}${segments.length > 2 ? `<small>+${segments.length - 2}</small>` : ''}</span>`
                    : `<span class="hr-shift-cell ${cls}">${fmtTime(shift.planned_start)}–${fmtTime(shift.planned_end)}</span>`;
            } else {
                cellContent = '<span class="hr-shift-cell empty">—</span>';
            }
            row += `<td class="${isToday ? 'today' : ''}" onclick="openShiftModal(${staff.id}, '${ds}')">${cellContent}${cellExtra}</td>`;
        }
        row += '</tr>';
        return row;
    }).join('');
}

function openShiftModal(staffId, date) {
    if (!canManageHrSchedule()) return;
    const shiftMap = {};
    for (const s of scheduleShifts) {
        const d = typeof s.shift_date === 'string' ? s.shift_date.substring(0, 10) : s.shift_date;
        shiftMap[`${s.staff_id}_${d}`] = s;
    }
    const existing = shiftMap[`${staffId}_${date}`];

    const staff = scheduleStaff.find(s => s.id === staffId);
    if (!staff || !isHrScheduleableStaffForDate(staff, date)) {
        showNotification(hrScheduleableStaffErrorMessage({ code: 'STAFF_NOT_SCHEDULEABLE' }), 'error');
        return;
    }
    editingShift = { staffId, date, existing };
    const professionSelect = document.getElementById('shiftProfession');
    if (professionSelect) {
        const selectedProfession = existing?.profession_key || staff?.role_type || '';
        const options = staffProfessionOptions(staff || {}, selectedProfession);
        professionSelect.innerHTML = options.length
            ? options.map(option => `<option value="${escapeHtml(option.value)}" ${option.selected ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')
            : '<option value="">Професія не задана</option>';
        professionSelect.disabled = !options.length;
    }
    document.getElementById('shiftModalTitle').textContent = existing
        ? `Редагувати зміну — ${staff?.name || ''}`
        : `Додати зміну — ${staff?.name || ''}`;

    if (existing) {
        document.getElementById('shiftStart').value = fmtTime(existing.planned_start);
        document.getElementById('shiftEnd').value = fmtTime(existing.planned_end);
        document.getElementById('shiftType').value = existing.shift_type || 'regular';
        document.getElementById('shiftBreak').value = existing.break_minutes || 30;
        document.getElementById('shiftNotes').value = existing.notes || '';
        document.getElementById('shiftDelete').style.display = '';
        document.getElementById('shiftReplace').style.display = '';
    } else {
        // Use selected template
        const tplId = document.getElementById('templateSelect')?.value;
        const tpl = shiftTemplates.find(t => t.id === parseInt(tplId));
        document.getElementById('shiftStart').value = tpl ? fmtTime(tpl.planned_start) : '12:00';
        document.getElementById('shiftEnd').value = tpl ? fmtTime(tpl.planned_end) : '20:00';
        document.getElementById('shiftType').value = tpl ? tpl.shift_type : 'regular';
        document.getElementById('shiftBreak').value = tpl ? tpl.break_minutes : 30;
        document.getElementById('shiftNotes').value = '';
        document.getElementById('shiftDelete').style.display = 'none';
        document.getElementById('shiftReplace').style.display = 'none';
    }

    renderLegacyHrShiftPlanGuard(existing);

    showHrEditableModal('shiftModal');
}

async function saveShift() {
    if (!editingShift) return;
    if (legacyHrShiftHasMultipleSegments(editingShift.existing)) {
        showNotification('Multi-segment план можна редагувати лише у «Графіку команди».', 'error');
        return;
    }
    const btn = document.getElementById('shiftSave');
    if (btn && btn.disabled) return;
    const body = {
        staff_id: editingShift.staffId,
        shift_date: editingShift.date,
        planned_start: document.getElementById('shiftStart')?.value,
        planned_end: document.getElementById('shiftEnd')?.value,
        shift_type: document.getElementById('shiftType')?.value,
        break_minutes: parseInt(document.getElementById('shiftBreak')?.value) || 0,
        notes: document.getElementById('shiftNotes')?.value,
        profession_key: document.getElementById('shiftProfession')?.value || null
    };
    const staff = scheduleStaff.find(item => Number(item.id) === Number(editingShift.staffId));
    if (!staff || !isHrScheduleableStaffForDate(staff, editingShift.date)) {
        showNotification(hrScheduleableStaffErrorMessage({ code: 'STAFF_NOT_SCHEDULEABLE' }), 'error');
        return;
    }
    const selectedProfession = normalizeProfessionKey(body.profession_key || staff?.role_type);
    if (selectedProfession && !staffHasProfession(staff || {}, selectedProfession)) {
        showNotification('Цієї професії немає в картці співробітника. Спочатку додайте її в HR → Команда.', 'error');
        return;
    }

    if (!body.planned_start || !body.planned_end) {
        showNotification('Вкажіть час початку і кінця', 'error');
        return;
    }

    if (btn) btn.disabled = true;
    try {
        let data;
        if (editingShift.existing) {
            data = await hrFetch(`/shifts/${editingShift.existing.id}`, {
                method: 'PUT',
                body: JSON.stringify(body)
            });
        } else {
            data = await hrFetch('/shifts', {
                method: 'POST',
                body: JSON.stringify(body)
            });
        }

        if (data && data.success) {
            showNotification('Зміну збережено', 'success');
            await closeHrEditableModal('shiftModal', true);
            await loadSchedule();
        } else {
            showNotification(legacyHrShiftMutationErrorMessage(data), 'error');
        }
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function deleteShift() {
    if (!editingShift || !editingShift.existing) return;
    if (!await confirmModal('Видалити зміну?', { type: 'danger', okText: 'Видалити' })) return;
    const data = await hrFetch(`/shifts/${editingShift.existing.id}`, { method: 'DELETE' });
    if (data && data.success) {
        showNotification('Зміну видалено', 'success');
        await closeHrEditableModal('shiftModal', true);
        await loadSchedule();
    } else {
        showNotification(data?.error || 'Помилка', 'error');
    }
}

async function replaceShift() {
    if (!editingShift?.existing) return;
    const currentStaff = scheduleStaff.find(s => s.id === editingShift.staffId);
    const requiredProfession = normalizeProfessionKey(editingShift.existing.profession_key || currentStaff?.role_type);
    const candidates = scheduleStaff
        .filter(s => s.id !== editingShift.staffId && isHrScheduleableStaffForDate(s, editingShift.existing.shift_date || editingShift.date))
        .filter(s => staffHasProfession(s, requiredProfession))
        .map(s => ({ value: String(s.id), label: `${s.name}${s.role_type ? ' · ' + (ROLE_LABELS[s.role_type] || s.role_type) : ''}` }));
    if (!candidates.length) {
        showNotification('Немає активних співробітників для підміни', 'error');
        return;
    }
    const result = await formModal('Підміна зміни', [
        { key: 'replacementStaffId', label: 'Хто замінює', type: 'select', options: candidates, required: true },
        { key: 'reason', label: 'Причина', placeholder: 'Хвороба, прохання менеджера, термінова заміна...' }
    ], { icon: '🔁', okText: 'Зберегти підміну' });
    if (!result) return;
    const data = await hrFetch(`/shifts/${editingShift.existing.id}/replace`, {
        method: 'POST',
        body: {
            replacement_staff_id: parseInt(result.replacementStaffId, 10),
            reason: result.reason || ''
        }
    });
    if (data?.success) {
        showNotification('Підміну збережено', 'success');
        await closeHrEditableModal('shiftModal', true);
        await loadSchedule();
    } else {
        showNotification(hrScheduleableStaffErrorMessage(data, 'Помилка підміни'), 'error');
    }
}

async function copyWeek() {
    if (!canManageHrSchedule()) return;
    const sourceWeek = formatDate(scheduleWeekStart);
    const nextWeek = new Date(scheduleWeekStart);
    nextWeek.setDate(nextWeek.getDate() + 7);
    const targetWeek = formatDate(nextWeek);

    if (!await confirmModal(`Копіювати розклад тижня ${sourceWeek} → ${targetWeek}?`, { type: 'warning', okText: 'Копіювати' })) return;

    const data = await hrFetch('/shifts/copy-week', {
        method: 'POST',
        body: JSON.stringify({ source_week: sourceWeek, target_week: targetWeek })
    });
    if (data && data.success) {
        showNotification(`Скопійовано ${data.count} змін`, 'success');
        scheduleWeekStart = nextWeek;
        await loadSchedule();
    } else {
        showNotification(hrScheduleableStaffErrorMessage(data, 'Помилка'), 'error');
    }
}

// ==========================================
// TAB 3: TEAM
// ==========================================

const PROFESSION_WORKSPACE_TABS = new Set(['main', 'people', 'checklist', 'shifts', 'usage']);

function normalizeProfessionTextList(value) {
    if (Array.isArray(value)) return value.map(String).map(v => v.trim()).filter(Boolean);
    return String(value || '').split(/\n|;/).map(v => v.trim()).filter(Boolean);
}

function canEditProfessionCatalog() {
    return typeof canAccess === 'function' && canAccess('hr.staff.manage') === true;
}

function isProfessionCatalogPartial() {
    return professionCatalogAccess?.partial === true;
}

function isProfessionWorkspaceUnsupported() {
    if (typeof canAccess === 'function' && canAccess('hr.staff.view')) return false;
    return isProfessionCatalogPartial()
        && Array.isArray(professionCatalogAccess.unsupportedFields)
        && professionCatalogAccess.unsupportedFields.includes('workspace');
}

function syncProfessionCatalogCapabilityUi() {
    const button = document.getElementById('btnAddProfession');
    if (!button) return;
    const editable = canEditProfessionCatalog() && !isProfessionCatalogPartial();
    button.hidden = !editable;
    button.disabled = !editable;
    button.setAttribute('aria-hidden', editable ? 'false' : 'true');
}

function normalizeProfessionWorkspaceTab(value) {
    const tab = String(value || 'main').trim().toLowerCase();
    return PROFESSION_WORKSPACE_TABS.has(tab) ? tab : 'main';
}

function parseProfessionWorkspaceLocation(hash = window.location.hash) {
    const raw = String(hash || '').replace(/^#/, '');
    const match = raw.match(/^profession\/([^/]+)(?:\/([^/]+))?$/i);
    if (!match) return null;
    let key = '';
    try { key = decodeURIComponent(match[1] || ''); } catch { key = match[1] || ''; }
    return { key, initialTab: normalizeProfessionWorkspaceTab(match[2]) };
}

function professionWorkspaceHash(key, tab = 'main') {
    return `#profession/${encodeURIComponent(String(key || 'new'))}/${normalizeProfessionWorkspaceTab(tab)}`;
}

function activeHrTabId() {
    return document.querySelector('.hr-tab-content.active')?.id?.replace(/^tab-/, '') || 'professions';
}

function captureProfessionReturnContext(overrides = {}) {
    const tab = overrides.tab || activeHrTabId();
    const context = {
        tab,
        pageScrollY: Number(window.scrollY || 0),
        ...overrides
    };
    if (tab === 'checklists') {
        const trigger = document.activeElement?.closest('[data-checklist-open-profession]');
        if (trigger) context.checklistFocus = {
            professionKey: trigger.dataset.checklistOpenProfession,
            feed: trigger.closest('[data-checklist-feed]')?.dataset.checklistFeed || '',
            staffId: trigger.closest('.hr-checklist-dashboard-row')?.querySelector('[data-checklist-open-staff]')?.dataset.checklistOpenStaff || ''
        };
    }
    if (tab === 'structure') {
        const canvas = document.querySelector('#companyOrgChart')?.closest('.hr-org-canvas');
        context.nodeId = overrides.nodeId || selectedCompanyStructureNodeId || null;
        context.canvasScrollLeft = Number(canvas?.scrollLeft || 0);
        context.canvasScrollTop = Number(canvas?.scrollTop || 0);
    }
    return context;
}

async function restoreProfessionReturnContext(context = {}) {
    if (!context || typeof context !== 'object') return;
    if (context.tab === 'checklists' && context.checklistFocus
        && [document.body, document.documentElement].includes(document.activeElement)) {
        // Tab activation reloads the dashboard and removes the original trigger.
        // Resolve its replacement only after loading; preserve any newer user focus.
        const identity = context.checklistFocus;
        const target = Array.from(document.querySelectorAll('#tab-checklists [data-checklist-open-profession]')).find(button =>
            button.dataset.checklistOpenProfession === identity.professionKey
            && (button.closest('[data-checklist-feed]')?.dataset.checklistFeed || '') === identity.feed
            && (button.closest('.hr-checklist-dashboard-row')?.querySelector('[data-checklist-open-staff]')?.dataset.checklistOpenStaff || '') === identity.staffId
        );
        (target || document.getElementById('professionChecklistDashboardSearch'))?.focus({ preventScroll: true });
    }
    if (context.tab === 'structure') {
        await selectCompanyOrgNodeById(context.nodeId);
        const canvas = document.querySelector('#companyOrgChart')?.closest('.hr-org-canvas');
        if (canvas) {
            canvas.scrollLeft = Number(context.canvasScrollLeft || 0);
            canvas.scrollTop = Number(context.canvasScrollTop || 0);
        }
    }
    window.scrollTo?.({ top: Number(context.pageScrollY || 0), behavior: 'auto' });
}

function closeProfessionWorkspaceUi() {
    rememberProfessionChecklistDraft();
    professionWorkspaceRequestSeq += 1;
    professionConditionRowStates.clear();
    professionChecklistShowArchived = false;
    professionWorkspaceState = { open: false, loadState: 'idle', data: null, tab: 'main', isNew: false, returnContext: null, error: '' };
    professionShiftTemplatesSeq += 1;
    professionShiftTemplatesState = { professionKey: '', loadState: 'idle', items: [], busy: false };
    const overlay = document.getElementById('professionWorkspaceOverlay');
    closeModal(overlay);
    overlay?.classList.add('hidden');
    overlay?.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('hr-profession-workspace-open');
}

async function closeProfessionWorkspace() {
    const parsed = parseProfessionWorkspaceLocation();
    if (parsed && history.state?.professionWorkspace === true) {
        history.back();
        return;
    }
    const context = professionWorkspaceState.returnContext || { tab: 'professions' };
    closeProfessionWorkspaceUi();
    await activateHrTab(context.tab || 'professions', { updateHash: true });
    await restoreProfessionReturnContext(context);
}

async function syncProfessionWorkspaceFromLocation(options = {}) {
    const parsed = parseProfessionWorkspaceLocation();
    if (!parsed) return false;
    if (!document.getElementById('tab-professions')?.classList.contains('active')) {
        await activateHrTab('professions', { updateHash: false });
    }
    await openProfessionWorkspace({
        key: parsed.key === 'new' ? null : parsed.key,
        initialTab: parsed.initialTab,
        historyMode: 'none',
        returnContext: history.state?.returnContext || { tab: 'professions' }
    });
    return true;
}

async function syncHrLocationState() {
    if (await syncProfessionWorkspaceFromLocation()) return;
    closeProfessionWorkspaceUi();
    const tab = getInitialHrTab();
    await activateHrTab(tab, { updateHash: false });
    await restoreProfessionReturnContext(history.state?.professionReturnContext || {});
}

function bindProfessionWorkspaceControls() {
    const overlay = document.getElementById('professionWorkspaceOverlay');
    if (!overlay || overlay.dataset.bound === 'true') return;
    overlay.dataset.bound = 'true';
    document.getElementById('professionWorkspaceSaveDepartment')?.addEventListener('click', saveParkProfessionDepartment);
    document.getElementById('professionWorkspaceForm')?.addEventListener('submit', event => event.preventDefault());
    document.getElementById('professionWorkspaceBack')?.addEventListener('click', closeProfessionWorkspace);
    document.getElementById('professionWorkspaceClose')?.addEventListener('click', closeProfessionWorkspace);
    document.getElementById('professionWorkspaceSave')?.addEventListener('click', () => saveProfessionWorkspace());
    document.getElementById('professionWorkspaceArchive')?.addEventListener('click', toggleProfessionWorkspaceArchived);
    overlay.querySelectorAll('[data-profession-workspace-tab]').forEach(button => {
        button.addEventListener('click', () => setProfessionWorkspaceTab(button.dataset.professionWorkspaceTab));
        button.addEventListener('keydown', event => {
            if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const tabs = Array.from(overlay.querySelectorAll('[data-profession-workspace-tab]'));
            const index = tabs.indexOf(button);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
            setProfessionWorkspaceTab(tabs[next].dataset.professionWorkspaceTab);
            tabs[next].focus();
        });
    });
    document.getElementById('professionWorkspacePeopleSearch')?.addEventListener('input', event => {
        professionWorkspacePeopleFilters.query = event.target.value || '';
        renderProfessionWorkspacePeople(professionWorkspaceState.data?.people || []);
    });
    document.getElementById('professionWorkspacePeopleStatus')?.addEventListener('change', event => {
        professionWorkspacePeopleFilters.status = event.target.value || 'all';
        renderProfessionWorkspacePeople(professionWorkspaceState.data?.people || []);
    });
    document.getElementById('professionWorkspacePeople')?.addEventListener('input', event => {
        const row = event.target.closest('[data-profession-condition-row]');
        if (row) {
            markProfessionConditionTimeTouched(row, event.target);
            markProfessionConditionRowChanged(row);
        }
    });
    document.getElementById('professionWorkspacePeople')?.addEventListener('change', event => {
        const row = event.target.closest('[data-profession-condition-row]');
        if (!row) return;
        if (event.target.matches('[data-condition-rate-mode]')) {
            const input = row.querySelector('[data-condition-rate]');
            if (input) input.disabled = event.target.value !== 'explicit';
        }
        markProfessionConditionTimeTouched(row, event.target);
        markProfessionConditionRowChanged(row);
    });
    document.getElementById('professionWorkspacePeople')?.addEventListener('click', event => {
        const button = event.target.closest('[data-condition-save]');
        if (button) saveProfessionConditionRow(button.closest('[data-profession-condition-row]'));
    });
    document.getElementById('professionWorkspaceChecklistShowArchived')?.addEventListener('change', event => {
        professionChecklistShowArchived = event.target.checked === true;
        renderProfessionWorkspaceChecklist();
    });
    document.getElementById('professionWorkspaceChecklistItems')?.addEventListener('click', event => {
        const button = event.target.closest('[data-checklist-item-action]');
        if (button) handleProfessionChecklistItemAction(button);
    });
    document.getElementById('professionWorkspaceChecklistItems')?.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || !event.target.matches('[data-checklist-item-title]')) return;
        event.preventDefault();
        const row = event.target.closest('[data-checklist-item-key]');
        const button = row?.querySelector('[data-checklist-item-action="rename"]');
        if (button) handleProfessionChecklistItemAction(button);
    });
    document.getElementById('professionWorkspaceChecklistAddButton')?.addEventListener('click', addProfessionChecklistItem);
    bindProfessionShiftTemplateEditor();
    document.getElementById('professionWorkspaceChecklistNewTitle')?.addEventListener('input', rememberProfessionChecklistDraft);
    document.getElementById('professionWorkspaceChecklistNewTitle')?.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        addProfessionChecklistItem();
    });
    overlay.addEventListener('click', event => {
        if (event.target === overlay) document.getElementById('professionWorkspaceClose')?.focus();
    });
}

function bindProfessionCatalogFilters() {
    const panel = document.getElementById('tab-professions');
    if (!panel || panel.dataset.catalogFiltersBound === 'true') return;
    panel.dataset.catalogFiltersBound = 'true';
    const filterBindings = {
        professionCatalogSearch: ['query', 'input'],
        professionCatalogStatus: ['status', 'change'],
        professionCatalogDepartment: ['department', 'change'],
        professionCatalogStructureNode: ['structureNode', 'change'],
        professionCatalogStaff: ['staff', 'change'],
        professionCatalogChecklist: ['checklist', 'change']
    };
    Object.entries(filterBindings).forEach(([id, [key, eventName]]) => {
        document.getElementById(id)?.addEventListener(eventName, event => {
            professionCatalogFilters[key] = event.target.value || (key === 'query' ? '' : 'all');
            renderProfessions();
        });
    });
}

async function ensureProfessionsLoaded(options = {}) {
    const context = salaryAccessContext();
    if (professionCatalogPending?.context === context) return professionCatalogPending.promise;
    const promise = loadProfessionCatalog(options);
    professionCatalogPending = { context, promise };
    try { return await promise; }
    finally { if (professionCatalogPending?.promise === promise) professionCatalogPending = null; }
}

async function loadProfessionCatalog(options = {}) {
    const context = salaryAccessContext();
    if (hrProfessions.length && professionReadContext === context && professionCatalogLoadState === 'ready' && !options.force) return hrProfessions;
    if (professionReadContext === null) professionReadContext = context;
    const requestSeq = ++professionCatalogRequestSeq;
    hrProfessions = [];
    professionCatalogStructureNodes = [];
    professionCatalogInventory = null;
    professionCatalogLoadState = 'loading';
    professionCatalogLoadError = '';
    professionCatalogAccess = null;
    if (!options.silent) renderProfessions();
    const data = await hrFetch('/professions').catch(() => null);
    if (requestSeq !== professionCatalogRequestSeq || context !== salaryAccessContext()) return [];
    if (!data?.success) {
        professionCatalogLoadState = 'error';
        professionCatalogLoadError = data?.error || 'Не вдалося завантажити професії';
        if (!options.silent) showNotification(professionCatalogLoadError, 'error');
        return hrProfessions;
    }
    hrProfessions = Array.isArray(data.data) ? data.data : [];
    professionCatalogStructureNodes = Array.isArray(data.structureNodes) ? data.structureNodes : [];
    professionCatalogInventory = data.inventory || null;
    professionCatalogAccess = data.professionCatalogAccess || data.catalogAccess || null;
    professionCatalogLoadState = 'ready';
    renderProfessionCatalogFilterOptions();
    return hrProfessions;
}

async function loadProfessions() {
    bindProfessionCatalogFilters();
    syncProfessionCatalogCapabilityUi();
    await ensureProfessionsLoaded({ force: true });
    renderProfessions();
}

function renderProfessionCatalogFilterOptions() {
    const departmentSelect = document.getElementById('professionCatalogDepartment');
    const structureSelect = document.getElementById('professionCatalogStructureNode');
    if (departmentSelect) {
        const current = professionCatalogFilters.department;
        const departments = professionDepartmentOptions(hrProfessions.map(item => item.department));
        departmentSelect.replaceChildren(new Option('Усі відділи', 'all'), ...departments.map(([key, label]) => new Option(label, key)));
        departmentSelect.value = departments.some(([key]) => key === current) ? current : 'all';
        professionCatalogFilters.department = departmentSelect.value;
    }
    if (structureSelect) {
        const current = professionCatalogFilters.structureNode;
        const visibleNodes = visibleCompanyStructureSubdivisionNodes(professionCatalogStructureNodes);
        structureSelect.innerHTML = '<option value="all">Усі вузли</option><option value="none">Без вузла</option>'
            + visibleNodes.map(node => `<option value="${escapeHtml(node.id)}">${escapeHtml(node.title)}</option>`).join('');
        structureSelect.value = [...visibleNodes.map(node => node.id), 'all', 'none'].includes(current) ? current : 'all';
        professionCatalogFilters.structureNode = structureSelect.value;
    }
}

function professionMatchesCatalogFilters(item = {}) {
    const query = normalizeSearchText(professionCatalogFilters.query);
    const isActive = item.is_active !== false && item.isActive !== false;
    if (professionCatalogFilters.status === 'active' && !isActive) return false;
    if (professionCatalogFilters.status === 'archived' && isActive) return false;
    if (professionCatalogFilters.department !== 'all'
        && professionDepartmentKey(item.department) !== professionCatalogFilters.department) return false;
    const nodeId = item.structure_node_id || item.structureNodeId || '';
    if (professionCatalogFilters.structureNode === 'none' && nodeId) return false;
    if (!['all', 'none'].includes(professionCatalogFilters.structureNode) && nodeId !== professionCatalogFilters.structureNode) return false;
    const hasStaffCount = Object.hasOwn(item, 'staffCount') || Object.hasOwn(item, 'staff_count');
    const staffCount = Number(item.staffCount ?? item.staff_count);
    if (hasStaffCount && professionCatalogFilters.staff === 'with' && staffCount === 0) return false;
    if (hasStaffCount && professionCatalogFilters.staff === 'without' && staffCount > 0) return false;
    const hasChecklistCount = Object.hasOwn(item, 'checklistCount') || Object.hasOwn(item, 'checklist_count') || Array.isArray(item.checklist);
    const checklistCount = Array.isArray(item.checklist) ? item.checklist.length : Number(item.checklistCount ?? item.checklist_count);
    const hasChecklist = item.hasChecklist === true || (hasChecklistCount && checklistCount > 0);
    if (hasChecklistCount && professionCatalogFilters.checklist === 'with' && !hasChecklist) return false;
    if (hasChecklistCount && professionCatalogFilters.checklist === 'without' && hasChecklist) return false;
    if (!query) return true;
    return normalizeSearchText([
        item.title,
        item.key,
        item.department,
        professionDepartmentLabel(item.department),
        item.shortInfo || item.short_info,
        item.structureNode?.title || companyStructureNodeTitle(nodeId),
        item.source
    ].filter(Boolean).join(' ')).includes(query);
}

function professionMasterRowHtml(item = {}, initialTab = 'main') {
    const active = item.is_active !== false && item.isActive !== false;
    const source = item.source === 'system' || item.isVirtual ? 'system' : 'db';
    const department = escapeHtml(professionDepartmentLabel(item.department) || 'Без відділу');
    const nodeTitle = item.structureNode?.title || companyStructureNodeTitle(item.structure_node_id || item.structureNodeId) || 'Без вузла';
    const hasStaffCount = Object.hasOwn(item, 'staffCount') || Object.hasOwn(item, 'staff_count');
    const staffCount = Number(item.staffCount ?? item.staff_count);
    const hasChecklistCount = Object.hasOwn(item, 'checklistCount') || Object.hasOwn(item, 'checklist_count') || Array.isArray(item.checklist);
    const checklistCount = Array.isArray(item.checklist) ? item.checklist.length : Number(item.checklistCount ?? item.checklist_count);
    const workspaceUnsupported = isProfessionWorkspaceUnsupported();
    const rowTag = workspaceUnsupported ? 'div' : 'button';
    const rowAttributes = workspaceUnsupported
        ? 'role="listitem" aria-disabled="true"'
        : `type="button" data-profession-open-key="${escapeHtml(item.key)}" data-profession-open-tab="${escapeHtml(initialTab)}"`;
    const staffText = hasStaffCount && Number.isFinite(staffCount) ? `${staffCount} людей` : '— людей';
    const checklistText = hasChecklistCount && Number.isFinite(checklistCount)
        ? (checklistCount ? `${checklistCount} пунктів` : 'Без чекліста')
        : 'Чекліст недоступний';
    return `
        <${rowTag} class="hr-profession-master-row${active ? '' : ' is-archived'}${workspaceUnsupported ? ' is-read-only' : ''}" ${rowAttributes}>
            <span class="hr-profession-master-title"><strong>${escapeHtml(professionDisplayTitle(item.key, item.title))}</strong><small>${escapeHtml(item.key)} · ${source === 'system' ? 'Системна' : 'З довідника'}<span class="hr-profession-mobile-department"> · ${department}</span></small></span>
            <span class="hr-profession-master-cell">${department}</span>
            <span class="hr-profession-master-cell">${escapeHtml(nodeTitle)}</span>
            <span class="hr-profession-master-cell">${escapeHtml(staffText)}</span>
            <span class="hr-profession-master-cell">${escapeHtml(checklistText)}</span>
            <span class="hr-profession-master-state${active ? '' : ' is-archived'}">${workspaceUnsupported ? 'Лише список' : (source === 'system' ? 'Лише перегляд' : (active ? 'Активна' : 'Архівна'))}</span>
        </${rowTag}>`;
}

function bindProfessionMasterRows(root) {
    root?.querySelectorAll('[data-profession-open-key]').forEach(button => {
        button.addEventListener('click', () => openProfessionWorkspace({
            key: button.dataset.professionOpenKey,
            initialTab: button.dataset.professionOpenTab || 'main',
            returnContext: captureProfessionReturnContext()
        }));
    });
}

function renderProfessions() {
    syncProfessionCatalogCapabilityUi();
    const root = document.getElementById('professionCatalogList');
    const stats = document.getElementById('professionCatalogStats');
    if (!root) return;
    if (professionCatalogLoadState === 'loading') {
        root.innerHTML = '<div class="hr-account-empty">Завантаження каталогу професій…</div>';
        if (stats) stats.textContent = '';
        return;
    }
    if (professionCatalogLoadState === 'error') {
        root.innerHTML = `<div class="hr-account-empty">${escapeHtml(professionCatalogLoadError)} <button type="button" id="professionCatalogRetry" class="btn-secondary">Повторити</button></div>`;
        document.getElementById('professionCatalogRetry')?.addEventListener('click', loadProfessions);
        if (stats) stats.textContent = 'Каталог не завантажено';
        return;
    }
    const items = hrProfessions.filter(professionMatchesCatalogFilters);
    if (stats) {
        const partialNote = isProfessionCatalogPartial() ? ' · скорочений список для перегляду без працівників і чеклістів' : '';
        stats.textContent = `Показано ${items.length} із ${hrProfessions.length} · системних: ${hrProfessions.filter(item => item.source === 'system').length} · архівних: ${hrProfessions.filter(item => item.is_active === false || item.isActive === false).length}${partialNote}`;
    }
    if (!items.length) {
        root.innerHTML = '<div class="hr-account-empty">Професій за вибраними фільтрами не знайдено.</div>';
        return;
    }
    root.innerHTML = items.map(item => professionMasterRowHtml(item)).join('');
    bindProfessionMasterRows(root);
}

function scheduleProfessionChecklistDashboardLoad(delay = 0) {
    clearTimeout(professionChecklistDashboardSearchTimer);
    professionChecklistDashboardSearchTimer = null;
    professionChecklistDashboardRequestSeq += 1;
    if (delay) {
        professionChecklistDashboardSearchTimer = setTimeout(() => loadProfessionChecklists({ preserveCatalog: true }), delay);
    } else {
        void loadProfessionChecklists({ preserveCatalog: true });
    }
}

function bindProfessionChecklistDashboardControls() {
    const root = document.getElementById('tab-checklists');
    if (!root || root.dataset.checklistDashboardBound === 'true') return;
    root.dataset.checklistDashboardBound = 'true';
    const bindings = {
        professionChecklistDashboardSearch: ['search', 'input'],
        professionChecklistDashboardProfession: ['professionKey', 'change'],
        professionChecklistDashboardDepartment: ['department', 'change'],
        professionChecklistDashboardStatus: ['status', 'change'],
        professionChecklistDashboardStaff: ['staffId', 'change']
    };
    Object.entries(bindings).forEach(([id, [key, eventName]]) => {
        document.getElementById(id)?.addEventListener(eventName, event => {
            professionChecklistDashboardFilters[key] = event.target.value || '';
            scheduleProfessionChecklistDashboardLoad(eventName === 'input' ? 250 : 0);
        });
    });
    document.getElementById('professionChecklistDashboardSearch')?.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        scheduleProfessionChecklistDashboardLoad();
    });
    document.getElementById('professionChecklistDashboardSummary')?.addEventListener('click', event => {
        const button = event.target.closest('[data-checklist-dashboard-status]');
        if (!button) return;
        const status = button.dataset.checklistDashboardStatus || '';
        professionChecklistDashboardFilters.status = professionChecklistDashboardFilters.status === status ? '' : status;
        const select = document.getElementById('professionChecklistDashboardStatus');
        if (select) select.value = professionChecklistDashboardFilters.status;
        scheduleProfessionChecklistDashboardLoad();
    });
    document.getElementById('professionChecklistList')?.addEventListener('click', event => {
        const pageButton = event.target.closest('[data-checklist-page-feed]');
        if (pageButton) {
            void loadProfessionChecklists({ preserveCatalog: true, feed: pageButton.dataset.checklistPageFeed, offset: Number(pageButton.dataset.checklistPageOffset) });
            return;
        }
        const professionButton = event.target.closest('[data-checklist-open-profession]');
        if (professionButton) {
            openProfessionWorkspace({
                key: professionButton.dataset.checklistOpenProfession,
                initialTab: 'checklist',
                returnContext: captureProfessionReturnContext({ tab: 'checklists' })
            });
            return;
        }
        const staffButton = event.target.closest('[data-checklist-open-staff]');
        const staffId = Number(staffButton?.dataset.checklistOpenStaff || 0);
        if (!staffId) return;
        openStaffEdit(staffId, { focus: 'training' });
    });
}

function renderProfessionChecklistDashboardFilterOptions() {
    const professionSelect = document.getElementById('professionChecklistDashboardProfession');
    const departmentSelect = document.getElementById('professionChecklistDashboardDepartment');
    const staffSelect = document.getElementById('professionChecklistDashboardStaff');
    const filterOptions = professionChecklistDashboardState.data?.filterOptions;
    const databaseProfessions = (filterOptions?.professions || hrProfessions).filter(item => item.source !== 'system' && item.isVirtual !== true);
    if (professionSelect) {
        professionSelect.innerHTML = '<option value="">Усі професії</option>' + databaseProfessions
            .map(item => `<option value="${escapeHtml(item.key)}">${escapeHtml(item.title || item.key)}</option>`)
            .join('');
        professionSelect.value = databaseProfessions.some(item => item.key === professionChecklistDashboardFilters.professionKey)
            ? professionChecklistDashboardFilters.professionKey
            : '';
        professionChecklistDashboardFilters.professionKey = professionSelect.value;
    }
    if (departmentSelect) {
        const departments = [...new Set(databaseProfessions.map(item => String(item.department || '').trim()).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b, 'uk'));
        departmentSelect.innerHTML = '<option value="">Усі напрями</option>' + departments
            .map(value => `<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`)
            .join('');
        departmentSelect.value = departments.includes(professionChecklistDashboardFilters.department)
            ? professionChecklistDashboardFilters.department
            : '';
        professionChecklistDashboardFilters.department = departmentSelect.value;
    }
    if (staffSelect) {
        const peopleById = new Map((filterOptions?.staff || []).map(person => [Number(person.id), person]));
        databaseProfessions.forEach(profession => (profession.people || []).forEach(person => {
            if (Number(person.id) > 0 && !peopleById.has(Number(person.id))) peopleById.set(Number(person.id), person);
        }));
        const people = [...peopleById.values()].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'uk'));
        staffSelect.innerHTML = '<option value="">Усі працівники</option>' + people
            .map(person => `<option value="${Number(person.id)}">${escapeHtml(person.name || `#${person.id}`)}${person.isActive === false ? ' · архів' : ''}</option>`)
            .join('');
        staffSelect.value = people.some(person => String(person.id) === professionChecklistDashboardFilters.staffId)
            ? professionChecklistDashboardFilters.staffId
            : '';
        professionChecklistDashboardFilters.staffId = staffSelect.value;
    }
}

function professionChecklistDashboardQuery(offset = 0) {
    const params = new URLSearchParams();
    params.set('limit', '200');
    params.set('offset', String(offset));
    if (professionChecklistDashboardFilters.search) params.set('search', professionChecklistDashboardFilters.search);
    if (professionChecklistDashboardFilters.professionKey) params.set('professionKey', professionChecklistDashboardFilters.professionKey);
    if (professionChecklistDashboardFilters.department) params.set('department', professionChecklistDashboardFilters.department);
    if (professionChecklistDashboardFilters.status) params.set('status', professionChecklistDashboardFilters.status);
    if (professionChecklistDashboardFilters.staffId) params.set('staffId', professionChecklistDashboardFilters.staffId);
    return params.toString();
}

function professionChecklistScope() {
    const user = getHrCurrentUser();
    if (!user) return null;
    const scope = typeof getCrmBusinessScope === 'function' ? getCrmBusinessScope(user) : null;
    return JSON.stringify([user.id || user.username || null, scope?.mode,
        scope?.activeContext || user.activeBusinessContext, scope?.selectedContexts || []]);
}

async function loadProfessionChecklists(options = {}) {
    clearTimeout(professionChecklistDashboardSearchTimer);
    professionChecklistDashboardSearchTimer = null;
    const requestSeq = ++professionChecklistDashboardRequestSeq;
    const catalogContext = salaryAccessContext();
    const sameContext = professionChecklistDashboardContext === catalogContext;
    const feed = sameContext && ['assignments', 'archived', 'orphaned'].includes(options.feed) ? options.feed : null;
    let offset = feed ? Math.max(0, Number(options.offset) || 0) : 0;
    const previousData = sameContext ? professionChecklistDashboardState.data : null;
    bindProfessionChecklistDashboardControls();
    await ensureProfessionsLoaded({
        force: options.preserveCatalog !== true,
        silent: true
    });
    if (requestSeq !== professionChecklistDashboardRequestSeq) return;
    if (catalogContext !== salaryAccessContext()) {
        // Initial profile hydration invalidates the first catalog response.
        // Retry once in the settled context, without retaining the stale catalog.
        await ensureProfessionsLoaded({ force: true, silent: true });
        if (requestSeq !== professionChecklistDashboardRequestSeq) return;
    }
    renderProfessionChecklistDashboardFilterOptions();
    // Account/business profile hydration may finish while the catalog loads.
    // Bind the dashboard request to the context that actually issues it.
    const context = salaryAccessContext();
    professionChecklistDashboardScope = professionChecklistScope();
    professionChecklistDashboardContext = context;
    const currentData = catalogContext === context ? previousData : null;
    professionChecklistDashboardState = { loadState: 'loading', data: currentData, error: '' };
    renderProfessionChecklists();
    let response;
    for (let recovery = 0; recovery <= 2; recovery += 1) {
        const query = professionChecklistDashboardQuery(offset);
        response = await hrFetch(`/checklists/dashboard${query ? `?${query}` : ''}`).catch(() => null);
        if (requestSeq !== professionChecklistDashboardRequestSeq || context !== salaryAccessContext()) return;
        const paging = response?.data?.pagination?.[feed];
        const total = Number(paging?.total);
        const limit = Number(paging?.limit);
        if (!response?.success || !feed || !offset || response.data?.[feed]?.length
            || !Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(limit) || limit <= 0
            || offset < total) break;
        // A concurrent deletion can remove the requested page. Recover once to
        // the last page, then to the first if the list continues shrinking.
        offset = recovery === 0 && total > 0 ? Math.floor((total - 1) / limit) * limit : 0;
    }
    if (requestSeq !== professionChecklistDashboardRequestSeq || context !== salaryAccessContext()) return;
    if (!response?.success) {
        professionChecklistDashboardState = {
            loadState: 'error',
            data: response?.status === 403 ? null : currentData,
            retry: { feed, offset },
            error: response?.error || 'Не вдалося завантажити dashboard чеклістів'
        };
        renderProfessionChecklists();
        return;
    }
    const data = feed && currentData ? {
        ...currentData,
        summary: response.data?.summary || {},
        [feed]: response.data?.[feed] || [],
        pagination: { ...currentData.pagination, [feed]: response.data?.pagination?.[feed] }
    } : response.data || {};
    professionChecklistDashboardState = { loadState: 'ready', data, error: '' };
    renderProfessionChecklistDashboardFilterOptions();
    renderProfessionChecklists();
    if (feed) document.querySelector(`[data-checklist-feed="${feed}"]`)?.focus({ preventScroll: true });
}

function professionChecklistStatusLabel(status) {
    return ({
        without_template: 'Без шаблона',
        not_started: 'Не розпочато',
        in_progress: 'В процесі',
        completed: 'Завершено',
        archived: 'Архівні пункти',
        orphaned: 'Потребує звірки'
    })[status] || status;
}

function professionChecklistDashboardRowHtml(item, type) {
    const professionKey = item.professionKey || item.key || item.progress?.professionKey || item.progress?.profession_key || '';
    const professionTitle = item.professionTitle || item.title || professionKey || 'Професія';
    const status = item.status || type;
    const staffId = Number(item.staffId || item.progress?.staffId || item.progress?.staff_id || 0);
    const staffName = item.staffName || '';
    const progressText = Number.isFinite(Number(item.total))
        ? `${Number(item.completed || 0)}/${Number(item.total || 0)} · ${Number(item.percent || 0)}%`
        : (item.itemTitle || item.progress?.title || '');
    return `<article class="hr-checklist-dashboard-row is-${escapeHtml(status)}">
        <button type="button" class="hr-checklist-dashboard-profession" data-checklist-open-profession="${escapeHtml(professionKey)}">
            <strong>${escapeHtml(professionTitle)}</strong>
            <span>${escapeHtml(professionDepartmentLabel(item.department) || 'Без відділу')}</span>
        </button>
        <div class="hr-checklist-dashboard-person">
            ${staffId ? `<button type="button" data-checklist-open-staff="${staffId}">${escapeHtml(staffName || `Працівник #${staffId}`)}</button>` : '<span>Шаблон професії</span>'}
            <small>${escapeHtml(progressText)}</small>
        </div>
        <span class="hr-checklist-dashboard-status">${escapeHtml(professionChecklistStatusLabel(status))}</span>
    </article>`;
}

function renderProfessionChecklists() {
    const root = document.getElementById('professionChecklistList');
    const stateRoot = document.getElementById('professionChecklistDashboardState');
    const summaryRoot = document.getElementById('professionChecklistDashboardSummary');
    if (!root) return;
    if (professionChecklistDashboardState.loadState === 'loading') {
        if (stateRoot) {
            stateRoot.textContent = 'Завантаження dashboard чеклістів…';
            stateRoot.dataset.state = 'loading';
            stateRoot.setAttribute('role', 'status');
        }
        root.innerHTML = '<div class="hr-checklist-dashboard-skeleton" aria-hidden="true"></div><div class="hr-checklist-dashboard-skeleton" aria-hidden="true"></div>';
        if (summaryRoot && !professionChecklistDashboardState.data) summaryRoot.innerHTML = '';
        return;
    }
    if (professionChecklistDashboardState.loadState === 'error') {
        if (stateRoot) {
            stateRoot.textContent = professionChecklistDashboardState.error;
            stateRoot.dataset.state = 'error';
            stateRoot.setAttribute('role', 'alert');
        }
        root.innerHTML = '<div class="hr-account-empty">Не вдалося завантажити чеклісти. <button type="button" id="professionChecklistDashboardRetry" class="btn-secondary">Повторити</button></div>';
        document.getElementById('professionChecklistDashboardRetry')?.addEventListener('click', () => loadProfessionChecklists({ ...professionChecklistDashboardState.retry, preserveCatalog: true }));
        if (summaryRoot) summaryRoot.innerHTML = '';
        return;
    }
    const data = professionChecklistDashboardState.data || {};
    const summary = data.summary || {};
    if (stateRoot) {
        stateRoot.textContent = '';
        stateRoot.dataset.state = '';
        stateRoot.setAttribute('role', 'status');
    }
    if (summaryRoot) {
        summaryRoot.innerHTML = ['without_template', 'not_started', 'in_progress', 'completed', 'archived', 'orphaned']
            .map(status => `<button type="button" class="hr-checklist-dashboard-summary-card${professionChecklistDashboardFilters.status === status ? ' is-active' : ''}" data-checklist-dashboard-status="${status}"><strong>${summary[status] == null ? '—' : Number(summary[status])}</strong><span>${escapeHtml(professionChecklistStatusLabel(status))}</span></button>`)
            .join('');
    }
    const rows = (data.professionsWithoutTemplate || []).map(item => professionChecklistDashboardRowHtml({ ...item, status: 'without_template' }, 'without_template'));
    for (const [feed, label, statuses] of [
        ['assignments', 'Виконання', ['not_started', 'in_progress', 'completed']],
        ['archived', 'Архівні пункти', ['archived']],
        ['orphaned', 'Потребує звірки', ['orphaned']]
    ]) {
        if (professionChecklistDashboardFilters.status && !statuses.includes(professionChecklistDashboardFilters.status)) continue;
        const items = data[feed] || [];
        const paging = data.pagination?.[feed];
        const total = Number(paging?.total) || items.length;
        const offset = Number(paging?.offset) || 0;
        const limit = Number(paging?.limit) || 200;
        if (!items.length && !total) continue;
        const controls = paging ? `<div class="hr-checklist-pagination">
            <span>${escapeHtml(label)}: ${items.length ? offset + 1 : 0}–${offset + items.length} із ${total}</span>
            <button type="button" class="btn-secondary" data-checklist-page-feed="${feed}" data-checklist-page-offset="${Math.max(0, offset - limit)}"${offset === 0 ? ' disabled' : ''}>Попередні</button>
            <button type="button" class="btn-secondary" data-checklist-page-feed="${feed}" data-checklist-page-offset="${offset + limit}"${offset + items.length >= total ? ' disabled' : ''}>Наступні</button>
        </div>` : '';
        rows.push(`<section class="hr-checklist-dashboard-feed" data-checklist-feed="${feed}" tabindex="-1" aria-label="${escapeHtml(label)}">${items.map(item => professionChecklistDashboardRowHtml(item, feed === 'assignments' ? item.status : feed)).join('')}${controls}</section>`);
    }
    root.innerHTML = rows.length
        ? rows.join('')
        : '<div class="hr-account-empty">За вибраними фільтрами записів немає.</div>';
}

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged', 'roleSwitched', 'permissions:lifecycle', 'crm:auth-cleared']) {
    window.addEventListener(eventName, () => {
        const context = salaryAccessContext();
        if (professionReadContext !== context) {
            professionReadContext = context;
            professionCatalogRequestSeq += 1;
            hrProfessions = [];
            professionCatalogAccess = null;
            professionCatalogStructureNodes = [];
            professionCatalogInventory = null;
            professionCatalogLoadState = 'error';
            professionCatalogLoadError = 'Бізнес або доступ змінився. Оновіть професії.';
            if (document.getElementById('professionCatalogList')) renderProfessions();
            if (professionWorkspaceState.open) closeProfessionWorkspaceUi();
            if (staffOnboardingDialogState || document.getElementById('staffOnboardingScopeOverlay')) closeStaffOnboardingDialog();
        }
        if (professionChecklistDashboardState.loadState === 'idle'
            || professionChecklistDashboardContext === context) return;
        const reload = eventName === 'crmBusinessProfileChanged' && professionChecklistDashboardScope !== null
            && professionChecklistDashboardScope === professionChecklistScope()
            && activeHrTabId() === 'checklists' && canViewHrTab('checklists');
        professionChecklistDashboardContext = null;
        professionChecklistDashboardRequestSeq += 1;
        professionChecklistDashboardState = reload ? { loadState: 'loading', data: null, error: '' } : {
            loadState: 'error', data: null, error: 'Бізнес або доступ змінився. Оновіть чеклісти.'
        };
        renderProfessionChecklists();
        if (reload) void loadProfessionChecklists();
    });
}

function setProfessionWorkspaceBanner(message = '', state = '') {
    const root = document.getElementById('professionWorkspaceState');
    if (!root) return;
    root.textContent = message;
    root.dataset.state = state;
}

function professionWorkspaceReadOnly(data = professionWorkspaceState.data) {
    const profession = data?.profession || {};
    return data?.parkDepartmentEditable === true || profession.isReadonly === true
        || profession.is_readonly === true || profession.source === 'system' || !canEditProfessionCatalog();
}

function professionWorkspaceStructureOptions(selected = '') {
    const nodes = professionCatalogStructureNodes.length
        ? professionCatalogStructureNodes
        : companyStructureNodes.map(node => ({ id: node.id, title: node.title }));
    return '<option value="">Без вузла</option>' + visibleCompanyStructureSubdivisionNodes(nodes).map(node => `<option value="${escapeHtml(node.id)}"${node.id === selected ? ' selected' : ''}>${escapeHtml(node.title)}</option>`).join('');
}

function canManageProfessionConditions(data = professionWorkspaceState.data) {
    const profession = data?.profession || {};
    if (profession.isReadonly === true || profession.is_readonly === true || profession.source === 'system') return false;
    return typeof canAccess === 'function' && canAccess('hr.staff.manage') === true;
}

function professionConditionSaveKey(professionKey, staffId) {
    return `${normalizeProfessionKey(professionKey)}:${Number(staffId)}`;
}

function professionConditionPreference(person = {}, dayType = '', professionKey = professionWorkspaceState.data?.profession?.key) {
    const row = (Array.isArray(person.shiftPreferences) ? person.shiftPreferences : [])
        .find(item => String(item.dayType || item.day_type) === dayType && item.isActive !== false && item.is_active !== false);
    if (!row) {
        const fallback = defaultShiftPreferenceForProfession(professionKey, dayType);
        return {
            startTime: fallback.startTime,
            endTime: fallback.endTime,
            source: 'system_fallback'
        };
    }
    return {
        startTime: normalizeShiftPreferenceTimeForUi(row?.startTime || row?.start_time),
        endTime: normalizeShiftPreferenceTimeForUi(row?.endTime || row?.end_time),
        source: row.source || 'staff_shift_preferences'
    };
}

function professionConditionDraftFromPerson(person = {}) {
    const professionKey = professionWorkspaceState.data?.profession?.key;
    const weekday = professionConditionPreference(person, 'weekday', professionKey);
    const weekend = professionConditionPreference(person, 'weekend', professionKey);
    const rateEditable = String(person.rateUnit || 'hour') === 'hour';
    return {
        rateMode: rateEditable
            ? (person.rateMode === 'explicit' || person.rateSource === 'staff_profession_rates.hourly_rate' ? 'explicit' : 'fallback')
            : 'unchanged',
        rate: rateEditable
            ? (person.explicitRate ?? (person.rateMode === 'explicit' ? person.hourlyRate : ''))
            : (person.hourlyRate ?? person.fallbackRate ?? ''),
        weekdayStart: weekday.startTime,
        weekdayEnd: weekday.endTime,
        weekdaySource: weekday.source,
        weekdayTouched: false,
        weekendStart: weekend.startTime,
        weekendEnd: weekend.endTime,
        weekendSource: weekend.source,
        weekendTouched: false
    };
}

function readProfessionConditionRowDraft(row) {
    return {
        rateMode: row.querySelector('[data-condition-rate-mode]')?.value || 'unchanged',
        rate: row.querySelector('[data-condition-rate]')?.value || '',
        weekdayStart: row.querySelector('[data-condition-weekday-start]')?.value || '',
        weekdayEnd: row.querySelector('[data-condition-weekday-end]')?.value || '',
        weekdaySource: row.dataset.conditionWeekdaySource || 'staff_shift_preferences',
        weekdayTouched: row.dataset.conditionWeekdayTouched === 'true',
        weekendStart: row.querySelector('[data-condition-weekend-start]')?.value || '',
        weekendEnd: row.querySelector('[data-condition-weekend-end]')?.value || '',
        weekendSource: row.dataset.conditionWeekendSource || 'staff_shift_preferences',
        weekendTouched: row.dataset.conditionWeekendTouched === 'true'
    };
}

function markProfessionConditionTimeTouched(row, target) {
    if (target?.matches('[data-condition-weekday-start], [data-condition-weekday-end]')) {
        row.dataset.conditionWeekdayTouched = 'true';
    }
    if (target?.matches('[data-condition-weekend-start], [data-condition-weekend-end]')) {
        row.dataset.conditionWeekendTouched = 'true';
    }
}

function setProfessionConditionRowFeedback(row, state = '', message = '') {
    if (!row) return;
    row.dataset.state = state || 'clean';
    const feedback = row.querySelector('[data-condition-feedback]');
    if (feedback) {
        feedback.textContent = message;
        feedback.setAttribute('role', state === 'error' ? 'alert' : 'status');
    }
    const save = row.querySelector('[data-condition-save]');
    if (save) save.disabled = !['changed', 'error'].includes(state);
}

function markProfessionConditionRowChanged(row) {
    const staffId = Number(row?.dataset.professionConditionRow);
    const professionKey = professionWorkspaceState.data?.profession?.key;
    if (!staffId || !professionKey) return;
    const saveKey = professionConditionSaveKey(professionKey, staffId);
    if (professionConditionSavePromises.has(saveKey)) return;
    const previous = professionConditionRowStates.get(staffId) || {};
    professionConditionRowStates.set(staffId, {
        status: 'changed',
        error: '',
        revision: Number(previous.revision || 0) + 1,
        draft: readProfessionConditionRowDraft(row)
    });
    setProfessionConditionRowFeedback(row, 'changed', 'Є незбережені зміни');
}

function professionPersonMatchesWorkspaceFilter(person = {}) {
    const query = normalizeSearchText(professionWorkspacePeopleFilters.query);
    if (query && !normalizeSearchText([
        person.name,
        person.department,
        person.assignmentStatus,
        person.admissionStatus,
        person.internshipStatus
    ].join(' ')).includes(query)) return false;
    const status = professionWorkspacePeopleFilters.status;
    if (status === 'active' && person.isActive === false) return false;
    if (status === 'archived' && person.isActive !== false) return false;
    if (status.startsWith('assignment:') && person.assignmentStatus !== status.split(':')[1]) return false;
    if (status.startsWith('admission:') && person.admissionStatus !== status.split(':')[1]) return false;
    if (status.startsWith('internship:') && person.internshipStatus !== status.split(':')[1]) return false;
    return true;
}

function professionConditionStatusLabel(kind, value) {
    const labels = {
        assignment: { active: 'Призначення активне', inactive: 'Призначення неактивне', suspended: 'Призначення призупинене' },
        admission: { pending: 'Допуск очікується', approved: 'Допущено', blocked: 'Допуск заблоковано' },
        internship: { none: 'Без стажування', in_progress: 'Стажування триває', completed: 'Стажування завершено' }
    };
    return labels[kind]?.[value] || value || '—';
}

function professionRateUnitLabel(unit = 'hour') {
    return unit === 'month' ? 'грн/міс.' : unit === 'day' ? 'грн/день' : 'грн/год';
}

function renderProfessionWorkspacePeople(people = []) {
    if (professionWorkspaceState.data?.access?.partial) {
        const root = document.getElementById('professionWorkspacePeople');
        const summary = document.getElementById('professionWorkspacePeopleSummary');
        if (summary) summary.textContent = 'Лише перегляд професії та готовності. Умови й компенсації недоступні.';
        const filtered = people.filter(professionPersonMatchesWorkspaceFilter);
        if (root) root.innerHTML = filtered.length ? filtered.map(person => `<article class="hr-account-empty"><strong>${escapeHtml(person.name || '')}</strong><span> · ${Number(person.readiness?.completed || 0)}/${Number(person.readiness?.total || 0)}</span></article>`).join('') : '<div class="hr-account-empty">За цими фільтрами працівників немає.</div>';
        return;
    }
    const summary = document.getElementById('professionWorkspacePeopleSummary');
    const root = document.getElementById('professionWorkspacePeople');
    const editable = canManageProfessionConditions();
    const professionKey = professionWorkspaceState.data?.profession?.key || '';
    const filtered = people.filter(professionPersonMatchesWorkspaceFilter);
    if (summary) summary.textContent = people.length
        ? `Показано ${filtered.length} із ${people.length}. Ставка діє лише для зв’язку працівник ↔ професія. Типовий час / побажання не змінює фактичний графік.`
        : 'До професії ще не привʼязано працівників.';
    if (!root) return;
    if (!people.length) {
        root.innerHTML = '<div class="hr-account-empty">0 працівників</div>';
        return;
    }
    if (!filtered.length) {
        root.innerHTML = '<div class="hr-account-empty">За цими фільтрами працівників немає.</div>';
        return;
    }
    root.innerHTML = filtered.map(person => {
        const rowState = professionConditionRowStates.get(Number(person.id)) || {};
        const saveKey = professionConditionSaveKey(professionKey, person.id);
        const saving = rowState.status === 'saving' || professionConditionSavePromises.has(saveKey);
        const draft = rowState.draft || professionConditionDraftFromPerson(person);
        const hourlyUnit = String(person.rateUnit || 'hour') === 'hour';
        const weekdayPreference = professionConditionPreference(person, 'weekday', professionKey);
        const weekendPreference = professionConditionPreference(person, 'weekend', professionKey);
        const explicit = draft.rateMode === 'explicit';
        const controlsDisabled = !editable || saving;
        const feedback = rowState.status === 'error'
            ? rowState.error
            : rowState.status === 'changed'
                ? 'Є незбережені зміни'
                : saving
                    ? 'Збереження…'
                    : rowState.status === 'saved'
                        ? 'Збережено'
                        : '';
        const timeDisabled = controlsDisabled ? ' disabled' : '';
        const rateModeControl = hourlyUnit
            ? `<select data-condition-rate-mode aria-label="Джерело ставки для ${escapeHtml(person.name || '')}"${controlsDisabled ? ' disabled' : ''}>
                    <option value="explicit"${explicit ? ' selected' : ''}>Індивідуальна</option>
                    <option value="fallback"${explicit ? '' : ' selected'}>Базова зі staff</option>
               </select>`
            : '<select data-condition-rate-mode disabled><option value="unchanged">Ставка лише для перегляду</option></select>';
        const rateDisabled = !hourlyUnit || controlsDisabled || !explicit ? ' disabled' : '';
        const rateSource = hourlyUnit
            ? (explicit ? 'staff_profession_rates' : `fallback staff.hourly_rate${person.fallbackRate == null ? '' : ` (${person.fallbackRate})`}`)
            : (person.rateIgnored
                ? `Одиниця ${professionRateUnitLabel(person.rateUnit)} успадковується зі staff. Збережений погодинний override ${person.ignoredExplicitRate} ігнорується payroll.`
                : `Одиниця ${professionRateUnitLabel(person.rateUnit)} успадковується зі staff; profession override у цьому MVP не змінюється`);
        return `<article class="hr-profession-person-condition" data-profession-condition-row="${Number(person.id)}" data-state="${escapeHtml(rowState.status || (saving ? 'saving' : 'clean'))}" data-condition-weekday-source="${escapeHtml(draft.weekdaySource || weekdayPreference.source)}" data-condition-weekday-touched="${draft.weekdayTouched ? 'true' : 'false'}" data-condition-weekend-source="${escapeHtml(draft.weekendSource || weekendPreference.source)}" data-condition-weekend-touched="${draft.weekendTouched ? 'true' : 'false'}">
            <header class="hr-profession-person-condition__head">
                <div><strong>${escapeHtml(person.name || `#${person.id}`)}</strong><span>${escapeHtml(professionDepartmentLabel(person.department) || 'Без відділу')} · ${person.isPrimary ? 'основна професія' : 'додаткова професія'}</span></div>
                <span class="hr-profession-person-state${person.isActive === false ? ' is-archived' : ''}">${person.isActive === false ? 'Архівний працівник' : 'Активний працівник'}</span>
            </header>
            <div class="hr-profession-condition-statuses">
                <span>${escapeHtml(professionConditionStatusLabel('assignment', person.assignmentStatus))}</span>
                <span>${escapeHtml(professionConditionStatusLabel('admission', person.admissionStatus))}</span>
                <span>${escapeHtml(professionConditionStatusLabel('internship', person.internshipStatus))}</span>
            </div>
            <div class="hr-profession-condition-grid">
                <fieldset class="hr-profession-condition-rate"><legend>Ставка для цієї професії</legend>
                    ${rateModeControl}
                    <label><span>Сума</span><input type="number" min="0.01" max="1000000" step="0.01" inputmode="decimal" data-condition-rate value="${escapeHtml(draft.rate)}"${rateDisabled}></label>
                    <small>${escapeHtml(professionRateUnitLabel(person.rateUnit))} · ${escapeHtml(rateSource)}</small>
                </fieldset>
                <fieldset><legend>Будні</legend><div class="hr-profession-condition-times"><label><span>Початок</span><input type="time" data-condition-weekday-start value="${escapeHtml(draft.weekdayStart)}"${timeDisabled}></label><label><span>Кінець</span><input type="time" data-condition-weekday-end value="${escapeHtml(draft.weekdayEnd)}"${timeDisabled}></label></div><small>${(draft.weekdaySource || weekdayPreference.source) === 'staff_shift_preferences' ? 'Збережено для цього працівника' : 'Типовий час; збережеться, лише коли ви його зміните'}</small></fieldset>
                <fieldset><legend>Вихідні</legend><div class="hr-profession-condition-times"><label><span>Початок</span><input type="time" data-condition-weekend-start value="${escapeHtml(draft.weekendStart)}"${timeDisabled}></label><label><span>Кінець</span><input type="time" data-condition-weekend-end value="${escapeHtml(draft.weekendEnd)}"${timeDisabled}></label></div><small>${(draft.weekendSource || weekendPreference.source) === 'staff_shift_preferences' ? 'Збережено для цього працівника' : 'Типовий час; збережеться, лише коли ви його зміните'}</small></fieldset>
            </div>
            <footer><span data-condition-feedback role="status">${escapeHtml(feedback || (!editable ? 'Лише перегляд: потрібна capability hr.staff.manage' : ''))}</span>${editable ? `<button type="button" class="btn-add" data-condition-save${['changed', 'error'].includes(rowState.status) && !saving ? '' : ' disabled'}>Зберегти рядок</button>` : ''}</footer>
        </article>`;
    }).join('');
}

function validateProfessionConditionDraft(draft = {}) {
    if (draft.rateMode === 'explicit') {
        const rate = Number(draft.rate);
        if (!Number.isFinite(rate) || rate <= 0 || rate > 1000000) return 'Вкажіть коректну індивідуальну ставку.';
    }
    for (const [label, start, end] of [
        ['Будні', draft.weekdayStart, draft.weekdayEnd],
        ['Вихідні', draft.weekendStart, draft.weekendEnd]
    ]) {
        if (Boolean(start) !== Boolean(end)) return `${label}: заповніть і початок, і кінець.`;
        if (start && start === end) return `${label}: початок і кінець мають відрізнятися.`;
    }
    return '';
}

function professionConditionTimePayload(draft = {}, dayType) {
    const prefix = dayType === 'weekend' ? 'weekend' : 'weekday';
    const source = draft[`${prefix}Source`] || 'staff_shift_preferences';
    const touched = draft[`${prefix}Touched`] === true;
    if (source === 'system_fallback' && !touched) {
        return { dayType, startTime: null, endTime: null };
    }
    return {
        dayType,
        startTime: draft[`${prefix}Start`] || null,
        endTime: draft[`${prefix}End`] || null
    };
}

function mergeSavedProfessionCondition(person = {}, condition = {}) {
    return {
        ...person,
        isPrimary: condition.isPrimary,
        assignmentStatus: condition.assignmentStatus,
        admissionStatus: condition.admissionStatus,
        internshipStatus: condition.internshipStatus,
        rateMode: condition.rateMode,
        explicitRate: condition.explicitRate,
        storedExplicitRate: condition.storedExplicitRate,
        ignoredExplicitRate: condition.ignoredExplicitRate,
        rateIgnored: condition.rateIgnored === true,
        fallbackRate: condition.fallbackRate,
        hourlyRate: condition.effectiveRate,
        rateSource: condition.rateSource,
        rateUnit: condition.rateUnit,
        shiftPreferences: condition.shiftPreferences.filter(item => item.isActive).map(item => ({
            dayType: item.dayType,
            startTime: item.startTime,
            endTime: item.endTime,
            isActive: true,
            source: item.source
        }))
    };
}

function syncSavedProfessionConditionCaches(condition) {
    const professionKey = normalizeProfessionKey(condition.professionKey);
    const staffId = Number(condition.staffId);
    const currentWorkspaceKey = normalizeProfessionKey(professionWorkspaceState.data?.profession?.key);
    if (currentWorkspaceKey === professionKey) {
        const people = professionWorkspaceState.data?.people || [];
        const index = people.findIndex(person => Number(person.id) === staffId);
        if (index >= 0) people[index] = mergeSavedProfessionCondition(people[index], condition);
    }
    const catalogProfession = hrProfessions.find(item => normalizeProfessionKey(item.key) === professionKey);
    if (catalogProfession?.people) {
        const catalogIndex = catalogProfession.people.findIndex(person => Number(person.id) === staffId);
        if (catalogIndex >= 0) catalogProfession.people[catalogIndex] = mergeSavedProfessionCondition(catalogProfession.people[catalogIndex], condition);
    }
    const staff = teamStaff.find(item => Number(item.id) === staffId);
    if (staff) {
        const rates = (Array.isArray(staff.profession_rates) ? staff.profession_rates : [])
            .filter(item => normalizeProfessionKey(item.profession_key) !== professionKey);
        if (condition.rateMode === 'explicit') rates.push({ profession_key: professionKey, hourly_rate: condition.explicitRate });
        else if (condition.rateIgnored && condition.storedExplicitRate != null) {
            rates.push({ profession_key: professionKey, hourly_rate: condition.storedExplicitRate, ignored: true });
        }
        staff.profession_rates = rates;
    }
    const cachedPreferences = (staffShiftPreferencesByStaffId.get(staffId) || [])
        .filter(item => normalizeProfessionKey(item.profession_key || item.professionKey) !== professionKey);
    condition.shiftPreferences.filter(item => item.isActive).forEach(item => cachedPreferences.push({
        staff_id: staffId,
        profession_key: professionKey,
        day_type: item.dayType,
        start_time: item.startTime,
        end_time: item.endTime,
        is_active: true
    }));
    staffShiftPreferencesByStaffId.set(staffId, cachedPreferences);
    if (Number(activeEditStaffId?.()) === staffId) {
        refreshStaffRateEditorFromCurrentForm();
        refreshStaffShiftPreferencesFromCurrentForm();
    }
}

async function saveProfessionConditionRow(row) {
    if (!row || !canManageProfessionConditions()) return false;
    const staffId = Number(row.dataset.professionConditionRow);
    const professionKey = professionWorkspaceState.data?.profession?.key;
    const saveKey = professionConditionSaveKey(professionKey, staffId);
    if (professionConditionSavePromises.has(saveKey)) return professionConditionSavePromises.get(saveKey);
    const draft = readProfessionConditionRowDraft(row);
    const validationError = validateProfessionConditionDraft(draft);
    if (validationError) {
        const previous = professionConditionRowStates.get(staffId) || {};
        professionConditionRowStates.set(staffId, { status: 'error', error: validationError, draft, revision: Number(previous.revision || 0) + 1 });
        setProfessionConditionRowFeedback(row, 'error', validationError);
        return false;
    }
    const previous = professionConditionRowStates.get(staffId) || {};
    const revision = Number(previous.revision || 0);
    professionConditionRowStates.set(staffId, { status: 'saving', error: '', draft, revision });
    row.querySelectorAll('input, select, button').forEach(control => { control.disabled = true; });
    setProfessionConditionRowFeedback(row, 'saving', 'Збереження…');

    const promise = (async () => {
        const person = (professionWorkspaceState.data?.people || []).find(item => Number(item.id) === staffId) || {};
        const response = await hrFetch(`/professions/${encodeURIComponent(professionKey)}/staff/${staffId}/conditions`, {
            method: 'PUT',
            body: {
                rateMode: draft.rateMode,
                rate: draft.rateMode === 'explicit' ? Number(draft.rate) : null,
                rateUnit: person.rateUnit || 'hour',
                shiftPreferences: [
                    professionConditionTimePayload(draft, 'weekday'),
                    professionConditionTimePayload(draft, 'weekend')
                ]
            },
            allowForbiddenResponse: true
        }).catch(() => null);
        const stillCurrent = professionWorkspaceState.open
            && normalizeProfessionKey(professionWorkspaceState.data?.profession?.key) === normalizeProfessionKey(professionKey);
        if (!response?.success) {
            if (stillCurrent) {
                const error = response?.error || 'Не вдалося зберегти цей рядок.';
                professionConditionRowStates.set(staffId, { status: 'error', error, draft, revision });
            }
            return false;
        }
        syncSavedProfessionConditionCaches(response.data);
        if (stillCurrent) professionConditionRowStates.set(staffId, { status: 'saved', error: '', draft: null, revision });
        return true;
    })().finally(() => {
        professionConditionSavePromises.delete(saveKey);
        const stillCurrent = professionWorkspaceState.open
            && normalizeProfessionKey(professionWorkspaceState.data?.profession?.key) === normalizeProfessionKey(professionKey);
        if (stillCurrent) renderProfessionWorkspacePeople(professionWorkspaceState.data?.people || []);
    });
    professionConditionSavePromises.set(saveKey, promise);
    return promise;
}

function professionChecklistTemplate(data = professionWorkspaceState.data) {
    const template = data?.checklistTemplate || data?.profession?.checklistTemplate;
    if (template && Array.isArray(template.items)) return template;
    const fallback = Array.isArray(data?.checklist) ? data.checklist : [];
    const items = fallback.map((title, index) => ({
        itemKey: `legacy_readonly_${index + 1}`,
        item_key: `legacy_readonly_${index + 1}`,
        title,
        sortOrder: (index + 1) * 10,
        isActive: true,
        is_active: true,
        source: 'legacy_readonly'
    }));
    return {
        items,
        activeItems: items,
        archivedItems: [],
        checklist: fallback,
        counts: { total: items.length, active: items.length, archived: 0 },
        source: items.length ? 'legacy_readonly' : 'hr_profession_checklist_items'
    };
}

function setProfessionChecklistState(message = '', state = '') {
    const root = document.getElementById('professionWorkspaceChecklistState');
    if (!root) return;
    root.textContent = message;
    root.dataset.state = state;
}

function updateProfessionChecklistCaches(template, expectedProfessionKey = '') {
    if (!template) return;
    const checklist = (template.activeItems || template.items?.filter(item => item.isActive !== false) || [])
        .map(item => item.title);
    const key = normalizeProfessionKey(
        expectedProfessionKey
        || template.profession?.key
        || template.professionKey
        || template.profession_key
    );
    const currentWorkspaceKey = normalizeProfessionKey(professionWorkspaceState.data?.profession?.key);
    if (key && currentWorkspaceKey === key) {
        professionWorkspaceState.data.checklistTemplate = template;
        professionWorkspaceState.data.checklist = checklist;
        professionWorkspaceState.data.profession.checklistTemplate = template;
        professionWorkspaceState.data.profession.checklist = checklist;
        professionWorkspaceState.data.profession.hasChecklist = checklist.length > 0;
        professionWorkspaceState.data.profession.checklistCount = checklist.length;
    }
    const catalogProfession = hrProfessions.find(item => normalizeProfessionKey(item.key) === key);
    if (catalogProfession) {
        catalogProfession.checklistTemplate = template;
        catalogProfession.checklist = checklist;
        catalogProfession.hasChecklist = checklist.length > 0;
        catalogProfession.checklistCount = checklist.length;
    }
}

async function refreshProfessionChecklistTemplate(professionKey = professionWorkspaceState.data?.profession?.key) {
    const key = normalizeProfessionKey(professionKey);
    if (!key) return null;
    const response = await hrFetch(`/professions/${encodeURIComponent(key)}/checklist?include_archived=true`).catch(() => null);
    if (!response?.success) throw new Error(response?.error || 'Не вдалося оновити шаблон чекліста');
    const template = response.data || response.template || null;
    updateProfessionChecklistCaches(template, key);
    return template;
}

function currentProfessionChecklistDraftOwner() {
    const id = window.AppState?.currentUser?.id;
    return typeof id === 'number' || typeof id === 'string' ? String(id) : '';
}

function loadProfessionChecklistDrafts() {
    const owner = currentProfessionChecklistDraftOwner();
    if (owner === professionChecklistDraftOwner) return;
    professionChecklistDrafts.clear();
    professionChecklistDraftOwner = owner;
    if (!owner) return;
    try {
        const entries = JSON.parse(sessionStorage.getItem(`hr.checklistDrafts:${owner}`) || '[]');
        if (!Array.isArray(entries)) return;
        for (const entry of entries.slice(-50)) {
            if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string') {
                professionChecklistDrafts.set(entry[0], entry[1].slice(0, 500));
            }
        }
    } catch (_) { /* Unavailable storage must not block the editor. */ }
}

function persistProfessionChecklistDrafts() {
    if (!professionChecklistDraftOwner || professionChecklistDraftOwner !== currentProfessionChecklistDraftOwner()) return;
    while (professionChecklistDrafts.size > 50) professionChecklistDrafts.delete(professionChecklistDrafts.keys().next().value);
    try {
        const key = `hr.checklistDrafts:${professionChecklistDraftOwner}`;
        if (professionChecklistDrafts.size) sessionStorage.setItem(key, JSON.stringify([...professionChecklistDrafts]));
        else sessionStorage.removeItem(key);
    } catch (_) { /* Keep the in-memory draft when browser storage is blocked. */ }
}

function rememberProfessionChecklistDraft() {
    if (professionWorkspaceState.draftOwner !== currentProfessionChecklistDraftOwner()) return;
    const key = professionWorkspaceState.data?.profession?.key;
    const input = document.getElementById('professionWorkspaceChecklistNewTitle');
    if (!key || !input) return;
    professionChecklistDrafts.delete(key);
    if (input.value) professionChecklistDrafts.set(key, input.value.slice(0, 500));
    persistProfessionChecklistDrafts();
}

function setProfessionChecklistBusy(busy) {
    const editor = document.getElementById('professionWorkspaceChecklistEditor');
    if (!editor) return;
    editor.classList.toggle('is-saving', busy);
    editor.setAttribute('aria-busy', String(busy));
    editor.querySelectorAll('input, button, select').forEach(control => {
        if (busy) {
            if (!professionChecklistPendingControls.has(control)) {
                professionChecklistPendingControls.set(control, { disabled: control.disabled, readOnly: control.readOnly });
            }
            if (control.matches('input[type="text"]')) control.readOnly = true;
            else control.disabled = true;
        } else if (professionChecklistPendingControls.has(control)) {
            const previous = professionChecklistPendingControls.get(control);
            control.disabled = previous.disabled;
            if (typeof previous.readOnly === 'boolean') control.readOnly = previous.readOnly;
            professionChecklistPendingControls.delete(control);
        }
    });
}

function renderProfessionWorkspaceChecklist() {
    const root = document.getElementById('professionWorkspaceChecklistItems');
    const summary = document.getElementById('professionWorkspaceChecklistSummary');
    const add = document.getElementById('professionWorkspaceChecklistAdd');
    const showArchived = document.getElementById('professionWorkspaceChecklistShowArchived');
    if (!root) return;
    setProfessionChecklistBusy(false);
    const template = professionChecklistTemplate();
    const readOnly = professionWorkspaceReadOnly();
    const isNew = professionWorkspaceState.isNew;
    const activeItems = (template.items || []).filter(item => item.isActive !== false && item.is_active !== false);
    const archivedItems = (template.items || []).filter(item => item.isActive === false || item.is_active === false);
    const items = professionChecklistShowArchived ? [...activeItems, ...archivedItems] : activeItems;
    if (summary) {
        const progress = professionWorkspaceState.data?.checklistProgress || {};
        summary.textContent = `${activeItems.length} активних пунктів · ${archivedItems.length} в архіві · активний progress: ${progress.activeCompleted ?? progress.completed ?? 0}/${progress.activeRecords ?? progress.records ?? 0} · історичних записів: ${progress.historicalRecords ?? progress.records ?? 0}`;
    }
    if (showArchived) {
        showArchived.checked = professionChecklistShowArchived;
        showArchived.disabled = archivedItems.length === 0;
    }
    add?.classList.toggle('hidden', readOnly || isNew);
    if (isNew) {
        root.innerHTML = '<div class="hr-account-empty">Спочатку створіть професію, після цього додайте її чекліст.</div>';
        setProfessionChecklistBusy(Boolean(professionChecklistMutationPromise));
        return;
    }
    if (!items.length) {
        root.innerHTML = `<div class="hr-account-empty">${professionChecklistShowArchived ? 'Архівних пунктів немає.' : 'Шаблон ще порожній. Додайте перший пункт нижче.'}</div>`;
        setProfessionChecklistBusy(Boolean(professionChecklistMutationPromise));
        return;
    }
    root.innerHTML = items.map(item => {
        const key = item.itemKey || item.item_key || item.checklistKey || item.checklist_key;
        const archived = item.isActive === false || item.is_active === false;
        const activeIndex = activeItems.findIndex(candidate => (candidate.itemKey || candidate.item_key) === key);
        const controls = !readOnly && !archived && template.source !== 'legacy_readonly'
            ? `<div class="hr-checklist-template-actions">
                <button type="button" data-checklist-item-action="up" aria-label="Перемістити вгору"${activeIndex <= 0 ? ' disabled' : ''}>↑</button>
                <button type="button" data-checklist-item-action="down" aria-label="Перемістити вниз"${activeIndex < 0 || activeIndex >= activeItems.length - 1 ? ' disabled' : ''}>↓</button>
                <button type="button" data-checklist-item-action="rename">Зберегти назву</button>
                <button type="button" data-checklist-item-action="archive" class="is-danger">Архівувати</button>
            </div>`
            : `<span class="hr-checklist-template-readonly">${archived ? 'Архівний · історію збережено' : 'Лише перегляд'}</span>`;
        return `<article class="hr-checklist-template-item${archived ? ' is-archived' : ''}" data-checklist-item-key="${escapeHtml(key)}">
            <span class="hr-checklist-template-order">${archived ? '—' : activeIndex + 1}</span>
            <label><span class="sr-only">Назва пункту</span><input type="text" maxlength="500" value="${escapeHtml(item.title || '')}" data-checklist-item-title${readOnly || archived || template.source === 'legacy_readonly' ? ' readonly' : ''}></label>
            <small>${escapeHtml(key)}${item.legacyPosition ? ` · legacy item_${Number(item.legacyPosition)}` : ''}</small>
            ${controls}
        </article>`;
    }).join('');
    setProfessionChecklistBusy(Boolean(professionChecklistMutationPromise));
}

// Г13: named shift templates of a profession («Вечірня 15:30–20:00»), offered in the schedule cell dialog.
const SHIFT_TEMPLATE_WEEKDAYS = [[1, 'Пн'], [2, 'Вт'], [3, 'Ср'], [4, 'Чт'], [5, 'Пт'], [6, 'Сб'], [7, 'Нд']];
let professionShiftTemplatesState = { professionKey: '', loadState: 'idle', items: [], busy: false };
let professionShiftTemplatesSeq = 0;

function professionShiftTemplateFieldsHtml(template = {}, idPrefix = 'new') {
    const weekdays = new Set(Array.isArray(template.weekdays) && template.weekdays.length ? template.weekdays : [1, 2, 3, 4, 5, 6, 7]);
    const id = `professionShiftTemplate-${idPrefix}`;
    return `<div class="hr-shift-template-fields">
        <label for="${id}-name">Назва<input type="text" id="${id}-name" maxlength="80" value="${escapeHtml(template.name || '')}" placeholder="Напр. Вечірня" data-shift-template-name></label>
        <label for="${id}-start">Початок<input type="time" id="${id}-start" value="${escapeHtml(template.start || '')}" data-shift-template-start></label>
        <label for="${id}-end">Кінець<input type="time" id="${id}-end" value="${escapeHtml(template.end || '')}" data-shift-template-end></label>
    </div>
    <div class="hr-shift-template-days" role="group" aria-label="Дні тижня">
        ${SHIFT_TEMPLATE_WEEKDAYS.map(([day, label]) => `<label class="hr-shift-template-day"><input type="checkbox" value="${day}" data-shift-template-day${weekdays.has(day) ? ' checked' : ''}><span>${label}</span></label>`).join('')}
    </div>`;
}

function readProfessionShiftTemplateDraft(root) {
    return {
        name: root.querySelector('[data-shift-template-name]')?.value.trim() || '',
        start: root.querySelector('[data-shift-template-start]')?.value || '',
        end: root.querySelector('[data-shift-template-end]')?.value || '',
        weekdays: Array.from(root.querySelectorAll('[data-shift-template-day]:checked')).map(input => Number(input.value))
    };
}

function validateProfessionShiftTemplateDraft(draft) {
    if (!draft.name) return 'Вкажіть назву зміни.';
    if (!draft.start || !draft.end) return 'Вкажіть початок і кінець зміни.';
    if (draft.start === draft.end) return 'Початок і кінець зміни мають відрізнятися.';
    if (!draft.weekdays.length) return 'Виберіть хоча б один день тижня.';
    return '';
}

function setProfessionShiftTemplatesState(message = '', state = '') {
    const node = document.getElementById('professionShiftTemplatesState');
    if (!node) return;
    node.textContent = message;
    node.dataset.state = state;
}

function professionShiftTemplateDaysLabel(weekdays = []) {
    if (!weekdays.length || weekdays.length === 7) return 'щодня';
    return SHIFT_TEMPLATE_WEEKDAYS.filter(([day]) => weekdays.includes(day)).map(([, label]) => label).join(', ');
}

function renderProfessionShiftTemplates() {
    const root = document.getElementById('professionShiftTemplates');
    const add = document.getElementById('professionShiftTemplateAdd');
    if (!root) return;
    const state = professionShiftTemplatesState;
    const editable = !professionWorkspaceReadOnly() && !professionWorkspaceState.isNew && canEditProfessionCatalog();
    if (add) {
        add.hidden = !editable || state.loadState !== 'ready';
        const fields = add.querySelector('[data-shift-template-fields]');
        if (fields && !fields.childElementCount) fields.innerHTML = professionShiftTemplateFieldsHtml({}, 'new');
        add.querySelectorAll('input, button').forEach(control => { control.disabled = state.busy; });
    }
    if (professionWorkspaceState.isNew) {
        root.innerHTML = '<div class="hr-account-empty">Спочатку створіть професію, після цього додайте її шаблони змін.</div>';
        return;
    }
    if (state.loadState === 'loading' || state.loadState === 'idle') {
        root.innerHTML = '<div class="hr-account-empty">Завантаження шаблонів…</div>';
        return;
    }
    if (state.loadState === 'error') {
        root.innerHTML = `<div class="hr-account-empty">${escapeHtml(state.error || 'Не вдалося завантажити шаблони змін.')}</div>`;
        return;
    }
    if (!state.items.length) {
        root.innerHTML = '<div class="hr-account-empty">Шаблонів ще немає. Додайте, наприклад, «Вечірня 15:30–20:00».</div>';
        return;
    }
    root.innerHTML = state.items.map((item, index) => {
        const archived = item.isActive === false;
        // A built-in default has no row yet: saving or switching it off creates one.
        const rowId = item.id ? String(item.id) : `default-${index}`;
        const defaultAttr = item.id ? '' : ` data-shift-template-default="${index}"`;
        const defaultMark = item.id ? '' : ' · <span class="hr-shift-template-off">типова</span>';
        const summary = `<p class="hr-shift-template-summary"><strong>${escapeHtml(item.name)}</strong> · ${escapeHtml(item.start)}–${escapeHtml(item.end)} · ${escapeHtml(professionShiftTemplateDaysLabel(item.weekdays))}${archived ? ' · <span class="hr-shift-template-off">вимкнено</span>' : ''}${defaultMark}</p>`;
        if (!editable) return `<article class="hr-shift-template-row${archived ? ' is-archived' : ''}" data-shift-template-id="${escapeHtml(rowId)}"${defaultAttr}>${summary}</article>`;
        return `<article class="hr-shift-template-row${archived ? ' is-archived' : ''}" data-shift-template-id="${escapeHtml(rowId)}"${defaultAttr}>
            ${summary}
            ${archived ? '' : professionShiftTemplateFieldsHtml(item, rowId)}
            <div class="hr-shift-template-actions">
                ${archived ? '' : '<button type="button" class="btn-secondary" data-shift-template-action="save">Зберегти</button>'}
                <button type="button" class="btn-secondary${archived ? '' : ' is-danger'}" data-shift-template-action="${archived ? 'restore' : 'disable'}">${archived ? 'Увімкнути' : 'Вимкнути'}</button>
            </div>
        </article>`;
    }).join('');
    root.querySelectorAll('input, button').forEach(control => { control.disabled = state.busy; });
}

async function loadProfessionShiftTemplates(professionKey = professionWorkspaceState.data?.profession?.key) {
    const key = normalizeProfessionKey(professionKey);
    if (!key || professionWorkspaceState.isNew) {
        professionShiftTemplatesState = { professionKey: '', loadState: 'idle', items: [], busy: false };
        renderProfessionShiftTemplates();
        return;
    }
    const seq = ++professionShiftTemplatesSeq;
    professionShiftTemplatesState = { professionKey: key, loadState: 'loading', items: [], busy: false };
    renderProfessionShiftTemplates();
    const response = await hrFetch(`/professions/${encodeURIComponent(key)}/shift-templates?include_inactive=true`, { allowForbiddenResponse: true }).catch(() => null);
    if (seq !== professionShiftTemplatesSeq) return;
    professionShiftTemplatesState = response?.success
        ? { professionKey: key, loadState: 'ready', items: Array.isArray(response.data) ? response.data : [], busy: false }
        : { professionKey: key, loadState: 'error', items: [], busy: false, error: response?.error || 'Не вдалося завантажити шаблони змін.' };
    renderProfessionShiftTemplates();
}

async function mutateProfessionShiftTemplate(path, method, body, successMessage) {
    const key = professionShiftTemplatesState.professionKey;
    if (!key || professionShiftTemplatesState.busy) return false;
    professionShiftTemplatesState.busy = true;
    setProfessionShiftTemplatesState('Збереження…', 'saving');
    renderProfessionShiftTemplates();
    const response = await hrFetch(`/professions/${encodeURIComponent(key)}/shift-templates${path}`, { method, body, allowForbiddenResponse: true }).catch(() => null);
    professionShiftTemplatesState.busy = false;
    if (!response?.success) {
        setProfessionShiftTemplatesState(response?.error || 'Не вдалося зберегти шаблон зміни.', 'error');
        renderProfessionShiftTemplates();
        return false;
    }
    await loadProfessionShiftTemplates(key);
    setProfessionShiftTemplatesState(successMessage, 'saved');
    return true;
}

async function addProfessionShiftTemplate() {
    const add = document.getElementById('professionShiftTemplateAdd');
    if (!add) return;
    const draft = readProfessionShiftTemplateDraft(add);
    const error = validateProfessionShiftTemplateDraft(draft);
    if (error) {
        setProfessionShiftTemplatesState(error, 'error');
        add.querySelector(draft.name ? '[data-shift-template-start]' : '[data-shift-template-name]')?.focus();
        return;
    }
    const saved = await mutateProfessionShiftTemplate('', 'POST', draft, 'Шаблон зміни додано.');
    if (saved) {
        const fields = add.querySelector('[data-shift-template-fields]');
        if (fields) fields.innerHTML = professionShiftTemplateFieldsHtml({}, 'new');
        add.querySelector('[data-shift-template-name]')?.focus();
    }
}

async function handleProfessionShiftTemplateAction(button) {
    const row = button.closest('[data-shift-template-id]');
    const action = button.dataset.shiftTemplateAction;
    if (row && row.dataset.shiftTemplateDefault !== undefined) {
        const draft = readProfessionShiftTemplateDraft(row);
        const error = action === 'save' ? validateProfessionShiftTemplateDraft(draft) : '';
        if (error) {
            setProfessionShiftTemplatesState(error, 'error');
            return;
        }
        await mutateProfessionShiftTemplate('', 'POST', action === 'save' ? draft : { ...draft, isActive: false },
            action === 'save' ? 'Шаблон зміни збережено.' : 'Шаблон зміни вимкнено. Записані зміни не змінились.');
        document.querySelector('#professionShiftTemplates [data-shift-template-action]')?.focus();
        return;
    }
    const id = Number(row?.dataset.shiftTemplateId);
    if (!row || !id) return;
    if (action === 'save') {
        const draft = readProfessionShiftTemplateDraft(row);
        const error = validateProfessionShiftTemplateDraft(draft);
        if (error) {
            setProfessionShiftTemplatesState(error, 'error');
            return;
        }
        await mutateProfessionShiftTemplate(`/${id}`, 'PUT', draft, 'Шаблон зміни збережено.');
    } else if (action === 'disable' || action === 'restore') {
        await mutateProfessionShiftTemplate(`/${id}`, 'PUT', { isActive: action === 'restore' },
            action === 'restore' ? 'Шаблон зміни знову доступний у графіку.' : 'Шаблон зміни вимкнено. Записані зміни не змінились.');
    }
    document.querySelector(`#professionShiftTemplates [data-shift-template-id="${id}"] [data-shift-template-action]`)?.focus();
}

function bindProfessionShiftTemplateEditor() {
    const panel = document.querySelector('[data-profession-workspace-panel="shifts"]');
    if (!panel || panel.dataset.bound === 'true') return;
    panel.dataset.bound = 'true';
    document.getElementById('professionShiftTemplateAddButton')?.addEventListener('click', addProfessionShiftTemplate);
    document.getElementById('professionShiftTemplates')?.addEventListener('click', event => {
        const button = event.target.closest('[data-shift-template-action]');
        if (button) handleProfessionShiftTemplateAction(button);
    });
    panel.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || !event.target.matches('input[type="text"], input[type="time"]')) return;
        event.preventDefault();
        const row = event.target.closest('[data-shift-template-id]');
        if (row) row.querySelector('[data-shift-template-action="save"]')?.click();
        else addProfessionShiftTemplate();
    });
}

async function runProfessionChecklistMutation(path, options, successMessage) {
    if (professionChecklistMutationPromise || professionWorkspaceReadOnly() || professionWorkspaceState.isNew) return false;
    const professionKey = normalizeProfessionKey(professionWorkspaceState.data?.profession?.key);
    const requestSeq = professionWorkspaceRequestSeq;
    const editor = document.getElementById('professionWorkspaceChecklistEditor');
    const focusOrigin = document.activeElement;
    const focusKey = focusOrigin?.closest('[data-checklist-item-key]')?.dataset.checklistItemKey;
    const focusAction = focusOrigin?.dataset.checklistItemAction;
    let restoreFocus = false;
    const isCurrentWorkspace = () => professionWorkspaceState.open
        && normalizeProfessionKey(professionWorkspaceState.data?.profession?.key) === professionKey;
    setProfessionChecklistState('Збереження…', 'saving');
    setProfessionChecklistBusy(true);
    const promise = (async () => {
        const response = await hrFetch(path, { ...options, allowForbiddenResponse: true }).catch(() => null);
        if (!response?.success) {
            if (isCurrentWorkspace()) {
                setProfessionChecklistState(response?.error || 'Не вдалося зберегти чекліст', 'error');
            }
            return false;
        }
        try {
            await refreshProfessionChecklistTemplate(professionKey);
        } catch (error) {
            if (isCurrentWorkspace()) setProfessionChecklistState(error.message, 'error');
            return false;
        }
        if (isCurrentWorkspace()) {
            setProfessionChecklistState(successMessage, 'saved');
            restoreFocus = editor?.contains(document.activeElement) || document.activeElement === document.body;
            renderProfessionWorkspaceChecklist();
        }
        renderProfessions();
        return true;
    })().finally(() => {
        professionChecklistMutationPromise = null;
        setProfessionChecklistBusy(false);
        if (!isCurrentWorkspace()) setProfessionChecklistState();
        if (restoreFocus && isCurrentWorkspace() && requestSeq === professionWorkspaceRequestSeq) {
            const row = Array.from(editor?.querySelectorAll('[data-checklist-item-key]') || []).find(item => item.dataset.checklistItemKey === focusKey);
            const target = focusOrigin?.isConnected ? focusOrigin
                : row?.querySelector(focusAction ? `[data-checklist-item-action="${focusAction}"]` : '[data-checklist-item-title]');
            (target && !target.disabled ? target : editor?.querySelector('[data-checklist-item-title], #professionWorkspaceChecklistNewTitle'))?.focus();
        }
    });
    professionChecklistMutationPromise = promise;
    return promise;
}

async function addProfessionChecklistItem() {
    rememberProfessionChecklistDraft();
    const draftOwner = professionWorkspaceState.draftOwner;
    const input = document.getElementById('professionWorkspaceChecklistNewTitle');
    const requestSeq = professionWorkspaceRequestSeq;
    const submittedValue = input?.value;
    const title = String(input?.value || '').trim();
    const key = professionWorkspaceState.data?.profession?.key;
    if (!title) {
        setProfessionChecklistState('Введіть назву нового пункту.', 'error');
        input?.focus();
        return false;
    }
    const saved = await runProfessionChecklistMutation(
        `/professions/${encodeURIComponent(key)}/checklist/items`,
        { method: 'POST', body: { title } },
        'Пункт додано.'
    );
    if (saved && draftOwner === professionChecklistDraftOwner && draftOwner === currentProfessionChecklistDraftOwner()
        && professionChecklistDrafts.get(key) === submittedValue) {
        professionChecklistDrafts.delete(key);
        persistProfessionChecklistDrafts();
    }
    if (saved && input && professionWorkspaceState.open
        && draftOwner === professionWorkspaceState.draftOwner && draftOwner === currentProfessionChecklistDraftOwner()
        && professionWorkspaceState.data?.profession?.key === key && input.value === submittedValue) {
        input.value = '';
        if (requestSeq === professionWorkspaceRequestSeq) input.focus();
    }
    return saved;
}

async function handleProfessionChecklistItemAction(button) {
    const row = button?.closest('[data-checklist-item-key]');
    const itemKey = row?.dataset.checklistItemKey;
    const action = button?.dataset.checklistItemAction;
    const professionKey = professionWorkspaceState.data?.profession?.key;
    if (!itemKey || !action || !professionKey) return false;
    if (action === 'rename') {
        const title = String(row.querySelector('[data-checklist-item-title]')?.value || '').trim();
        if (!title) {
            setProfessionChecklistState('Назва пункту не може бути порожньою.', 'error');
            return false;
        }
        return runProfessionChecklistMutation(
            `/professions/${encodeURIComponent(professionKey)}/checklist/items/${encodeURIComponent(itemKey)}`,
            { method: 'PUT', body: { title } },
            'Назву оновлено без зміни прогресу.'
        );
    }
    if (action === 'archive') {
        const title = row.querySelector('[data-checklist-item-title]')?.value || itemKey;
        const confirmed = await confirmHrAction(`Архівувати пункт «${title}»? Історичний progress працівників залишиться збереженим.`, {
            okText: 'Архівувати'
        });
        if (!confirmed) return false;
        return runProfessionChecklistMutation(
            `/professions/${encodeURIComponent(professionKey)}/checklist/items/${encodeURIComponent(itemKey)}/archive`,
            { method: 'PUT', body: {} },
            'Пункт архівовано, історію збережено.'
        );
    }
    if (action === 'up' || action === 'down') {
        const activeItems = professionChecklistTemplate().items.filter(item => item.isActive !== false && item.is_active !== false);
        const keys = activeItems.map(item => item.itemKey || item.item_key);
        const index = keys.indexOf(itemKey);
        const target = action === 'up' ? index - 1 : index + 1;
        if (index < 0 || target < 0 || target >= keys.length) return false;
        [keys[index], keys[target]] = [keys[target], keys[index]];
        return runProfessionChecklistMutation(
            `/professions/${encodeURIComponent(professionKey)}/checklist/reorder`,
            { method: 'PUT', body: { itemKeys: keys } },
            'Порядок оновлено без зміни progress.'
        );
    }
    return false;
}

function renderProfessionWorkspaceUsage(data = {}) {
    const root = document.getElementById('professionWorkspaceUsage');
    if (!root) return;
    const profession = data.profession || {};
    const progress = data.checklistProgress || {};
    const training = data.trainingUsage || {};
    root.innerHTML = [
        [profession.staffCount || 0, 'Працівників у професії'],
        [progress.activeStaffWithProgress ?? progress.staffWithProgress ?? 0, 'Працівників з активним progress'],
        [`${progress.activeCompleted ?? progress.completed ?? 0}/${progress.activeRecords ?? progress.records ?? 0}`, 'Активна готовність'],
        [`${progress.historicalCompleted ?? progress.completed ?? 0}/${progress.historicalRecords ?? progress.records ?? 0}`, 'Історичний progress'],
        [data.access?.partial ? '—' : training.activeCourses || 0, 'Активних навчальних курсів'],
        [data.access?.partial ? '—' : data.structureNode?.title || 'Без вузла', 'Використання у структурі'],
        [profession.source === 'system' ? 'System' : 'DB', 'Джерело професії']
    ].map(([value, label]) => `<div class="hr-profession-usage-card"><strong>${escapeHtml(String(value))}</strong><span>${escapeHtml(label)}</span></div>`).join('');
}

function setProfessionWorkspaceTab(tab, options = {}) {
    tab = normalizeProfessionWorkspaceTab(tab);
    professionWorkspaceState.tab = tab;
    document.querySelectorAll('[data-profession-workspace-tab]').forEach(button => {
        const active = button.dataset.professionWorkspaceTab === tab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
        button.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll('[data-profession-workspace-panel]').forEach(panel => {
        panel.hidden = panel.dataset.professionWorkspacePanel !== tab;
    });
    const key = professionWorkspaceState.data?.profession?.key || (professionWorkspaceState.isNew ? 'new' : '');
    if (key && options.updateHistory !== false && parseProfessionWorkspaceLocation()) {
        history.replaceState({ ...(history.state || {}), professionWorkspace: true, returnContext: professionWorkspaceState.returnContext }, '', professionWorkspaceHash(key, tab));
    }
}

async function openProfessionPayConditions() {
    if (!canViewPayrollWorkspace()) return;
    const key = professionWorkspaceState.data?.profession?.key;
    if (!key || professionWorkspaceState.isNew) return;
    const button = document.getElementById('professionWorkspacePayConditions');
    const values = JSON.stringify(Array.from(document.querySelectorAll('[data-profession-workspace-panel="main"] input, [data-profession-workspace-panel="main"] select, [data-profession-workspace-panel="main"] textarea')).map(input => [input.id, input.value]));
    if (button?.dataset.baseline !== values) {
        const confirmed = await confirmHrAction('У картці професії є незбережені зміни. Відкрити умови оплати без їх збереження?', { okText: 'Відкрити умови' });
        if (!confirmed) return;
    }
    closeProfessionWorkspaceUi();
    Object.assign(payrollProfilesState, { profession: key, query: '', kind: 'all', status: 'all', usage: 'all', readiness: 'all' });
    await activateHrTab('profiles', { updateHash: true });
    if (payrollProfilesState.loadStatus === 'ready') renderPayrollProfilesCatalog();
}

function renderProfessionWorkspace() {
    const overlay = document.getElementById('professionWorkspaceOverlay');
    const workspace = document.getElementById('professionWorkspace');
    const content = document.getElementById('professionWorkspaceContent');
    const actions = document.getElementById('professionWorkspaceActions');
    if (!overlay || !workspace || !content || !actions) return;
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    document.body.classList.add('hr-profession-workspace-open');
    if (professionWorkspaceState.loadState === 'loading') {
        content.classList.add('hidden');
        actions.classList.add('hidden');
        setProfessionWorkspaceBanner('Завантаження картки професії…', 'loading');
        return;
    }
    if (professionWorkspaceState.loadState === 'error') {
        content.classList.add('hidden');
        actions.classList.add('hidden');
        setProfessionWorkspaceBanner(professionWorkspaceState.error || 'Не вдалося завантажити картку професії', 'error');
        const retry = document.createElement('button');
        retry.type = 'button'; retry.className = 'btn-secondary'; retry.textContent = 'Повторити';
        retry.onclick = () => openProfessionWorkspace({ ...professionWorkspaceState.retry, historyMode: 'none' });
        document.getElementById('professionWorkspaceState')?.appendChild(retry);
        return;
    }
    const data = professionWorkspaceState.data || {};
    const profession = data.profession || {};
    const isNew = professionWorkspaceState.isNew;
    const readOnly = professionWorkspaceReadOnly(data);
    const active = profession.is_active !== false && profession.isActive !== false;
    workspace.classList.toggle('is-read-only', readOnly);
    content.classList.remove('hidden');
    actions.classList.toggle('hidden', readOnly);
    setProfessionWorkspaceBanner(readOnly ? (data.access?.partial ? 'Скорочений перегляд: умови, компенсації та навчальні курси недоступні.' : 'Режим лише для перегляду') : (!active && !isNew ? 'Професія архівна. Її можна відновити кнопкою нижче.' : ''), readOnly ? 'readonly' : (!active ? 'archived' : ''));
    document.getElementById('professionWorkspaceTitle').textContent = isNew ? 'Нова професія' : (profession.title || profession.key || 'Картка професії');
    document.getElementById('professionWorkspaceSubtitle').textContent = isNew ? 'Налаштування посади' : `${professionDepartmentLabel(profession.department) || 'Без відділу'} · ${active ? 'активна' : 'архівна'}`;
    const source = document.getElementById('professionWorkspaceSource');
    if (source) {
        source.textContent = profession.source === 'system' ? 'Системна · лише перегляд' : 'Професія з довідника';
        source.classList.toggle('is-system', profession.source === 'system');
    }
    const keyReadonly = document.getElementById('professionWorkspaceKeyReadonly');
    const keyCreateField = document.getElementById('professionWorkspaceKeyCreateField');
    keyReadonly?.classList.toggle('hidden', isNew);
    keyCreateField?.classList.toggle('hidden', !isNew);
    if (keyReadonly) keyReadonly.textContent = `Код професії: ${profession.key || '—'} · після створення не змінюється`;
    document.getElementById('professionWorkspaceKey').value = profession.key || '';
    document.getElementById('professionWorkspaceTitleInput').value = profession.title || '';
    document.getElementById('professionWorkspaceDepartment').value = professionDepartmentLabel(profession.department);
    document.getElementById('professionWorkspaceDepartments')?.replaceChildren(
        ...professionDepartmentOptions(hrProfessions.map(item => item.department)).map(([, label]) => new Option(label, label))
    );
    document.getElementById('professionWorkspaceShortInfo').value = profession.shortInfo || profession.short_info || '';
    document.getElementById('professionWorkspaceResponsibilities').value = (profession.responsibilities || []).join('\n');
    const nodeId = profession.structureNodeId || profession.structure_node_id || '';
    document.getElementById('professionWorkspaceStructureNode').innerHTML = professionWorkspaceStructureOptions(nodeId);
    document.getElementById('professionWorkspaceColor').value = /^#[0-9a-f]{6}$/i.test(profession.color || '') ? profession.color : '#10b981';
    document.getElementById('professionWorkspaceSortOrder').value = profession.sortOrder ?? profession.sort_order ?? 100;
    document.getElementById('professionWorkspaceActive').value = active ? 'true' : 'false';
    const payConditions = document.getElementById('professionWorkspacePayConditions');
    if (payConditions) {
        payConditions.hidden = isNew || !canViewPayrollWorkspace();
        payConditions.dataset.baseline = JSON.stringify(Array.from(document.querySelectorAll('[data-profession-workspace-panel="main"] input, [data-profession-workspace-panel="main"] select, [data-profession-workspace-panel="main"] textarea')).map(input => [input.id, input.value]));
        payConditions.onclick = () => void openProfessionPayConditions();
    }
    renderProfessionWorkspacePeople(data.people || []);
    renderProfessionWorkspaceChecklist();
    if (normalizeProfessionKey(profession.key) !== professionShiftTemplatesState.professionKey || isNew) {
        setProfessionShiftTemplatesState();
        void loadProfessionShiftTemplates(isNew ? '' : profession.key);
    } else {
        renderProfessionShiftTemplates();
    }
    renderProfessionWorkspaceUsage(data);
    workspace.querySelectorAll('[data-profession-workspace-panel="main"] input, [data-profession-workspace-panel="main"] select, [data-profession-workspace-panel="main"] textarea').forEach(control => {
        control.disabled = readOnly;
    });
    const canEditDepartment = data.parkDepartmentEditable === true && canEditProfessionCatalog();
    const departmentActions = document.getElementById('professionWorkspaceDepartmentActions');
    if (departmentActions) departmentActions.hidden = !canEditDepartment;
    if (canEditDepartment) document.getElementById('professionWorkspaceDepartment').disabled = false;
    const archive = document.getElementById('professionWorkspaceArchive');
    if (archive) {
        archive.classList.toggle('hidden', isNew);
        archive.textContent = active ? 'Архівувати' : 'Відновити';
    }
    document.getElementById('professionWorkspaceSave').textContent = isNew ? 'Створити професію' : 'Зберегти';
    setProfessionWorkspaceTab(professionWorkspaceState.tab, { updateHistory: false });
}

async function openProfessionWorkspace({ id = null, key = null, initialTab = 'main', returnContext = null, historyMode = 'push', defaults = {} } = {}) {
    if (!id && !key && isProfessionCatalogPartial()) {
        showNotification('Створення професій недоступне у скороченому read-only каталозі', 'error');
        return null;
    }
    if ((id || key) && isProfessionWorkspaceUnsupported()) {
        showNotification('Картка професії недоступна у скороченому read-only каталозі', 'error');
        return null;
    }
    bindProfessionWorkspaceControls();
    rememberProfessionChecklistDraft();
    loadProfessionChecklistDrafts();
    document.getElementById('professionWorkspaceChecklistNewTitle').value = '';
    setProfessionChecklistState(professionChecklistMutationPromise ? 'Очікуємо завершення попереднього збереження…' : '', professionChecklistMutationPromise ? 'saving' : '');
    professionConditionRowStates.clear();
    professionChecklistShowArchived = false;
    const isNew = !id && !key;
    const context = returnContext || captureProfessionReturnContext();
    professionWorkspaceState = {
        open: true,
        draftOwner: professionChecklistDraftOwner,
        loadState: 'loading',
        data: null,
        tab: normalizeProfessionWorkspaceTab(initialTab),
        isNew,
        returnContext: context,
        error: ''
    };
    const requestSeq = ++professionWorkspaceRequestSeq;
    if (historyMode === 'push') {
        history.replaceState({ ...(history.state || {}), professionReturnContext: context }, '', window.location.href);
        history.pushState({ professionWorkspace: true, returnContext: context }, '', professionWorkspaceHash(key || 'new', professionWorkspaceState.tab));
    }
    renderProfessionWorkspace();
    const overlay = document.getElementById('professionWorkspaceOverlay');
    // The animated page container clips fixed descendants in WebKit.
    // Use the existing body-level modal pattern for the profession workspace.
    if (overlay.parentElement !== document.body) document.body.appendChild(overlay);
    window.ModalLayer?.ensureTopLayer(overlay);
    openModal(overlay, document.activeElement, {
        initialFocus: '[data-profession-workspace-tab].active',
        onRequestClose: () => closeProfessionWorkspace()
    });
    if (isNew) {
        professionWorkspaceState.loadState = 'ready';
        professionWorkspaceState.data = {
            profession: { key: '', title: '', source: 'db', isActive: true, is_active: true, responsibilities: [], checklist: [], sortOrder: 100, structureNodeId: defaults.structureNodeId || null, structure_node_id: defaults.structureNodeId || null },
            people: [],
            checklist: [],
            checklistTemplate: { items: [], activeItems: [], archivedItems: [], checklist: [], counts: { total: 0, active: 0, archived: 0 }, source: 'hr_profession_checklist_items' },
            checklistProgress: {
                records: 0,
                completed: 0,
                staffWithProgress: 0,
                activeRecords: 0,
                activeCompleted: 0,
                activeStaffWithProgress: 0,
                historicalRecords: 0,
                historicalCompleted: 0,
                archivedRecords: 0,
                orphanedRecords: 0
            },
            trainingUsage: { courses: 0, activeCourses: 0 },
            structureNode: null
        };
        renderProfessionWorkspace();
        document.getElementById('professionWorkspaceKey')?.focus();
        return professionWorkspaceState.data;
    }
    const identity = id || key;
    const accessContext = salaryAccessContext();
    if (professionReadContext === null) professionReadContext = accessContext;
    const response = await hrFetch(`/professions/workspace/${encodeURIComponent(identity)}`).catch(() => null);
    if (requestSeq !== professionWorkspaceRequestSeq || accessContext !== salaryAccessContext()) return null;
    if (!response?.success) {
        professionWorkspaceState.loadState = 'error';
        professionWorkspaceState.retry = { id, key, initialTab, returnContext };
        professionWorkspaceState.error = response?.error || 'Не вдалося завантажити картку професії';
        renderProfessionWorkspace();
        return null;
    }
    professionWorkspaceState.loadState = 'ready';
    professionWorkspaceState.data = response.data || null;
    professionWorkspaceState.isNew = false;
    document.getElementById('professionWorkspaceChecklistNewTitle').value = professionChecklistDrafts.get(professionWorkspaceState.data?.profession?.key) || '';
    renderProfessionWorkspace();
    return professionWorkspaceState.data;
}

async function saveParkProfessionDepartment(event) {
    const state = professionWorkspaceState;
    const profession = state.data?.profession;
    if (!state.open || !profession?.id || state.data.parkDepartmentEditable !== true || !canEditProfessionCatalog()) return;
    const context = salaryAccessContext();
    const input = document.getElementById('professionWorkspaceDepartment');
    const department = professionDepartmentLabel(input.value);
    if (!department || department.length > 50) {
        input.setAttribute('aria-invalid', 'true');
        setProfessionWorkspaceBanner('Вкажіть відділ до 50 символів.', 'error');
        input.focus();
        return;
    }
    input.removeAttribute('aria-invalid');
    const button = event.currentTarget;
    button.disabled = true;
    setProfessionWorkspaceBanner('Збереження відділу…', 'saving');
    try {
        const response = await hrFetch(`/professions/${profession.id}/department`, {
            method: 'PATCH', body: { department }, allowForbiddenResponse: true
        }).catch(() => null);
        if (state !== professionWorkspaceState || context !== salaryAccessContext()) return;
        if (!response?.success) {
            setProfessionWorkspaceBanner(response?.error || 'Не вдалося зберегти відділ.', 'error');
            return;
        }
        profession.department = response.data.department;
        await ensureProfessionsLoaded({ force: true, silent: true });
        if (state !== professionWorkspaceState || context !== salaryAccessContext()) return;
        renderProfessions();
        renderProfessionWorkspace();
        setProfessionWorkspaceBanner('Відділ у Парк збережено.', 'ready');
    } finally {
        button.disabled = false;
    }
}

async function saveProfessionWorkspace(options = {}) {
    if (!professionWorkspaceState.open || professionWorkspaceReadOnly()) return false;
    const profession = professionWorkspaceState.data?.profession || {};
    const isNew = professionWorkspaceState.isNew;
    const department = document.getElementById('professionWorkspaceDepartment')?.value.trim() || '';
    const body = {
        key: isNew ? document.getElementById('professionWorkspaceKey')?.value : profession.key,
        title: document.getElementById('professionWorkspaceTitleInput')?.value || '',
        department: department === professionDepartmentLabel(profession.department)
            ? profession.department || null : professionDepartmentLabel(department) || null,
        shortInfo: document.getElementById('professionWorkspaceShortInfo')?.value || '',
        responsibilities: normalizeProfessionTextList(document.getElementById('professionWorkspaceResponsibilities')?.value),
        structureNodeId: document.getElementById('professionWorkspaceStructureNode')?.value || null,
        color: document.getElementById('professionWorkspaceColor')?.value || null,
        sortOrder: parseInt(document.getElementById('professionWorkspaceSortOrder')?.value, 10) || 100,
        isActive: options.isActive ?? document.getElementById('professionWorkspaceActive')?.value !== 'false'
    };
    if (!String(body.key || '').trim() || !String(body.title || '').trim()) {
        setProfessionWorkspaceBanner('Заповніть назву та код професії.', 'error');
        return false;
    }
    setProfessionWorkspaceBanner('Збереження…', 'saving');
    const response = await hrFetch(isNew ? '/professions' : `/professions/${profession.id}`, {
        method: isNew ? 'POST' : 'PUT',
        body,
        allowForbiddenResponse: true
    }).catch(() => null);
    if (!response?.success) {
        setProfessionWorkspaceBanner(response?.error || 'Не вдалося зберегти професію', 'error');
        return false;
    }
    await ensureProfessionsLoaded({ force: true, silent: true });
    renderProfessions();
    renderProfessionChecklists();
    professionWorkspaceState.isNew = false;
    const savedKey = response.data?.key || body.key;
    if (parseProfessionWorkspaceLocation()) {
        history.replaceState({ ...(history.state || {}), professionWorkspace: true, returnContext: professionWorkspaceState.returnContext }, '', professionWorkspaceHash(savedKey, professionWorkspaceState.tab));
    }
    await openProfessionWorkspace({ key: savedKey, initialTab: professionWorkspaceState.tab, returnContext: professionWorkspaceState.returnContext, historyMode: 'none' });
    showNotification(isNew ? 'Професію створено' : 'Професію оновлено', 'success');
    return true;
}

async function toggleProfessionWorkspaceArchived() {
    const profession = professionWorkspaceState.data?.profession;
    if (!profession || professionWorkspaceReadOnly()) return false;
    const active = profession.is_active !== false && profession.isActive !== false;
    const confirmed = await confirmHrAction(active
        ? `Архівувати професію «${profession.title || profession.key}»? Вона зникне з активного каталогу, але дані не видаляться.`
        : `Відновити професію «${profession.title || profession.key}»?`, {
        okText: active ? 'Архівувати' : 'Відновити'
    });
    if (!confirmed) return false;
    return saveProfessionWorkspace({ isActive: !active });
}

async function openProfessionEditor(professionId = null) {
    return openProfessionWorkspace({ id: professionId, initialTab: 'main' });
}

window.openProfessionWorkspace = openProfessionWorkspace;

let teamStaff = [];
let teamLoadRequestSeq = 0;
let teamLoadState = { status: 'idle', context: null, message: '' };
let teamRetryRestoreFocus = false;
let teamLoadAbortController = null;
let teamLoadTimeoutMs = 15000;
let staffDocumentMetaById = new Map();
let staffDocumentPreviewUrl = '';
let staffDocumentPreviewRestoreFocus = null;
let staffMedicalBookById = new Map();
let staffMedicalBookRows = [];
let staffResourceById = new Map();
let staffResourceDetailRestoreFocus = null;
let onboardingResponsibleCandidates = null;
let onboardingCandidatesContext = null;
let onboardingCandidatesRequestSeq = 0;
let accountUsers = [];
let accountRoleHierarchy = [];
let accountBusinessContexts = [];
let accountActionDefinitions = [];
let accountPageDefinitions = [];
let accountRolePresets = {};
let accountProfessionRoleMap = {};
let accountPageAccessMatrix = {};
let accountActionPermissionsMatrix = {};
let accountRoleDefinitionsPromise = null;
let accountStaffOptions = [];
let accountCenterLastUpdatedId = null;
let accountConflicts = null;
let accountDeepLinkApplied = false;
let accountCenterSelectedId = null;
let accountCenterDetailData = null;
let accountCenterDetailTab = 'profile';
let accountCenterLoadRequestSeq = 0;
let accountCenterDetailRequestSeq = 0;
let accountCenterConflictDrilldown = null;
let accountDetailMobilePortal = null;
let accountConflictRequestSeq = 0;
let accountOnboardingOptions = null;
let onboardingStartRequestSeq = 0;
let onboardingListRequestSeq = 0;
let onboardingListReadOnly = true;
let accountOnboardingRequestSeq = 0;
let accountOnboardingState = {
    open: false,
    step: 1,
    returnFocus: null,
    context: {},
    submitting: false,
    receipt: null,
    credential: null,
    payload: null
};
const ACCOUNT_SECURITY_ROLES = ['creator', 'director'];
const ACCOUNT_PROFILE_ROLES = ['creator', 'director'];
const ACCOUNT_NON_DELEGABLE_ACTIONS = new Set(['manage_accounts', 'manage_settings']);
const ACCOUNT_DEPRECATED_ACTIONS = new Set(['cancel_booking', 'view_own', 'manage_users', 'manage_staff']);
const ACCOUNT_BUSINESS_SWITCH_ROLES = new Set(['creator', 'director']);
const ACCOUNT_ROLE_PRESET_LABELS = {
    executive: 'Керівництво',
    management: 'Менеджмент',
    operations: 'Операційний блок',
    creative: 'Креатив / арт',
    finance: 'Фінанси',
    programs: 'Програми / анімація',
    maysternyaDoli: 'Майстерня долі',
    support: 'Сервіс / підтримка'
};
const ACCOUNT_ROLE_PRESET_ORDER = ['management', 'operations', 'programs', 'creative', 'finance', 'support', 'maysternyaDoli', 'executive'];
const ACCOUNT_ACTION_LABELS = {
    create_booking: 'Створювати бронювання',
    edit_booking: 'Редагувати бронювання',
    cancel_booking: 'Скасовувати бронювання',
    delete_booking: 'Видаляти бронювання',
    manage_accounts: 'Керувати акаунтами',
    manage_users: 'Керувати користувачами',
    view_all: 'Бачити всі записи',
    view_own: 'Бачити свої записи',
    view_revenue: 'Бачити виручку',
    manage_settings: 'Керувати налаштуваннями',
    export_data: 'Експорт даних',
    manage_staff: 'Керувати персоналом',
    'hr.today.view': 'HR: перегляд вкладки «Сьогодні»',
    'hr.schedule.view': 'HR: перегляд графіка',
    'hr.schedule.manage': 'HR: керування графіком',
    'hr.staff.view': 'HR: перегляд даних персоналу',
    'hr.staff.manage': 'HR: керування даними персоналу',
    'hr.reports.view': 'HR: перегляд звітів',
    'hr.reports.export': 'HR: експорт звітів',
    'hr.payroll.view': 'HR: перегляд зарплатних даних',
    'hr.payroll.manage': 'HR: керування зарплатними даними',
    view_payroll: 'Зарплата: перегляд',
    manage_payroll_accrual: 'Зарплата: керування нарахуваннями',
    approve_payroll_installment: 'Зарплата: погодження виплати',
    confirm_payroll_payment: 'Зарплата: підтвердження виплати',
    reverse_payroll_payment: 'Зарплата: сторнування виплати',
    close_payroll_period: 'Зарплата: закриття періоду',
    manage_payroll_rules: 'Зарплата: керування правилами'
};
function canManageAccountSecurity() {
    if (typeof canAccess === 'function') return canAccess('manage_accounts');
    return ACCOUNT_SECURITY_ROLES.includes(AppState.currentUser?.role);
}

function canRunAccountOnboarding() {
    const canManageStaff = typeof canAccess === 'function' ? canAccess('hr.staff.manage') : false;
    return canManageStaff && (canManageAccountSecurity()
        || (window.CrmBusinessContext?.current?.() === 'event_genix' && canUseHrCapability('hr.staff.accounts.onboard')));
}

function canManageAccountProfile() {
    return canManageAccountSecurity();
}

function canManageAccountAccess() {
    return canManageAccountSecurity();
}

function canLinkAccounts() {
    return canManageAccountSecurity();
}

function canEditAccountBusinessContexts() {
    return ACCOUNT_BUSINESS_SWITCH_ROLES.has(AppState.currentUser?.role);
}

function accountRoleCanSwitchBusinessContext(role = '') {
    return ACCOUNT_BUSINESS_SWITCH_ROLES.has(String(role || '').trim());
}

function normalizeAccountListInput(value) {
    if (Array.isArray(value)) {
        return value
            .map(item => String(item || '').trim())
            .filter(Boolean);
    }
    return String(value || '')
        .split(/[,;\n]+/)
        .map(item => item.trim())
        .filter(Boolean);
}

function getAccountBusinessCatalog() {
    if (accountBusinessContexts.length) return accountBusinessContexts;
    if (window.CrmBusinessContext?.contexts) return Object.values(window.CrmBusinessContext.contexts);
    return [
        { key: 'event_genix', label: 'Парк Закревського', shortLabel: 'Парк' },
        { key: 'dar', label: 'Дар', shortLabel: 'Дар' },
        { key: 'maysternya_doli', label: 'Майстерня долі', shortLabel: 'МД' },
        { key: 'crm', label: 'CRM продажі', shortLabel: 'CRM' }
    ];
}

function normalizeAccountBusinessSelection(value, fallback = ['event_genix']) {
    const catalog = new Set(getAccountBusinessCatalog().map(item => item.key));
    const source = Array.isArray(value)
        ? value
        : String(value || '').split(/[,;\s]+/);
    const seen = new Set();
    const result = [];
    source.forEach(item => {
        const raw = String(item || '').trim();
        const key = window.CrmBusinessContext?.normalize?.(raw) || raw;
        if (!key || !catalog.has(key) || seen.has(key)) return;
        seen.add(key);
        result.push(key);
    });
    if (result.length) return result;
    return fallback ? normalizeAccountBusinessSelection(fallback, null) : [];
}

function getAccountBusinessOptions(selected = []) {
    const current = new Set(normalizeAccountBusinessSelection(selected));
    return getAccountBusinessCatalog().map(ctx => ({
        value: ctx.key,
        label: ctx.label || ctx.key,
        selected: current.has(ctx.key)
    }));
}

function formatAccountBusinessBadges(user = {}) {
    const values = normalizeAccountBusinessSelection(user.business_contexts || user.businessContexts);
    const catalog = new Map(getAccountBusinessCatalog().map(ctx => [ctx.key, ctx]));
    const defaultContext = getAccountDefaultBusinessValue(user, values);
    const labels = values.map(key => catalog.get(key)?.shortLabel || catalog.get(key)?.label || key).join(', ');
    const defaultLabel = catalog.get(defaultContext)?.shortLabel || catalog.get(defaultContext)?.label || defaultContext;
    return `${labels}${defaultContext ? ` · деф: ${defaultLabel}` : ''}`;
}

function getAccountDefaultBusinessValue(user = {}, selected = null) {
    const values = normalizeAccountBusinessSelection(selected || user.business_contexts || user.businessContexts);
    const raw = user.defaultBusinessContext || user.default_business_context || user.defaultContext || user.default_context || '';
    const normalized = raw ? normalizeAccountBusinessSelection([raw], []) : [];
    if (normalized[0] && values.includes(normalized[0])) return normalized[0];
    const nonDefault = values.filter(key => key !== 'event_genix');
    if (nonDefault.length === 1) return nonDefault[0];
    return values.includes('event_genix') ? 'event_genix' : (values[0] || 'event_genix');
}

function getAccountBusinessSelectOptions(selected = [], current = '') {
    const values = normalizeAccountBusinessSelection(selected);
    const requested = current ? normalizeAccountBusinessSelection([current], []) : [];
    const currentKey = requested[0] || getAccountDefaultBusinessValue({}, values);
    return getAccountBusinessCatalog()
        .map(ctx => ({
            value: ctx.key,
            label: `${ctx.label || ctx.key}${values.includes(ctx.key) ? '' : ' · додасться до доступу'}`,
            selected: ctx.key === currentKey
        }));
}

function getAccountRoleOptions(defaultRole = 'animator') {
    const roles = accountRoleHierarchy.length ? accountRoleHierarchy : Object.keys(ROLE_LABELS);
    const currentRole = AppState.currentUser?.role;
    const directorMaxIndex = roles.indexOf('director');
    const allowedRoles = currentRole === 'creator'
        ? roles
        : roles.filter(role => directorMaxIndex < 0 || roles.indexOf(role) >= 0 && roles.indexOf(role) < directorMaxIndex);
    return roles
        .filter(role => allowedRoles.includes(role))
        .map(role => ({ value: role, label: ROLE_LABELS[role] || role }))
        .sort((a, b) => a.label.localeCompare(b.label, 'uk'))
        .map(option => ({ ...option, selected: option.value === defaultRole }));
}

function getAccountExtraRoleOptions(primaryRole = 'animator', selected = []) {
    const selectedRoles = normalizeAccountArray(selected);
    return getAccountRoleOptions()
        .filter(option => option.value !== primaryRole)
        .map(option => ({
            ...option,
            selected: selectedRoles.includes(option.value)
        }));
}

function accountRoleLevel(role = '') {
    const roles = accountRoleHierarchy.length ? accountRoleHierarchy : Object.keys(ROLE_LABELS);
    const index = roles.indexOf(String(role || '').trim());
    return index >= 0 ? index : -1;
}

function accountMaxRoleLevel(user = {}) {
    return normalizeAccountRoleSelection(user.role, user.extra_roles || user.extraRoles)
        .reduce((max, role) => Math.max(max, accountRoleLevel(role)), -1);
}

function currentAccountCanManageRoleSet(primaryRole = 'animator', extraRoles = []) {
    const actorRole = AppState.currentUser?.role;
    if (!ACCOUNT_SECURITY_ROLES.includes(actorRole)) return false;
    if (actorRole === 'creator') return true;
    const directorLevel = accountRoleLevel('director');
    const maxTargetLevel = normalizeAccountRoleSelection(primaryRole, extraRoles)
        .reduce((max, role) => Math.max(max, accountRoleLevel(role)), -1);
    return maxTargetLevel >= 0 && maxTargetLevel < directorLevel;
}

function currentAccountCanMutateTarget(user = {}) {
    if (user.protected_account === true || user.protectedAccount === true) return false;
    if (typeof user.can_mutate === 'boolean') return user.can_mutate;
    if (typeof user.canMutate === 'boolean') return user.canMutate;
    const actorRole = AppState.currentUser?.role;
    if (!ACCOUNT_SECURITY_ROLES.includes(actorRole)) return false;
    if (actorRole === 'creator') return true;
    const directorLevel = accountRoleLevel('director');
    const targetLevel = accountMaxRoleLevel(user);
    return targetLevel >= 0 && targetLevel < directorLevel;
}

function currentAccountCanToggleTarget(user = {}) {
    if (typeof user.can_toggle === 'boolean') return user.can_toggle;
    if (typeof user.canToggle === 'boolean') return user.canToggle;
    if (!currentAccountCanMutateTarget(user)) return false;
    return Number(user.id) !== Number(AppState.currentUser?.id);
}

function getAccountRolePresetButtons(currentRole = 'animator') {
    const allowedRoleValues = new Set(getAccountRoleOptions(currentRole).map(option => option.value));
    return ACCOUNT_ROLE_PRESET_ORDER
        .map(key => {
            const presetRoles = Array.isArray(accountRolePresets[key]) ? accountRolePresets[key] : [];
            const roles = presetRoles
                .filter(role => role !== 'creator')
                .filter(role => allowedRoleValues.has(role));
            if (!roles.length) return null;
            const sorted = roles.slice().sort((a, b) => accountRoleLevel(b) - accountRoleLevel(a));
            const primary = sorted[0];
            const extraRoles = sorted.filter(role => role !== primary).slice(0, 3);
            if (!currentAccountCanManageRoleSet(primary, extraRoles)) return null;
            const roleNames = [primary, ...extraRoles]
                .map(role => ROLE_LABELS[role] || role)
                .join(', ');
            const values = {
                role: primary,
                extraRoles
            };
            if (key === 'maysternyaDoli' && accountRoleCanSwitchBusinessContext(primary)) {
                values.businessContexts = normalizeAccountBusinessSelection(['event_genix', 'maysternya_doli']);
                values.defaultBusinessContext = 'maysternya_doli';
            }
            return {
                label: ACCOUNT_ROLE_PRESET_LABELS[key] || key,
                hint: `${roleNames}${values.defaultBusinessContext === 'maysternya_doli' ? ' · Майстерня за замовченням' : ''}`,
                values
            };
        })
        .filter(Boolean);
}

function getAccountActionOptions(selected = [], options = {}) {
    const includeNonDelegable = options.includeNonDelegable !== false;
    const current = new Set(normalizeAccountListInput(Array.isArray(selected) ? selected.join(',') : selected));
    const definitions = accountActionDefinitions.length
        ? accountActionDefinitions.filter(item => item && item.deprecated !== true)
        : Object.keys(ACCOUNT_ACTION_LABELS)
            .filter(key => !ACCOUNT_DEPRECATED_ACTIONS.has(key))
            .map(key => ({ key, label: ACCOUNT_ACTION_LABELS[key] }));
    return definitions
        .map(item => typeof item === 'string' ? { key: item } : item)
        .filter(item => item.key)
        .filter(item => includeNonDelegable || !ACCOUNT_NON_DELEGABLE_ACTIONS.has(item.key))
        .map(item => ({
            value: item.key,
            label: item.label || ACCOUNT_ACTION_LABELS[item.key] || item.key,
            selected: current.has(item.key)
        }));
}

function getAccountPageOptions(selected = []) {
    const current = new Set(normalizeAccountListInput(selected));
    return getAccountPageDefinitions()
        .slice()
        .sort((left, right) => String(left.label || left.key).localeCompare(String(right.label || right.key), 'uk'))
        .map(page => ({
            value: page.key,
            label: page.label || page.key,
            selected: current.has(page.key)
        }));
}

function getAccountPageDefinitions() {
    if (accountPageDefinitions.length) return accountPageDefinitions;

    // Compatibility fallback for a cached/older /api/users/roles response.
    // New responses always receive labels and groups from permissionRegistry.
    return Object.entries(accountPageAccessMatrix || {}).map(([key, roles]) => ({
        key,
        label: key,
        group: 'system',
        groupLabel: 'Інші модулі',
        roles: Array.isArray(roles) ? roles : [],
        explicitAllow: true
    }));
}

function getAccountPageDefinition(key) {
    const pageKey = String(key || '').trim();
    return getAccountPageDefinitions().find(page => page.key === pageKey) || null;
}

function accountPageLabel(key) {
    const page = getAccountPageDefinition(key);
    return page?.label || String(key || '').trim();
}
function normalizeAccountRoleSelection(primaryRole = 'animator', extraRoles = []) {
    const roles = [];
    const primary = String(primaryRole || '').trim();
    if (primary) roles.push(primary);
    normalizeAccountArray(extraRoles).forEach(role => {
        if (role && !roles.includes(role)) roles.push(role);
    });
    return roles.filter(role => (accountRoleHierarchy.length ? accountRoleHierarchy : Object.keys(ROLE_LABELS)).includes(role));
}

function accessMatrixAllowsRole(allowedRoles, role) {
    if (allowedRoles === null) return true;
    if (!Array.isArray(allowedRoles)) return false;
    return role === 'creator' || allowedRoles.includes(role);
}

function accessMatrixAllowsAnyRole(allowedRoles, roles = []) {
    return roles.some(role => accessMatrixAllowsRole(allowedRoles, role));
}

function formatAccountRoleAccessPack(primaryRole = 'animator', extraRoles = [], manualAllow = [], manualDeny = [], manualPages = []) {
    const roles = normalizeAccountRoleSelection(primaryRole, extraRoles);
    const roleNames = roles.map(role => ROLE_LABELS[role] || role).join(', ') || 'роль не вибрано';
    const pageEntries = Object.entries(accountPageAccessMatrix || {})
        .filter(([, allowedRoles]) => accessMatrixAllowsAnyRole(allowedRoles, roles))
        .map(([page]) => accountPageLabel(page))
        .filter(Boolean);
    const actionEntries = Object.entries(accountActionPermissionsMatrix || {})
        .filter(([, allowedRoles]) => accessMatrixAllowsAnyRole(allowedRoles, roles))
        .map(([action]) => ACCOUNT_ACTION_LABELS[action] || action)
        .filter(Boolean);
    const allowEntries = normalizeAccountArray(manualAllow)
        .filter(action => !ACCOUNT_NON_DELEGABLE_ACTIONS.has(action))
        .map(action => ACCOUNT_ACTION_LABELS[action] || action);
    const denyEntries = normalizeAccountArray(manualDeny)
        .map(action => ACCOUNT_ACTION_LABELS[action] || action);
    const pageAllowEntries = normalizeAccountArray(manualPages)
        .map(page => accountPageLabel(page));
    const shortList = (items, empty = 'немає') => {
        const unique = Array.from(new Set(items));
        if (!unique.length) return empty;
        const visible = unique.slice(0, 10).join(', ');
        return unique.length > 10 ? `${visible} +${unique.length - 10}` : visible;
    };
    return [
        `Пакет ролей: ${roleNames}`,
        `Сторінки: ${shortList(pageEntries)}`,
        `Дії: ${shortList(actionEntries)}`,
        `Ручні сторінки: ${shortList(pageAllowEntries)}`,
        `Ручний allow: ${shortList(allowEntries)}`,
        `Ручний deny: ${shortList(denyEntries)}`,
        'Пакет ролі застосовується автоматично після нового входу. Allow/Deny нижче потрібні тільки для точкових винятків.'
    ].join('\n');
}

function renderAccountRolePackFromForm(values = {}, fallback = {}) {
    return formatAccountRoleAccessPack(
        values.role || fallback.role || 'animator',
        Array.isArray(values.extraRoles) ? values.extraRoles : (fallback.extraRoles || []),
        Array.isArray(values.actionAllowlist) ? values.actionAllowlist : (fallback.actionAllowlist || []),
        Array.isArray(values.actionDenylist) ? values.actionDenylist : (fallback.actionDenylist || []),
        values.pageAllowlist !== undefined ? normalizeAccountListInput(values.pageAllowlist) : (fallback.pageAllowlist || [])
    );
}

function hasAccountRoleDefinitions() {
    return accountRoleHierarchy.length
        && accountBusinessContexts.length
        && Object.keys(accountRolePresets).length
        && Object.keys(accountPageAccessMatrix).length
        && Object.keys(accountActionPermissionsMatrix).length;
}

function commitAccountRoleDefinitions(data = {}) {
    if (Array.isArray(data?.hierarchy)) {
        accountRoleHierarchy = data.hierarchy.filter(role => ROLE_LABELS[role] || role);
    }
    if (data?.rolePresets && typeof data.rolePresets === 'object') {
        accountRolePresets = data.rolePresets;
    }
    if (Array.isArray(data?.businessContexts)) {
        accountBusinessContexts = data.businessContexts;
    }
    if (Array.isArray(data?.actions)) {
        accountActionDefinitions = data.actions;
    } else if (data?.actionPermissions && typeof data.actionPermissions === 'object') {
        accountActionDefinitions = Object.keys(data.actionPermissions).map(key => ({ key, roles: data.actionPermissions[key] || [] }));
    }
    if (Array.isArray(data?.pages)) {
        accountPageDefinitions = data.pages
            .filter(page => page && typeof page.key === 'string' && page.key.trim())
            .map(page => ({ ...page, key: page.key.trim() }));
    }
    if (data?.pageAccess && typeof data.pageAccess === 'object') {
        accountPageAccessMatrix = data.pageAccess;
    }
    if (data?.actionPermissions && typeof data.actionPermissions === 'object') {
        accountActionPermissionsMatrix = data.actionPermissions;
    } else if (Array.isArray(data?.actions)) {
        accountActionPermissionsMatrix = Object.fromEntries(data.actions.map(action => [action.key, action.roles || []]).filter(([key]) => key));
    }
    if (data?.professionRoleMap && typeof data.professionRoleMap === 'object') {
        accountProfessionRoleMap = { ...data.professionRoleMap };
    }
}

async function fetchAccountRoleDefinitions() {
    if (hasAccountRoleDefinitions()) return null;
    if (!accountRoleDefinitionsPromise) {
        accountRoleDefinitionsPromise = crmApiFetch('/api/users/roles')
            .finally(() => { accountRoleDefinitionsPromise = null; });
    }
    return accountRoleDefinitionsPromise;
}

async function loadAccountRoleDefinitions() {
    const data = await fetchAccountRoleDefinitions();
    if (data) commitAccountRoleDefinitions(data);
    return data;
}

async function loadAccountStaffOptions(force = false) {
    if (accountStaffOptions.length && !force) return;
    const data = await crmApiFetch('/api/users/staff-options');
    if (data?.success && Array.isArray(data.staff)) {
        accountStaffOptions = data.staff;
    }
}

function getAccountStaffSelectOptions(currentUserId = null) {
    const options = [{ value: '', label: 'Без HR staff-профілю' }];
    accountStaffOptions.forEach(staff => {
        const linkedUserId = staff.linked_user_id || staff.linkedUserId;
        const linkedUsername = staff.linked_username || staff.linkedUsername;
        const occupied = Boolean(linkedUserId && Number(linkedUserId) !== Number(currentUserId));
        const locked = occupied
            ? ` · зайнято: ${linkedUsername || 'інший акаунт'}`
            : '';
        options.push({
            value: String(staff.id),
            label: `${staff.name}${staff.department ? ' · ' + staff.department : ''}${staff.position ? ' · ' + staff.position : ''}${staff.is_active === false || staff.staff_active === false ? ' · неактивний' : ''}${locked}`,
            disabled: occupied
        });
    });
    return options;
}

function suggestAccountUsernameFromStaff(staff = {}) {
    const key = String(staff.unique_person_key || '').replace(/\.\w+$/, '');
    const raw = key || staff.name || `staff.${staff.id || ''}`;
    const normalized = raw
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '.')
        .replace(/\.+/g, '.')
        .replace(/^\.+|\.+$/g, '');
    return normalized.length >= 3 ? normalized.slice(0, 50) : `staff.${staff.id || Date.now()}`;
}

function staffRoleToAccountRole(roleType) {
    const role = String(roleType || '').trim();
    const aliases = {
        trampoline_instructor: 'animator',
        cleaner: 'cleaning',
        technician: 'maintenance',
        head_cook: 'head_chef',
        bartender: 'barista',
        hr_manager: 'hr',
        pizzaiolo: 'cook',
        host: 'animator',
        intern: 'animator'
    };
    const mapped = accountProfessionRoleMap[role] || aliases[role] || role;
    const roles = accountRoleHierarchy.length ? accountRoleHierarchy : Object.keys(ROLE_LABELS);
    return roles.includes(mapped) ? mapped : 'animator';
}

function accountCredentialPassword(credential) {
    return credential?.password || credential?.oneTimePassword || '';
}

function showOneTimeCredentialModal(credential, title = 'Тимчасовий пароль, показується один раз', payload = {}) {
    if (!credential) return;
    const username = credential.username || '';
    const password = accountCredentialPassword(credential);
    const text = `Логін: ${username}\nПароль: ${password}`;
    const active = payload.isActive !== false;
    const hasReadiness = Object.prototype.hasOwnProperty.call(payload, 'loginReady');
    const readinessMessage = hasReadiness
        ? (payload.loginReady
            ? '\n\nПеревірено сервером: цей логін і пароль готові до входу.'
            : `\n\nУвага: сервер не підтвердив готовність входу (${payload.loginReadyReason || 'невідомо'}).`)
        : '';
    const statusMessage = active
        ? ''
        : '\n\nУвага: пароль оновлено, але акаунт вимкнений. Активуйте акаунт перед входом.';
    if (typeof confirmModal === 'function') {
        confirmModal(`${title}\n\n${text}${statusMessage}${readinessMessage}\n\nСкопіюйте зараз: старий пароль у CRM не можна переглянути повторно.`, {
            type: 'warning',
            okText: 'Скопіювати',
            cancelText: 'Закрити'
        }).then(ok => {
            if (ok && navigator.clipboard) {
                navigator.clipboard.writeText(text).then(() => showNotification('Тимчасові облікові дані скопійовано', 'success'));
            }
        });
        return;
    }
    if (typeof showNotification === 'function') {
        showNotification(text, 'info');
    }
}

function showManualPasswordResetResult(payload = {}, user = {}) {
    const username = payload.login || payload.username || user.username || '';
    const copyText = username ? `Логін: ${username}` : '';
    const active = payload.isActive !== false;
    const hasReadiness = Object.prototype.hasOwnProperty.call(payload, 'loginReady');
    const readinessMessage = hasReadiness && active
        ? (payload.loginReady
            ? 'Сервер перевірив: новий пароль готовий до входу.'
            : `Сервер не підтвердив готовність входу: ${payload.loginReadyReason || 'невідомо'}.`)
        : '';
    const message = [
        username ? `Логін для входу: ${username}` : 'Пароль оновлено.',
        active
            ? 'Пароль оновлено, старі сесії скинуто. Користувач може входити з новим паролем.'
            : 'Пароль оновлено, але акаунт вимкнений. Активуйте акаунт перед входом.',
        readinessMessage
    ].join('\n');

    if (typeof confirmModal === 'function' && username) {
        confirmModal(message, {
            type: active ? 'success' : 'warning',
            okText: 'Скопіювати логін',
            cancelText: 'Закрити'
        }).then(ok => {
            if (ok && navigator.clipboard) {
                navigator.clipboard.writeText(copyText).then(() => showNotification('Логін скопійовано', 'success'));
            }
        });
        return;
    }
    showNotification(active ? message : 'Пароль оновлено, але акаунт вимкнений', active ? 'success' : 'warning');
}

function validateAccountManualPassword(values = {}, passwordKey = 'password') {
    const key = typeof passwordKey === 'string' && passwordKey ? passwordKey : 'password';
    const password = String(values[key] || '');
    if (!password) return null;
    if (password.length < 6) {
        return { key, message: 'Пароль має бути не менше 6 символів' };
    }
    if (password !== String(values.confirmPassword || '')) {
        return { key: 'confirmPassword', message: 'Паролі не збігаються' };
    }
    return null;
}

async function loadAccountConflicts() {
    const requestSeq = ++accountConflictRequestSeq;
    try {
        const data = await crmApiFetch('/api/users/link-conflicts');
        if (requestSeq === accountConflictRequestSeq) accountConflicts = data?.success ? data : null;
    } catch {
        if (requestSeq === accountConflictRequestSeq) accountConflicts = null;
    }
    return accountConflicts;
}

function renderAccountConflictSummary() {
    const root = document.getElementById('accountCenterConflictSummary');
    if (!root) return;
    const counts = accountConflicts?.counts || {};
    const total = Object.values(counts).reduce((sum, value) => sum + Number(value || 0), 0);
    root.classList.toggle('hidden', !accountConflicts || total === 0);
    if (!accountConflicts) {
        root.innerHTML = '';
        return;
    }
    root.innerHTML = total
        ? `<strong>Потребують уваги:</strong>${Object.entries(ACCOUNT_CONFLICT_META).map(([type, meta]) => {
            const count = Number(counts[type] || 0);
            if (!count) return '';
            return `<button type="button" class="hr-account-conflict-chip ${accountCenterConflictDrilldown === type ? 'is-active' : ''}" data-account-conflict-type="${type}"><span>${escapeHtml(meta.label)}</span><strong>${count}</strong></button>`;
        }).join('')}`
        : '';
}

function applyAccountDeepLinkFilters() {
    if (accountDeepLinkApplied) return;
    const params = new URLSearchParams(window.location.search);
    const accountUser = params.get('accountUser');
    const accountStaff = params.get('accountStaff');
    let target = null;
    if (accountUser && /^\d+$/.test(accountUser)) {
        target = accountUsers.find(user => Number(user.id) === Number(accountUser));
    }
    if (!target && accountStaff && /^\d+$/.test(accountStaff)) {
        target = accountUsers.find(user => Number(user.staff_id) === Number(accountStaff));
    }
    if (!target) return;
    accountDeepLinkApplied = true;
    accountCenterLastUpdatedId = target.id;
    setAccountCenterFilters({
        query: target.username || target.name || target.staff_name || '',
        status: 'all',
        showSystem: false
    }, { render: false });
}

// Team list code lives in js/hr-team/*.js. These listeners stay here so they keep
// their original registration order relative to the other HR context listeners.
for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged']) {
    window.addEventListener(eventName, () => invalidateTeamContext());
}
for (const eventName of ['roleSwitched', 'permissions:lifecycle', 'crm:auth-cleared']) {
    window.addEventListener(eventName, () => invalidateTeamContext({ force: true, reload: eventName !== 'crm:auth-cleared' }));
}

// ==========================================
// TAB 3B: ACCOUNT CENTER
// ==========================================

function isSystemAccount(u) {
    const username = String(u.username || '').toLowerCase();
    const name = String(u.name || '').toLowerCase();
    return u.is_system === true
        || u.isSystem === true
        || Boolean(u.system_status || u.systemStatus)
        || u.protected_account === true
        || u.protectedAccount === true
        || ['guardian', 'system'].includes(username)
        || username.startsWith('openclaw')
        || username.startsWith('open_claw')
        || username.startsWith('open-claw')
        || name.startsWith('openclaw')
        || name.startsWith('open claw');
}

function formatAccountLastSeen(value) {
    if (!value) return 'активність невідома';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return 'активність невідома';
    return d.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function normalizeAccountArray(value) {
    return Array.isArray(value) ? value.filter(Boolean).map(String) : [];
}

const ACCOUNT_CONFLICT_META = Object.freeze({
    unlinkedUsers: { label: 'Акаунти без staff', singular: 'Акаунт без staff' },
    unlinkedStaff: { label: 'Staff без акаунта', singular: 'Staff без акаунта' },
    inactiveProfileConflicts: { label: 'Неактивні звʼязки', singular: 'Неактивний звʼязок' },
    duplicateTelegramIdentities: { label: 'Telegram дублікати', singular: 'Telegram дублікат' },
    ambiguousProfiles: { label: 'Неоднозначні профілі', singular: 'Неоднозначний профіль' }
});
const ACCOUNT_DETAIL_TABS = Object.freeze([
    { id: 'profile', label: 'Profile' },
    { id: 'hr', label: 'HR link' },
    { id: 'access', label: 'Access summary' },
    { id: 'security', label: 'Security' },
    { id: 'history', label: 'History' }
]);

function accountLinkStatus(user = {}) {
    const raw = String(user.link_status || user.linkStatus || '').trim().toLowerCase();
    if (['inactive', 'inactive_link', 'linked_inactive'].includes(raw)) return 'inactive';
    if (['linked', 'active'].includes(raw)) return 'linked';
    if (['unlinked', 'none', 'missing'].includes(raw)) return 'unlinked';
    if (user.profile_active === false || user.profileActive === false || user.staff_active === false || user.staffActive === false) {
        return user.staff_id || user.staffId ? 'inactive' : 'unlinked';
    }
    return user.staff_id || user.staffId ? 'linked' : 'unlinked';
}

function accountBusinessKeys(user = {}) {
    return normalizeAccountBusinessSelection(user.business_contexts || user.businessContexts, []);
}

function accountConflictEntries(type) {
    return Array.isArray(accountConflicts?.data?.[type]) ? accountConflicts.data[type] : [];
}

function accountConflictTypesForUser(user = {}) {
    const userId = Number(user.id);
    const types = new Set();
    accountConflictEntries('unlinkedUsers').forEach(item => {
        if (Number(item.id) === userId) types.add('unlinkedUsers');
    });
    accountConflictEntries('inactiveProfileConflicts').forEach(item => {
        if (Number(item.user_id || item.userId) === userId) types.add('inactiveProfileConflicts');
    });
    accountConflictEntries('ambiguousProfiles').forEach(item => {
        if (Number(item.user_id || item.userId) === userId) types.add('ambiguousProfiles');
    });
    accountConflictEntries('duplicateTelegramIdentities').forEach(item => {
        const entities = Array.isArray(item.entities) ? item.entities : [];
        if (entities.some(entity => String(entity.source || '').startsWith('users.') && Number(entity.entityId || entity.entity_id) === userId)) {
            types.add('duplicateTelegramIdentities');
        }
    });
    return Array.from(types);
}

function accountMatchesConflict(user, conflictType) {
    if (!conflictType || conflictType === 'all') return true;
    if (conflictType === 'unlinkedStaff') return false;
    return accountConflictTypesForUser(user).includes(conflictType);
}

function formatAccountAccess(u) {
    const roles = [u.role, ...normalizeAccountArray(u.extra_roles || u.extraRoles)]
        .filter(Boolean)
        .map(role => ROLE_LABELS[role] || role);
    const pages = normalizeAccountArray(u.page_allowlist || u.pageAllowlist);
    const allow = normalizeAccountArray(u.action_allowlist || u.actionAllowlist);
    const deny = normalizeAccountArray(u.action_denylist || u.actionDenylist);
    const businesses = formatAccountBusinessBadges(u);
    return `${roles.join(' + ') || 'user'}${businesses ? ' · бізнеси: ' + businesses : ''}${pages.length ? ' · pages: ' + pages.join(', ') : ''}${allow.length ? ' · allow: ' + allow.join(', ') : ''}${deny.length ? ' · deny: ' + deny.join(', ') : ''}`;
}

function getAccountCenterFilterState() {
    return {
        query: String(document.getElementById('accountCenterSearch')?.value || '').trim(),
        status: document.getElementById('accountCenterStatusFilter')?.value || 'active',
        link: document.getElementById('accountCenterLinkFilter')?.value || 'all',
        role: document.getElementById('accountCenterRoleFilter')?.value || 'all',
        business: document.getElementById('accountCenterBusinessFilter')?.value || 'all',
        conflict: document.getElementById('accountCenterConflictFilter')?.value || 'all',
        showSystem: document.getElementById('accountCenterShowSystem')?.checked === true
    };
}

function hasAccountCenterFilters(filters = getAccountCenterFilterState()) {
    return !!filters.query
        || filters.status !== 'active'
        || filters.link !== 'all'
        || filters.role !== 'all'
        || filters.business !== 'all'
        || filters.conflict !== 'all'
        || filters.showSystem === true;
}

function setAccountCenterFilters({
    query = '',
    status = 'active',
    link = 'all',
    role = 'all',
    business = 'all',
    conflict = 'all',
    showSystem = false
} = {}, { render = false } = {}) {
    const search = document.getElementById('accountCenterSearch');
    if (search) search.value = query;
    const values = { accountCenterStatusFilter: status, accountCenterLinkFilter: link, accountCenterRoleFilter: role, accountCenterBusinessFilter: business, accountCenterConflictFilter: conflict };
    Object.entries(values).forEach(([id, value]) => {
        const input = document.getElementById(id);
        if (input && Array.from(input.options || []).some(option => option.value === value)) input.value = value;
    });
    const showSystemInput = document.getElementById('accountCenterShowSystem');
    if (showSystemInput) showSystemInput.checked = showSystem === true;
    if (render) renderAccountCenter();
}

function resetAccountCenterFilters(options = {}) {
    accountCenterConflictDrilldown = null;
    setAccountCenterFilters({ query: '', status: 'active', link: 'all', role: 'all', business: 'all', conflict: 'all', showSystem: false }, { render: options.render !== false });
}

window.resetAccountCenterFilters = resetAccountCenterFilters;

function accountMatchesSearch(user, query) {
    if (!query) return true;
    const haystack = [
        user.username,
        user.name,
        user.role,
        ...(normalizeAccountArray(user.extra_roles || user.extraRoles)),
        ...(normalizeAccountArray(user.action_allowlist || user.actionAllowlist)),
        ...(normalizeAccountArray(user.action_denylist || user.actionDenylist)),
        ...(normalizeAccountArray(user.business_contexts || user.businessContexts)),
        formatAccountBusinessBadges(user),
        user.profile_name,
        user.staff_name,
        user.staff_department,
        user.staff_position
    ].filter(Boolean).join(' ').toLowerCase();
    return haystack.includes(query.toLowerCase());
}

function clearAccountDetailWorkspace(message = 'Оберіть акаунт зі списку.') {
    accountCenterDetailRequestSeq += 1;
    accountCenterSelectedId = null;
    accountCenterDetailData = null;
    closeAccountDetailMobile({ restoreFocus: false });
    const panel = document.getElementById('accountDetailPanel');
    if (!panel) return;
    panel.classList.remove('is-mobile-open');
    panel.innerHTML = `<div class="hr-account-detail-empty"><strong>Картка акаунта недоступна</strong><span>${escapeHtml(message)}</span></div>`;
}

async function loadAccountCenter(options = {}) {
    const root = document.getElementById('accountCenterList');
    const requestSeq = ++accountCenterLoadRequestSeq;
    bindAccountCenterControls();
    if (root) root.innerHTML = '<div class="hr-account-empty">Завантаження акаунтів…</div>';
    const [, , data] = await Promise.all([
        loadAccountRoleDefinitions().catch(() => null),
        loadAccountConflicts().catch(() => null),
        crmApiFetch('/api/users').catch(error => ({ success: false, error: error?.message || 'Помилка мережі' }))
    ]);
    if (requestSeq !== accountCenterLoadRequestSeq) return;
    const rows = Array.isArray(data) ? data : (Array.isArray(data?.users) ? data.users : (Array.isArray(data?.data) ? data.data : null));
    if (!rows) {
        if (root) root.innerHTML = `<div class="hr-account-empty"><strong>Центр акаунтів недоступний.</strong><span>${escapeHtml(data?.error || 'Немає доступу або сервер не відповідає.')}</span><button type="button" class="hr-account-empty-action" data-account-retry>Повторити</button></div>`;
        accountCenterConflictDrilldown = null;
        clearAccountDetailWorkspace('Список не завантажився. Повторіть запит.');
        return;
    }
    accountUsers = rows;
    if (options.resetFilters) {
        resetAccountCenterFilters({ render: false });
    }
    applyAccountDeepLinkFilters();
    populateAccountCenterFilterOptions();
    renderAccountCenter();
    const createBtn = document.getElementById('accountCreateBtn');
    const adminNote = document.getElementById('accountCenterAdminNote');
    const canManageSecurity = canManageAccountSecurity();
    const canOnboard = canRunAccountOnboarding();
    if (createBtn) createBtn.classList.toggle('hidden', !canOnboard);
    if (adminNote) {
        adminNote.textContent = canManageSecurity
            ? 'Створення акаунта разом із HR-профілем потребує capability manage_accounts і hr.staff.manage.'
            : 'Для керування акаунтами потрібна capability manage_accounts.';
        adminNote.classList.toggle('hidden', canOnboard);
    }
}

window.refreshAccountCenter = async function(button) {
    if (button) button.disabled = true;
    try {
        await loadAccountCenter();
    } finally {
        if (button) button.disabled = false;
    }
};

function renderAccountCenter() {
    const root = document.getElementById('accountCenterList');
    if (!root) return;
    renderAccountConflictSummary();
    const filters = getAccountCenterFilterState();
    const query = filters.query.toLowerCase();
    let rows = accountUsers.slice();
    if (!filters.showSystem) rows = rows.filter(user => !isSystemAccount(user));
    if (filters.status === 'active') rows = rows.filter(user => user.is_active !== false);
    if (filters.status === 'inactive') rows = rows.filter(user => user.is_active === false);
    if (filters.link !== 'all') rows = rows.filter(user => accountLinkStatus(user) === filters.link);
    if (filters.role !== 'all') rows = rows.filter(user => normalizeAccountRoleSelection(user.role, user.extra_roles || user.extraRoles).includes(filters.role));
    if (filters.business !== 'all') rows = rows.filter(user => accountBusinessKeys(user).includes(filters.business));
    if (filters.conflict !== 'all') rows = rows.filter(user => accountMatchesConflict(user, filters.conflict));
    if (query) rows = rows.filter(user => accountMatchesSearch(user, query));
    const activeHumanCount = accountUsers.filter(u => u.is_active !== false && !isSystemAccount(u)).length;
    const filterNotice = document.getElementById('accountCenterFilterNotice');
    const resetBtn = document.getElementById('accountCenterResetFiltersBtn');
    const hasFilters = hasAccountCenterFilters(filters);
    const stats = document.getElementById('accountCenterStats');
    if (stats) {
        stats.textContent = `${rows.length} показано · ${activeHumanCount} активних · ${accountUsers.length} всього`;
    }
    if (resetBtn) resetBtn.classList.toggle('hidden', !hasFilters);
    if (filterNotice) {
        filterNotice.classList.toggle('hidden', !hasFilters);
        if (hasFilters) {
            const parts = [];
            if (filters.query) parts.push(`пошук “${escapeHtml(filters.query)}”`);
            if (filters.status !== 'active') parts.push(`статус: ${escapeHtml(filters.status)}`);
            if (filters.link !== 'all') parts.push(`HR-звʼязок: ${escapeHtml(filters.link)}`);
            if (filters.role !== 'all') parts.push(`роль: ${escapeHtml(ROLE_LABELS[filters.role] || filters.role)}`);
            if (filters.business !== 'all') parts.push(`бізнес: ${escapeHtml(filters.business)}`);
            if (filters.conflict !== 'all') parts.push(ACCOUNT_CONFLICT_META[filters.conflict]?.singular || filters.conflict);
            if (filters.showSystem) parts.push('system');
            filterNotice.innerHTML = `
                <strong>Увімкнено фільтр:</strong>
                <span>${parts.join(' · ') || 'нестандартний режим перегляду'}</span>
                <button type="button" class="hr-account-inline-action" onclick="resetAccountCenterFilters()">Скинути</button>
            `;
        }
    }
    if (!rows.length) {
        root.innerHTML = `<div class="hr-account-empty">
            <strong>${hasFilters ? 'Акаунтів за цим фільтром немає.' : 'Активних акаунтів немає.'}</strong>
            <span>${hasFilters ? 'Змініть фільтри або відкрийте конкретний запис із блоку конфліктів.' : 'Увімкніть показ вимкнених або створіть новий акаунт.'}</span>
            ${hasFilters ? '<button type="button" class="hr-account-empty-action" onclick="resetAccountCenterFilters()">Скинути фільтри</button>' : ''}
        </div>`;
        accountCenterDetailRequestSeq += 1;
        accountCenterSelectedId = null;
        accountCenterDetailData = null;
        if (accountCenterConflictDrilldown) {
            renderAccountConflictDrilldown(accountCenterConflictDrilldown);
        } else {
            clearAccountDetailWorkspace(hasFilters ? 'За поточними фільтрами немає записів.' : 'У списку немає доступних акаунтів.');
        }
        return;
    }
    if (!rows.some(user => Number(user.id) === Number(accountCenterSelectedId))) {
        accountCenterSelectedId = Number(rows[0].id);
        accountCenterDetailData = null;
    }
    root.innerHTML = rows.map(u => {
        const active = u.is_active !== false;
        const linkStatus = accountLinkStatus(u);
        const staff = u.staff_name || u.profile_name || 'Без staff';
        const conflictTypes = accountConflictTypesForUser(u);
        const recentlyUpdated = Number(accountCenterLastUpdatedId) === Number(u.id);
        const canMutateTarget = currentAccountCanMutateTarget(u);
        const selected = Number(accountCenterSelectedId) === Number(u.id);
        return `<article class="hr-account-row ${active ? '' : 'is-disabled'} ${recentlyUpdated ? 'is-recently-updated' : ''} ${selected ? 'is-selected' : ''}" role="listitem" data-account-id="${Number(u.id)}">
            <button type="button" class="hr-account-row-open" data-account-open="${Number(u.id)}">
                <div class="hr-account-avatar">${escapeHtml((u.name || u.username || '?').slice(0, 1).toUpperCase())}</div>
                <span class="hr-account-identity">
                    <strong>${escapeHtml(u.name || u.username || 'Без імені')}</strong>
                    <span>${escapeHtml(u.username || '')}</span>
                </span>
                <span class="hr-account-cell hr-account-cell--role"><strong>${escapeHtml(ROLE_LABELS[u.role] || u.role || 'Без ролі')}</strong><span>${escapeHtml(formatAccountBusinessBadges(u) || 'Парк')}</span></span>
                <span class="hr-account-cell hr-account-cell--link"><strong>${escapeHtml(staff)}</strong><span>${linkStatus === 'inactive' ? 'звʼязок неактивний' : (linkStatus === 'linked' ? escapeHtml(u.staff_department || 'HR linked') : 'не привʼязано')}</span></span>
                <span class="hr-account-signals">
                    <span class="hr-account-badge ${active ? 'is-active' : ''}">${active ? 'active' : 'inactive'}</span>
                    ${isSystemAccount(u) ? '<span class="hr-account-badge is-system">system</span>' : ''}
                    ${conflictTypes.length ? `<span class="hr-account-badge is-warning">конфлікт ${conflictTypes.length}</span>` : ''}
                </span>
            </button>
            <div class="hr-account-row-menu-wrap">
                <button type="button" class="hr-account-icon-btn" data-account-menu-toggle="${Number(u.id)}" aria-label="Дії акаунта ${escapeHtml(u.username || '')}" aria-expanded="false">⋯</button>
                ${renderAccountActionMenu(u, { hidden: true, canMutateTarget })}
            </div>
        </article>`;
    }).join('');
    if (accountCenterConflictDrilldown) {
        renderAccountConflictDrilldown(accountCenterConflictDrilldown);
    } else if (!accountCenterDetailData || Number(accountCenterDetailData.user?.id) !== Number(accountCenterSelectedId)) {
        loadAccountDetailWorkspace(accountCenterSelectedId);
    } else {
        renderAccountDetailPanel();
    }
}

function populateAccountCenterFilterOptions() {
    const roleSelect = document.getElementById('accountCenterRoleFilter');
    const businessSelect = document.getElementById('accountCenterBusinessFilter');
    const currentRole = roleSelect?.value || 'all';
    const currentBusiness = businessSelect?.value || 'all';
    if (roleSelect) {
        const roles = Array.from(new Set(accountUsers.flatMap(user => normalizeAccountRoleSelection(user.role, user.extra_roles || user.extraRoles)))).filter(Boolean);
        roleSelect.innerHTML = '<option value="all">Усі ролі</option>' + roles
            .sort((a, b) => (ROLE_LABELS[a] || a).localeCompare(ROLE_LABELS[b] || b, 'uk'))
            .map(role => `<option value="${escapeHtml(role)}">${escapeHtml(ROLE_LABELS[role] || role)}</option>`).join('');
        if (roles.includes(currentRole)) roleSelect.value = currentRole;
    }
    if (businessSelect) {
        const businesses = Array.from(new Set(accountUsers.flatMap(accountBusinessKeys))).filter(Boolean);
        const catalog = new Map(getAccountBusinessCatalog().map(item => [item.key, item.label || item.key]));
        businessSelect.innerHTML = '<option value="all">Усі бізнеси</option>' + businesses
            .sort((a, b) => (catalog.get(a) || a).localeCompare(catalog.get(b) || b, 'uk'))
            .map(key => `<option value="${escapeHtml(key)}">${escapeHtml(catalog.get(key) || key)}</option>`).join('');
        if (businesses.includes(currentBusiness)) businessSelect.value = currentBusiness;
    }
}

function renderAccountActionMenu(user = {}, options = {}) {
    const canMutate = options.canMutateTarget ?? currentAccountCanMutateTarget(user);
    const canToggle = currentAccountCanToggleTarget(user);
    const staffId = Number(user.staff_id || user.staffId || 0);
    const active = user.is_active !== false;
    const protectedAccount = user.protected_account === true || user.protectedAccount === true || (canManageAccountSecurity() && !canMutate);
    const actions = [];
    if (canMutate) {
        actions.push('<button type="button" data-account-action="profile">Профіль і HR-звʼязок</button>');
        actions.push('<button type="button" data-account-action="password">Тимчасовий пароль</button>');
        actions.push('<button type="button" data-account-action="access">Розширені права</button>');
        if (staffId) actions.push('<button type="button" data-account-action="unlink">Відвʼязати staff</button>');
    }
    if (canToggle) actions.push(`<button type="button" data-account-action="toggle" class="${active ? 'is-danger' : ''}">${active ? 'Вимкнути акаунт' : 'Активувати акаунт'}</button>`);
    if (!actions.length) actions.push(`<button type="button" disabled>${protectedAccount ? 'Системний або захищений акаунт' : 'Дії недоступні'}</button>`);
    return `<div class="hr-account-action-menu ${options.hidden ? 'hidden' : ''}" data-account-menu="${Number(user.id || 0)}">${actions.join('')}</div>`;
}

function bindAccountCenterControls() {
    const root = document.getElementById('accountCenterWorkspace');
    if (!root || root.dataset.bound === 'true') return;
    root.dataset.bound = 'true';
    const renderFromFilters = event => {
        if (event?.target?.id === 'accountCenterConflictFilter') {
            accountCenterConflictDrilldown = event.target.value === 'all' ? null : event.target.value;
        }
        renderAccountCenter();
    };
    document.getElementById('accountCenterSearch')?.addEventListener('input', renderFromFilters);
    ['accountCenterStatusFilter', 'accountCenterLinkFilter', 'accountCenterRoleFilter', 'accountCenterBusinessFilter', 'accountCenterConflictFilter', 'accountCenterShowSystem']
        .forEach(id => document.getElementById(id)?.addEventListener('change', renderFromFilters));
    document.getElementById('accountCenterList')?.addEventListener('click', event => {
        const retry = event.target.closest('[data-account-retry]');
        if (retry) return void loadAccountCenter();
        const open = event.target.closest('[data-account-open]');
        if (open) return void openAccountDetail(Number(open.dataset.accountOpen), { focus: true, returnFocus: open });
        const menuToggle = event.target.closest('[data-account-menu-toggle]');
        if (menuToggle) {
            event.stopPropagation();
            toggleAccountActionMenu(menuToggle);
            return;
        }
        const action = event.target.closest('[data-account-action]');
        if (!action) return;
        const row = action.closest('[data-account-id]');
        if (row) handleAccountAction(action.dataset.accountAction, Number(row.dataset.accountId), action);
    });
    document.getElementById('accountCenterList')?.addEventListener('scroll', closeAccountActionMenus, { passive: true });
    document.getElementById('accountDetailPanel')?.addEventListener('click', event => {
        const tab = event.target.closest('[data-account-detail-tab]');
        if (tab) {
            activateAccountDetailTab(tab.dataset.accountDetailTab, { focus: true });
            return;
        }
        const retry = event.target.closest('[data-account-detail-retry]');
        if (retry) return void loadAccountDetailWorkspace(Number(retry.dataset.accountDetailRetry), { focus: true });
        const open = event.target.closest('[data-account-open]');
        if (open) return void openAccountDetail(Number(open.dataset.accountOpen), { focus: true, returnFocus: open });
        const menuToggle = event.target.closest('[data-account-menu-toggle]');
        if (menuToggle) {
            event.stopPropagation();
            toggleAccountActionMenu(menuToggle);
            return;
        }
        const action = event.target.closest('[data-account-action]');
        if (action) return void handleAccountAction(action.dataset.accountAction, Number(accountCenterSelectedId), action);
        if (event.target.closest('[data-account-mobile-close]')) closeAccountDetailMobile();
    });
    document.getElementById('accountDetailPanel')?.addEventListener('keydown', event => {
        if (handleAccountDetailMobileKeydown(event)) return;
        const tab = event.target.closest('[data-account-detail-tab]');
        if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const index = ACCOUNT_DETAIL_TABS.findIndex(item => item.id === tab.dataset.accountDetailTab);
        if (index < 0) return;
        event.preventDefault();
        let nextIndex = index;
        if (event.key === 'Home') nextIndex = 0;
        else if (event.key === 'End') nextIndex = ACCOUNT_DETAIL_TABS.length - 1;
        else if (event.key === 'ArrowRight') nextIndex = (index + 1) % ACCOUNT_DETAIL_TABS.length;
        else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + ACCOUNT_DETAIL_TABS.length) % ACCOUNT_DETAIL_TABS.length;
        activateAccountDetailTab(ACCOUNT_DETAIL_TABS[nextIndex].id, { focus: true });
    });
    document.getElementById('accountDetailPanel')?.addEventListener('scroll', closeAccountActionMenus, { passive: true });
    window.addEventListener('resize', () => {
        if (accountDetailMobilePortal && !isAccountDetailMobileViewport()) {
            closeAccountDetailMobile({ restoreFocus: false });
        }
    }, { passive: true });
    document.getElementById('accountCenterConflictSummary')?.addEventListener('click', event => {
        const trigger = event.target.closest('[data-account-conflict-type]');
        if (trigger) openAccountConflictDrilldown(trigger.dataset.accountConflictType, trigger);
    });
    document.addEventListener('click', event => {
        if (event.target.closest('[data-account-menu-toggle], [data-account-menu]')) return;
        closeAccountActionMenus();
    });
}

function activateAccountDetailTab(tabId, options = {}) {
    if (!ACCOUNT_DETAIL_TABS.some(tab => tab.id === tabId)) return;
    accountCenterDetailTab = tabId;
    renderAccountDetailPanel();
    if (options.focus) {
        document.querySelector(`[data-account-detail-tab="${tabId}"]`)?.focus({ preventScroll: true });
    }
}

function fixedMenuContainingBlockOrigin(element) {
    let ancestor = element?.parentElement || null;
    while (ancestor && ancestor !== document.body) {
        const style = window.getComputedStyle(ancestor);
        if (
            style.transform !== 'none'
            || style.perspective !== 'none'
            || style.filter !== 'none'
            || style.backdropFilter !== 'none'
        ) {
            const rect = ancestor.getBoundingClientRect();
            return {
                left: rect.left + (ancestor.clientLeft || 0),
                top: rect.top + (ancestor.clientTop || 0)
            };
        }
        ancestor = ancestor.parentElement;
    }
    return { left: 0, top: 0 };
}

function toggleAccountActionMenu(button) {
    const menu = button.parentElement?.querySelector('[data-account-menu]');
    if (!menu) return;
    const open = menu.classList.contains('hidden');
    closeAccountActionMenus();
    menu.classList.toggle('hidden', !open);
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
        menu.style.position = 'fixed';
        menu.style.visibility = 'hidden';
        const buttonRect = button.getBoundingClientRect();
        const menuRect = menu.getBoundingClientRect();
        const viewportWidth = document.documentElement.clientWidth;
        const viewportHeight = document.documentElement.clientHeight;
        const left = Math.max(8, Math.min(buttonRect.right - menuRect.width, viewportWidth - menuRect.width - 8));
        const top = buttonRect.bottom + menuRect.height + 8 <= viewportHeight
            ? buttonRect.bottom + 4
            : Math.max(8, buttonRect.top - menuRect.height - 4);
        const origin = fixedMenuContainingBlockOrigin(menu);
        menu.style.left = `${Math.round(left - origin.left)}px`;
        menu.style.right = 'auto';
        menu.style.top = `${Math.round(top - origin.top)}px`;
        menu.style.visibility = '';
        menu.querySelector('button:not([disabled])')?.focus();
    }
}

function closeAccountActionMenus() {
    document.querySelectorAll('[data-account-menu]').forEach(menu => {
        menu.classList.add('hidden');
        menu.removeAttribute('style');
    });
    document.querySelectorAll('[data-account-menu-toggle]').forEach(button => button.setAttribute('aria-expanded', 'false'));
}

async function handleAccountAction(action, userId, button) {
    const accessReturnFocus = action === 'access'
        ? (button?.closest('[data-account-id]')?.querySelector('[data-account-menu-toggle]') || button)
        : button;
    closeAccountActionMenus();
    if (action === 'profile') return openAccountProfileModal(userId, button);
    if (action === 'password') return openAccountPasswordModal(userId, button);
    if (action === 'access') return openAccountAccessEditor(userId, accessReturnFocus);
    const user = accountUsers.find(item => Number(item.id) === Number(userId));
    if (!user) return;
    if (action === 'toggle') return toggleAccountActive(userId, user.is_active === false, button);
    if (action === 'unlink') return unlinkAccountStaff(userId, button);
}

async function openAccountDetail(userId, options = {}) {
    if (!Number.isInteger(Number(userId)) || Number(userId) <= 0) return;
    const returnFocus = options.returnFocus || document.activeElement;
    accountCenterConflictDrilldown = null;
    accountCenterSelectedId = Number(userId);
    accountCenterDetailTab = options.initialTab || accountCenterDetailTab || 'profile';
    const listUser = accountUsers.find(item => Number(item.id) === Number(userId));
    if (listUser) accountCenterDetailData = { user: listUser, history: [] };
    renderAccountCenter();
    await loadAccountDetailWorkspace(userId, { focus: options.focus !== false, returnFocus });
}

async function loadAccountDetailWorkspace(userId, options = {}) {
    const panel = document.getElementById('accountDetailPanel');
    if (!panel || !userId) return;
    const requestSeq = ++accountCenterDetailRequestSeq;
    panel.innerHTML = '<div class="hr-account-detail-loading">Завантаження картки акаунта…</div>';
    const response = await crmApiFetch(`/api/users/${encodeURIComponent(userId)}/workspace`).catch(error => ({ success: false, error: error?.message || 'Помилка мережі' }));
    if (requestSeq !== accountCenterDetailRequestSeq || Number(accountCenterSelectedId) !== Number(userId)) return;
    const listUser = accountUsers.find(item => Number(item.id) === Number(userId)) || {};
    if (!response?.success && !response?.user) {
        accountCenterDetailData = null;
        panel.innerHTML = `<div class="hr-account-detail-error"><strong>Не вдалося завантажити картку.</strong><span>${escapeHtml(response?.error || 'Сервер не відповідає.')}</span><button type="button" class="hr-account-toggle" data-account-detail-retry="${Number(userId)}">Повторити</button></div>`;
        return;
    }
    const payload = response.data && typeof response.data === 'object' ? response.data : response;
    accountCenterDetailData = {
        ...payload,
        user: { ...listUser, ...(payload.user || {}) },
        history: Array.isArray(payload.history) ? payload.history : (Array.isArray(payload.actions) ? payload.actions : [])
    };
    renderAccountDetailPanel();
    if (options.focus) {
        openAccountDetailMobile(panel, options.returnFocus);
    }
}

function renderAccountDetailPanel() {
    const panel = document.getElementById('accountDetailPanel');
    const data = accountCenterDetailData;
    if (!panel || !data?.user) return;
    const user = data.user;
    const active = user.is_active !== false;
    const linkStatus = accountLinkStatus(user);
    const protectedAccount = user.protected_account === true || user.protectedAccount === true || !currentAccountCanMutateTarget(user);
    const history = Array.isArray(data.history) ? data.history : [];
    const selectedTab = ACCOUNT_DETAIL_TABS.some(tab => tab.id === accountCenterDetailTab) ? accountCenterDetailTab : 'profile';
    const panels = {
        profile: `<div class="hr-account-detail-grid">
            ${accountDetailCard('Імʼя та прізвище', user.name || 'Не задано')}
            ${accountDetailCard('Логін для входу', user.username || 'Не задано')}
            ${accountDetailCard('Статус', active ? 'Активний' : 'Вимкнений')}
            ${accountDetailCard('Створено', formatAccountDateTime(user.created_at || user.createdAt))}
            ${accountDetailCard('Остання активність', formatAccountDateTime(user.last_seen_at || user.lastSeenAt), true)}
            ${data.workReadiness?.nextStep && !isSystemAccount(user)
                ? accountDetailCard('Робочий доступ', data.workReadiness.nextStep, true) : ''}
        </div>`,
        hr: `<div class="hr-account-detail-grid">
            ${accountDetailCard('HR-звʼязок', linkStatus === 'linked' ? 'Активний' : (linkStatus === 'inactive' ? 'Привʼязано, але неактивно' : 'Не привʼязано'))}
            ${accountDetailCard('Staff', user.staff_name || user.profile_name || 'Не вибрано')}
            ${accountDetailCard('Відділ', user.staff_department || 'Не задано')}
            ${accountDetailCard('Посада', user.staff_position || 'Не задано')}
        </div><div class="hr-account-detail-actions">${user.staff_id ? `<a class="hr-account-link" href="/hr?employee=${encodeURIComponent(user.staff_id)}#team">Відкрити картку співробітника</a>` : ''}${currentAccountCanMutateTarget(user) ? '<button type="button" class="hr-account-toggle" data-account-action="profile">Змінити HR-звʼязок</button>' : ''}</div>`,
        access: `<div class="hr-account-detail-grid">
            ${accountDetailCard('Основна роль', ROLE_LABELS[user.role] || user.role || 'Не задано')}
            ${accountDetailCard('Додаткові ролі', normalizeAccountArray(user.extra_roles || user.extraRoles).map(role => ROLE_LABELS[role] || role).join(', ') || 'Немає')}
            ${accountDetailCard('Бізнес-контексти', formatAccountBusinessBadges(user) || 'Парк', true)}
            ${accountDetailCard('Ручні сторінки', normalizeAccountArray(user.page_allowlist || user.pageAllowlist).join(', ') || 'Немає', true)}
            ${accountDetailCard('Ручний allow', normalizeAccountArray(user.action_allowlist || user.actionAllowlist).join(', ') || 'Немає', true)}
            ${accountDetailCard('Ручний deny', normalizeAccountArray(user.action_denylist || user.actionDenylist).join(', ') || 'Немає', true)}
        </div>${currentAccountCanMutateTarget(user) ? '<div class="hr-account-detail-actions"><button type="button" class="hr-account-toggle" data-account-action="access">Розширені права</button></div>' : ''}`,
        security: `<div class="hr-account-detail-grid">
            ${accountDetailCard('System status', user.system_status || user.systemStatus || (isSystemAccount(user) ? 'system' : 'human'))}
            ${accountDetailCard('Protected', protectedAccount ? 'Так' : 'Ні')}
            ${accountDetailCard('Пароль змінено', formatAccountDateTime(user.password_changed_at || user.passwordChangedAt))}
            ${accountDetailCard('Сесії відкликано', formatAccountDateTime(user.session_revoked_at || user.sessionRevokedAt))}
            ${accountDetailCard('Остання активність', formatAccountDateTime(user.last_seen_at || user.lastSeenAt), true)}
        </div><p class="hr-account-meta">Операції з паролем, активністю та доступом знаходяться в меню ⋯ і перевіряються backend.</p>`,
        history: history.length ? `<div class="hr-account-history">${history.map(renderAccountHistoryItem).join('')}</div>` : '<div class="hr-account-empty"><strong>Історія порожня.</strong><span>Події зʼявляться після змін профілю, доступу або безпеки.</span></div>'
    };
    panel.innerHTML = `
        <header class="hr-account-detail-head">
            <div><span class="hr-account-eyebrow">Картка акаунта</span><h4>${escapeHtml(user.name || user.username || 'Без імені')}</h4><p>${escapeHtml(user.username || '')} · ${active ? 'active' : 'inactive'}${isSystemAccount(user) ? ' · system' : ''}</p></div>
            <div class="hr-account-detail-menu-wrap">
                <button type="button" class="hr-account-icon-btn hr-account-detail-mobile-close" data-account-mobile-close aria-label="Повернутися до списку">←</button>
                <button type="button" class="hr-account-icon-btn" data-account-menu-toggle="${Number(user.id)}" aria-label="Дії акаунта" aria-expanded="false">⋯</button>
                ${renderAccountActionMenu(user, { hidden: true })}
            </div>
        </header>
        <nav class="hr-account-detail-tabs" role="tablist" aria-label="Розділи картки акаунта">${ACCOUNT_DETAIL_TABS.map(tab => `<button type="button" id="account-detail-tab-${tab.id}" role="tab" data-account-detail-tab="${tab.id}" class="${selectedTab === tab.id ? 'is-active' : ''}" aria-selected="${selectedTab === tab.id ? 'true' : 'false'}" aria-controls="account-detail-panel-${tab.id}" tabindex="${selectedTab === tab.id ? '0' : '-1'}">${tab.label}</button>`).join('')}</nav>
        <section id="account-detail-panel-${selectedTab}" class="hr-account-detail-panel" role="tabpanel" aria-labelledby="account-detail-tab-${selectedTab}" tabindex="0">${panels[selectedTab]}</section>`;
}

function accountDetailCard(label, value, wide = false) {
    return `<div class="hr-account-detail-card ${wide ? 'is-wide' : ''}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value || 'Не задано')}</strong></div>`;
}

function formatAccountDateTime(value) {
    if (!value) return 'Немає даних';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Немає даних' : date.toLocaleString('uk-UA', { dateStyle: 'medium', timeStyle: 'short' });
}

function renderAccountHistoryItem(item = {}) {
    const eventType = item.event_type || item.eventType || item.action;
    const isOffboarding = eventType === 'account_deactivated'
        && (item.reason === 'hr_offboarding' || item.details?.source === 'hr_staff_offboarding');
    const type = isOffboarding ? 'CRM-акаунт вимкнено після звільнення' : eventType || 'Подія акаунта';
    const actor = item.actor_username || item.actorUsername || item.actor || 'система';
    const target = item.target_username || item.targetUsername;
    const reason = isOffboarding ? (target ? `Акаунт: ${target}` : '') : item.reason || item.message || '';
    return `<article class="hr-account-history-item"><strong>${escapeHtml(type)}</strong><span>${escapeHtml(actor)} · ${escapeHtml(formatAccountDateTime(item.created_at || item.createdAt))}</span>${reason ? `<span>${escapeHtml(reason)}</span>` : ''}</article>`;
}

function openAccountConflictDrilldown(type, returnFocus = document.activeElement) {
    if (!ACCOUNT_CONFLICT_META[type]) return;
    accountCenterConflictDrilldown = type;
    const select = document.getElementById('accountCenterConflictFilter');
    if (select) select.value = type;
    renderAccountCenter();
    renderAccountConflictDrilldown(type, { focus: true, returnFocus });
}

function renderAccountConflictDrilldown(type, options = {}) {
    const panel = document.getElementById('accountDetailPanel');
    if (!panel || !ACCOUNT_CONFLICT_META[type]) return;
    const entries = accountConflictEntries(type);
    panel.innerHTML = `<header class="hr-account-detail-head"><div><span class="hr-account-eyebrow">Контроль звʼязків</span><h4>${escapeHtml(ACCOUNT_CONFLICT_META[type].label)}</h4><p>${entries.length} записів у поточному звіті</p></div><button type="button" class="hr-account-icon-btn hr-account-detail-mobile-close" data-account-mobile-close aria-label="Повернутися до списку">←</button></header><section class="hr-account-detail-panel">${entries.length ? `<div class="hr-account-history">${entries.map(entry => renderAccountConflictItem(type, entry)).join('')}</div>` : '<div class="hr-account-empty"><strong>Записів немає.</strong><span>Оновіть аудит звʼязків, якщо стан змінився.</span></div>'}</section>`;
    if (options.focus) {
        openAccountDetailMobile(panel, options.returnFocus);
    }
}

function renderAccountConflictItem(type, entry = {}) {
    if (type === 'unlinkedUsers') {
        return `<article class="hr-account-conflict-item"><strong>${escapeHtml(entry.name || entry.username || 'Акаунт')}</strong><span>${escapeHtml(entry.username || '')} · ${escapeHtml(ROLE_LABELS[entry.role] || entry.role || '')}</span><button type="button" data-account-open="${Number(entry.id)}">Відкрити акаунт</button></article>`;
    }
    if (type === 'unlinkedStaff') {
        return `<article class="hr-account-conflict-item"><strong>${escapeHtml(entry.name || 'Staff')}</strong><span>${escapeHtml(entry.department || '')}${entry.position ? ` · ${escapeHtml(entry.position)}` : ''}</span><a href="/hr?employee=${encodeURIComponent(entry.id)}#team">Відкрити картку співробітника</a></article>`;
    }
    if (type === 'duplicateTelegramIdentities') {
        const labels = (Array.isArray(entry.entities) ? entry.entities : []).map(entity => `${entity.source || ''}: ${entity.label || entity.entityId || entity.entity_id || ''}`).join(' · ');
        return `<article class="hr-account-conflict-item"><strong>${escapeHtml(entry.value || 'Telegram identity')}</strong><span>${escapeHtml(labels || `${entry.count || 0} збігів`)}</span></article>`;
    }
    const userId = Number(entry.user_id || entry.userId || 0);
    const staffId = Number(entry.staff_id || entry.staffId || 0);
    return `<article class="hr-account-conflict-item"><strong>${escapeHtml(entry.username || entry.staff_name || entry.staffName || entry.reason || ACCOUNT_CONFLICT_META[type].singular)}</strong><span>${escapeHtml(entry.reason || '')}${staffId ? ` · staff #${staffId}` : ''}</span>${userId ? `<button type="button" data-account-open="${userId}">Відкрити акаунт</button>` : (staffId ? `<a href="/hr?employee=${staffId}#team">Відкрити картку співробітника</a>` : '')}</article>`;
}

function isAccountDetailMobileViewport() {
    return window.matchMedia?.('(max-width: 768px)').matches ?? window.innerWidth <= 768;
}

function isUsableAccountFocusTarget(target) {
    if (!target || target === document.body || target === document.documentElement) return false;
    if (!target.isConnected || typeof target.focus !== 'function') return false;
    if (target.matches?.(':disabled, [aria-disabled="true"]')) return false;
    if (target.closest?.('[hidden], .hidden, [inert]')) return false;
    const style = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(target) : null;
    if (style?.display === 'none' || style?.visibility === 'hidden') return false;
    return typeof target.getClientRects !== 'function' || target.getClientRects().length > 0;
}

function accountFocusFallback() {
    const conflictTrigger = accountCenterConflictDrilldown
        ? document.querySelector(`[data-account-conflict-type="${cssEscapeValue(accountCenterConflictDrilldown)}"]`)
        : null;
    const candidates = [
        conflictTrigger,
        document.querySelector(`[data-account-open="${Number(accountCenterSelectedId)}"]`),
        document.querySelector('#hrNav .hr-tab.active'),
        document.getElementById('accountCreateBtn')
    ];
    const focusable = candidates.find(isUsableAccountFocusTarget);
    if (focusable) return focusable;
    const surface = document.querySelector('.hr-tab-content.active') || document.getElementById('main-content');
    if (!surface) return null;
    if (!surface.hasAttribute('tabindex')) surface.setAttribute('tabindex', '-1');
    return isUsableAccountFocusTarget(surface) ? surface : null;
}

function setAccountDetailMobileBackgroundInert(inert) {
    const mainApp = document.getElementById('mainApp');
    if (!mainApp) return;
    if (inert && !mainApp.inert) {
        mainApp.inert = true;
        mainApp.dataset.accountDetailMobileInert = 'true';
    } else if (!inert && mainApp.dataset.accountDetailMobileInert === 'true') {
        mainApp.inert = false;
        delete mainApp.dataset.accountDetailMobileInert;
    }
}

function openAccountDetailMobile(panel, returnFocus = null) {
    if (!panel) return;
    if (!isAccountDetailMobileViewport()) {
        panel.focus({ preventScroll: true });
        return;
    }
    if (!accountDetailMobilePortal) {
        accountDetailMobilePortal = {
            parent: panel.parentNode,
            nextSibling: panel.nextSibling,
            returnFocus: returnFocus || document.activeElement
        };
        document.body.appendChild(panel);
    }
    panel.classList.add('is-mobile-open');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    setAccountDetailMobileBackgroundInert(true);
    panel.focus({ preventScroll: true });
}

function handleAccountDetailMobileKeydown(event) {
    const panel = event.currentTarget;
    if (!accountDetailMobilePortal || !panel?.classList.contains('is-mobile-open')) return false;
    if (event.key === 'Escape') {
        event.preventDefault();
        closeAccountDetailMobile();
        return true;
    }
    if (event.key !== 'Tab') return false;
    const focusable = Array.from(panel.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'))
        .filter(element => !element.closest('[hidden], .hidden'));
    if (!focusable.length) {
        event.preventDefault();
        panel.focus();
        return true;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
        return true;
    }
    if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
        return true;
    }
    return false;
}

function closeAccountDetailMobile(options = {}) {
    const panel = document.getElementById('accountDetailPanel');
    panel?.classList.remove('is-mobile-open');
    panel?.removeAttribute('role');
    panel?.removeAttribute('aria-modal');
    const portal = accountDetailMobilePortal;
    accountDetailMobilePortal = null;
    if (panel && portal?.parent?.isConnected) {
        if (portal.nextSibling?.parentNode === portal.parent) portal.parent.insertBefore(panel, portal.nextSibling);
        else portal.parent.appendChild(panel);
    }
    setAccountDetailMobileBackgroundInert(false);
    if (options.restoreFocus === false) return;
    const returnFocus = isUsableAccountFocusTarget(portal?.returnFocus)
        ? portal.returnFocus
        : accountFocusFallback();
    returnFocus?.focus?.({ preventScroll: true });
}

async function unlinkAccountStaff(userId, button) {
    const user = accountUsers.find(item => Number(item.id) === Number(userId));
    const staffId = Number(user?.staff_id || user?.staffId || 0);
    if (!user || !staffId || !currentAccountCanMutateTarget(user)) return;
    const confirmed = await confirmHrAction(`Відвʼязати ${user.username} від staff-профілю ${user.staff_name || `#${staffId}`}?`, { okText: 'Відвʼязати' });
    if (!confirmed) return;
    if (button) button.disabled = true;
    const response = await crmApiFetch(`/api/staff/${encodeURIComponent(staffId)}/unlink`, { method: 'POST', body: {} });
    if (button) button.disabled = false;
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося відвʼязати staff', 'error');
        return;
    }
    showNotification('HR-звʼязок видалено', 'success');
    accountCenterDetailData = null;
    await loadAccountStaffOptions(true);
    await loadAccountCenter();
}

function accountOnboardingEl(id) {
    return document.getElementById(id);
}

async function loadAccountOnboardingOptions(force = false, expectedRequestSeq = null) {
    if (accountOnboardingOptions && !force) return accountOnboardingOptions;
    const [options, roleDefinitions] = await Promise.all([
        crmApiFetch('/api/users/onboarding/options'),
        canManageAccountSecurity() ? fetchAccountRoleDefinitions() : null
    ]);
    if (!options?.success) throw new Error(options?.error || 'Не вдалося завантажити onboarding');
    if (expectedRequestSeq !== null && expectedRequestSeq !== accountOnboardingRequestSeq) return null;
    if (roleDefinitions) commitAccountRoleDefinitions(roleDefinitions);
    accountOnboardingOptions = options;
    if (Array.isArray(options.roleHierarchy)) accountRoleHierarchy = options.roleHierarchy;
    if (options.rolePresets && typeof options.rolePresets === 'object') accountRolePresets = options.rolePresets;
    if (Array.isArray(options.businessContexts)) accountBusinessContexts = options.businessContexts;
    if (options.professionRoleMap && typeof options.professionRoleMap === 'object') accountProfessionRoleMap = { ...options.professionRoleMap };
    return accountOnboardingOptions;
}

function renderAccountOnboardingStaffOptions() {
    const select = accountOnboardingEl('accountOnboardingStaffId');
    if (!select) return;
    const current = select.value;
    const rows = Array.isArray(accountOnboardingOptions?.staff) ? accountOnboardingOptions.staff : [];
    select.innerHTML = '<option value="">Оберіть співробітника</option>' + rows.map(staff => {
        const occupied = Boolean(staff.linked_user_id || staff.linkedUserId);
        const suffix = occupied ? ` · CRM: ${staff.linked_username || 'акаунт прив’язано'}` : '';
        return `<option value="${Number(staff.id)}">${escapeHtml(`${staff.name || 'Співробітник'} · #${Number(staff.id)}${staff.department ? ` · ${staff.department}` : ''}${staff.position ? ` · ${staff.position}` : ''}${suffix}`)}</option>`;
    }).join('');
    if (Array.from(select.options).some(option => option.value === current)) select.value = current;
}

function syncAccountOnboardingForm() {
    const lockedStaff = Number(accountOnboardingState.context?.staffId || accountOnboardingState.context?.staff?.id || 0);
    accountOnboardingEl('accountOnboardingName').readOnly = true;
    accountOnboardingEl('accountOnboardingStaffId').disabled = Boolean(lockedStaff);
    accountOnboardingEl('accountOnboardingExistingStaffFields').hidden = Boolean(lockedStaff);
    const activateAccess = accountOnboardingOptions?.parkWorkerOnboarding
        || accountOnboardingOptions?.membershipBusinesses?.some(item => item.key === 'event_genix');
    accountOnboardingEl('accountOnboardingSubmit').textContent = activateAccess
        ? 'Створити акаунт і надати доступ' : 'Створити CRM-акаунт';
}

function accountOnboardingRoleForStaff(staff) {
    const profession = normalizeProfessionKey(staff?.role_type);
    const role = accountOnboardingOptions?.professionRoleMap?.[profession] || profession;
    return accountOnboardingOptions?.roleHierarchy?.includes(role) ? role : null;
}

function accountOnboardingExistingAccountLink(staffId, userId) {
    if (userId > 0 && canManageAccountSecurity()) {
        return { href: `/hr?tab=accounts&accountUser=${userId}#accounts`, label: 'Відкрити акаунт' };
    }
    return { href: `/hr?employee=${staffId}#team`, label: 'Відкрити картку працівника' };
}

function showAccountOnboardingExistingAccount(staffId, userId) {
    const link = accountOnboardingEl('accountOnboardingExistingAccount');
    const target = accountOnboardingExistingAccountLink(staffId, userId);
    const summary = accountOnboardingEl('accountOnboardingAccessSummary');
    fillStaffAccountFields(null, '');
    summary.textContent = `Картка #${staffId} уже прив’язана до CRM-акаунта.`;
    accountOnboardingEl('accountOnboardingIdentityFields').hidden = true;
    accountOnboardingEl('accountOnboardingSubmit').hidden = true;
    link.href = target.href;
    link.textContent = target.label;
    link.hidden = false;
    return link;
}

function prefillAccountOnboardingFromStaff(staffId) {
    const staff = accountOnboardingOptions?.staff?.find(item => Number(item.id) === Number(staffId));
    const linkedUserId = Number(staff?.linked_user_id || staff?.linkedUserId || 0);
    if (linkedUserId > 0) {
        showAccountOnboardingExistingAccount(Number(staff.id), linkedUserId);
        return;
    }
    accountOnboardingEl('accountOnboardingExistingAccount').hidden = true;
    accountOnboardingEl('accountOnboardingIdentityFields').hidden = false;
    accountOnboardingEl('accountOnboardingSubmit').hidden = false;
    fillStaffAccountFields(staff, staff ? suggestAccountUsernameFromStaff(staff) : '');
    const role = accountOnboardingRoleForStaff(staff);
    const summary = accountOnboardingEl('accountOnboardingAccessSummary');
    if (summary) summary.textContent = !staff ? '' : role
        ? `Бізнес: Парк · CRM-роль: ${ROLE_LABELS[role] || role}`
        : 'Для основної посади в картці не визначено CRM-роль. Перевірте посаду в картці працівника або зверніться до HR.';
}

function validateAccountOnboardingStep() {
    setStaffAccountFormStatus('');
    const select = accountOnboardingEl('accountOnboardingStaffId');
    const staff = accountOnboardingOptions?.staff?.find(item => Number(item.id) === Number(select?.value));
    if (!select?.value || !staff || staff.linked_user_id || staff.linkedUserId || select.selectedOptions?.[0]?.disabled) {
        return focusInvalidStaffAccountField('Оберіть картку без прив’язаного CRM-акаунта.', select);
    }
    const role = accountOnboardingRoleForStaff(staff);
    if (!role) {
        const summary = accountOnboardingEl('accountOnboardingAccessSummary');
        summary?.focus();
        return false;
    }
    return validateStaffAccountFields() ? role : false;
}

function buildAccountOnboardingPayload(expectedRole) {
    return {
        deriveRoleFromStaff: true,
        expectedRole,
        personal: {
            name: accountOnboardingEl('accountOnboardingName').value.trim(),
            username: accountOnboardingEl('accountOnboardingUsername').value.trim()
        },
        staff: { mode: 'existing', id: Number(accountOnboardingEl('accountOnboardingStaffId').value) },
        access: { activateMembership: accountOnboardingOptions?.membershipBusinesses?.some(item => item.key === 'event_genix') === true },
        issueOneTime: true,
        initialPassword: getExactPasswordFieldValue(accountOnboardingEl('accountOnboardingPassword'))
    };
}

function renderAccountOnboardingReceipt(response) {
    const receipt = response?.receipt || {};
    const credential = response?.replayed ? null : response?.credential || null;
    accountOnboardingState.receipt = receipt;
    accountOnboardingState.credential = credential;
    const staffId = Number(receipt.staff?.id || response?.staff?.id || 0);
    const warnings = Array.isArray(receipt.warnings) ? receipt.warnings : [];
    const accessState = response?.accessState || receipt.access?.accessState || 'unknown';
    const businessAccessReady = typeof response?.businessAccessReady === 'boolean'
        ? response.businessAccessReady
        : receipt.access?.businessAccessReady === true;
    const workReadiness = response?.workReadiness || receipt.access?.workReadiness || null;
    const businessKey = receipt.access?.defaultBusinessContext || receipt.account?.defaultBusinessContext || accountOnboardingState.payload?.access?.defaultBusinessContext || '';
    const businessLabel = accountOnboardingOptions?.membershipBusinesses?.find(item => item.key === businessKey)?.label
        || accountOnboardingState.businessLabel
        || getAccountBusinessCatalog().find(item => item.key === businessKey)?.label || businessKey || 'Не вказано';
    accountOnboardingState.businessLabel = businessLabel;
    const loginMessage = response?.loginReady === true
        ? 'Пароль готовий до входу.'
        : 'Готовність пароля до входу не підтверджено.';
    const businessAccessStatusMessage = accessState === 'active' && businessAccessReady
        ? 'Доступ до вибраного бізнесу активний.'
        : accessState === 'pending_membership' && !businessAccessReady
            ? 'Доступ до вибраного бізнесу очікує членства.'
            : 'Стан доступу до вибраного бізнесу не вдалося підтвердити; перевірте членство окремо.';
    const accountId = Number(receipt.account?.id || response?.user?.id || 0);
    const recoveredCredential = response?.replayed
        ? (canManageAccountSecurity()
            ? `<p>Збережену операцію знайдено. Якщо пароль не був отриманий, відкрийте HR → Акаунти, знайдіть акаунт #${accountId} та скористайтеся дією «Тимчасовий пароль».</p>`
            : `<p>Збережену операцію знайдено. Якщо пароль не був отриманий, передайте ID акаунта #${accountId} власнику для видачі тимчасового пароля.</p>`)
        : '';
    const membershipPending = accessState === 'pending_membership' && !businessAccessReady && accountId > 0;
    const membershipNextStep = membershipPending
        ? (window.BusinessMembershipManager?.canManage(AppState.currentUser)
            ? `<a class="hr-account-primary" href="/hr?tab=accounts&open=organization-members&assignAccount=${accountId}#organizationMembersTitle" target="_blank" rel="noopener">Призначити доступ акаунту</a>`
            : `<p class="hr-account-field-note">Передайте ID акаунта #${accountId} власнику або адміністратору організації для призначення доступу.</p>`)
        : '';
    const canShare = accessState === 'active' && businessAccessReady && response?.loginReady === true;
    const verifyAction = !businessAccessReady && accountOnboardingState.operationKey
        ? '<button type="button" class="hr-account-toggle" data-account-onboarding-verify-access>Перевірити доступ повторно</button>'
        : '';
    const conditionSummary = (receipt.conditions || []).map(condition => {
        const after = condition.after || condition;
        const rate = after.rateMode === 'explicit'
            ? `${after.explicitRate ?? after.effectiveRate ?? '—'} / ${{ hour: 'год', day: 'день', month: 'місяць' }[after.rateUnit] || 'год'}`
            : `базова ставка ${after.effectiveRate ?? '—'} / ${{ hour: 'год', day: 'день', month: 'місяць' }[after.rateUnit] || 'год'}`;
        const shifts = (after.shiftPreferences || []).filter(item => item.isActive).map(item => `${item.dayType === 'weekday' ? 'Будні' : 'Вихідні'}: ${item.startTime}–${item.endTime}`).join(', ');
        return `${professionTitle(condition.professionKey)}: ${rate}${shifts ? ` · ${shifts}` : ''}`;
    }).join('; ');
    const title = workReadiness && !workReadiness.ready ? 'Акаунт створено · робочий доступ потребує перевірки'
        : accessState === 'active' && businessAccessReady ? 'CRM-доступ активний'
        : membershipPending ? 'Очікує призначення доступу'
            : receipt.staff?.created === true ? 'Співробітника й CRM-акаунт створено' : 'CRM-акаунт створено';
    const professionSummary = Array.isArray(receipt.professions)
        ? receipt.professions.map(item => `${professionTitle(item.key)}${item.isPrimary ? ' · основна' : ''}`).join(', ') || 'Професії не призначено'
        : 'Дані професій не завантажено';
    const role = workReadiness?.checks?.role?.effectiveRole || receipt.access?.role || receipt.account?.role;
    const roleSummary = role ? (ROLE_LABELS[role] || role) : 'Роль не завантажено';
    const conditionsSummary = Array.isArray(receipt.conditions)
        ? conditionSummary || 'Не змінювалися'
        : 'Дані умов не завантажено';
    renderStaffAccountFormReceipt({
        title,
        accessMessage: businessAccessStatusMessage,
        loginMessage,
        rows: [
            ['Імʼя та прізвище', receipt.account?.name || response?.user?.name || 'Імʼя не завантажено'],
            ['Логін для входу', receipt.account?.username || response?.user?.username || 'Логін не завантажено'],
            ['Картка співробітника', `#${staffId || '—'} · ${receipt.staff?.name || response?.staff?.name || '—'} · ${receipt.staff?.linked === false ? 'зв’язок змінено після створення' : (receipt.staff?.created ? 'створено' : 'прив’язано')}`],
            ['Професії', professionSummary],
            ['Ставка / типовий час', conditionsSummary],
            ['Роль у CRM', roleSummary],
            ['Вибраний бізнес', businessLabel],
            ...(workReadiness ? [
                ['Зв’язок із карткою', workReadiness.checks?.profile?.passed ? 'Підтверджено' : 'Потребує перевірки'],
                ['Активність працівника й акаунта', workReadiness.checks?.active?.passed ? 'Підтверджено' : 'Потребує перевірки'],
                ['Членство бізнесу', workReadiness.checks?.membership?.passed ? 'Активне' : 'Не підтверджено'],
                ['Робочі розділи', workReadiness.checks?.pages?.passed ? 'Дозволені' : 'Є обмеження або перевірка недоступна'],
                ['Робочі модулі бізнесу', workReadiness.checks?.modules?.passed ? 'Доступні' : 'Є вимкнені або ще не розмежовані модулі'],
                ['Читання робочих даних', workReadiness.checks?.data?.passed ? 'Підтверджено' : 'Ще не підтверджено']
            ] : [])
        ],
        credential: canShare ? credential : null,
        actions: membershipNextStep + verifyAction,
        nextSteps: recoveredCredential + (workReadiness?.nextStep ? `<p>${escapeHtml(workReadiness.nextStep)}</p>` : ''),
        warnings
    });
}

async function submitAccountOnboarding() {
    if (accountOnboardingState.submitting) return;
    const expectedRole = validateAccountOnboardingStep();
    if (!expectedRole) return;
    accountOnboardingState.payload = buildAccountOnboardingPayload(expectedRole);
    const requestSeq = accountOnboardingRequestSeq;
    const context = teamAccessContext();
    const isCurrent = () => requestSeq === accountOnboardingRequestSeq && context === teamAccessContext()
        && accountOnboardingState.open;
    await submitStaffAccountForm(accountOnboardingState, isCurrent,
        async () => {
            const staffId = accountOnboardingState.payload.staff.id;
            const response = await submitStaffCreation('onboarding', accountOnboardingState.payload, isCurrent);
            if (response.result?.code !== 'ACCOUNT_ONBOARDING_STAFF_OCCUPIED' || !isCurrent()) return response;
            const options = await loadAccountOnboardingOptions(true, requestSeq).catch(() => null);
            if (!isCurrent()) return response;
            if (options) renderAccountOnboardingStaffOptions();
            const staff = options?.staff?.find(row => Number(row.id) === staffId);
            const linkedUserId = Number(staff?.linked_user_id || staff?.linkedUserId || 0);
            const link = showAccountOnboardingExistingAccount(staffId, linkedUserId);
            return { result: { ...response.result, error: 'Акаунт уже створено. Відкрийте наявний зв’язок із CRM.' }, focus: link };
        },
        ({ result, operationKey, acknowledge }) => {
            acknowledge?.();
            completeAccountOnboarding(result, operationKey);
        }
    );
}

function completeAccountOnboarding(response, operationKey) {
    accountOnboardingState.operationKey = operationKey;
    accountOnboardingState.result = response;
    accountOnboardingState.payload = null;
    renderAccountOnboardingReceipt(response);
    accountCenterLastUpdatedId = response.receipt?.account?.id || response.user?.id || null;
    accountOnboardingOptions = null;
    void Promise.allSettled([loadAccountStaffOptions(true), loadTeam(), loadAccountCenter({ resetFilters: true })]);
}

function closeAccountOnboardingWizard({ force = false } = {}) {
    if (!force && accountOnboardingState.submitting) return;
    const returnFocus = accountOnboardingState.returnFocus;
    accountOnboardingRequestSeq += 1;
    accountOnboardingState.open = false;
    accountOnboardingState.submitting = false;
    accountOnboardingState.receipt = null;
    accountOnboardingState.credential = null;
    accountOnboardingState.result = null;
    accountOnboardingState.operationKey = null;
    accountOnboardingState.payload = null;
    hideStaffAccountForm();
    if (force) return;
    const safeReturnFocus = isUsableAccountFocusTarget(returnFocus)
        ? returnFocus
        : accountFocusFallback();
    safeReturnFocus?.focus?.({ preventScroll: true });
}

async function requestCloseAccountOnboardingWizard() {
    const state = accountOnboardingState;
    if (await confirmStaffAccountFormClose(state) && state === accountOnboardingState && state.open) {
        closeAccountOnboardingWizard();
    }
}

function bindAccountOnboardingControls() {
    const overlay = mountStaffAccountForm();
    if (overlay.dataset.bound === 'true') return;
    bindStaffAccountForm({
        getState: () => accountOnboardingState,
        submit: submitAccountOnboarding,
        close: requestCloseAccountOnboardingWizard
    });
    accountOnboardingEl('accountOnboardingStaffId')?.addEventListener('change', event => {
        if (!accountOnboardingState.submitting) prefillAccountOnboardingFromStaff(event.target.value);
    });
    accountOnboardingEl('accountOnboardingReceipt')?.addEventListener('click', async event => {
        const verify = event.target.closest('[data-account-onboarding-verify-access]');
        if (verify && accountOnboardingState.operationKey) {
            const state = accountOnboardingState;
            const context = teamAccessContext();
            verify.disabled = true;
            const status = await lookupStaffCreationAttempt('onboarding', { key: state.operationKey });
            if (state !== accountOnboardingState || !state.open || context !== teamAccessContext()) return;
            if (!status?.success) {
                verify.disabled = false;
                setStaffAccountFormStatus('Не вдалося підтвердити доступ. Спробуйте ще раз.', 'error');
                return;
            }
            const previous = state.result;
            state.result = {
                ...previous,
                businessAccessReady: status.businessAccessReady,
                accessState: status.accessState,
                receipt: { ...previous.receipt, access: { ...previous.receipt?.access, ...status.receipt?.access } }
            };
            renderAccountOnboardingReceipt(state.result);
            return;
        }
        if (event.target.closest('[data-account-onboarding-copy]') && accountOnboardingState.credential) {
            const { credential, receipt, result, businessLabel } = accountOnboardingState;
            const accountName = receipt?.account?.name || result?.user?.name;
            await copyStaffAccountFormCredential(credential, businessLabel, accountName);
            return;
        }
        if (event.target.closest('[data-account-onboarding-finish]')) closeAccountOnboardingWizard();
    });
    overlay.addEventListener('click', event => {
        const retry = event.target.closest('[data-account-onboarding-retry]');
        if (retry) {
            return void openAccountOnboardingWizard(accountOnboardingState.returnFocus, accountOnboardingState.context);
        }
    });
}

async function openAccountOnboardingWizard(button, context = {}) {
    if (!canRunAccountOnboarding()) {
        showNotification('Немає доступу до оформлення CRM-акаунтів у ПАРК', 'error');
        return false;
    }
    const overlay = mountStaffAccountForm();
    const requestSeq = ++accountOnboardingRequestSeq;
    accountOnboardingState = { open: true, requestSeq, returnFocus: button || document.activeElement, context, accessContext: teamAccessContext(), submitting: false, receipt: null, credential: null, payload: null };
    bindAccountOnboardingControls();
    overlay.classList.remove('hidden');
    overlay.removeAttribute('aria-hidden');
    setStaffAccountBackgroundInert(true);
    const loading = accountOnboardingEl('accountOnboardingLoading');
    if (loading) {
        loading.textContent = 'Завантаження довідників…';
        loading.classList.remove('hidden');
    }
    accountOnboardingEl('accountOnboardingForm')?.classList.add('hidden');
    accountOnboardingEl('accountOnboardingActions')?.classList.add('hidden');
    accountOnboardingEl('accountOnboardingReceipt')?.classList.add('hidden');
    setStaffAccountFormStatus('');
    const activeContext = teamAccessContext();
    const recovered = await recoverStaffCreation('onboarding');
    if (!accountOnboardingState.open || requestSeq !== accountOnboardingRequestSeq || activeContext !== teamAccessContext()) return false;
    const requestedStaffId = Number(context.staff?.id || context.staffId || 0);
    if (recovered && (!requestedStaffId || Number(recovered.result.receipt?.staff?.id) === requestedStaffId)) {
        recovered.acknowledge();
        loading?.classList.add('hidden');
        completeAccountOnboarding(recovered.result, recovered.operationKey);
        return true;
    }
    let loaded = false;
    try {
        const loadedOptions = await loadAccountOnboardingOptions(true, requestSeq);
        if (!accountOnboardingState.open || requestSeq !== accountOnboardingRequestSeq) return false;
        if (!loadedOptions) return false;

        renderAccountOnboardingStaffOptions();
        const contextStaff = requestedStaffId
            ? accountOnboardingOptions.staff.find(staff => Number(staff.id) === requestedStaffId)
            : null;
        if (requestedStaffId && !contextStaff) {
            throw new Error(`Картка #${requestedStaffId} недоступна або неактивна. Перевірте її в HR → Команда.`);
        }
        if (contextStaff) {
            accountOnboardingEl('accountOnboardingStaffId').value = String(contextStaff.id);
        }
        prefillAccountOnboardingFromStaff(accountOnboardingEl('accountOnboardingStaffId').value);
        syncAccountOnboardingForm();
        loaded = true;
    } catch (error) {
        if (!accountOnboardingState.open || requestSeq !== accountOnboardingRequestSeq) return false;
        const message = error?.message || 'Не вдалося завантажити onboarding.';
        setStaffAccountFormStatus(message, 'error');
        if (loading) loading.innerHTML = `<strong>Довідники не завантажилися.</strong><span>${escapeHtml(message)}</span><button type="button" class="hr-account-toggle" data-account-onboarding-retry>Повторити</button>`;
    } finally {
        if (accountOnboardingState.open && requestSeq === accountOnboardingRequestSeq) {
            loading?.classList.toggle('hidden', loaded);
            accountOnboardingEl('accountOnboardingForm')?.classList.toggle('hidden', !loaded);
            accountOnboardingEl('accountOnboardingActions')?.classList.toggle('hidden', !loaded);
        }
    }
    if (!accountOnboardingState.open || requestSeq !== accountOnboardingRequestSeq) return false;
    (loaded ? overlay.querySelector('.hr-account-onboarding') : loading?.querySelector('[data-account-onboarding-retry]'))?.focus?.({ preventScroll: true });
    return loaded;
}

window.openAccountCreateModal = async function(button, context = {}) {
    await openAccountOnboardingWizard(button, context);
};

window.openAccountCreateForStaff = async function(staffId, button) {
    const staff = teamStaff.find(item => Number(item.id) === Number(staffId));
    if (!staff) {
        showNotification('Картку співробітника не знайдено', 'error');
        return;
    }
    await openAccountCreateModal(button, { staff });
};

window.openAccountLinkForStaff = async function(staffId, button) {
    const accessContext = teamAccessContext();
    const isCurrent = () => accessContext === teamAccessContext() && canLinkAccounts();
    if (!canLinkAccounts()) {
        showNotification('Привʼязка акаунтів доступна тільки creator/director', 'error');
        return;
    }
    const staff = teamStaff.find(item => Number(item.id) === Number(staffId));
    if (!staff) {
        showNotification('Картку співробітника не знайдено', 'error');
        return;
    }
    if (button) button.disabled = true;
    await loadAccountCenter();
    if (button) button.disabled = false;
    if (!isCurrent()) return;
    const candidates = accountUsers
        .filter(user => user.is_active !== false)
        .filter(user => !user.staff_id || Number(user.staff_id) === Number(staffId))
        .filter(user => !isSystemAccount(user))
        .map(user => ({
            value: String(user.id),
            label: `${user.name || user.username} · ${user.username} · #${user.id} · ${ROLE_LABELS[user.role] || user.role}${user.staff_id ? ' · вже привʼязано сюди' : ' · активний акаунт'}`
        }));
    if (!candidates.length) {
        showNotification('Немає вільних активних акаунтів для привʼязки', 'warning');
        return;
    }
    const result = await formModal(`Привʼязати акаунт · ${staff.name} · картка #${staff.id}`, [
        { key: 'userId', label: 'CRM акаунт', type: 'select', required: true, options: candidates }
    ], {
        icon: '🔗',
        type: 'info',
        okText: 'Привʼязати',
        className: 'account-link-modal'
    });
    if (!result?.userId || !isCurrent()) return;
    const response = await crmApiFetch(`/api/staff/${encodeURIComponent(staffId)}/link`, {
        method: 'POST',
        body: { userId: Number(result.userId) }
    });
    if (!isCurrent()) return;
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося привʼязати акаунт', 'error');
        return;
    }
    showNotification('Акаунт привʼязано до картки. Доступ до бізнесу керується окремо.', 'success');
    accountCenterLastUpdatedId = Number(result.userId);
    await loadAccountStaffOptions(true);
    await loadTeam();
    await loadAccountCenter({ resetFilters: true });
};

window.openAccountForStaff = async function(staffId, button) {
    if (button) button.disabled = true;
    await activateHrTab('accounts', { updateHash: true });
    if (button) button.disabled = false;
    const target = accountUsers.find(user => Number(user.staff_id) === Number(staffId));
    const staff = teamStaff.find(item => Number(item.id) === Number(staffId));
    if (!target) {
        showNotification('Акаунт для цього staff-профілю не знайдено в центрі акаунтів', 'warning');
        return;
    }
    accountCenterLastUpdatedId = target.id;
    setAccountCenterFilters({
        query: target.username || staff?.name || '',
        status: 'all',
        showSystem: false
    }, { render: true });
};

async function openAccountProfileModal(userId, button) {
    if (!canManageAccountProfile()) {
        showNotification('Редагування профілю доступне тільки creator/director', 'error');
        return;
    }
    const user = accountUsers.find(item => Number(item.id) === Number(userId));
    if (!user) return;
    if (!currentAccountCanMutateTarget(user)) {
        showNotification('Цей акаунт не можна редагувати з поточного рівня доступу', 'error');
        return;
    }
    await loadAccountStaffOptions();
    const result = await formModal(`Профіль акаунта · ${user.username}`, [
        { key: 'name', label: 'Імʼя та прізвище', required: true, defaultValue: user.name || '' },
        { key: 'usernameReadonly', type: 'note', text: `Логін для входу: ${user.username || 'не задано'} · readonly. Зміна заблокована через legacy references.` },
        { key: 'staffId', label: 'HR staff-профіль', type: 'select', defaultValue: user.staff_id ? String(user.staff_id) : '', options: getAccountStaffSelectOptions(user.id) }
    ], {
        icon: '👥',
        type: 'info',
        okText: 'Зберегти профіль',
        className: 'account-profile-modal'
    });
    if (!result) return;
    if (button) button.disabled = true;
    const response = await crmApiFetch(`/api/users/${encodeURIComponent(userId)}/profile`, {
        method: 'PATCH',
        body: {
            name: String(result.name || '').trim(),
            username: user.username,
            staffId: result.staffId || null
        }
    });
    if (button) button.disabled = false;
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося оновити профіль акаунта', 'error');
        return;
    }
    showNotification('Профіль акаунта оновлено', 'success');
    accountCenterLastUpdatedId = userId;
    await loadAccountStaffOptions(true);
    await loadAccountCenter({ resetFilters: true });
}

async function openAccountPasswordModal(userId, button, options = {}) {
    if (!canManageAccountSecurity()) {
        showNotification('Зміна пароля доступна тільки creator/director', 'error');
        return;
    }
    const user = options.user || accountUsers.find(item => Number(item.id) === Number(userId));
    if (!user) return;
    if (!currentAccountCanMutateTarget(user)) {
        showNotification('Пароль цього акаунта не можна змінити з поточного рівня доступу', 'error');
        return;
    }
    const fields = [
        { key: 'mode', label: 'Режим', type: 'select', defaultValue: 'issue', options: [
            { value: 'issue', label: 'Згенерувати одноразовий пароль' },
            { value: 'manual', label: 'Ввести новий пароль вручну' }
        ] },
        { key: 'newPassword', label: 'Новий пароль вручну', type: 'password', passwordToggle: true, placeholder: 'Заповніть тільки для ручного режиму' },
        { key: 'confirmPassword', label: 'Повторити пароль вручну', type: 'password', passwordToggle: true }
    ];
    if (user.is_active === false) {
        fields.push({
            key: 'activateOnReset',
            label: 'Статус акаунта після зміни',
            type: 'select',
            defaultValue: 'keep',
            options: [
                { value: 'activate', label: 'Активувати акаунт і дозволити вхід' },
                { value: 'keep', label: 'Лишити вимкненим' }
            ]
        });
    }
    const result = await formModal(`Пароль · ${user.username}`, fields, {
        icon: '🔐',
        type: 'warning',
        okText: 'Оновити доступ',
        className: 'account-password-modal',
        validate: values => values.mode === 'manual' ? validateAccountManualPassword(values, 'newPassword') : null
    });
    if (!result) return;
    if (!canManageAccountSecurity() || (options.isCurrent && !options.isCurrent())) return;
    const issueOneTime = result.mode !== 'manual';
    const password = String(result.newPassword || '');
    if (!issueOneTime && password.length < 6) {
        showNotification('Пароль має бути не менше 6 символів', 'error');
        return;
    }
    if (!issueOneTime && password !== String(result.confirmPassword || '')) {
        showNotification('Паролі не збігаються', 'error');
        return;
    }
    const activateOnReset = user.is_active === false && result.activateOnReset === 'activate';
    if (button) button.disabled = true;
    let response;
    try {
        response = await crmApiFetch(`/api/users/${encodeURIComponent(userId)}/reset-password`, {
            method: 'POST',
            body: issueOneTime ? { issueOneTime: true, activateOnReset } : { newPassword: password, activateOnReset }
        });
    } catch {
        response = { success: false, error: 'Не вдалося змінити пароль. Перевірте зʼєднання й повторіть спробу.' };
    } finally {
        if (button) button.disabled = false;
    }
    if (!canManageAccountSecurity() || (options.isCurrent && !options.isCurrent())) return;
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося змінити пароль', 'error');
        return;
    }
    if (response.credential) {
        showOneTimeCredentialModal(response.credential, `Пароль для ${response.username || user.username} перевипущено`, response);
    } else {
        showManualPasswordResetResult(response, user);
    }
    accountCenterLastUpdatedId = userId;
    if (options.onSuccess) await options.onSuccess();
    else await loadAccountCenter({ resetFilters: true });
}

async function openAccountAccessEditor(userId, button) {
    if (!canManageAccountAccess()) {
        showNotification('Змінювати доступ може лише той, хто має право «Керувати акаунтами»', 'error');
        return;
    }
    if (!window.AccountAccessEditor?.open) {
        showNotification('Редактор доступу не завантажився. Оновіть сторінку.', 'error');
        return;
    }
    const listedUser = accountUsers.find(item => Number(item.id) === Number(userId));
    if (!listedUser) return;
    if (!currentAccountCanMutateTarget(listedUser)) {
        showNotification('Доступ цього акаунта не можна змінити з поточного рівня доступу', 'error');
        return;
    }

    if (button) button.disabled = true;
    const activeBusinessContext = typeof getCrmBusinessContext === 'function' ? getCrmBusinessContext() : null;
    // AC-28: open the membership of the business the owner works in, else the person's default.
    const preferBusinessContexts = [activeBusinessContext, listedUser.default_business_context || listedUser.defaultBusinessContext].filter(Boolean);
    // Speed: the business-access profile and the server explain load together with the workspace
    // instead of after the editor opens (one network wave instead of three).
    const accessPrefetch = typeof window.AccountAccessEditor.prefetch === 'function'
        ? window.AccountAccessEditor.prefetch({ userId, preferBusinessContexts })
        : null;
    // Access audit AC-32: the server catalog is the one source for labels, groups, risk and
    // "only via role" flags, so explicitAllow can no longer be dropped by a hand-built list.
    const [workspace, , accessCatalog] = await Promise.all([
        crmApiFetch(`/api/users/${encodeURIComponent(userId)}/workspace`).catch(error => ({ success: false, error: error?.message || 'Помилка мережі' })),
        loadAccountRoleDefinitions(),
        crmApiFetch('/api/users/access-catalog').then(data => (data?.success ? data.catalog : null)).catch(() => null)
    ]);
    if (button) button.disabled = false;
    if (!workspace?.success) {
        showNotification(workspace?.error || 'Не вдалося завантажити редактор доступу', 'error');
        return;
    }
    const user = workspace.user || listedUser;
    if (!currentAccountCanMutateTarget(user)) {
        showNotification('Backend заборонив зміну доступу цього акаунта', 'error');
        return;
    }

    const currentBusinessContexts = normalizeAccountBusinessSelection(user.business_contexts || user.businessContexts);
    const pages = getAccountPageDefinitions()
        .filter(page => page.deprecated !== true)
        .map(page => ({
            key: page.key,
            canonicalPath: page.canonicalPath || page.key,
            aliases: Array.isArray(page.aliases) ? page.aliases : [],
            label: page.label || page.key,
            group: page.groupLabel || page.group || 'Інші модулі',
            defaultRoles: Array.isArray(page.roles) ? page.roles : (accountPageAccessMatrix[page.key] || []),
            explicitAllow: page.explicitAllow !== false
        }));
    const actions = (accountActionDefinitions || []).filter(action => action?.key && action.deprecated !== true && action.configurable !== false).map(action => ({
        key: action.key,
        label: action.label || ACCOUNT_ACTION_LABELS[action.key] || action.key,
        group: action.group || 'Інші дії',
        defaultRoles: action.roles || accountActionPermissionsMatrix[action.key] || [],
        delegable: action.delegable !== false && !ACCOUNT_NON_DELEGABLE_ACTIONS.has(action.key),
        explicitAllow: action.explicitAllow !== false
    }));

    const result = await window.AccountAccessEditor.open({
        opener: button,
        user,
        catalog: accessCatalog,
        prefetch: accessPrefetch,
        // AC-28: open the membership of the business the owner works in, else the person's default.
        preferBusinessContexts: [activeBusinessContext, user.default_business_context || user.defaultBusinessContext].filter(Boolean),
        initial: {
            role: user.role || 'animator',
            extraRoles: normalizeAccountArray(user.extra_roles || user.extraRoles),
            pageAllowlist: normalizeAccountArray(user.page_allowlist || user.pageAllowlist),
            pageDenylist: normalizeAccountArray(user.page_denylist || user.pageDenylist),
            actionAllowlist: normalizeAccountArray(user.action_allowlist || user.actionAllowlist),
            actionDenylist: normalizeAccountArray(user.action_denylist || user.actionDenylist),
            businessContexts: currentBusinessContexts,
            defaultBusinessContext: getAccountDefaultBusinessValue(user, currentBusinessContexts)
        },
        pages,
        actions,
        roles: getAccountRoleOptions(user.role || 'animator'),
        roleLabels: ROLE_LABELS,
        presets: getAccountRolePresetButtons(user.role || 'animator'),
        businesses: getAccountBusinessCatalog(),
        canEditBusinesses: canEditAccountBusinessContexts(),
        history: Array.isArray(workspace.history) ? workspace.history : [],
        resolveCapability: window.resolveCapability,
        onSave: async draft => {
            const response = await crmApiFetch(`/api/users/${encodeURIComponent(userId)}/access`, {
                method: 'PATCH',
                body: {
                    role: draft.role || user.role,
                    businessContexts: normalizeAccountBusinessSelection(draft.businessContexts),
                    defaultBusinessContext: getAccountDefaultBusinessValue({ defaultBusinessContext: draft.defaultBusinessContext }, draft.businessContexts),
                    extraRoles: normalizeAccountListInput(draft.extraRoles),
                    pageAllowlist: normalizeAccountListInput(draft.pageAllowlist),
                    pageDenylist: normalizeAccountListInput(draft.pageDenylist),
                    actionAllowlist: normalizeAccountListInput(draft.actionAllowlist),
                    actionDenylist: normalizeAccountListInput(draft.actionDenylist)
                }
            });
            if (!response?.success) throw new Error(response?.error || 'Не вдалося оновити доступ акаунта');
            return response;
        }
    });

    if (!result?.saved) return;
    showNotification(result.scope === 'business'
        ? `Доступ у бізнесі «${result.businessLabel || 'бізнес'}» збережено. Активні сесії людини завершено, новий доступ діятиме після входу.`
        : 'Доступ акаунта збережено. Активні сесії людини завершено, новий доступ діятиме після входу.', 'success');
    accountCenterLastUpdatedId = userId;
    await loadAccountCenter({ resetFilters: true });
}

async function toggleAccountActive(userId, isActive, button) {
    if (!Number.isFinite(Number(userId))) return;
    const user = accountUsers.find(item => Number(item.id) === Number(userId));
    if (!user || !currentAccountCanToggleTarget(user)) {
        showNotification('Цей акаунт не можна активувати або вимкнути з поточного рівня доступу', 'error');
        return;
    }
    const label = isActive ? 'активувати акаунт' : 'вимкнути акаунт';
    let ok = false;
    if (typeof confirmModal === 'function') {
        ok = await confirmModal(`Підтвердити: ${label}?`, { type: isActive ? 'info' : 'warning', okText: isActive ? 'Активувати' : 'Вимкнути' });
    } else if (typeof showNotification === 'function') {
        showNotification('Підтвердження недоступне. Оновіть сторінку і повторіть дію.', 'error');
    }
    if (!ok) return;
    if (button) button.disabled = true;
    const result = await crmApiFetch(`/api/users/${encodeURIComponent(userId)}/active`, {
        method: 'PATCH',
        body: { isActive }
    });
    if (button) button.disabled = false;
    if (!result?.success) {
        showNotification(result?.error || 'Не вдалося оновити акаунт', 'error');
        return;
    }
    showNotification(isActive ? 'Акаунт активовано' : 'Акаунт вимкнено', 'success');
    await loadAccountCenter();
}

function addDaysString(dateStr, amount = 0) {
    const date = new Date(`${dateStr}T00:00:00`);
    if (Number.isNaN(date.getTime())) return dateStr;
    date.setDate(date.getDate() + Number(amount || 0));
    return formatDate(date);
}

// ==========================================
// BACKOFFICE FOUNDATION: STRUCTURE / POOLS
// ==========================================

const DEFAULT_COMPANY_STRUCTURE_TEXT = [
    'Керівництво',
    'Адміністративно-операційний відділ',
    'Відділ продажів / CRM',
    'Арт-відділ',
    'Ігрові зони',
    'Кухня',
    'Кондитерський цех',
    'Технічний відділ',
    'Бухгалтерія',
    'HR',
    'Маркетинг',
    'IT'
].join('\n');

const ORG_TONE_LABELS = {
    gold: 'Керівництво',
    blue: 'Управління',
    purple: 'Операції',
    violet: 'Підтримка'
};

const ORG_LANE_LABELS = {
    root: 'Верхній рівень',
    deputy: 'Заступник',
    leadership: 'Керівний контур',
    operations: 'Операційний контур',
    support: 'Підтримка'
};

const ORG_ALLOWED_TONES = Object.keys(ORG_TONE_LABELS);
const ORG_ALLOWED_LANES = Object.keys(ORG_LANE_LABELS);
const ORG_CANVAS_MIN_WIDTH = 1180;
const ORG_CANVAS_MIN_HEIGHT = 700;
const ORG_CANVAS_PADDING = 32;
const ORG_GRID_STEP = 20;
const ORG_NODE_WIDTH = 142;
const ORG_NODE_HEIGHT = 84;
const ORG_ROOT_NODE_WIDTH = 180;
const ORG_ROOT_NODE_HEIGHT = 96;
const ORG_AUTO_LAYOUT_ROW_GAP = 120;
const ORG_AUTO_LAYOUT_COMPACT_COLUMNS = 7;
const ORG_AUTO_LAYOUT_COMPACT_X_GAP = 20;
const ORG_COLLISION_PADDING_X = 16;
const ORG_COLLISION_PADDING_Y = 18;
const ORG_AUTO_LAYOUT_LANE_RANK = { root: 0, deputy: 1, leadership: 2, operations: 3, support: 4 };
const DEFAULT_COMPANY_STRUCTURE_POSITIONS = {
    director: { x: 500, y: 20 },
    top_manager: { x: 40, y: 200 },
    admins: { x: 200, y: 200 },
    art_director: { x: 360, y: 200 },
    senior_trampoline: { x: 520, y: 200 },
    chef: { x: 680, y: 200 },
    pastry_chef: { x: 840, y: 200 },
    technical_staff: { x: 1000, y: 200 },
    accountant: { x: 200, y: 340 },
    hr: { x: 360, y: 340 },
    marketer: { x: 520, y: 340 },
    it_specialist: { x: 680, y: 340 }
};

const DEFAULT_COMPANY_STRUCTURE_NODES = [
    { id: 'director', title: 'Керівництво', description: 'Директор і заступник директора як позиції всередині керівного підрозділу.', tone: 'gold', lane: 'root', parentId: null, stack: null, order: 10, meta: 'центр рішень' },
    { id: 'admins', title: 'Адміністративно-операційний відділ', description: 'Адміністрування залу, рецепція, бар, сервіс і операційне закриття змін.', tone: 'purple', lane: 'leadership', parentId: 'director', stack: 'operations', order: 20, meta: 'операції' },
    { id: 'top_manager', title: 'Відділ продажів / CRM', description: 'Ліди, бронювання, клієнтські діалоги, Tasker і якість сервісного циклу.', tone: 'blue', lane: 'leadership', parentId: 'director', stack: 'management', order: 30, meta: 'продажі' },
    { id: 'art_director', title: 'Арт-відділ', description: 'Творче виробництво, програми, костюми, дизайни, аніматори та випускні матеріали.', tone: 'purple', lane: 'operations', parentId: 'director', stack: 'art', order: 40, meta: 'креатив' },
    { id: 'senior_trampoline', title: 'Ігрові зони', description: 'Батутна зона, інструктори, безпека дітей і якість активностей.', tone: 'purple', lane: 'operations', parentId: 'director', stack: 'trampoline', order: 50, meta: 'ігровий простір' },
    { id: 'chef', title: 'Кухня', description: 'Кухонне виробництво, піца, страви, мийка, закупки і санітарний цикл.', tone: 'violet', lane: 'support', parentId: 'director', stack: 'kitchen', order: 60, meta: 'кухня' },
    { id: 'pastry_chef', title: 'Кондитерський цех', description: 'Кондитерське виробництво, десерти, декор і стандарти якості.', tone: 'violet', lane: 'support', parentId: 'director', stack: 'pastry', order: 70, meta: 'кондитерка' },
    { id: 'technical_staff', title: 'Технічний відділ', description: 'Технічна готовність простору, ремонт, обладнання, господарські задачі та чистота.', tone: 'violet', lane: 'support', parentId: 'director', stack: 'technical', order: 80, meta: 'інфраструктура' },
    { id: 'accountant', title: 'Бухгалтерія', description: 'Фінансові документи, зарплати, звірки і контроль обліку.', tone: 'blue', lane: 'leadership', parentId: 'director', stack: null, order: 90, meta: 'фінанси' },
    { id: 'hr', title: 'HR', description: 'Набір, структура команди, зміни, onboarding, дисципліна і кадровий контур.', tone: 'blue', lane: 'leadership', parentId: 'director', stack: null, order: 100, meta: 'люди' },
    { id: 'marketer', title: 'Маркетинг', description: 'Маркетинг, комунікації, контент і кампанії для залучення клієнтів.', tone: 'blue', lane: 'leadership', parentId: 'director', stack: null, order: 110, meta: 'попит' },
    { id: 'it_specialist', title: 'IT', description: 'CRM, технічні інтеграції, обладнання і цифрові процеси.', tone: 'violet', lane: 'leadership', parentId: 'director', stack: null, order: 120, meta: 'системи' }
];

let companyStructureNodes = [];
let companyStructureLoaded = false;
let companyStructureUpdatedAt = null;
let companyStructureUpdatedBy = null;
let companyStructureHasSavedData = false;
let companyStructureLoadState = 'idle';
let companyStructureSaveState = 'clean';
let companyStructureLoadError = '';
let companyStructureSaveError = '';
let companyStructureConflictCurrent = null;
let companyStructureDraftRevision = 0;
let companyStructureSavedRevision = 0;
let companyStructureSavePromise = null;
let companyStructurePermissionDenied = false;
let companyStructureServerReadOnly = false;
let companyStructureLoadRequestSeq = 0;
let companyStructureContext = '';
let companyStructureReloadTimer = null;
let selectedCompanyStructureNodeId = 'director';
let companyOrgLinkingNodeId = null;
let companyOrgLinkingEndpoint = null;
let companyOrgLinkPointer = null;
let companyOrgDragState = null;
let companyOrgKeyboardBound = false;
let companyOrgSuppressNextClick = false;
let companyOrgViewMode = 'chart';
let companyOrgZoom = 1;
let companyOrgSearchQuery = '';
let companyOrgArchiveFilter = 'active';
let companyOrgSearchRenderTimer = null;
let companyOrgResponsiveBound = false;
let companyOrgSavedDraftSignature = '';
let companyOrgTreeCollapsedIds = new Set();
let companyOrgTreeExpandedIds = new Set();
let companyOrgInspectorReturnFocus = null;
let companyOrgUndoStack = [];
let companyOrgRedoStack = [];
let companyOrgNodeIdSequence = 0;
const COMPANY_ORG_HISTORY_LIMIT = 50;
const COMPANY_ORG_ARCHIVE_FILTERS = new Set(['active', 'archived', 'all']);

// HR_STRUCTURE_LOADER_START
const hrStructureEntryScript = document.currentScript?.src
    || document.querySelector('script[src*="hr-page.js"]')?.src;
let hrStructureModulePromise = null;

function loadHrStructureModule() {
    if (window.HrStructureModule) return Promise.resolve(window.HrStructureModule);
    if (hrStructureModulePromise) return hrStructureModulePromise;
    const operation = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        if (hrStructureEntryScript) {
            const entry = new URL(hrStructureEntryScript);
            const url = new URL('hr-structure-page.js', entry);
            url.search = entry.search;
            script.src = url.href;
        } else {
            script.src = '/js/hr-structure-page.js';
        }
        script.async = true;
        let timeout;
        const finish = error => {
            clearTimeout(timeout);
            script.onload = null;
            script.onerror = null;
            if (error) { script.remove(); reject(error); }
            else resolve(window.HrStructureModule);
        };
        script.onload = () => finish(window.HrStructureModule ? null : new Error('Structure module unavailable'));
        script.onerror = () => finish(new Error('Structure module download failed'));
        timeout = setTimeout(() => finish(new Error('Structure module download timed out')), 15000);
        document.head.appendChild(script);
    });
    hrStructureModulePromise = operation;
    operation.catch(() => {
        if (hrStructureModulePromise === operation) hrStructureModulePromise = null;
    });
    return operation;
}

async function callHrStructureModule(method, args, { silent = false } = {}) {
    const context = teamAccessContext();
    try {
        const module = await loadHrStructureModule();
        if (context !== teamAccessContext()) return [];
        const retry = document.getElementById('btnRetryCompanyStructure');
        if (retry) retry.onclick = null;
        module.initialize();
        return await module[method](...args);
    } catch (error) {
        if (context !== teamAccessContext()) return [];
        if (!silent) {
            const recovery = document.getElementById('companyStructureRecovery');
            const message = document.getElementById('companyStructureRecoveryMessage');
            const retry = document.getElementById('btnRetryCompanyStructure');
            recovery?.classList.remove('hidden');
            if (message) message.textContent = 'Не вдалося завантажити структуру. Перевірте з’єднання та повторіть.';
            if (retry) {
                retry.classList.remove('hidden');
                retry.onclick = () => loadCompanyStructure();
            }
            console.warn('HR structure module could not be loaded', error);
        }
        return [];
    }
}

async function loadCompanyStructure(options = {}) {
    const cold = !window.HrStructureModule;
    const context = teamAccessContext();
    const result = await callHrStructureModule('loadCompanyStructure', [options], options);
    // Before first initialization the chunk's context listeners do not exist.
    // Discard the old action, then independently read the current visible tab;
    // never leave it blank after a business/session change during download.
    if (cold && context !== teamAccessContext()
        && document.querySelector('.hr-tab.active')?.dataset.tab === 'structure'
        && getHrCurrentUser() && canViewHrTab('structure')) {
        return callHrStructureModule('loadCompanyStructure', [{}]);
    }
    return result;
}

async function ensureCompanyStructureNodesLoaded(options = {}) {
    return callHrStructureModule('ensureCompanyStructureNodesLoaded', [options], options);
}

async function selectCompanyOrgNodeById(...args) {
    return callHrStructureModule('selectCompanyOrgNodeById', args);
}
// HR_STRUCTURE_LOADER_END

function companyStructureNodeById(id) {
    return companyStructureNodes.find(node => node.id === id) || null;
}

// ==========================================
// TAB 4: REPORTS
// ==========================================

const REPORT_MONTHS_NOMINATIVE = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
    'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
const REPORT_WEEKDAYS_SHORT = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const REPORT_PERIOD_MONTHS = 24;
const REPORT_TABLE_COLUMNS = 5;
// R-5: the park read and the CRM read both accept from/to up to 93 days.
const REPORT_PERIOD_MAX_DAYS = 93;
const REPORT_PERIOD_MODES = ['yesterday', 'week', 'month', 'custom'];
let reportComparison = null;
let reportSubstitutionState = { month: '', status: 'idle', rows: [] };
let reportSubstitutionSeq = 0;
let reportPeriodMode = 'month';
let reportCustomRange = { from: '', to: '' };
// Server KPI totals of the loaded period (R-1..R-4, R-12); null for an older server.
let reportTotals = null;
let reportServerToday = '';
// R-6: people without any shift or mark in the period are hidden until asked.
let reportShowIdle = false;

function reportShiftIsoDate(iso, days) {
    const date = new Date(`${iso}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

function reportMonthBounds(month) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
    if (!match) return null;
    const to = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).toISOString().slice(0, 10);
    return { from: `${match[1]}-${match[2]}-01`, to };
}

function reportIsIsoDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function formatReportRange(from, to) {
    if (!from || !to) return '';
    if (from === to) return formatReportDate(from);
    const [fy, fm, fd] = from.split('-').map(Number);
    const [ty, tm, td] = to.split('-').map(Number);
    if (fy === ty && fm === tm) return `${fd}–${td} ${MONTHS_UK[tm - 1]}`;
    const year = fy === ty ? '' : ` ${fy}`;
    return `${fd} ${MONTHS_UK[fm - 1]}${year} – ${td} ${MONTHS_UK[tm - 1]}${fy === ty ? '' : ` ${ty}`}`;
}

// One description of the selected period: what to ask the server and how to name it.
function resolveReportPeriod() {
    const today = reportKyivToday();
    if (reportPeriodMode === 'yesterday') {
        const day = reportShiftIsoDate(today, -1);
        return { mode: 'yesterday', month: '', from: day, to: day, query: `from=${day}&to=${day}`,
            label: `Учора, ${formatReportDate(day).toLowerCase()}`, key: `range:${day}:${day}` };
    }
    if (reportPeriodMode === 'week') {
        const from = reportShiftIsoDate(today, -6);
        return { mode: 'week', month: '', from, to: today, query: `from=${from}&to=${today}`,
            label: `Тиждень: ${formatReportRange(from, today)}`, key: `range:${from}:${today}` };
    }
    if (reportPeriodMode === 'custom') {
        const { from, to } = reportCustomRange;
        return { mode: 'custom', month: '', from, to, query: `from=${from}&to=${to}`,
            label: formatReportRange(from, to), key: `range:${from}:${to}` };
    }
    const month = document.getElementById('reportMonth')?.value || today.slice(0, 7);
    const bounds = reportMonthBounds(month) || { from: `${today.slice(0, 7)}-01`, to: today };
    const current = month === today.slice(0, 7);
    const label = formatReportMonthLabel(month);
    return { mode: 'month', month, from: bounds.from, to: bounds.to, query: `month=${month}`,
        label: current && label ? `${label} (1–${Number(today.slice(8, 10))})` : label, key: `month:${month}` };
}

function reportCustomRangeError(from, to) {
    if (!reportIsIsoDate(from) || !reportIsIsoDate(to)) return 'Вкажіть обидві дати періоду.';
    if (to < from) return 'Дата «До» має бути не раніше за «Від».';
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 + 1;
    if (days > REPORT_PERIOD_MAX_DAYS) return `Період — не довше ${REPORT_PERIOD_MAX_DAYS} днів.`;
    return '';
}

function syncReportPeriodControls() {
    const root = document.getElementById('tab-reports');
    if (!root) return;
    root.querySelectorAll('[data-report-period]').forEach(button => {
        const active = button.dataset.reportPeriod === reportPeriodMode;
        button.setAttribute('aria-pressed', String(active));
        if (button.dataset.reportPeriod === 'custom') button.setAttribute('aria-expanded', String(active));
    });
    const monthField = root.querySelector('.hr-report-month-field');
    if (monthField) monthField.hidden = reportPeriodMode !== 'month';
    const custom = document.getElementById('reportCustomRange');
    if (custom) custom.hidden = reportPeriodMode !== 'custom';
}

function selectReportPeriod(mode) {
    if (!REPORT_PERIOD_MODES.includes(mode)) return;
    reportPeriodMode = mode;
    syncReportPeriodControls();
    if (mode === 'custom') {
        const from = document.getElementById('reportFrom');
        const to = document.getElementById('reportTo');
        const today = reportKyivToday();
        if (from && !from.value) from.value = reportCustomRange.from || reportShiftIsoDate(today, -13);
        if (to && !to.value) to.value = reportCustomRange.to || today;
        from?.focus();
        return;
    }
    void loadReports();
}

function applyReportCustomRange() {
    const from = document.getElementById('reportFrom')?.value || '';
    const to = document.getElementById('reportTo')?.value || '';
    const error = reportCustomRangeError(from, to);
    const errorBox = document.getElementById('reportCustomError');
    if (errorBox) {
        errorBox.textContent = error;
        errorBox.hidden = !error;
    }
    if (error) return;
    reportCustomRange = { from, to };
    reportPeriodMode = 'custom';
    syncReportPeriodControls();
    void loadReports();
}

function setReportHeaderMetricText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value === null || value === undefined || value === '' ? '-' : String(value);
}

function reportMetricNumber(value) {
    const number = Number(value || 0);
    return Number.isFinite(number) ? number : 0;
}

function reportPlural(value, one, few, many) {
    const number = Math.abs(Math.trunc(reportMetricNumber(value)));
    const mod10 = number % 10;
    const mod100 = number % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
}

function reportKyivToday() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
}

function formatReportMonthLabel(month) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
    if (!match) return '';
    const index = Number(match[2]) - 1;
    return REPORT_MONTHS_NOMINATIVE[index] ? `${REPORT_MONTHS_NOMINATIVE[index]} ${match[1]}` : '';
}

function formatReportDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
    if (!match) return value ? String(value) : 'Дата не вказана';
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return `${REPORT_WEEKDAYS_SHORT[date.getUTCDay()]}, ${Number(match[3])} ${MONTHS_UK[Number(match[2]) - 1]}`;
}

function formatReportOverdueTasks(count) {
    const value = reportMetricNumber(count);
    if (value <= 0) return 'без прострочених';
    if (value === 1) return '1 прострочена';
    return `${value} прострочені`;
}

function formatReportHours(value) {
    const hours = reportMetricNumber(value);
    if (!hours) return '0';
    if (Number.isInteger(hours)) return String(hours);
    return hours.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function reportPlanWarningCount(row = {}) {
    return reportMetricNumber(row.plan_warning_count
        ?? reportMetricNumber(row.profession_card_days) + reportMetricNumber(row.unscheduled_days));
}

function formatReportPlanWarnings(row = {}) {
    const days = reportPlanWarningCount(row);
    if (days <= 0) return '—';
    return `${days} ${reportPlural(days, 'день', 'дні', 'днів')} без графіка`;
}

function reportPlanWarningHint(row = {}) {
    const professionCardDays = reportMetricNumber(row.profession_card_days);
    const unscheduledDays = reportMetricNumber(row.unscheduled_days);
    const parts = [];
    if (professionCardDays > 0) parts.push(`план із картки посади: ${professionCardDays}`);
    if (unscheduledDays > 0) parts.push(`без плану: ${unscheduledDays}`);
    return parts.length ? `Відмітки без зміни в графіку (${parts.join(', ')})` : '';
}

function reportAttendanceRecords(row = {}) {
    const seen = new Set();
    const items = [];
    for (const key of ['worked', 'scheduled', 'plan_warning', 'absent', 'unplanned_worked', 'planned_worked']) {
        const entries = row.attendance_details?.[key];
        for (const item of Array.isArray(entries) ? entries : []) {
            const id = item?.date ? String(item.date).slice(0, 10) : '';
            if (!id || seen.has(id)) continue;
            seen.add(id);
            items.push(item);
        }
    }
    return items.sort((left, right) => String(left.date).localeCompare(String(right.date)));
}

function reportPendingReviewItems(row = {}) {
    return reportAttendanceRecords(row).filter(item => item.status === 'manual_review');
}

function reportPendingReviewCount(row = {}) {
    return reportPendingReviewItems(row).length;
}

function reportLeaveItems(row = {}, status) {
    return reportAttendanceRecords(row).filter(item => item.status === status);
}

function reportClockMinutes(value) {
    const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function reportPlannedMinutes(row = {}) {
    const entries = row.attendance_details?.scheduled;
    if (!Array.isArray(entries)) return null;
    return entries.reduce((total, item) => {
        const start = reportClockMinutes(item.planned_start);
        const end = reportClockMinutes(item.planned_end);
        if (start === null || end === null) return total;
        return total + (end > start ? end - start : end + 24 * 60 - start);
    }, 0);
}

function reportSubstitutionCounts() {
    const counts = new Map();
    if (reportSubstitutionState.status !== 'ready') return counts;
    for (const item of reportSubstitutionState.rows) {
        const staffId = item?.input?.staffId;
        if (staffId == null || item.state === 'cancelled') continue;
        counts.set(String(staffId), (counts.get(String(staffId)) || 0) + 1);
    }
    return counts;
}

// Row accessors: new server fields (schedule redesign R-1..R-4, R-12) with the old ones as fallback.
function reportScheduledToDate(row = {}) {
    return reportMetricNumber(row.days_scheduled_to_date ?? row.days_scheduled);
}
function reportScheduledAhead(row = {}) {
    return reportMetricNumber(row.days_scheduled_ahead);
}
function reportScheduledDue(row = {}) {
    return reportMetricNumber(row.days_scheduled_due ?? reportScheduledToDate(row));
}
function reportPlannedWorkedToDate(row = {}) {
    return reportMetricNumber(row.planned_worked_to_date ?? row.planned_worked_count
        ?? Math.min(row.days_worked || 0, row.days_scheduled || 0));
}
// After RED-SCHEDULE-ABSENCE days_absent / details.absent are «не вийшли» by the one rule.
function reportNotArrivedCount(row = {}) {
    return reportMetricNumber(row.not_arrived_count ?? row.days_absent);
}
// days_late / late_count / details.late are schedule days only; card lateness is separate.
function reportLateScheduleCount(row = {}) {
    return reportMetricNumber(row.late_schedule_count ?? row.late_count);
}
function reportUnclosedCount(row = {}) {
    return reportMetricNumber(row.unclosed_count ?? reportPendingReviewCount(row));
}
function reportExcusedCount(row = {}) {
    return reportMetricNumber(row.excused_count
        ?? reportMetricNumber(row.days_sick) + reportMetricNumber(row.days_vacation));
}
function reportWorkedHoursKnown(row = {}) {
    return row.worked_hours_complete !== false && reportUnclosedCount(row) === 0;
}
// «Що звірити» weight: what the admin has to look at (excused days are not a problem).
function reportFlagCount(row = {}) {
    return reportNotArrivedCount(row) + reportLateScheduleCount(row) + reportUnclosedCount(row)
        + reportPlanWarningCount(row) + reportMetricNumber(row.days_early_leave);
}
function reportRowHasActivity(row = {}) {
    return reportMetricNumber(row.days_scheduled) > 0 || reportMetricNumber(row.days_worked) > 0
        || reportMetricNumber(row.unplanned_worked_count) > 0 || reportExcusedCount(row) > 0
        || reportFlagCount(row) > 0 || reportMetricNumber(row.total_worked_hours) > 0;
}

function reportHeaderMetricsFromRows(rows = [], totals = reportTotals) {
    const safeRows = Array.isArray(rows) ? rows : [];
    const sum = read => safeRows.reduce((total, row) => total + read(row), 0);
    const field = key => row => reportMetricNumber(row[key]);
    const server = totals && typeof totals === 'object' ? totals : null;
    const pick = (key, fallback) => (server && server[key] != null ? reportMetricNumber(server[key]) : fallback);
    const totalOvertimeMinutes = sum(reportOvertimeMinutes);
    const totalScheduled = pick('days_scheduled_to_date', sum(reportScheduledToDate));
    const totalDue = pick('days_scheduled_due', sum(reportScheduledDue));
    const totalPlannedWorked = pick('planned_worked_to_date', sum(reportPlannedWorkedToDate));
    const taskAvailable = safeRows.every(row => row.task_data_status !== 'unavailable');
    const taskSum = key => safeRows.reduce((total, row) => total + reportMetricNumber(row.task_kpi?.[key]), 0);
    const totalTasksAssigned = taskSum('tasks_assigned');
    const totalTasksDone = taskSum('tasks_done');
    const totalLate = pick('late_schedule_count', sum(reportLateScheduleCount));
    const lateMinutes = server && server.late_schedule_minutes != null
        ? reportMetricNumber(server.late_schedule_minutes)
        : sum(row => row.late_schedule_minutes != null ? reportMetricNumber(row.late_schedule_minutes)
            : reportMetricNumber(row.avg_late_minutes) * reportMetricNumber(row.late_count));
    const pendingRows = safeRows.map(reportPendingReviewCount);
    return {
        staffCount: safeRows.length,
        staffWithShifts: safeRows.filter(row => reportScheduledToDate(row) > 0).length,
        idleCount: safeRows.filter(row => !reportRowHasActivity(row)).length,
        totalScheduled,
        totalAhead: pick('days_scheduled_ahead', sum(reportScheduledAhead)),
        totalDue,
        totalPlannedWorked,
        totalUnplannedWorked: sum(field('unplanned_worked_count')),
        totalLate,
        avgLateMinutes: totalLate ? Math.round(lateMinutes / totalLate) : 0,
        totalLateCard: pick('late_profession_card_count', sum(field('late_profession_card_count'))),
        totalEarlyLeave: sum(field('days_early_leave')),
        totalAbsent: pick('not_arrived_count', sum(reportNotArrivedCount)),
        totalAbsentMarked: pick('absent_marked_count', sum(field('absent_marked_count'))),
        totalUnclosed: pick('unclosed_count', sum(reportUnclosedCount)),
        staffUnclosed: safeRows.filter(row => reportUnclosedCount(row) > 0).length,
        totalExcused: pick('excused_count', sum(reportExcusedCount)),
        totalSick: pick('days_sick', sum(field('days_sick'))),
        totalVacation: pick('days_vacation', sum(field('days_vacation'))),
        totalDayOff: pick('days_day_off', sum(field('days_day_off'))),
        totalUnpaid: pick('days_unpaid', sum(field('days_unpaid'))),
        totalPendingReview: pendingRows.reduce((total, value) => total + value, 0),
        staffPendingReview: pendingRows.filter(Boolean).length,
        totalOvertimeMinutes,
        totalOvertime: totalOvertimeMinutes / 60,
        staffWithOvertime: safeRows.filter(row => reportOvertimeMinutes(row) > 0).length,
        totalTasksAssigned,
        totalTasksDone,
        totalTasksOverdue: taskSum('tasks_overdue'),
        attendanceRate: totalDue ? Math.round(totalPlannedWorked / totalDue * 100) : null,
        taskDoneRate: taskAvailable && totalTasksAssigned
            ? Math.round(totalTasksDone / totalTasksAssigned * 100) : null,
        taskAvailable
    };
}

function reportOvertimeMinutes(row = {}) {
    return row.total_overtime_minutes == null
        ? Math.round(reportMetricNumber(row.total_overtime_hours) * 60)
        : reportMetricNumber(row.total_overtime_minutes);
}

// N-06: /report/monthly returns `comparison` ({ window, current, previous, change }) or null.
function reportComparisonFromResponse(data) {
    const comparison = data?.comparison;
    return comparison && typeof comparison === 'object' && comparison.change && typeof comparison.change === 'object'
        ? comparison : null;
}

// Month-over-month deltas only where the metric means the same in both windows.
const REPORT_HERO_METRICS = [
    { key: 'scheduled_to_date', id: 'reportHeroAttendance', change: 'days_scheduled' },
    { key: 'planned_worked', id: 'reportHeroWorked', change: 'planned_worked' },
    { key: 'absent', id: 'reportHeroAbsent', change: 'absent' },
    { key: 'late', id: 'reportHeroLate', change: 'late_count' },
    { key: 'unclosed', id: 'reportHeroReview', change: null },
    { key: 'excused', id: 'reportHeroExcused', change: null }
];

function renderReportMetricDelta(id, percent, comparison = null) {
    const strong = document.getElementById(id);
    const chip = strong?.closest('.hr-reports-metric-chip');
    chip?.querySelector('.hr-reports-metric-delta')?.remove();
    const change = Number(percent);
    if (!chip || percent == null || !Number.isFinite(change)) return;
    const rounded = Math.round(change);
    const previousMonth = /^\d{4}-(\d{2})/.exec(String(comparison?.previous?.dateFrom || ''));
    const scope = previousMonth ? `проти ${MONTHS_UK[Number(previousMonth[1]) - 1]}` : 'проти минулого місяця';
    const delta = document.createElement('span');
    delta.className = `hr-reports-metric-delta ${rounded > 0 ? 'is-up' : rounded < 0 ? 'is-down' : 'is-flat'}`;
    delta.textContent = rounded === 0 ? `без змін ${scope}` : `${rounded > 0 ? '↑ +' : '↓ −'}${Math.abs(rounded)}% ${scope}`;
    const previous = comparison?.previous;
    if (previous?.dateFrom && previous?.dateTo) delta.title = `${comparison.window === 'month_to_date' ? 'Ті самі дні' : 'Порівняння'}: ${formatReportDate(previous.dateFrom)} – ${formatReportDate(previous.dateTo)}`;
    strong.after(delta);
}

function setReportHeroInteractive(enabled) {
    document.querySelectorAll('#tab-reports [data-report-metric]').forEach(button => {
        button.disabled = !enabled;
    });
    document.querySelector('#tab-reports .hr-reports-hero-metrics')?.setAttribute('aria-busy', String(reportState.loadState === 'loading'));
}

function reportPeopleCount(count) {
    return `${count} ${reportPlural(count, 'працівника', 'працівників', 'працівників')}`;
}

function updateReportHeaderMetrics(metrics = {}) {
    const scheduled = reportMetricNumber(metrics.totalScheduled);
    const ahead = reportMetricNumber(metrics.totalAhead);
    const due = reportMetricNumber(metrics.totalDue);
    const plannedWorked = reportMetricNumber(metrics.totalPlannedWorked);
    const late = reportMetricNumber(metrics.totalLate);
    const lateCard = reportMetricNumber(metrics.totalLateCard);
    const absent = reportMetricNumber(metrics.totalAbsent);
    const absentMarked = reportMetricNumber(metrics.totalAbsentMarked);
    const unclosed = reportMetricNumber(metrics.totalUnclosed);
    const excused = reportMetricNumber(metrics.totalExcused);
    setReportHeaderMetricText('reportHeroAttendance', scheduled);
    setReportHeaderMetricText('reportHeroAttendanceMeta', scheduled || ahead
        ? `до сьогодні${ahead ? ` · ще ${ahead} попереду` : ''}` : 'Немає змін у періоді');
    setReportHeaderMetricText('reportHeroWorked', plannedWorked);
    setReportHeaderMetricText('reportHeroWorkedMeta', due
        ? `${plannedWorked} з ${due} за графіком (${Math.round(plannedWorked / due * 100)}%)`
        : 'Жодна зміна ще не почалась');
    setReportHeaderMetricText('reportHeroAbsent', absent);
    setReportHeaderMetricText('reportHeroAbsentMeta', absent
        ? (absentMarked ? `з них позначено вручну: ${absentMarked}` : 'минулі зміни без приходу')
        : 'Усі вийшли на зміни');
    setReportHeaderMetricText('reportHeroLate', late);
    setReportHeaderMetricText('reportHeroLateMeta', [
        late ? `у середньому ${formatReportDuration(metrics.avgLateMinutes)}` : 'Без запізнень',
        lateCard ? `ще ${lateCard} без графіка` : ''
    ].filter(Boolean).join(' · '));
    setReportHeaderMetricText('reportHeroReview', unclosed);
    setReportHeaderMetricText('reportHeroReviewMeta', unclosed
        ? `години невідомі · у ${reportPeopleCount(reportMetricNumber(metrics.staffUnclosed))}`
        : 'Усі зміни закрито');
    setReportHeaderMetricText('reportHeroExcused', excused);
    const excusedParts = [
        [metrics.totalSick, 'хвороба'], [metrics.totalVacation, 'відпустка'],
        [metrics.totalDayOff, 'вихідний'], [metrics.totalUnpaid, 'за свій рахунок']
    ].filter(([value]) => reportMetricNumber(value) > 0).map(([value, label]) => `${label} ${reportMetricNumber(value)}`);
    setReportHeaderMetricText('reportHeroExcusedMeta', excused
        ? (excusedParts.join(' · ') || 'хвороба, відпустка, вихідні') : 'Немає поважних відсутностей');
    document.querySelector('#tab-reports .hr-reports-metric-chip--review')
        ?.classList.toggle('has-pending', unclosed > 0);
    const comparison = reportPeriodMode === 'month' ? reportComparison : null;
    for (const item of REPORT_HERO_METRICS) {
        renderReportMetricDelta(item.id, item.change ? comparison?.change?.[item.change] : null, comparison);
    }
}

const REPORT_DETAIL_LABELS = {
    scheduled: 'Зміни за графіком', scheduled_to_date: 'Зміни за графіком до сьогодні',
    planned_worked: 'Відпрацьовано за графіком',
    unplanned_worked: 'Відмітки без зміни в графіку', late: 'Запізнення за графіком',
    late_profession_card: 'Запізнення без графіка (план з картки посади)',
    early_leave: 'Ранні виходи', absent: 'Не вийшли',
    unclosed: 'Не закрито — немає часу виходу', excused: 'Поважні причини',
    overtime: 'Понаднормовий час', plan_warning: 'Відмітки без графіка',
    pending_review: 'Чекають звірки', sick: 'Хвороба', vacation: 'Відпустка',
    tasks_assigned: 'Призначені задачі', tasks_done: 'Виконані задачі',
    tasks_overdue: 'Прострочені задачі'
};

function reportSortValue(row, key) {
    if (key === 'total_overtime_minutes') return reportOvertimeMinutes(row);
    if (key === 'pending_review_count') return reportPendingReviewCount(row);
    if (key === 'plan_warning_count') return reportPlanWarningCount(row);
    if (key === 'report_flags') return reportFlagCount(row);
    if (key === 'days_scheduled_to_date' || key === 'days_scheduled') return reportScheduledToDate(row);
    if (key === 'planned_worked_to_date') return reportPlannedWorkedToDate(row);
    if (key === 'days_absent') return reportNotArrivedCount(row);
    if (key === 'late_count') return reportLateScheduleCount(row);
    if (key === 'unclosed_count') return reportUnclosedCount(row);
    if (key === 'total_worked_hours') return reportWorkedHoursKnown(row) ? reportMetricNumber(row.total_worked_hours) : -1;
    if (key.startsWith('task_')) return row.task_kpi?.[key.slice(5)];
    return row[key];
}

function reportSearchRows() {
    const query = normalizeSearchText(document.getElementById('reportSearch')?.value || '');
    return reportRows.filter(row => !query || normalizeSearchText(
        `${row.staff_name || ''} ${row.role_type || ''} ${row.role_type ? professionTitle(row.role_type) : ''}`).includes(query));
}

function reportVisibleRows() {
    return reportFilteredRows({ includeIdle: reportShowIdle });
}

function reportFilteredRows({ includeIdle = false } = {}) {
    const query = (document.getElementById('reportSearch')?.value || '').trim();
    // A search always finds the person, even one without shifts in the period.
    const rows = reportSearchRows().filter(row => includeIdle || query || reportRowHasActivity(row));
    const { key, direction } = reportSort;
    return rows.sort((left, right) => {
        const a = reportSortValue(left, key), b = reportSortValue(right, key);
        const comparison = typeof a === 'string' || typeof b === 'string'
            ? String(a || '').localeCompare(String(b || ''), 'uk')
            : reportMetricNumber(a) - reportMetricNumber(b);
        return direction * comparison || String(left.staff_name || '').localeCompare(String(right.staff_name || ''), 'uk');
    });
}

function reportDetailButton(key, value, staffId = null, suffix = '') {
    if (value === null || value === undefined) return '—';
    const staffAttribute = staffId == null ? '' : ` data-staff-id="${escapeHtml(String(staffId))}"`;
    return `<button type="button" class="hr-report-detail-trigger" data-report-detail="${key}"${staffAttribute}
        aria-label="${escapeHtml(REPORT_DETAIL_LABELS[key])}: ${escapeHtml(String(value))}">${escapeHtml(String(value))}${suffix}</button>`;
}

function reportSortHeading(key, label) {
    const active = reportSort.key === key;
    return `<th scope="col" aria-sort="${active ? (reportSort.direction > 0 ? 'ascending' : 'descending') : 'none'}">
        <button type="button" data-report-sort="${key}">${label}${active ? (reportSort.direction > 0 ? ' ↑' : ' ↓') : ''}</button></th>`;
}

function resetReportHero(message) {
    for (const item of REPORT_HERO_METRICS) {
        setReportHeaderMetricText(item.id, '—');
        renderReportMetricDelta(item.id, null);
    }
    setReportHeaderMetricText('reportHeroAttendanceMeta', message);
    for (const id of ['reportHeroWorkedMeta', 'reportHeroLateMeta', 'reportHeroAbsentMeta', 'reportHeroReviewMeta', 'reportHeroExcusedMeta'])
        setReportHeaderMetricText(id, ' ');
    document.querySelector('#tab-reports .hr-reports-metric-chip--review')?.classList.remove('has-pending');
}

function setReportPrintAvailability(enabled) {
    const button = document.getElementById('reportPrint');
    if (button) button.disabled = !enabled;
}

function renderReportsLoading(periodLabel = '') {
    reportRows = [];
    closeReportDetails();
    resetReportHero('Рахуємо звіт…');
    setReportHeroInteractive(false);
    setReportPrintAvailability(false);
    const label = /^\d{4}-\d{2}$/.test(periodLabel) ? formatReportMonthLabel(periodLabel) : periodLabel;
    const summary = document.getElementById('reportSummary');
    const head = document.getElementById('reportHead');
    const body = document.getElementById('reportBody');
    document.getElementById('tab-reports')?.classList.add('is-report-loading');
    if (summary) summary.innerHTML = `<p class="hr-report-state" role="status">Рахуємо звіт${label ? ` · ${escapeHtml(label)}` : ''}…</p>`;
    if (head) head.innerHTML = '';
    if (body) {
        const bar = '<span class="hr-report-skeleton" aria-hidden="true"></span>';
        body.innerHTML = `<tr class="hr-report-skeleton-row"><td colspan="${REPORT_TABLE_COLUMNS}">Завантаження звіту…${bar}</td></tr>`
            + Array.from({ length: 4 }, () => `<tr class="hr-report-skeleton-row" aria-hidden="true"><td colspan="${REPORT_TABLE_COLUMNS}">${bar}</td></tr>`).join('');
    }
}

function renderReportsUnavailable(message = 'Звіт недоступний для цього періоду', { retry = false } = {}) {
    reportRows = [];
    closeReportDetails();
    resetReportHero(message);
    setReportHeroInteractive(false);
    setReportPrintAvailability(false);
    document.getElementById('tab-reports')?.classList.remove('is-report-loading');
    const summary = document.getElementById('reportSummary');
    const head = document.getElementById('reportHead');
    const body = document.getElementById('reportBody');
    if (summary) {
        summary.innerHTML = `<div class="hr-report-state hr-report-state--error" role="${retry ? 'alert' : 'status'}"><span>${escapeHtml(message)}</span>${retry ? '<button type="button" class="btn-page-secondary" data-report-retry>Повторити</button>' : ''}</div>`;
        summary.querySelector('[data-report-retry]')?.addEventListener('click', () => void loadReports());
    }
    if (head) head.innerHTML = '';
    if (body) body.innerHTML = `<tr><td colspan="${REPORT_TABLE_COLUMNS}">${escapeHtml(message)}</td></tr>`;
}

function formatReportDuration(value) {
    const minutes = Math.round(reportMetricNumber(value));
    if (minutes <= 0) return '—';
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return hours ? `${hours} год ${rest} хв` : `${rest} хв`;
}

function reportPersonActions(staffId) {
    const actions = [];
    if (canUseHrCapability('hr.schedule.view') && typeof openTodayStaffSchedule === 'function')
        actions.push(['schedule', 'Графік працівника']);
    if (canUseHrCapability('hr.staff.view') && typeof openStaffEdit === 'function')
        actions.push(['card', 'Картка працівника']);
    return Number.isInteger(Number(staffId)) && Number(staffId) > 0 ? actions : [];
}

function renderReportPersonCell(row, pendingCount, substitutionCount) {
    const staffId = row.staff_id;
    const name = escapeHtml(row.staff_name || 'Без імені');
    const actions = reportPersonActions(staffId);
    const panelId = `reportPersonActions-${escapeHtml(String(staffId))}`;
    const nameHtml = actions.length
        ? `<button type="button" class="hr-report-person-toggle" data-report-person-toggle aria-expanded="false" aria-controls="${panelId}">${name}<span class="hr-report-person-caret" aria-hidden="true">▾</span></button>
            <span class="hr-report-person-actions" id="${panelId}" hidden>${actions.map(([action, label]) =>
                `<button type="button" data-report-person-action="${action}" data-staff-id="${escapeHtml(String(staffId))}">${label}</button>`).join('')}</span>`
        : `<span class="hr-report-person-name">${name}</span>`;
    const tags = [
        pendingCount ? `<button type="button" class="hr-report-tag hr-report-tag--review" data-report-detail="pending_review" data-staff-id="${escapeHtml(String(staffId))}" aria-label="Чекають звірки: ${pendingCount}">Чекають звірки: ${pendingCount}</button>` : '',
        substitutionCount ? `<span class="hr-report-tag hr-report-tag--substitution">${substitutionCount} ${reportPlural(substitutionCount, 'підміна', 'підміни', 'підмін')}</span>` : ''
    ].filter(Boolean).join('');
    return `<th scope="row" class="hr-report-person">${nameHtml}${row.role_type ? `<small class="hr-report-staff-role">${escapeHtml(professionTitle(row.role_type))}</small>` : ''}${tags ? `<span class="hr-report-tags">${tags}</span>` : ''}</th>`;
}

function renderReportSummary(visibleCount, metrics) {
    const summary = document.getElementById('reportSummary');
    if (!summary) return;
    const total = reportRows.length;
    const query = (document.getElementById('reportSearch')?.value || '').trim();
    const idle = reportMetricNumber(metrics.idleCount);
    const shown = query
        ? `Показано ${visibleCount} з ${total} ${reportPlural(total, 'працівника', 'працівників', 'працівників')}`
        : `${visibleCount} ${reportPlural(visibleCount, 'працівник', 'працівники', 'працівників')} зі змінами або відмітками`;
    const idleToggle = !query && idle > 0
        ? `<button type="button" class="hr-report-idle-toggle" data-report-toggle-idle aria-pressed="${reportShowIdle}">${reportShowIdle
            ? `Сховати людей без змін (${idle})` : `Показати людей без змін (${idle})`}</button>` : '';
    const parts = [`<div class="hr-report-shown-row"><p class="hr-report-shown" id="reportShownCount">${escapeHtml(shown)}</p>${idleToggle}</div>`];
    const unclosed = reportMetricNumber(metrics.totalUnclosed);
    if (unclosed > 0) {
        // R-2: zero hours are unknown, not a fact; lead to the place that closes them.
        const toToday = canViewHrTab('today')
            ? '<button type="button" class="btn-page-primary" data-report-open-today>Закрити на «Сьогодні»</button>' : '';
        parts.push(`<div class="hr-report-notice hr-report-notice--review" role="status">
            <span><strong>${unclosed} ${reportPlural(unclosed, 'зміну', 'зміни', 'змін')} не закрито — години невідомі.</strong>
            Поки немає часу виходу, «відпрацьовано» і «понаднормово» рахувати не з чого.</span>
            <span class="hr-report-notice-actions"><button type="button" class="btn-page-secondary" data-report-detail="unclosed">Показати дати</button>${toToday}</span></div>`);
    }
    if (reportSubstitutionState.status === 'ready') {
        const count = reportSubstitutionState.rows.filter(item => item.state !== 'cancelled').length;
        if (count > 0) parts.push(`<p class="hr-report-substitution-count">Підміни за період: <strong>${count}</strong></p>`);
    }
    summary.innerHTML = parts.join('');
}

function reportFlagButton(key, count, label, tone, staffId) {
    if (!count) return '';
    return `<button type="button" class="hr-report-flag hr-report-flag--${tone}" data-report-detail="${key}" data-staff-id="${escapeHtml(String(staffId))}"
        aria-label="${escapeHtml(REPORT_DETAIL_LABELS[key])}: ${count}">${escapeHtml(label)} ${count}</button>`;
}

// R-6 «Що звірити»: one place for everything the admin should check for this person.
function renderReportFlags(row) {
    const staffId = row.staff_id;
    const unclosedKey = row.attendance_details?.unclosed ? 'unclosed' : 'pending_review';
    const excusedKey = row.attendance_details?.excused ? 'excused' : 'sick';
    const flags = [
        reportFlagButton('absent', reportNotArrivedCount(row), 'невихід', 'absent', staffId),
        reportFlagButton('late', reportLateScheduleCount(row), 'запізн.', 'late', staffId),
        reportFlagButton(unclosedKey, reportUnclosedCount(row), 'не закрито', 'unclosed', staffId),
        reportFlagButton('plan_warning', reportPlanWarningCount(row), 'без графіка', 'plan', staffId),
        reportFlagButton('early_leave', reportMetricNumber(row.days_early_leave), 'ранній вихід', 'late', staffId),
        reportFlagButton(excusedKey, reportExcusedCount(row), 'поважні', 'excused', staffId)
    ].filter(Boolean);
    return flags.length ? `<span class="hr-report-flags">${flags.join('')}</span>`
        : '<span class="hr-report-flag-none" aria-label="Нічого звіряти">—</span>';
}

function renderReportHoursCell(row, staffId) {
    const plannedMinutes = reportPlannedMinutes(row);
    const overtimeMinutes = reportOvertimeMinutes(row);
    const unclosed = reportUnclosedCount(row);
    if (!reportWorkedHoursKnown(row)) {
        const known = reportMetricNumber(row.total_worked_hours);
        return `<span class="hr-report-hours"><span title="Години невідомі: є незакриті зміни" aria-label="Години невідомі">—</span></span>`
            + `<small class="hr-report-cell-line hr-report-cell-warning">невідомо: не закрито ${unclosed}</small>`
            + (known > 0 ? `<small class="hr-report-cell-line">закриті зміни: ${formatReportHours(known)} год</small>` : '');
    }
    return `<span class="hr-report-hours"><span>${formatReportHours(row.total_worked_hours)} год</span>`
        + (plannedMinutes ? `<small> / план ${formatReportHours(Math.round(plannedMinutes / 6) / 10)} год</small>` : '')
        + '</span>'
        + (overtimeMinutes ? `<small class="hr-report-cell-line">понаднормово: ${reportDetailButton('overtime', `${formatReportHours(overtimeMinutes / 60)} год`, staffId)}</small>` : '');
}

function renderReportRows() {
    const rows = reportVisibleRows();
    const metrics = reportHeaderMetricsFromRows(reportRows);
    updateReportHeaderMetrics(metrics);
    renderReportSummary(rows.length, metrics);
    const substitutionCounts = reportSubstitutionCounts();
    const headings = [
        ['staff_name', 'Людина'], ['days_scheduled_to_date', 'Змін за графіком'],
        ['planned_worked_to_date', 'Відпрацьовано'], ['report_flags', 'Що звірити'], ['total_worked_hours', 'Години']
    ];
    document.getElementById('reportHead').innerHTML = `<tr>${headings.map(([key, label]) => reportSortHeading(key, label)).join('')}</tr>`;
    const sortSelect = document.getElementById('reportSortSelect');
    if (sortSelect) {
        const value = `${reportSort.key}:${reportSort.direction}`;
        if ([...sortSelect.options].some(option => option.value === value)) sortSelect.value = value;
    }
    const scheduledKey = reportRows.some(row => row.days_scheduled_to_date != null) ? 'scheduled_to_date' : 'scheduled';
    document.getElementById('reportBody').innerHTML = rows.length ? rows.map(row => {
        const staffId = row.staff_id;
        const scheduled = reportScheduledToDate(row);
        const ahead = reportScheduledAhead(row);
        const due = reportScheduledDue(row);
        const plannedWorked = reportPlannedWorkedToDate(row);
        const unclosed = reportUnclosedCount(row);
        const rate = due ? ` <small>(${Math.round(plannedWorked / due * 100)}%)</small>` : '';
        const unplanned = reportMetricNumber(row.unplanned_worked_count);
        return `<tr data-report-staff-id="${escapeHtml(String(staffId ?? ''))}"${unclosed ? ' class="has-pending-review"' : ''}>
            ${renderReportPersonCell(row, 0, substitutionCounts.get(String(staffId)) || 0)}
            <td class="num" data-label="Змін за графіком">${reportDetailButton(scheduledKey, scheduled, staffId)}<small class="hr-report-cell-line">${ahead
                ? `до сьогодні · ще ${ahead} попереду` : 'до сьогодні'}</small></td>
            <td class="num" data-label="Відпрацьовано">${reportDetailButton('planned_worked', plannedWorked, staffId)}${due ? ` з ${due}` : ''}${rate}${unplanned
                ? `<small class="hr-report-cell-line">поза графіком: ${reportDetailButton('unplanned_worked', unplanned, staffId)}</small>` : ''}</td>
            <td class="hr-report-flags-cell" data-label="Що звірити">${renderReportFlags(row)}</td>
            <td class="num" data-label="Години">${renderReportHoursCell(row, staffId)}</td>
        </tr>`;
    }).join('') : `<tr><td colspan="${REPORT_TABLE_COLUMNS}">${(document.getElementById('reportSearch')?.value || '').trim()
        ? 'За цим пошуком працівників немає.' : 'У цьому періоді немає змін і відміток.'}</td></tr>`;
    renderReportTasks();
}

// R-7: tasks are a separate, collapsed section under the attendance table.
function renderReportTasks() {
    const section = document.getElementById('reportTasksSection');
    const body = document.getElementById('reportTasksBody');
    if (!section || !body) return;
    const rows = reportSearchRows().filter(row => row.task_data_status !== 'unavailable' && row.task_kpi != null)
        .sort((left, right) => String(left.staff_name || '').localeCompare(String(right.staff_name || ''), 'uk'));
    section.hidden = rows.length === 0;
    if (!rows.length) {
        body.innerHTML = '';
        return;
    }
    const sum = key => rows.reduce((total, row) => total + reportMetricNumber(row.task_kpi?.[key]), 0);
    const meta = document.getElementById('reportTasksMeta');
    if (meta) meta.textContent = `${sum('tasks_assigned')} призначено · ${sum('tasks_done')} виконано · ${formatReportOverdueTasks(sum('tasks_overdue'))}`;
    body.innerHTML = rows.map(row => {
        const staffId = row.staff_id;
        const task = `${reportDetailButton('tasks_done', row.task_kpi.tasks_done || 0, staffId)} / ${reportDetailButton('tasks_assigned', row.task_kpi.tasks_assigned || 0, staffId)}`
            + (row.task_kpi.tasks_assigned ? ` <small>(${reportMetricNumber(row.task_completion_rate)}%)</small>` : '');
        const overdue = row.task_kpi.tasks_overdue ? reportDetailButton('tasks_overdue', row.task_kpi.tasks_overdue, staffId) : '—';
        return `<tr><th scope="row" class="hr-report-person"><span class="hr-report-person-name">${escapeHtml(row.staff_name || 'Без імені')}</span></th>
            <td class="num" data-label="Виконано / призначено">${task}</td><td class="num" data-label="Прострочено">${overdue}</td></tr>`;
    }).join('');
}

function reportClock(value) {
    if (!value) return '—';
    if (/^\d{2}:\d{2}/.test(String(value))) return String(value).slice(0, 5);
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : new Intl.DateTimeFormat('uk-UA', {
        timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit'
    }).format(date);
}

function reportDetailItems(key, rows) {
    return rows.flatMap(row => {
        const taskDetail = key.startsWith('tasks_');
        const today = reportServerToday || reportKyivToday();
        const details = row.attendance_details || {};
        const entries = key === 'pending_review' ? reportPendingReviewItems(row)
            : key === 'sick' || key === 'vacation' ? reportLeaveItems(row, key)
                : key === 'scheduled_to_date' ? (Array.isArray(details.scheduled) ? details.scheduled : [])
                    .filter(item => String(item?.date || '').slice(0, 10) <= today)
                    : key === 'excused' && !Array.isArray(details.excused)
                        ? [...reportLeaveItems(row, 'sick'), ...reportLeaveItems(row, 'vacation')]
                        : key === 'unclosed' && !Array.isArray(details.unclosed) ? reportPendingReviewItems(row)
                            : taskDetail ? row.task_kpi?.[`${key}_details`]
                                : details[key];
        const overdue = row.task_kpi?.tasks_overdue_details;
        return (Array.isArray(entries) ? entries : []).map(item => ({ ...item, staff_name: row.staff_name,
            ...(taskDetail ? { report_overdue: Array.isArray(overdue)
                ? overdue.some(task => String(task.id) === String(item.id)) : null } : {}) }));
    });
}

function reportTaskDetailInfo(item) {
    const statuses = {
        todo: 'До виконання', in_progress: 'У роботі', waiting: 'В очікуванні',
        scheduled: 'Заплановано', done: 'Виконано', archived: 'Архівовано', cancelled: 'Скасовано'
    };
    const sources = { manual: 'Вручну', auto: 'Автоматично', automation: 'Автоматично',
        booking: 'Бронювання', recurring: 'Повторювана', kpi: 'Показники' };
    const status = String(item.status || '').trim().toLowerCase();
    const source = String(item.source_type || '').trim().toLowerCase();
    const statusLabel = Object.hasOwn(statuses, status) ? statuses[status] : status ? 'Невідомий статус' : 'Не вказано';
    const sourceLabel = Object.hasOwn(sources, source) ? sources[source] : source ? 'Інше джерело' : 'Не вказано';
    return [`Статус: ${statusLabel}`, `Джерело: ${sourceLabel}`,
        `Дедлайн: ${item.deadline ? formatReportDate(item.deadline) : '—'}`,
        `Виконано: ${item.completed_at ? formatReportDate(item.completed_at) : '—'}`,
        `Прострочення: ${item.report_overdue === true ? 'Так' : item.report_overdue === false ? 'Ні' : 'Немає даних'}`
    ].join(' · ');
}

const REPORT_ATTENDANCE_STATE_LABELS = {
    planned: 'Попереду', expected: 'Очікується', absent: 'Не вийшов(-ла)', excused: 'Поважна причина',
    on_shift: 'На зміні', unclosed: 'Вихід не відмічено', left: 'Відпрацьовано'
};
const REPORT_EXCUSED_STATUS_LABELS = {
    sick: 'Хвороба', vacation: 'Відпустка', day_off: 'Вихідний', dayoff: 'Вихідний',
    unpaid: 'За свій рахунок', excused: 'Поважна причина'
};

// R-11: «Прихід 12:58 · вихід не відмічено» instead of «Факт 12:58–—».
function reportAttendanceFact(item) {
    if (item.clock_in) {
        const exit = item.clock_out && item.worked_minutes_known !== false
            ? `вихід ${reportClock(item.clock_out)}` : 'вихід не відмічено';
        return `Прихід ${reportClock(item.clock_in)} · ${exit}`;
    }
    if (item.status === 'absent' || item.status === 'no_show') return 'Позначено: не вийшов(-ла)';
    if (REPORT_EXCUSED_STATUS_LABELS[item.status]) return REPORT_EXCUSED_STATUS_LABELS[item.status];
    if (REPORT_ATTENDANCE_STATE_LABELS[item.attendance_state]) return REPORT_ATTENDANCE_STATE_LABELS[item.attendance_state];
    return 'Без відмітки';
}

function reportAttendanceDetailInfo(key, item) {
    return [item.planned_start ? `План ${reportClock(item.planned_start)}–${reportClock(item.planned_end)}` : '',
        reportAttendanceFact(item),
        item.status === 'manual_review' ? 'чекає звірки' : '',
        key.startsWith('late') ? `Запізнення ${hrLatenessText(item.late_minutes) || '—'}` : '',
        key === 'early_leave' ? `Ранній вихід ${formatReportDuration(item.early_leave_minutes)}` : '',
        key === 'overtime' ? `Понаднормово ${formatReportDuration(item.overtime_minutes)}` : '',
        key === 'plan_warning' ? (item.plan_source === 'profession_card' ? 'План із картки посади' : 'Без плану') : ''
    ].filter(Boolean).join(' · ');
}

function reportDetailsDialog() {
    return document.getElementById('reportDetailsDialog');
}

function isReportDetailsOpen() {
    return reportDetailsDialog()?.hasAttribute('open') === true;
}

function restoreReportDetailsFocus() {
    const opener = reportDetailsOpener;
    reportDetailsOpener = null;
    if (opener?.isConnected && typeof opener.focus === 'function') opener.focus({ preventScroll: true });
}

function closeReportDetails() {
    const dialog = reportDetailsDialog();
    if (!dialog || !dialog.hasAttribute('open')) return;
    if (typeof dialog.close === 'function') {
        dialog.close();
        return;
    }
    dialog.removeAttribute('open');
    restoreReportDetailsFocus();
}

function openReportDetails(key, staffId, opener) {
    // Period KPIs cover everyone in the search (also people hidden as «без змін»).
    const selectedRows = staffId == null ? reportFilteredRows({ includeIdle: true })
        : reportRows.filter(row => String(row.staff_id) === String(staffId));
    const items = reportDetailItems(key, selectedRows);
    const dialog = reportDetailsDialog();
    if (!dialog) return;
    reportDetailsOpener = opener;
    const monthLabel = reportState.periodLabel || formatReportMonthLabel(document.getElementById('reportMonth')?.value || '');
    const who = selectedRows.length === 1 ? selectedRows[0].staff_name
        : `${selectedRows.length} ${reportPlural(selectedRows.length, 'працівник', 'працівники', 'працівників')}`;
    document.getElementById('reportDetailsTitle').textContent = REPORT_DETAIL_LABELS[key] || 'Деталі';
    document.getElementById('reportDetailsSubtitle').textContent = [who, monthLabel].filter(Boolean).join(' · ');
    const taskDetail = key.startsWith('tasks_');
    const canReconcile = key === 'pending_review' && canViewHrTab('today');
    document.getElementById('reportDetailsBody').innerHTML = items.length ? `<ul class="hr-report-details-list">${items.map(item => {
        const headline = taskDetail ? item.title || `Задача #${item.id}` : formatReportDate(item.date);
        const info = taskDetail ? reportTaskDetailInfo(item) : reportAttendanceDetailInfo(key, item);
        const action = canReconcile && item.date
            ? `<button type="button" class="btn-page-secondary hr-report-reconcile" data-report-reconcile="${escapeHtml(String(item.date).slice(0, 10))}">Звірити</button>` : '';
        return `<li><strong>${escapeHtml(headline)}</strong><span>${escapeHtml(item.staff_name || '')}</span><small>${escapeHtml(info)}</small>${action}</li>`;
    }).join('')}</ul>` : '<p>Для цього показника записів немає.</p>';
    if (typeof dialog.showModal === 'function') {
        if (!dialog.open) dialog.showModal();
    } else {
        dialog.setAttribute('open', '');
        document.getElementById('reportDetailsClose')?.focus();
    }
    document.getElementById('reportDetailsBody').scrollTop = 0;
}

async function openReportReconciliation(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || !canViewHrTab('today')) return;
    closeReportDetails();
    // Opens «Сьогодні» in review mode on the selected date through its own filter state.
    todayFilters = { ...todayFilters, reviewOnly: true };
    todayReviewDate = date >= reportKyivToday() ? '' : date;
    await activateHrTab('today', { updateHash: true });
}

async function loadReportSubstitutions(period) {
    const seq = ++reportSubstitutionSeq;
    const api = window.StaffSubstitution;
    if (!api?.listForPeriod || !api.available?.()) {
        reportSubstitutionState = { month: period.key, status: 'unavailable', rows: [] };
        return;
    }
    reportSubstitutionState = { month: period.key, status: 'loading', rows: [] };
    const rows = await api.listForPeriod(period.from, period.to).catch(() => null);
    if (seq !== reportSubstitutionSeq || reportState.periodKey !== period.key) return;
    reportSubstitutionState = Array.isArray(rows)
        ? { month: period.key, status: 'ready', rows } : { month: period.key, status: 'unavailable', rows: [] };
    if (reportState.loadState === 'ready' || reportState.loadState === 'empty') renderReportRows();
}

function toggleReportPersonActions(toggle) {
    const panel = document.getElementById(toggle.getAttribute('aria-controls'));
    if (!panel) return;
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    document.querySelectorAll('#reportBody [data-report-person-toggle][aria-expanded="true"]').forEach(other => {
        if (other === toggle) return;
        other.setAttribute('aria-expanded', 'false');
        const otherPanel = document.getElementById(other.getAttribute('aria-controls'));
        if (otherPanel) otherPanel.hidden = true;
    });
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (open) panel.querySelector('button')?.focus();
}

function runReportPersonAction(action, staffId) {
    const id = Number(staffId);
    if (!Number.isInteger(id) || id <= 0) return;
    if (action === 'schedule' && canUseHrCapability('hr.schedule.view')) void openTodayStaffSchedule(id);
    if (action === 'card' && canUseHrCapability('hr.staff.view')) openStaffEdit(id);
}

function printReport() {
    if (reportState.loadState !== 'ready' && reportState.loadState !== 'empty') return;
    closeReportDetails();
    document.body.classList.add('hr-report-printing');
    const cleanup = () => document.body.classList.remove('hr-report-printing');
    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
    setTimeout(cleanup, 1000);
}

function bindReportControls() {
    const root = document.getElementById('tab-reports');
    if (!root || root.dataset.reportControlsBound === 'true') return;
    root.dataset.reportControlsBound = 'true';
    root.addEventListener('click', event => {
        const sort = event.target.closest('[data-report-sort]');
        if (sort && root.contains(sort)) {
            const key = sort.dataset.reportSort;
            reportSort = { key, direction: reportSort.key === key ? -reportSort.direction : 1 };
            renderReportRows();
            root.querySelector(`[data-report-sort="${key}"]`)?.focus();
            return;
        }
        const reconcile = event.target.closest('[data-report-reconcile]');
        if (reconcile && root.contains(reconcile)) {
            void openReportReconciliation(reconcile.dataset.reportReconcile);
            return;
        }
        const personToggle = event.target.closest('[data-report-person-toggle]');
        if (personToggle && root.contains(personToggle)) {
            toggleReportPersonActions(personToggle);
            return;
        }
        const personAction = event.target.closest('[data-report-person-action]');
        if (personAction && root.contains(personAction)) {
            runReportPersonAction(personAction.dataset.reportPersonAction, personAction.dataset.staffId);
            return;
        }
        const period = event.target.closest('[data-report-period]');
        if (period && root.contains(period)) {
            selectReportPeriod(period.dataset.reportPeriod);
            return;
        }
        if (event.target.closest('#reportCustomApply')) {
            applyReportCustomRange();
            return;
        }
        if (event.target.closest('[data-report-toggle-idle]')) {
            reportShowIdle = !reportShowIdle;
            renderReportRows();
            root.querySelector('[data-report-toggle-idle]')?.focus();
            return;
        }
        if (event.target.closest('[data-report-open-today]')) {
            if (canViewHrTab('today')) {
                closeReportDetails();
                void activateHrTab('today', { updateHash: true });
            }
            return;
        }
        const metric = event.target.closest('[data-report-metric]');
        if (metric && root.contains(metric)) {
            if (!metric.disabled) openReportDetails(metric.dataset.reportMetric, null, metric);
            return;
        }
        const detail = event.target.closest('[data-report-detail]');
        if (detail && root.contains(detail)) openReportDetails(detail.dataset.reportDetail, detail.dataset.staffId, detail);
    });
    root.querySelector('#reportSearch')?.addEventListener('input', () => {
        if (reportState.loadState === 'ready' || reportState.loadState === 'empty') renderReportRows();
    });
    root.querySelector('#reportSortSelect')?.addEventListener('change', event => {
        const [key, direction] = String(event.target.value || '').split(':');
        if (!key) return;
        reportSort = { key, direction: Number(direction) < 0 ? -1 : 1 };
        if (reportState.loadState === 'ready' || reportState.loadState === 'empty') renderReportRows();
    });
    root.querySelector('#reportPrint')?.addEventListener('click', printReport);
    for (const id of ['reportFrom', 'reportTo']) {
        root.querySelector(`#${id}`)?.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                applyReportCustomRange();
            }
        });
    }
    const dialog = root.querySelector('#reportDetailsDialog');
    root.querySelector('#reportDetailsClose')?.addEventListener('click', closeReportDetails);
    dialog?.addEventListener('close', restoreReportDetailsFocus);
    dialog?.addEventListener('click', event => {
        if (event.target === dialog) closeReportDetails();
    });
    dialog?.addEventListener('keydown', event => {
        if (event.key === 'Escape' && typeof dialog.showModal !== 'function') {
            event.preventDefault();
            closeReportDetails();
        }
    });
    root.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        const panel = event.target.closest?.('.hr-report-person-actions');
        const toggle = panel ? root.querySelector(`[aria-controls="${panel.id}"]`) : null;
        if (toggle) {
            toggleReportPersonActions(toggle);
            toggle.focus();
        }
    });
}

function bindReportTableExport(reportExport) {
    const button = document.getElementById('reportExportTable');
    if (!button || !reportExport) return;
    const sync = () => {
        button.hidden = reportExport.hidden;
        button.disabled = reportExport.disabled;
        button.setAttribute('aria-disabled', reportExport.disabled ? 'true' : 'false');
        button.title = reportExport.title;
    };
    sync();
    if (typeof MutationObserver === 'function') {
        new MutationObserver(sync).observe(reportExport, { attributes: true, attributeFilter: ['hidden', 'disabled', 'title'] });
    }
    button.addEventListener('click', () => {
        if (!button.disabled) void exportCSV('table');
    });
}

function populateReportMonths(select) {
    const today = reportKyivToday();
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7)) - 1;
    const options = [];
    for (let i = 0; i < REPORT_PERIOD_MONTHS; i++) {
        const date = new Date(Date.UTC(year, month - i, 1));
        const value = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
        options.push(`<option value="${value}">${formatReportMonthLabel(value)}${i === 0 ? ' (поточний)' : ''}</option>`);
    }
    select.innerHTML = options.join('');
}

async function loadReports() {
    const sel = document.getElementById('reportMonth');
    if (!sel) return;
    bindReportControls();
    if (sel.options.length === 0) {
        populateReportMonths(sel);
        sel.addEventListener('change', loadReports);
        const reportExport = document.getElementById('reportExport');
        if (reportExport) reportExport.addEventListener('click', exportCSV);
        bindReportTableExport(reportExport);
    }
    syncReportPeriodControls();
    const period = resolveReportPeriod();
    const month = period.month;
    const requestSeq = ++reportRequestSeq;
    const context = teamAccessContext();
    reportContextKey = context;
    reportRequestKey = reportBusinessProfilePending() ? reportRequestIdentity() : '';
    // R-10: keep the park's «no export» answer while the next period loads.
    const exportBlocked = reportState.exportBlocked === true && reportState.contextKey === context;
    const periodState = { month, periodKey: period.key, periodLabel: period.label, periodMode: period.mode,
        from: period.from, to: period.to, contextKey: context };
    reportState = { loadState: 'loading', ...periodState, error: '', exportReady: false, exportBlocked };
    reportComparison = null;
    reportTotals = null;
    reportSubstitutionSeq++;
    reportSubstitutionState = { month: period.key, status: 'idle', rows: [] };
    const periodTitle = document.getElementById('reportPeriodTitle');
    if (periodTitle) periodTitle.textContent = period.label || 'Присутність за період';
    setReportExportAvailability(false);
    renderReportsLoading(period.label);
    const data = await hrFetch(`/report/monthly?${period.query}`).catch(() => null);
    if (requestSeq !== reportRequestSeq || reportContextKey !== teamAccessContext()) return;
    document.getElementById('tab-reports')?.classList.remove('is-report-loading');
    if (!data || !data.success || !Array.isArray(data.data)) {
        const message = data?.error || 'Не вдалося завантажити звіт';
        reportState = { loadState: data?.status === 403 ? 'restricted' : 'error', ...periodState, error: message,
            exportReady: false, exportBlocked };
        renderReportsUnavailable(message, { retry: true });
        setReportExportAvailability(false);
        return;
    }
    const blocked = data.reportAccess?.exportAllowed === false;
    const exportReady = !blocked && data.data.length > 0;
    reportState = { loadState: data.data.length ? 'ready' : 'empty', ...periodState, error: '', exportReady,
        exportBlocked: blocked };
    reportComparison = reportComparisonFromResponse(data);
    renderReports(data);
    setReportExportAvailability(exportReady);
    if (data.data.length) void loadReportSubstitutions(period);
}

function reportBusinessProfilePending() {
    const api = typeof window !== 'undefined' ? window.CrmBusinessContext : null;
    return typeof api?.profile === 'function' && !api.profile();
}

function reportRequestIdentity() {
    const user = getHrCurrentUser();
    const rights = typeof apiAuthAuthorizationFingerprint === 'function'
        ? apiAuthAuthorizationFingerprint(user || {}) : null;
    const business = typeof getCrmBusinessContext === 'function'
        ? getCrmBusinessContext()
        : (user?.activeBusinessContext || null);
    const scope = typeof getCrmBusinessScope === 'function' ? getCrmBusinessScope(user) : null;
    let sessionGeneration = '';
    try { sessionGeneration = localStorage.getItem('pzp_auth_session_generation') || ''; } catch {}
    return JSON.stringify([user?.id || user?.username || null, rights, business || null,
        scope?.mode || null, scope?.selectedContexts || [], sessionGeneration]);
}

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged',
    'roleSwitched', 'permissions:lifecycle', 'crm:auth-cleared']) {
    window.addEventListener(eventName, () => {
        if (reportState.loadState === 'idle') return;
        if (eventName === 'crmBusinessProfileChanged' && reportContextKey === teamAccessContext()) return;
        // A business switch fires context, scope and profile events back to back: the first
        // one already reloaded the report for this context, so the rest must not repeat it.
        if (reportEventReloadKey && reportEventReloadKey === teamAccessContext()) return;
        // R-04: the sidebar hydrates the first business profile right after the tab opens.
        // If the report request started before that and the request the server sees
        // (user, rights, session, business, scope) is unchanged, keep the pending or loaded
        // report instead of sending the same 7-14 s request again. Later profile changes
        // keep the full invalidation below.
        const sameRequestAfterFirstProfile = eventName === 'crmBusinessProfileChanged'
            && reportState.loadState !== 'error' && reportRequestKey !== ''
            && reportRequestKey === reportRequestIdentity() && getHrCurrentUser() && canViewHrTab('reports');
        reportRequestKey = '';
        if (sameRequestAfterFirstProfile) {
            reportContextKey = teamAccessContext();
            return;
        }
        reportContextKey = '';
        reportRequestSeq++;
        reportState = { loadState: 'error', month: '', error: 'Бізнес або доступ змінився. Повторіть запит.', exportReady: false };
        const search = document.getElementById('reportSearch');
        if (search) search.value = '';
        setReportExportAvailability(false);
        renderReportsUnavailable(reportState.error, { retry: true });
        renderRoleReportUnavailable(reportState.error);
        // R-14: an open «Звіти» tab reloads itself after a business, role or access change.
        if (eventName !== 'crm:auth-cleared' && getHrCurrentUser() && canViewHrTab('reports')
            && document.getElementById('tab-reports')?.classList.contains('active')) {
            reportEventReloadKey = teamAccessContext();
            queueMicrotask(() => { reportEventReloadKey = ''; });
            void loadReports();
        }
    });
}

function renderReports(data) {
    reportRows = Array.isArray(data.data) ? data.data : [];
    reportTotals = data.totals && typeof data.totals === 'object' ? data.totals : null;
    reportServerToday = /^\d{4}-\d{2}-\d{2}$/.test(String(data.today || '')) ? data.today : '';
    closeReportDetails();
    renderReportRows();
    setReportHeroInteractive(true);
    setReportPrintAvailability(true);
}

// Roles, admissions and internships live under «Професії» as a lazily opened disclosure:
// the snapshot does not depend on the report month.
let roleReportRequestSeq = 0;
let roleReportLoaded = false;

function roleReportPillClass(value = '') {
    if (['active', 'approved', 'completed'].includes(value)) return 'good';
    if (['pending', 'in_progress'].includes(value)) return 'warn';
    if (['suspended', 'inactive', 'blocked'].includes(value)) return 'bad';
    return 'muted';
}

function renderRoleReportUnavailable(message, { error = false } = {}) {
    roleReportLoaded = false;
    const summary = document.getElementById('roleReportSummary');
    if (summary) summary.innerHTML = `<div class="hr-report-state${error ? ' hr-report-state--error' : ''}" role="${error ? 'alert' : 'status'}"><span>${escapeHtml(message)}</span></div>`;
    document.getElementById('roleReportHead')?.replaceChildren();
    document.getElementById('roleReportBody')?.replaceChildren();
}

function syncRoleReportDisclosure() {
    const disclosure = document.getElementById('roleReportDisclosure');
    if (!disclosure) return;
    const allowed = Boolean(getHrCurrentUser()) && canViewHrTab('reports');
    disclosure.hidden = !allowed;
    if (!allowed && disclosure.open) disclosure.open = false;
}

function bindRoleReportDisclosure() {
    const disclosure = document.getElementById('roleReportDisclosure');
    if (!disclosure || disclosure.dataset.bound === 'true') return;
    disclosure.dataset.bound = 'true';
    disclosure.addEventListener('toggle', () => {
        if (disclosure.open && !roleReportLoaded) void loadRoleAssignmentsReport();
    });
    document.getElementById('roleReportRefresh')?.addEventListener('click', () => void loadRoleAssignmentsReport());
    const panel = document.getElementById('tab-professions');
    if (panel && typeof MutationObserver === 'function') {
        new MutationObserver(() => {
            if (panel.classList.contains('active')) syncRoleReportDisclosure();
        }).observe(panel, { attributes: true, attributeFilter: ['class'] });
    }
    for (const eventName of ['permissions:lifecycle', 'roleSwitched', 'crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crm:auth-cleared']) {
        window.addEventListener(eventName, () => {
            roleReportRequestSeq++;
            roleReportLoaded = false;
            syncRoleReportDisclosure();
            if (disclosure.open) renderRoleReportUnavailable('Бізнес або доступ змінився. Натисніть «Оновити».');
        });
    }
}

async function loadRoleAssignmentsReport() {
    const summaryRoot = document.getElementById('roleReportSummary');
    const head = document.getElementById('roleReportHead');
    const body = document.getElementById('roleReportBody');
    if (!summaryRoot || !head || !body) return;
    const requestSeq = ++roleReportRequestSeq;
    const context = teamAccessContext();
    head.replaceChildren();
    body.replaceChildren();
    summaryRoot.innerHTML = '<p class="hr-report-state" role="status">Завантаження допусків…</p>';
    const data = await hrFetch('/role-assignments/report').catch(() => null);
    if (requestSeq !== roleReportRequestSeq || context !== teamAccessContext()) return;
    if (!data?.success) {
        renderRoleReportUnavailable(data?.error || 'Не вдалося завантажити допуски', { error: true });
        return;
    }
    roleReportLoaded = true;
    const s = data.summary || {};
    const rows = data.data || [];
    const updated = document.getElementById('roleReportUpdated');
    if (updated) updated.textContent = `Оновлено о ${new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' }).format(new Date())}`;
    summaryRoot.innerHTML = `
        <div class="hr-report-stat hr-report-stat--people"><div class="stat-value">${Number(s.staff_count || 0)}</div><div class="stat-label">Працівників</div></div>
        <div class="hr-report-stat hr-report-stat--roles"><div class="stat-value">${Number(s.role_count || 0)}</div><div class="stat-label">Ролей</div></div>
        <div class="hr-report-stat hr-report-stat--pending"><div class="stat-value">${Number(s.pending_admissions || 0)}</div><div class="stat-label">Очікують допуск</div></div>
        <div class="hr-report-stat hr-report-stat--blocked"><div class="stat-value">${Number(s.blocked_admissions || 0)}</div><div class="stat-label">Заблоковані</div></div>
        <div class="hr-report-stat hr-report-stat--internship"><div class="stat-value">${Number(s.internships_in_progress || 0)}</div><div class="stat-label">Стажування</div></div>
        <div class="hr-report-stat hr-report-stat--suspended"><div class="stat-value">${Number(s.suspended_roles || 0)}</div><div class="stat-label">Призупинені</div></div>
    `;
    head.innerHTML = `<tr>
        <th scope="col">Працівник</th><th scope="col">Роль</th><th scope="col">Тип</th><th scope="col">Статус</th><th scope="col">Допуск</th><th scope="col">Стажування</th></tr>`;
    body.innerHTML = rows.length ? rows.map(row => `
        <tr>
            <td>
                <b>${escapeHtml(row.staff_name || 'Без імені')}</b>
                <span class="hr-role-report-sub">${escapeHtml(row.position || row.department || '')}</span>
            </td>
            <td>${escapeHtml(row.profession_title || professionTitle(row.profession_key))}</td>
            <td>${row.is_primary ? 'Основна' : 'Додаткова'}</td>
            <td><span class="hr-role-pill ${roleReportPillClass(row.status)}">${escapeHtml(STAFF_ROLE_STATUS_LABELS[row.status] || row.status || '—')}</span></td>
            <td><span class="hr-role-pill ${roleReportPillClass(row.admission_status)}">${escapeHtml(STAFF_ROLE_ADMISSION_LABELS[row.admission_status] || row.admission_status || '—')}</span></td>
            <td><span class="hr-role-pill ${roleReportPillClass(row.internship_status)}">${escapeHtml(STAFF_ROLE_INTERNSHIP_LABELS[row.internship_status] || row.internship_status || '—')}</span></td>
        </tr>
    `).join('') : `<tr><td colspan="6">Рольові призначення ще не синхронізовані.</td></tr>`;
}

if (typeof document !== 'undefined') bindRoleReportDisclosure();

// format: 'journal' — day-by-day log; 'table' — one row per person, as on screen (N-08).
async function exportCSV(format = 'journal') {
    if (typeof format !== 'string') format = 'journal';
    if (!canExportHrReports()) {
        showNotification('Немає доступу до експорту HR-звітів', 'error');
        return;
    }
    const period = resolveReportPeriod();
    if (!reportState.exportReady || reportState.periodKey !== period.key || reportState.loadState !== 'ready'
        || !reportIsIsoDate(reportState.from) || !reportIsIsoDate(reportState.to)) {
        showNotification(reportExportUnavailableReason(), 'error');
        setReportExportAvailability(false);
        return;
    }
    const { from, to } = reportState;
    const month = period.month || `${from}_${to}`;

    const exportFormat = format === 'table' ? 'table' : 'journal';
    const touchWindow = typeof openTouchDownloadWindow === 'function'
        ? openTouchDownloadWindow('Звіт по персоналу')
        : null;
    try {
        const token = localStorage.getItem('pzp_token');
        const params = new URLSearchParams({ from, to, format: exportFormat });
        const resp = await fetch(`/api/hr/report/export?${params}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!resp.ok) {
            if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
            const payload = await resp.json().catch(() => null);
            const reason = payload?.error
                || (resp.status === 403 ? 'немає права експорту' : `сервер відповів ${resp.status}`);
            showNotification(`Не вдалося експортувати звіт: ${reason}`, 'error');
            return;
        }
        const blob = await resp.blob();
        const disposition = resp.headers?.get?.('Content-Disposition') || '';
        const filename = disposition.match(/filename="([^"]+)"/)?.[1]
            || `${exportFormat === 'table' ? 'zvit-personal-tablytsia' : 'zvit-personal'}-${month}.csv`;
        const successMessage = exportFormat === 'table'
            ? 'Таблицю звіту підготовлено' : 'Журнал звіту по днях підготовлено';
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage });
        } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
        }
    } catch (err) {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Помилка експорту', 'error');
    }
}

// ==========================================
// MODALS
// ==========================================

function showHrEditableModal(id, options = {}) {
    const modal = document.getElementById(id);
    if (!modal) return;
    const show = target => {
        target.style.display = 'flex';
        target.setAttribute('aria-hidden', 'false');
        const dialog = target.querySelector('.hr-modal');
        const scrollRoot = id === 'staffEditModal'
            ? target.querySelector('.hr-staff-profile-body')
            : dialog;
        if (scrollRoot) scrollRoot.scrollTop = 0;
    };
    const hide = target => {
        target.style.display = 'none';
        target.setAttribute('aria-hidden', 'true');
    };
    if (id === 'staffEditModal') bindStaffProfileHydrationDirtyTracking(modal);
    if (id === 'shiftModal' || id === 'correctionModal') bindHrAttendanceModal(modal);
    if (typeof openModal === 'function') {
        openModal(modal, options.trigger || document.activeElement, {
            show,
            hide,
            initialFocus: options.initialFocus || 'input:not([type="hidden"]), select, textarea, button',
            restoreFocus: options.restoreFocus,
            onRequestClose: () => closeHrEditableModal(id)
        });
    } else {
        show(modal);
        const focusTarget = modal.querySelector(options.initialFocus || 'input:not([type="hidden"]), select, textarea, button');
        if (focusTarget && typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => focusTarget.focus?.({ preventScroll: true }));
        }
    }
    if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(modal);
}

async function closeHrEditableModal(id, force = false, message = 'Є незбережені зміни. Закрити без збереження?') {
    const modal = document.getElementById(id);
    if (!modal) return true;
    const closeNow = () => {
        if (id === 'staffEditModal') {
            staffEditOpenSeq += 1;
            modal.querySelectorAll('[data-staff-action-pending]').forEach(resetStaffProfileActionState);
            staffEditOpenAbortController?.abort();
            staffEditOpenAbortController = null;
            staffProfileContextKey = '';
            resetStaffAccountAccess();
            setStaffProfileHydrationState(modal, false);
        }
        const hide = target => {
            target.style.display = 'none';
            target.setAttribute('aria-hidden', 'true');
        };
        if (typeof closeModal === 'function') {
            closeModal(modal, { force: true, hide });
        } else {
            hide(modal);
        }
    };
    if (force) {
        closeNow();
        if (id === 'staffEditModal') markStaffProfileScopesClean(Object.keys(STAFF_PROFILE_SCOPE_LABELS));
        else if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.markClean(modal);
        return true;
    }
    if (id === 'staffEditModal'
        && modal.dataset.staffProfileHydrating === 'true'
        && modal.dataset.staffProfileHydrationDirty !== 'true'
        && !isStaffProfileDirty()) {
        closeNow();
        markStaffProfileScopesClean(Object.keys(STAFF_PROFILE_SCOPE_LABELS));
        return true;
    }
    if (window.UnsafeDismissGuard) {
        return window.UnsafeDismissGuard.attemptCloseEditableSurface(modal, closeNow, {
            message: id === 'staffEditModal' ? staffProfileDirtyMessage(message) : message,
            okText: 'Закрити без збереження',
            cancelText: 'Повернутись',
            isDirty: id === 'staffEditModal' ? isStaffProfileDirty : undefined
        });
    }
    closeNow();
    return true;
}

function bindHrAttendanceModal(modal) {
    if (modal.dataset.hrAttendanceBound === 'true') return;
    const { id } = modal;
    if (id === 'shiftModal') {
        modal.querySelector('#shiftSave')?.addEventListener('click', saveShift);
        modal.querySelector('#shiftDelete')?.addEventListener('click', deleteShift);
        modal.querySelector('#shiftReplace')?.addEventListener('click', replaceShift);
        modal.querySelector('#shiftCancel')?.addEventListener('click', () => closeHrEditableModal(id, false, 'Є незбережені зміни у зміні. Закрити без збереження?'));
    } else {
        modal.querySelector('#corrSave')?.addEventListener('click', saveCorrection);
        modal.querySelector('#corrCancel')?.addEventListener('click', () => closeHrEditableModal(id, false, 'Є незбережені зміни корекції. Закрити без збереження?'));
    }
    modal.addEventListener('click', event => {
        if (event.target === modal) closeHrEditableModal(id);
    });
    modal.dataset.hrAttendanceBound = 'true';
}

async function saveCorrection() {
    if (isTodayRecoveryReadOnly()) return;
    const recordId = document.getElementById('corrRecordId')?.value;
    const clockIn = document.getElementById('corrClockIn')?.value;
    const clockOut = document.getElementById('corrClockOut')?.value;
    const notes = document.getElementById('corrNotes')?.value.trim();
    const edit = todayCorrection;
    if (!edit || edit.saving || edit.recordId !== recordId || edit.context !== teamAccessContext()
        || edit.date !== todayData?.date) return;

    if (!clockIn && !clockOut) {
        showNotification('Вкажіть час', 'error');
        return;
    }

    const clockInChanged = Boolean(clockIn && clockIn !== edit.clockIn);
    const clockOutChanged = Boolean(clockOut && clockOut !== edit.clockOut);
    if (!edit.reviewMode && !clockInChanged && !clockOutChanged) {
        showNotification('Змініть час початку або завершення зміни', 'error');
        return;
    }

    if (!notes) {
        showNotification('Вкажіть причину зміни', 'error');
        document.getElementById('corrNotes')?.focus();
        return;
    }
    const body = { notes, record_version: edit.version };
    if (clockInChanged) body.clock_in_time = clockIn;
    if (clockOutChanged) body.clock_out_time = clockOut;

    const save = document.getElementById('corrSave');
    edit.saving = true;
    if (save) save.disabled = true;
    try {
        const data = await hrFetch(`/records/${recordId}/correct`, {
            method: 'PUT', body: JSON.stringify(body)
        });
        if (todayCorrection !== edit || edit.context !== teamAccessContext()) return;
        if (data?.success) {
            showNotification('Зміну звірено', 'success');
            await closeHrEditableModal('correctionModal', true);
            await loadToday();
        } else {
            showNotification(data?.error || 'Не вдалося зберегти звірку', 'error');
        }
    } catch {
        showNotification('Не вдалося зберегти звірку. Спробуйте ще раз.', 'error');
    } finally {
        edit.saving = false;
        if (save) save.disabled = false;
    }
}

// ==========================================
// TAB 7: SALARY (#7)
// ==========================================

const PAYROLL_VIEW_CONFIG = {
    salary: {
        searchId: 'salarySearch',
        infoId: 'salaryFilterInfo',
        resetId: 'salaryFilterReset',
        departmentsId: 'salaryDepartmentFilters',
        storageKey: 'pzp_hr_payroll_salary_expanded_groups'
    },
    kpi: {
        searchId: 'kpiSearch',
        infoId: 'kpiFilterInfo',
        resetId: 'kpiFilterReset',
        departmentsId: 'kpiDepartmentFilters',
        storageKey: 'pzp_hr_payroll_kpi_expanded_groups'
    }
};
const PAYROLL_DEPARTMENT_ORDER = [...STAFF_DISPLAY_GROUP_ORDER, 'security'];

function payrollProfessionSearchParts(row = {}) {
    const summaries = Array.isArray(row.profession_rate_summary) ? row.profession_rate_summary : [];
    return summaries.flatMap(segment => {
        const key = normalizeProfessionKey(segment?.profession_key || segment?.professionKey || segment?.profession || segment?.key);
        return [
            key,
            key ? professionTitle(key) : '',
            segment?.profession_title,
            segment?.professionTitle,
            segment?.title
        ];
    });
}

function payrollRowSearchHaystack(view, row = {}) {
    const roleKey = String(row.role_type || row.roleType || '').trim();
    const department = String(row.department || '').trim();
    const parts = [
        row.staff_name,
        row.staffName,
        row.name,
        roleKey,
        ROLE_LABELS[roleKey],
        roleKey ? professionTitle(roleKey) : '',
        row.staff_department_label,
        row.staffDepartmentLabel,
        row.structure_node_title,
        row.structureNodeTitle,
        row.company_structure_node_id,
        row.companyStructureNodeId,
        department,
        departmentLabel(department)
    ];
    if (view === 'salary') parts.push(...payrollProfessionSearchParts(row));
    return normalizeSearchText(parts.filter(Boolean).join(' '));
}

function payrollStaffDepartmentSubtitle(row = {}) {
    const directLabel = String(
        row.staff_department_label
        || row.staffDepartmentLabel
        || row.structure_node_title
        || row.structureNodeTitle
        || ''
    ).trim();
    if (directLabel) return directLabel;
    return departmentLabel(row.department);
}

function payrollDepartmentOptions(view) {
    const state = payrollViewState[view];
    if (!state) return [];
    const departments = new Map();
    state.allRows.forEach(row => {
        const key = normalizeDepartmentKey(row?.department);
        const current = departments.get(key) || {
            value: key,
            label: departmentLabel(row?.department),
            count: 0
        };
        current.count += 1;
        departments.set(key, current);
    });
    if (state.department !== 'all' && !departments.has(state.department)) {
        departments.set(state.department, {
            value: state.department,
            label: state.department === 'none' ? departmentLabel('') : departmentLabel(state.department),
            count: 0
        });
    }
    return Array.from(departments.values())
        .sort((a, b) => a.label.localeCompare(b.label, 'uk'));
}

function payrollGroupStateKey(value = '') {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const key = normalizeDepartmentKey(raw);
    return key === 'all' ? '' : key;
}

function payrollExpandedGroupKeysFromStorage(view) {
    const storageKey = PAYROLL_VIEW_CONFIG[view]?.storageKey;
    if (!storageKey) return [];
    try {
        const raw = localStorage.getItem(storageKey);
        const parsed = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) return [];
        const seen = new Set();
        return parsed
            .map(payrollGroupStateKey)
            .filter(key => key && !seen.has(key) && seen.add(key));
    } catch {
        return [];
    }
}

function hydratePayrollExpandedGroups(view) {
    const state = payrollViewState[view];
    if (!state) return;
    state.expandedGroups = new Set(payrollExpandedGroupKeysFromStorage(view));
}

function persistPayrollExpandedGroups(view) {
    const state = payrollViewState[view];
    const storageKey = PAYROLL_VIEW_CONFIG[view]?.storageKey;
    if (!state || !storageKey) return;
    try {
        const keys = Array.from(state.expandedGroups instanceof Set ? state.expandedGroups : [])
            .map(payrollGroupStateKey)
            .filter(Boolean)
            .sort();
        if (keys.length) localStorage.setItem(storageKey, JSON.stringify(keys));
        else localStorage.removeItem(storageKey);
    } catch {}
}

function payrollSearchAutoExpandsGroups(view) {
    return Boolean(normalizeSearchText(payrollViewState[view]?.query));
}

function isPayrollGroupExpanded(view, groupKey = '') {
    const key = payrollGroupStateKey(groupKey);
    const expandedGroups = payrollViewState[view]?.expandedGroups;
    return Boolean(key && expandedGroups instanceof Set && expandedGroups.has(key));
}

function isPayrollGroupExpandedForRender(view, groupKey = '') {
    return payrollSearchAutoExpandsGroups(view) || isPayrollGroupExpanded(view, groupKey);
}

function setPayrollGroupExpanded(view, groupKey = '', expanded = true) {
    const state = payrollViewState[view];
    const key = payrollGroupStateKey(groupKey);
    if (!state || !key) return false;
    if (!(state.expandedGroups instanceof Set)) state.expandedGroups = new Set();
    if (expanded) state.expandedGroups.add(key);
    else state.expandedGroups.delete(key);
    persistPayrollExpandedGroups(view);
    return true;
}

function togglePayrollGroup(view, groupKey = '') {
    const key = payrollGroupStateKey(groupKey);
    if (!key) return false;
    setPayrollGroupExpanded(view, key, !isPayrollGroupExpanded(view, key));
    renderPayrollVisibleRows(view);
    return true;
}

function payrollGroupedRows(rows = []) {
    const groups = new Map();
    rows.forEach(row => {
        const key = normalizeDepartmentKey(row?.department);
        if (!groups.has(key)) {
            groups.set(key, {
                key,
                label: departmentLabel(row?.department),
                rows: []
            });
        }
        groups.get(key).rows.push(row);
    });
    const orderIndex = key => {
        if (key === 'none') return PAYROLL_DEPARTMENT_ORDER.length + 1;
        const index = PAYROLL_DEPARTMENT_ORDER.indexOf(key);
        return index >= 0 ? index : PAYROLL_DEPARTMENT_ORDER.length;
    };
    return Array.from(groups.values()).sort((a, b) => {
        return orderIndex(a.key) - orderIndex(b.key) || a.label.localeCompare(b.label, 'uk');
    });
}

function payrollFilteredRows(view) {
    const state = payrollViewState[view];
    if (!state) return [];
    const query = normalizeSearchText(state.query);
    return state.allRows.filter(row => {
        const departmentMatches = state.department === 'all'
            || normalizeDepartmentKey(row?.department) === state.department;
        if (!departmentMatches) return false;
        return !query || payrollRowSearchHaystack(view, row).includes(query);
    });
}

function renderPayrollFilterControls(view, visibleRows = null) {
    const state = payrollViewState[view];
    const config = PAYROLL_VIEW_CONFIG[view];
    if (!state || !config) return;
    const options = payrollDepartmentOptions(view);
    const search = document.getElementById(config.searchId);
    const info = document.getElementById(config.infoId);
    const reset = document.getElementById(config.resetId);
    const departments = document.getElementById(config.departmentsId);
    const hasActiveFilters = Boolean(normalizeSearchText(state.query)) || state.department !== 'all';
    const currentRows = Array.isArray(visibleRows) ? visibleRows : payrollFilteredRows(view);

    if (search && search.value !== state.query) search.value = state.query;
    if (info) {
        info.textContent = hasActiveFilters
            ? `Знайдено ${currentRows.length} із ${state.allRows.length}`
            : `${state.allRows.length} працівників`;
    }
    if (reset) reset.hidden = !hasActiveFilters;
    if (departments) {
        const renderOption = option => {
            const active = state.department === option.value;
            const label = `${option.label}: ${option.count} працівників`;
            return `<button type="button" class="hr-payroll-dept-chip${active ? ' is-active' : ''}" data-payroll-department="${escapeHtml(option.value)}" aria-pressed="${active ? 'true' : 'false'}" aria-label="${escapeHtml(label)}" title="${escapeHtml(option.label)}">
                <span class="hr-payroll-dept-label">${escapeHtml(option.label)}</span>
                <strong class="hr-payroll-dept-count" aria-hidden="true">${option.count}</strong>
            </button>`;
        };
        departments.innerHTML = [
            { value: 'all', label: 'Всі', count: state.allRows.length },
            ...options
        ].map(renderOption).join('');
    }
}

function renderPayrollGroupHeader(view, group, contentId) {
    const expanded = isPayrollGroupExpandedForRender(view, group.key);
    const stateClass = expanded ? 'is-expanded' : 'is-collapsed';
    const actionLabel = expanded ? 'Згорнути групу' : 'Розгорнути групу';
    const accessibleLabel = `${actionLabel} ${group.label}, ${group.rows.length} працівників`;
    return `<header class="hr-payroll-group-header ${stateClass}">
        <button type="button" class="hr-payroll-group-toggle" data-payroll-group-toggle="${escapeHtml(group.key)}" aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="${escapeHtml(contentId)}" aria-label="${escapeHtml(accessibleLabel)}" title="${escapeHtml(group.label)}">
            <span class="hr-payroll-group-caret" aria-hidden="true"></span>
            <span class="hr-payroll-group-label">${escapeHtml(group.label)}</span>
            <strong class="hr-payroll-group-count" aria-hidden="true">${group.rows.length}</strong>
        </button>
    </header>`;
}

function bindPayrollGroupToggles(view, root) {
    if (!root || root.dataset.payrollGroupToggleBound === 'true') return;
    root.addEventListener('click', event => {
        const button = event.target.closest('button[data-payroll-group-toggle]');
        if (!button || !root.contains(button)) return;
        event.preventDefault();
        event.stopPropagation();
        const groupKey = button.dataset.payrollGroupToggle || '';
        if (!togglePayrollGroup(view, groupKey)) return;
        const nextButton = Array.from(root.querySelectorAll('button[data-payroll-group-toggle]'))
            .find(candidate => candidate.dataset.payrollGroupToggle === groupKey);
        nextButton?.focus();
    });
    root.dataset.payrollGroupToggleBound = 'true';
}

function bindPayrollDetailToggles(root) {
    if (!root || root.dataset.payrollDetailToggleBound === 'true') return;
    root.addEventListener('click', event => {
        const button = event.target.closest('button[data-payroll-detail-toggle]');
        if (!button || !root.contains(button)) return;
        const detailsId = button.getAttribute('aria-controls') || '';
        const details = detailsId ? document.getElementById(detailsId) : null;
        if (!details || !root.contains(details)) return;
        const expanded = button.getAttribute('aria-expanded') === 'true';
        button.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        details.hidden = expanded;
        const label = button.querySelector('[data-payroll-detail-label]');
        if (label) label.textContent = expanded ? 'Деталі' : 'Сховати';
    });
    root.dataset.payrollDetailToggleBound = 'true';
}

function bindPayrollInstallmentActions(root) {
    if (!root || root.dataset.payrollInstallmentActionsBound === 'true') return;
    root.addEventListener('click', event => {
        const button = event.target.closest('button[data-payroll-installment-action]');
        if (!button || !root.contains(button)) return;
        event.preventDefault();
        event.stopPropagation();
        handlePayrollInstallmentAction(button);
    });
    root.dataset.payrollInstallmentActionsBound = 'true';
}

function renderPayrollGroupedList(view, root, rows = [], options = {}) {
    if (!root) return;
    if (!rows.length) {
        root.innerHTML = `<div class="hr-payroll-empty-state">${escapeHtml(options.emptyMessage || '')}</div>`;
        bindPayrollGroupToggles(view, root);
        bindPayrollDetailToggles(root);
        if (view === 'salary') bindPayrollInstallmentActions(root);
        return;
    }
    const renderItem = typeof options.renderItem === 'function' ? options.renderItem : () => '';
    root.innerHTML = payrollGroupedRows(rows).map((group, groupIndex) => {
        const expanded = isPayrollGroupExpandedForRender(view, group.key);
        const contentId = `payroll-${view}-group-${groupIndex}`;
        const header = renderPayrollGroupHeader(view, group, contentId);
        const items = group.rows.map((row, itemIndex) => renderItem(row, itemIndex, groupIndex)).join('');
        return `<section class="hr-payroll-group" data-payroll-group="${escapeHtml(group.key)}">
            ${header}
            <div id="${contentId}" class="hr-payroll-group-content"${expanded ? '' : ' hidden'}>${items}</div>
        </section>`;
    }).join('');
    bindPayrollGroupToggles(view, root);
    bindPayrollDetailToggles(root);
    if (view === 'salary') bindPayrollInstallmentActions(root);
}

function renderPayrollVisibleRows(view) {
    if (view === 'salary' && ['loading', 'error'].includes(salaryLoadState.status)) return;
    const visibleRows = payrollFilteredRows(view);
    if (view === 'salary') renderSalaryRows(visibleRows);
    if (view === 'kpi') renderKpiRows(visibleRows);
    renderPayrollFilterControls(view, visibleRows);
}

function resetPayrollFilters(view) {
    const state = payrollViewState[view];
    if (!state) return;
    state.query = '';
    state.department = 'all';
    renderPayrollVisibleRows(view);
    document.getElementById(PAYROLL_VIEW_CONFIG[view]?.searchId)?.focus();
}

function bindPayrollFilterControls(view) {
    const state = payrollViewState[view];
    const config = PAYROLL_VIEW_CONFIG[view];
    if (!state || !config) return;
    const search = document.getElementById(config.searchId);
    const reset = document.getElementById(config.resetId);
    const departments = document.getElementById(config.departmentsId);

    if (search && search.dataset.payrollFilterBound !== 'true') {
        search.addEventListener('input', () => {
            state.query = search.value;
            renderPayrollVisibleRows(view);
        });
        search.dataset.payrollFilterBound = 'true';
    }
    if (reset && reset.dataset.payrollFilterBound !== 'true') {
        reset.addEventListener('click', () => resetPayrollFilters(view));
        reset.dataset.payrollFilterBound = 'true';
    }
    if (departments && departments.dataset.payrollFilterBound !== 'true') {
        departments.addEventListener('click', event => {
            const chip = event.target.closest('button[data-payroll-department]');
            if (!chip || !departments.contains(chip)) return;
            const nextDepartment = chip.dataset.payrollDepartment || 'all';
            state.department = nextDepartment;
            renderPayrollVisibleRows(view);
            const nextChip = Array.from(departments.querySelectorAll('button[data-payroll-department]'))
                .find(button => button.dataset.payrollDepartment === nextDepartment);
            nextChip?.focus();
        });
        departments.dataset.payrollFilterBound = 'true';
    }
    renderPayrollFilterControls(view, []);
}

function standardPayrollMonths(count = 12, baseDate = new Date()) {
    const months = [];
    const base = baseDate instanceof Date && !Number.isNaN(baseDate.getTime()) ? baseDate : new Date();
    for (let i = 0; i < count; i++) {
        const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
        months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    return months;
}

function ensurePayrollMonthOptions(monthSelect, preferredValue = '') {
    if (monthSelect && !monthSelect.options.length) {
        standardPayrollMonths().forEach(val => {
            const [year, mon] = val.split('-').map(Number);
            monthSelect.add(new Option(`${MONTHS_SHORT[mon - 1]} ${year}`, val));
        });
    }
    if (monthSelect && preferredValue && Array.from(monthSelect.options).some(option => option.value === preferredValue)) {
        monthSelect.value = preferredValue;
    }
}

function payrollMonthBounds(month) {
    if (!/^\d{4}-\d{2}$/.test(String(month || ''))) return { from: '', to: '' };
    const [year, mon] = month.split('-').map(Number);
    const lastDay = new Date(year, mon, 0).getDate();
    return {
        from: `${month}-01`,
        to: `${month}-${String(lastDay).padStart(2, '0')}`
    };
}

function syncSalaryPeriodInputsToMonth(month = currentSalaryMonth()) {
    const bounds = payrollMonthBounds(month);
    const fromInput = document.getElementById('salaryDateFrom');
    const toInput = document.getElementById('salaryDateTo');
    if (fromInput && bounds.from) fromInput.value = bounds.from;
    if (toInput && bounds.to) toInput.value = bounds.to;
}

function ensureSalaryPeriodInputs(month = currentSalaryMonth()) {
    const bounds = payrollMonthBounds(month);
    const fromInput = document.getElementById('salaryDateFrom');
    const toInput = document.getElementById('salaryDateTo');
    if (fromInput && !fromInput.value && bounds.from) fromInput.value = bounds.from;
    if (toInput && !toInput.value && bounds.to) toInput.value = bounds.to;
}

function currentSalaryPeriod() {
    const month = currentSalaryMonth();
    ensureSalaryPeriodInputs(month);
    const from = document.getElementById('salaryDateFrom')?.value || '';
    const to = document.getElementById('salaryDateTo')?.value || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
        showNotification('Оберіть коректний період дат', 'error');
        return null;
    }
    if (from > to) {
        showNotification('Дата початку не може бути пізніше дати завершення', 'error');
        return null;
    }
    const bounds = payrollMonthBounds(month);
    return {
        month,
        from,
        to,
        isCustom: from !== bounds.from || to !== bounds.to
    };
}

function salaryPeriodQueryString() {
    const period = currentSalaryPeriod();
    if (!period) return '';
    return new URLSearchParams({ month: period.month, from: period.from, to: period.to }).toString();
}

function applySalaryPeriodFilter() {
    if (!currentSalaryPeriod()) return;
    loadSalary();
}

let salaryPayrollActivationState = {
    active: false,
    readOnly: true,
    calculateEndpoint: null,
    legacyCommitDisabled: true,
    legacyReverseDisabled: true,
    legacyReopenDisabled: true,
    movementReversalEndpoint: '/api/payroll/payments/:id/reverse'
};

function normalizeSalaryPayrollActivation(data = {}) {
    const activation = data.payroll_activation || data.payrollActivation || {};
    salaryPayrollActivationState = {
        active: activation.active === true,
        readOnly: activation.readOnly === true || activation.read_only === true || activation.active !== true,
        calculateEndpoint: activation.calculateEndpoint || activation.calculate_endpoint || (activation.active === true ? '/api/hr/salary/installments/calculate' : null),
        legacyCommitDisabled: activation.legacyCommitDisabled !== false && activation.legacy_commit_disabled !== false,
        legacyReverseDisabled: activation.legacyReverseDisabled !== false && activation.legacy_reverse_disabled !== false,
        legacyReopenDisabled: activation.legacyReopenDisabled !== false && activation.legacy_reopen_disabled !== false,
        movementReversalEndpoint: activation.movementReversalEndpoint || activation.movement_reversal_endpoint || '/api/payroll/payments/:id/reverse'
    };
    return salaryPayrollActivationState;
}

function salaryPayrollLegacyBlockedMessage(data = {}) {
    if (data.code === 'PAYROLL_LEGACY_COMMIT_DISABLED') {
        return data.replacementEndpoint
            ? 'Для цього місяця увімкнено новий payroll workflow. Розрахунок виконується через installments без Finance-транзакцій.'
            : 'Історичний payroll-період доступний тільки для перегляду. Старе нарахування вимкнено.';
    }
    if (data.code === 'PAYROLL_LEGACY_REVERSE_DISABLED') {
        return 'Для цього місяця month-level сторно вимкнено. Сторно робиться тільки в конкретному рядку виплати через append-only movement.';
    }
    if (data.code === 'PAYROLL_LEGACY_PERIOD_REOPEN_DISABLED') {
        return 'Для цього місяця legacy відкриття періоду вимкнено. Після фінальної виплати корекції мають йти окремим payroll movement/adjustment.';
    }
    return data.error || 'Payroll дія заблокована для цього періоду';
}

let salaryLoadRequest = 0;
let salaryLoadState = { status: 'idle', context: null };

function salaryAccessContext() {
    return typeof getLegacyBusinessSurfaceContextKey === 'function'
        ? getLegacyBusinessSurfaceContextKey('staff')
        : JSON.stringify([AppState.currentUser?.id, AppState.currentUser?.activeBusinessContext]);
}

function renderSalaryLoadState(status, message) {
    salaryLoadState = { status, context: salaryAccessContext() };
    payrollViewState.salary.allRows = [];
    for (const id of ['salaryTotals', 'salaryPeriodStatus', 'salaryReconciliation', 'salaryPeriodEvents', 'salaryDepartmentFilters']) {
        const element = document.getElementById(id);
        if (element) element.innerHTML = '';
    }
    const info = document.getElementById('salaryFilterInfo');
    if (info) info.textContent = status === 'loading' ? 'Завантаження…' : 'Дані недоступні';
    for (const id of ['btnAddAdjustment', 'btnCommitSalary', 'btnRefreshSalaryReconciliation',
        'btnLockSalaryPeriod', 'btnUnlockSalaryPeriod', 'btnReverseSalary']) {
        const button = document.getElementById(id);
        if (button) button.disabled = true;
    }
    const list = document.getElementById('salaryList');
    if (list) {
        list.innerHTML = `<div class="hr-salary-period-note" role="${status === 'error' ? 'alert' : 'status'}">${escapeHtml(message)}${status === 'error'
            ? '<div><button type="button" class="btn-add hr-salary-secondary" data-salary-retry>Повторити спробу</button></div>' : ''}</div>`;
        list.querySelector('[data-salary-retry]')?.addEventListener('click', () => void loadSalary());
    }
}

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged']) {
    window.addEventListener(eventName, () => {
        if (salaryLoadState.status === 'idle' || salaryLoadState.context === salaryAccessContext()) return;
        salaryLoadRequest++;
        zrsSalaryContextCache.clear();
        renderSalaryLoadState('error', 'Бізнес або доступ змінився. Оновіть розрахунок зарплати.');
    });
}

async function loadSalary() {
    const request = ++salaryLoadRequest;
    const context = salaryAccessContext();
    const monthSelect = document.getElementById('salaryMonth');
    ensurePayrollMonthOptions(monthSelect);
    const month = monthSelect?.value || '';
    ensureSalaryPeriodInputs(month);
    const zrsMonth = document.getElementById('zrsMonth');
    if (zrsMonth && !zrsMonth.options.length) ensurePayrollMonthOptions(zrsMonth, month);
    const query = salaryPeriodQueryString();
    renderSalaryLoadState('loading', 'Завантажуємо розрахунок зарплати…');
    if (!query) {
        renderSalaryLoadState('error', 'Оберіть коректний період зарплати.');
        return;
    }
    try {
        const [data] = await Promise.all([
            hrFetch(`/salary?${query}`),
            ensureProfessionsLoaded({ silent: true })
        ]);
        if (request !== salaryLoadRequest || context !== salaryAccessContext()) return;
        if (!data?.success || !Array.isArray(data.data)) {
            throw new Error(data?.error || 'Не вдалося завантажити розрахунок зарплати. Повторіть спробу.');
        }
        normalizeSalaryPayrollActivation(data);
        if (!currentSalaryPeriod()?.isCustom) zrsSalaryContextCache.set(zrsSalaryCacheKey(month), data);
        renderSalary(data);
    } catch (error) {
        if (request !== salaryLoadRequest || context !== salaryAccessContext()) return;
        zrsSalaryContextCache.delete(zrsSalaryCacheKey(month));
        renderSalaryLoadState('error', error.message || 'Не вдалося завантажити розрахунок зарплати. Повторіть спробу.');
    }
}

function renderSalaryRateSummary(row = {}) {
    const segments = Array.isArray(row.profession_rate_summary) ? row.profession_rate_summary : [];
    const fallbackUnit = staffRateUnit(row);
    const normalized = segments
        .map(segment => ({
            key: normalizeProfessionKey(segment.profession_key || segment.professionKey || segment.key),
            rate: Number(segment.rate || segment.hourly_rate || segment.hourlyRate || 0),
            rateUnit: normalizeStaffRateUnit(segment.rate_unit || segment.rateUnit || fallbackUnit),
            hours: Number(segment.hours ?? segment.actual_hours ?? 0),
            days: Number(segment.days || 0),
            amount: Number(segment.amount || 0),
            hasAmount: segment.amount !== null && segment.amount !== undefined,
            allocationSource: String(segment.allocation_source || segment.allocationSource || '').trim(),
            rateSource: String(segment.rate_source || segment.rateSource || '').trim(),
            formula: segment.formula || '',
            exceptionReason: segment.exception_reason || segment.exceptionReason || '',
            kind: String(segment.kind || 'base').trim()
        }))
        .filter(segment => segment.key && segment.rate > 0);
    if (!normalized.length) return formatStaffRate(row.hourly_rate || 0, fallbackUnit);
    return normalized
        .map(segment => {
            const quantity = segment.rateUnit === 'month'
                ? ''
                : segment.rateUnit === 'day'
                    ? (segment.days ? ` · ${segment.days} дн` : '')
                    : (segment.hours ? ` · ${segment.hours} год` : '');
            const kind = segment.kind === 'overtime' ? ' · overtime' : '';
            const amount = segment.hasAmount ? ` · ${new Intl.NumberFormat('uk-UA').format(segment.amount)} ₴` : '';
            const sourceLabel = segment.rateSource === 'payroll_day_exception' ? 'Разова ставка на цю дату'
                : segment.rateSource.startsWith('payroll_profile.') ? 'Зарплатний профіль'
                    : segment.rateSource || segment.allocationSource;
            const source = sourceLabel ? ` · ${escapeHtml(sourceLabel)}` : '';
            const formula = segment.formula ? ` · Формула: ${escapeHtml(segment.formula)}` : '';
            const reason = segment.exceptionReason ? ` · Причина: ${escapeHtml(segment.exceptionReason)}` : '';
            return `${escapeHtml(professionTitle(segment.key))}: ${formatStaffRate(segment.rate, segment.rateUnit)}${quantity}${amount}${kind}${source}${formula}${reason}`;
        })
        .join('<br>');
}

function currentSalaryMonth() {
    return document.getElementById('salaryMonth')?.value || '';
}

function currentZrsMonth() {
    return document.getElementById('zrsMonth')?.value || currentSalaryMonth();
}

function formatSalaryPeriodDate(value) {
    if (!value) return '';
    const [year, month, day] = String(value).split('-');
    return [day, month, year].filter(Boolean).join('.');
}

function formatPayrollEventTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('uk-UA', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Kyiv'
    });
}

function renderSalaryPeriodEvents(events = []) {
    const rows = Array.isArray(events) ? events.slice(0, 8) : [];
    if (!rows.length) {
        return `<div class="hr-salary-event">
            <strong>Журнал періоду</strong>
            <span>Дій по цьому місяцю ще немає.</span>
            <span class="meta">—</span>
        </div>`;
    }
    return rows.map(event => {
        const meta = [
            event.items_count !== null && event.items_count !== undefined ? `${Number(event.items_count)} ряд.` : '',
            event.amount !== null && event.amount !== undefined ? fmtMoney(Number(event.amount || 0)) : ''
        ].filter(Boolean).join(' · ');
        const actor = event.actor ? ` · ${escapeHtml(event.actor)}` : '';
        const note = event.note ? `<span>${escapeHtml(event.note)}</span>` : '<span>Без примітки</span>';
        return `<div class="hr-salary-event">
            <strong>${escapeHtml(event.event_label || event.event_type || 'Подія')}</strong>
            <div>${note}<small>${escapeHtml(formatPayrollEventTime(event.created_at))}${actor}</small></div>
            <span class="meta">${escapeHtml(meta || '—')}</span>
        </div>`;
    }).join('');
}

function salaryOffRosterDraftReports(reconciliation = {}) {
    const payload = reconciliation.offRosterDraftReports || reconciliation.off_roster_draft_reports || {};
    return {
        count: Number(payload.count || 0),
        categoryCounts: payload.categoryCounts || payload.category_counts || {},
        reports: Array.isArray(payload.reports) ? payload.reports : []
    };
}

function renderSalaryOffRosterDraftReports(reconciliation = {}) {
    const payload = salaryOffRosterDraftReports(reconciliation);
    if (!payload.count) return '';
    const labels = {
        freelance: 'freelance',
        inactive: 'inactive',
        archived: 'archived',
        terminated: 'terminated',
        missing_hr_card: 'missing HR card',
        outside_active_roster: 'outside active roster'
    };
    const chips = Object.entries(labels)
        .map(([key, label]) => {
            const count = Number(payload.categoryCounts[key] || 0);
            return count ? `<span class="hr-salary-reconciliation-chip">${escapeHtml(label)}: ${count}</span>` : '';
        })
        .filter(Boolean)
        .join('');
    const rows = payload.reports.slice(0, 24).map(row => {
        const status = row.staffStatus || row.staff_status || {};
        const staffStatus = [
            status.missingHrCard || status.missing_hr_card ? 'missing_hr_card' : '',
            status.isFreelance || status.is_freelance ? 'freelance' : '',
            status.isActive === false || status.is_active === false ? 'inactive' : '',
            status.hasTerminationDate || status.has_termination_date ? 'terminated' : '',
            status.hrPoolStatus || status.hr_pool_status || ''
        ].filter(Boolean).join(' · ') || '—';
        return `<tr>
            <td>#${escapeHtml(row.reportId ?? row.report_id ?? '—')}</td>
            <td>${escapeHtml(row.staffId ?? row.staff_id ?? '—')}</td>
            <td>${escapeHtml(row.reportStatus || row.report_status || 'draft')}</td>
            <td>${escapeHtml(row.reason || 'outside_active_roster')}</td>
            <td>${escapeHtml(staffStatus)}</td>
        </tr>`;
    }).join('');
    const overflow = payload.reports.length > 24
        ? `<p class="hr-salary-reconciliation-note">Показано 24 з ${payload.reports.length}; повний список доступний в export reconciliation fields.</p>`
        : '';
    return `<section class="hr-salary-off-roster" aria-label="Draft reports поза активним HR roster">
        <div class="hr-salary-off-roster-head">
            <div>
                <strong>Draft reports поза активним HR roster</strong>
                <span>Не змішуються з активною зарплатною відомістю. Drill-down без ПІБ, ставок і сум.</span>
            </div>
            <b>${payload.count}</b>
        </div>
        <div class="hr-salary-reconciliation-chips">${chips || '<span class="hr-salary-reconciliation-chip">uncategorized: 0</span>'}</div>
        <div class="hr-salary-reconciliation-table-wrap">
            <table class="hr-salary-reconciliation-table">
                <thead><tr><th>Report ID</th><th>Staff ID</th><th>Status</th><th>Reason</th><th>Staff status</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
        ${overflow}
    </section>`;
}

function hrCanUsePayrollAction(action) {
    const legacyAllowed = typeof canUseAction === 'function'
        ? canUseAction(action) === true
        : (typeof canAccess === 'function' && canAccess(action) === true);
    if (!legacyAllowed) return false;
    if (action === 'view_payroll') return canUseHrCapability('hr.payroll.view');
    return canUseHrCapability('hr.payroll.manage');
}

function renderSalaryPeriodControls(data = {}) {
    const activation = normalizeSalaryPayrollActivation(data);
    const lock = data.period_lock || { is_locked: false };
    const reconciliation = data.reconciliation || {};
    const events = Array.isArray(data.events) ? data.events : [];
    const period = data.period || {};
    const isCustomPeriod = period.mode === 'range';
    const periodLabel = period.from && period.to
        ? `${formatSalaryPeriodDate(period.from)} – ${formatSalaryPeriodDate(period.to)}`
        : '';
    const statusEl = document.getElementById('salaryPeriodStatus');
    const reconciliationEl = document.getElementById('salaryReconciliation');
    const eventsEl = document.getElementById('salaryPeriodEvents');
    const commitBtn = document.getElementById('btnCommitSalary');
    const adjustmentBtn = document.getElementById('btnAddAdjustment');
    const refreshBtn = document.getElementById('btnRefreshSalaryReconciliation');
    const lockBtn = document.getElementById('btnLockSalaryPeriod');
    const unlockBtn = document.getElementById('btnUnlockSalaryPeriod');
    const reverseBtn = document.getElementById('btnReverseSalary');
    const isLocked = lock.is_locked === true;
    const canViewPayroll = hrCanUsePayrollAction('view_payroll');
    const canManageAccrual = hrCanUsePayrollAction('manage_payroll_accrual');
    const canClosePeriod = hrCanUsePayrollAction('close_payroll_period');
    const canReversePayment = hrCanUsePayrollAction('reverse_payroll_payment');

    if (statusEl) {
        statusEl.classList.toggle('is-locked', isLocked);
        const actor = isLocked && lock.locked_by ? ` · ${escapeHtml(lock.locked_by)}` : '';
        statusEl.innerHTML = isCustomPeriod
            ? `Фільтр періоду: ${escapeHtml(periodLabel)} · дії з нарахуванням доступні для повного місяця`
            : isLocked
            ? `Період закрито${actor}${lock.note ? ` · ${escapeHtml(lock.note)}` : ''}`
            : activation.readOnly
            ? 'Історичний payroll-період · тільки перегляд'
            : `Період відкрито${lock.unlocked_by ? ` · ${escapeHtml(lock.unlocked_by)}` : ''} · новий payroll workflow`;
    }

    if (commitBtn) {
        commitBtn.textContent = 'Розрахувати';
        commitBtn.hidden = !canManageAccrual;
        commitBtn.disabled = !canManageAccrual || isLocked || isCustomPeriod || activation.readOnly;
    }
    if (adjustmentBtn) {
        adjustmentBtn.hidden = !canManageAccrual;
        adjustmentBtn.disabled = !canManageAccrual || isLocked || isCustomPeriod || activation.readOnly;
    }
    if (refreshBtn) {
        refreshBtn.hidden = !canViewPayroll;
        refreshBtn.disabled = !canViewPayroll || isCustomPeriod;
    }
    if (lockBtn) {
        lockBtn.hidden = !canClosePeriod || isLocked || activation.readOnly;
        lockBtn.disabled = !canClosePeriod || isCustomPeriod || activation.readOnly;
    }
    if (unlockBtn) {
        unlockBtn.hidden = !canClosePeriod || !isLocked || activation.legacyReopenDisabled;
        unlockBtn.disabled = !canClosePeriod || isCustomPeriod || activation.legacyReopenDisabled;
    }
    if (reverseBtn) {
        reverseBtn.hidden = !canReversePayment;
        reverseBtn.disabled = !canReversePayment || activation.legacyReverseDisabled || isCustomPeriod || (Number(reconciliation.finance_salary_count || 0) === 0 && Number(reconciliation.payroll_count || 0) === 0);
    }

    if (reconciliationEl) {
        if (isCustomPeriod) {
            reconciliationEl.innerHTML = `<div class="hr-salary-period-note">Показано розрахунок за обраний календарний період. Звірка, закриття, сторно і нарахування лишаються привʼязаними до місяця ${escapeHtml(data.month || '')}.</div>`;
        } else {
        const variance = Number(reconciliation.variance || 0);
        const statusClass = reconciliation.status === 'ok' ? 'green' : 'yellow';
        const reconciliationWarnings = Array.isArray(reconciliation.warnings) ? reconciliation.warnings : [];
        reconciliationEl.innerHTML = `
            <div class="hr-summary">
                <div class="hr-summary-card"><div class="value">${fmtMoney(Number(reconciliation.payroll_total || 0))}</div><div class="label">Активна зарплата</div></div>
                <div class="hr-summary-card"><div class="value">${fmtMoney(Number(reconciliation.finance_salary_total || 0))}</div><div class="label">Finance salary</div></div>
                <div class="hr-summary-card"><div class="value">${fmtMoney(Number(reconciliation.finance_reversal_total || 0))}</div><div class="label">Сторно</div></div>
                <div class="hr-summary-card ${statusClass}"><div class="value">${fmtMoney(variance)}</div><div class="label">Різниця</div></div>
                <div class="hr-summary-card"><div class="value">${Number(reconciliation.orphan_salary_count || 0) + Number(reconciliation.missing_finance_count || 0)}</div><div class="label">Хвости</div></div>
                <div class="hr-summary-card"><div class="value">${Number(reconciliation.stored_draft_count || 0)}</div><div class="label">Збережені чернетки</div></div>
                <div class="hr-summary-card ${Number(reconciliation.freelance_draft_count || 0) > 0 ? 'yellow' : ''}"><div class="value">${Number(reconciliation.freelance_draft_count || 0)}</div><div class="label">Чернетки фрилансерів окремо</div></div>
            </div>
            ${reconciliationWarnings.length ? `<div class="hr-payroll-additional-warning" role="alert">
                ${reconciliationWarnings.map(warning => `<div><code>${escapeHtml(warning.code || 'PAYROLL_RECONCILIATION_WARNING')}</code> — ${escapeHtml(warning.message || '')}</div>`).join('')}
            </div>` : ''}
            ${renderSalaryOffRosterDraftReports(reconciliation)}
        `;
        }
    }

    if (eventsEl) {
        eventsEl.innerHTML = isCustomPeriod ? '' : renderSalaryPeriodEvents(events);
    }
}

function salaryTransparency(row = {}) {
    return row.payroll_transparency || row.payrollTransparency || {
        physicalHours: row.physical_hours ?? row.hours_worked ?? 0,
        baseRoleHours: row.base_role_hours ?? row.hours_worked ?? 0,
        additionalRoleHours: row.additional_role_hours ?? 0,
        additionalAmount: row.additional_pay ?? 0,
        additionalRoles: row.additional_roles || []
    };
}

function salaryAdditionalRoleBlocker(role = {}, blockers = []) {
    if (role.blockerCode || role.blocker_code) {
        return {
            code: role.blockerCode || role.blocker_code,
            message: role.blockerMessage || role.blocker_message || role.blockerCode || role.blocker_code
        };
    }
    return blockers.find(issue => (
        (!issue.professionKey && !issue.profession_key
            || (issue.professionKey || issue.profession_key) === (role.professionKey || role.profession_key))
        && (!issue.date || issue.date === (role.workDate || role.work_date))
    )) || null;
}

function renderSalaryAdditionalRoleDetails(row = {}) {
    const transparency = salaryTransparency(row);
    const roles = Array.isArray(transparency.additionalRoles)
        ? transparency.additionalRoles
        : (Array.isArray(row.additional_roles) ? row.additional_roles : []);
    const blockers = Array.isArray(row.payroll_blocking_issues) ? row.payroll_blocking_issues : [];
    if (!roles.length && !blockers.length) {
        return '<div class="hr-payroll-additional-empty">Додаткових оплачуваних професій немає.</div>';
    }
    const lines = roles.map(role => {
        const blocker = salaryAdditionalRoleBlocker(role, blockers);
        const blocked = role.status === 'blocked'
            || role.amount === null
            || role.amount === undefined
            || Boolean(blocker);
        const references = [
            role.attendanceRef ? `attendance #${role.attendanceRef}` : '',
            role.segmentRef ? `segment #${role.segmentRef}` : '',
            role.roleRef ? `role #${role.roleRef}` : ''
        ].filter(Boolean).join(' · ');
        const amount = blocked ? 'Не розраховано' : `+${fmtMoney(Number(role.amount || 0))}`;
        const rateUnit = normalizeStaffRateUnit(role.rateUnit || role.rate_unit || 'hour');
        const rateLabel = role.rate === null || role.rate === undefined
            ? 'ставку не визначено'
            : formatStaffRate(Number(role.rate), rateUnit);
        const quantityLabel = rateUnit === 'day' ? 'За вихід' : rateUnit === 'month' ? 'Місячна складова'
            : `${Number(role.hours || 0).toLocaleString('uk-UA')} год`;
        const multiplierLabel = role.multiplier === null || role.multiplier === undefined
            ? 'multiplier не визначено'
            : `multiplier ${Number(role.multiplier).toLocaleString('uk-UA')}`;
        return `<div class="hr-payroll-additional-role ${blocked ? 'is-warning' : ''}">
            <div>
                <strong>${escapeHtml(professionTitle(role.professionKey) || role.professionKey || '—')}</strong>
                <span>${escapeHtml(quantityLabel)} · ${escapeHtml(rateLabel)}${rateUnit === 'hour' ? ` · ${escapeHtml(multiplierLabel)}` : ''}</span>
            </div>
            <b>${escapeHtml(amount)}</b>
            ${blocker ? `<div><code>${escapeHtml(blocker.code || 'PAYROLL_BLOCKED')}</code> — ${escapeHtml(blocker.message || '')}</div>` : ''}
            <small>${escapeHtml([role.formula ? `Формула: ${role.formula}` : '', role.exceptionReason ? `Причина: ${role.exceptionReason}` : '', references || role.policyVersion || 'Немає snapshot reference'].filter(Boolean).join(' · '))}</small>
        </div>`;
    });
    if (blockers.length) {
        lines.push(`<div class="hr-payroll-additional-warning" role="alert">
            ${blockers.map(issue => `<code>${escapeHtml(issue.code || 'PAYROLL_BLOCKED')}</code> — ${escapeHtml(issue.message || 'Compensation snapshot потребує перевірки')}`).join('<br>')}
        </div>`);
    }
    return lines.join('');
}

const PAYROLL_INSTALLMENT_KIND_LABELS = {
    advance: 'Аванс',
    final: 'Фінальна зарплата'
};

const PAYROLL_INSTALLMENT_STATUS_LABELS = {
    draft: 'Чернетка',
    approved: 'Погоджено',
    due: 'До сплати',
    overdue: 'Прострочено',
    partially_paid: 'Частково виплачено',
    paid: 'Виплачено',
    overpaid: 'Переплата',
    reversed: 'Сторновано',
    not_due: 'Не до сплати',
    cancelled: 'Скасовано',
    invalid_ledger: 'Конфлікт'
};

const PAYROLL_BLOCKER_MESSAGES = {
    PAYROLL_LEAVE_POLICY_UNDEFINED: 'Для відпустки, лікарняного, вихідного або неоплачуваного дня потрібно явно вказати payroll policy. Погодження заблоковано без правила оплати.',
    PAYROLL_LEAVE_POLICY_UNSUPPORTED: 'Вказана payroll policy для відсутності не підтримується canonical payroll calculator. Погодження заблоковано.',
    PAYROLL_ATTENDANCE_OPEN: 'Є незакритий запис відвідування. Погодження payroll можливе тільки після закриття табеля.',
    PAYROLL_MONTHLY_NORM_REQUIRED: 'Не визначена місячна норма для розрахунку зарплати. Погодження заблоковано.',
    PAYROLL_ADVANCE_PLANNED_NORM_REQUIRED: 'Не визначена планова норма для авансу. Погодження заблоковано.'
};

function payrollBlockerMessage(issue = {}) {
    const code = String(issue.code || '').trim();
    return PAYROLL_BLOCKER_MESSAGES[code] || issue.message || 'Payroll потребує перевірки перед погодженням.';
}

function payrollInstallmentBlockers(installment = {}) {
    const direct = Array.isArray(installment.blockers) ? installment.blockers : [];
    const blocking = Array.isArray(installment.blockingIssues) ? installment.blockingIssues : [];
    const payroll = Array.isArray(installment.payrollBlockingIssues) ? installment.payrollBlockingIssues : [];
    const snapshot = installment.calculationSnapshot || installment.calculation_snapshot || {};
    const snapshotBlockers = Array.isArray(snapshot.blockers) ? snapshot.blockers : [];
    return [...direct, ...blocking, ...payroll, ...snapshotBlockers];
}

function renderPayrollInstallmentBlockers(installment = {}) {
    const blockers = payrollInstallmentBlockers(installment);
    if (!blockers.length) return '';
    return `<div class="hr-payroll-additional-warning" role="alert">
        ${blockers.map(issue => `<div><code>${escapeHtml(issue.code || 'PAYROLL_BLOCKED')}</code> — ${escapeHtml(payrollBlockerMessage(issue))}</div>`).join('')}
    </div>`;
}

function payrollStatusTone(status = '') {
    if (['paid', 'approved', 'not_due'].includes(status)) return 'is-positive';
    if (['overdue', 'overpaid', 'invalid_ledger'].includes(status)) return 'is-negative';
    if (['partially_paid', 'draft'].includes(status)) return 'is-warning';
    if (status === 'reversed') return 'is-muted';
    return '';
}

function payrollInstallments(row = {}) {
    const direct = Array.isArray(row.installments) ? row.installments : [];
    const settlement = row.payroll_settlement || row.payrollSettlement || {};
    const nested = Array.isArray(settlement.installments) ? settlement.installments : [];
    return direct.length ? direct : nested;
}

function payrollMovements(installment = {}) {
    return Array.isArray(installment.movements)
        ? installment.movements
        : (Array.isArray(installment.paymentMovements) ? installment.paymentMovements : []);
}

function payrollAmount(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
}

function nullablePayrollAmount(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function formatPayrollFactAmount(value) {
    const amount = nullablePayrollAmount(value);
    return amount === null ? '—' : fmtMoney(amount);
}

function payrollIsoDate(value) {
    return value ? String(value).slice(0, 10) : '';
}

function payrollDisplayDate(value) {
    const date = payrollIsoDate(value);
    return date ? formatSalaryPeriodDate(date) : '—';
}

function defaultPayrollBusinessContext() {
    if (typeof getCrmBusinessContext === 'function') return getCrmBusinessContext() || 'event_genix';
    return 'event_genix';
}

function payrollApiPath(path, businessContext = '') {
    const context = businessContext || defaultPayrollBusinessContext();
    const separator = path.includes('?') ? '&' : '?';
    return `${path}${separator}businessContext=${encodeURIComponent(context)}`;
}

function payrollIdempotencyKey(prefix, id) {
    const random = Math.random().toString(36).slice(2, 10);
    return `${prefix}-${id}-${Date.now()}-${random}`;
}

async function fetchPayrollPaymentOptions(businessContext = defaultPayrollBusinessContext()) {
    const data = await crmApiFetch(payrollApiPath('/api/payroll/payment-options', businessContext));
    if (!data?.success) throw new Error(data?.error || 'Не вдалося завантажити рахунки і категорії');
    return data;
}

function payrollOptionRows(rows = []) {
    return rows.map(row => ({
        value: String(row.id),
        label: `${row.emoji || row.icon || ''} ${row.name || `#${row.id}`}`.trim()
    }));
}

async function approvePayrollInstallmentFromUi(installmentId) {
    const businessContext = defaultPayrollBusinessContext();
    const confirmed = await formModal('Погодити частину зарплати', [
        { key: 'businessContext', label: 'Business context', defaultValue: businessContext, required: true },
        { key: 'note', type: 'note', text: 'Погодження фіксує locked amount. Після цього сума не перераховується заднім числом.' }
    ], { okText: 'Погодити' });
    if (!confirmed) return false;
    const data = await crmApiFetch(payrollApiPath(`/api/payroll/installments/${Number(installmentId)}/approve`, confirmed.businessContext), {
        method: 'POST',
        body: {}
    });
    if (!data?.success) throw new Error(data?.error || 'Не вдалося погодити');
    return true;
}

async function cancelPayrollAdvanceFromUi(installmentId) {
    const reason = await promptModal('Причина скасування авансу', {
        placeholder: 'Наприклад: аванс цього місяця не виплачується'
    });
    if (reason === null) return false;
    if (!String(reason).trim()) throw new Error('Причина скасування авансу обов’язкова');
    const data = await crmApiFetch(`/api/payroll/installments/${Number(installmentId)}/cancel`, {
        method: 'POST',
        body: { reason: String(reason).trim() }
    });
    if (!data?.success) throw new Error(data?.error || 'Не вдалося скасувати аванс');
    return true;
}

async function updatePayrollScheduleFromUi(installmentId, currentDate = '') {
    const result = await formModal('Змінити планову дату виплати', [
        { key: 'scheduledPaymentDate', label: 'Планова дата', type: 'date', defaultValue: payrollIsoDate(currentDate), required: true },
        { key: 'reason', label: 'Причина', required: true, placeholder: 'Наприклад: погоджено з директором' },
        { key: 'note', type: 'note', text: 'Автоматичного перенесення вихідних немає. Approved installments не змінюються.' }
    ], { okText: 'Зберегти дату' });
    if (!result) return false;
    const data = await crmApiFetch(`/api/payroll/installments/${Number(installmentId)}/schedule`, {
        method: 'PATCH',
        body: {
            scheduledPaymentDate: result.scheduledPaymentDate,
            reason: result.reason
        }
    });
    if (!data?.success) throw new Error(data?.error || 'Не вдалося змінити планову дату');
    return true;
}

async function confirmPayrollPaymentFromUi(installmentId, defaultAmount = 0) {
    const businessContext = defaultPayrollBusinessContext();
    const options = await fetchPayrollPaymentOptions(businessContext);
    const expenseCategories = payrollOptionRows(options.categories?.expense || []);
    const accounts = payrollOptionRows(options.accounts || []);
    if (!expenseCategories.length || !accounts.length) {
        throw new Error('Для підтвердження потрібні активні expense category і рахунок у Finance');
    }
    const today = new Date().toISOString().slice(0, 10);
    const result = await formModal('Підтвердити виплату зарплати', [
        { key: 'actualPaymentDate', label: 'Фактична дата', type: 'date', defaultValue: today, required: true },
        { key: 'amount', label: 'Сума', type: 'number', defaultValue: Math.max(0, Math.round((Number(defaultAmount) + Number.EPSILON) * 100) / 100), required: true },
        { key: 'accountId', label: 'Рахунок', type: 'select', options: accounts, required: true },
        { key: 'paymentMethod', label: 'Спосіб оплати', type: 'select', options: (options.paymentMethods || ['cash', 'card', 'transfer', 'mixed']).map(method => ({ value: method, label: method })), required: true },
        { key: 'categoryId', label: 'Finance category', type: 'select', options: expenseCategories, required: true },
        { key: 'businessContext', label: 'Business context', defaultValue: options.businessContext || businessContext, required: true },
        { key: 'reason', label: 'Коментар', placeholder: 'Підтверджено директором / бухгалтерією' }
    ], { okText: 'Підтвердити виплату' });
    if (!result) return false;
    const data = await crmApiFetch(payrollApiPath(`/api/payroll/installments/${Number(installmentId)}/payments/confirm`, result.businessContext), {
        method: 'POST',
        headers: { 'Idempotency-Key': payrollIdempotencyKey('payroll-confirm', installmentId) },
        body: {
            actualPaymentDate: result.actualPaymentDate,
            amount: Number(result.amount),
            accountId: Number(result.accountId),
            paymentMethod: result.paymentMethod,
            categoryId: Number(result.categoryId),
            reason: result.reason || 'Payroll payment confirmed from UI'
        }
    });
    if (!data?.success) throw new Error(data?.error || 'Не вдалося підтвердити виплату');
    return true;
}

async function reversePayrollMovementFromUi(movementId, defaultAmount = 0) {
    const businessContext = defaultPayrollBusinessContext();
    const options = await fetchPayrollPaymentOptions(businessContext);
    const incomeCategories = payrollOptionRows(options.categories?.income || []);
    const accounts = payrollOptionRows(options.accounts || []);
    if (!incomeCategories.length || !accounts.length) {
        throw new Error('Для сторно потрібні active income category і рахунок у Finance');
    }
    const today = new Date().toISOString().slice(0, 10);
    const result = await formModal('Сторнувати зарплатну виплату', [
        { key: 'actualPaymentDate', label: 'Дата сторно', type: 'date', defaultValue: today, required: true },
        { key: 'amount', label: 'Сума сторно', type: 'number', defaultValue: Math.max(0, Math.round(defaultAmount)), required: true },
        { key: 'accountId', label: 'Рахунок', type: 'select', options: accounts, required: true },
        { key: 'paymentMethod', label: 'Спосіб оплати', type: 'select', options: (options.paymentMethods || ['cash', 'card', 'transfer', 'mixed']).map(method => ({ value: method, label: method })), required: true },
        { key: 'categoryId', label: 'Finance income category', type: 'select', options: incomeCategories, required: true },
        { key: 'businessContext', label: 'Business context', defaultValue: options.businessContext || businessContext, required: true },
        { key: 'reason', label: 'Причина сторно', required: true }
    ], { type: 'warning', okText: 'Створити сторно' });
    if (!result) return false;
    const data = await crmApiFetch(payrollApiPath(`/api/payroll/payments/${Number(movementId)}/reverse`, result.businessContext), {
        method: 'POST',
        headers: { 'Idempotency-Key': payrollIdempotencyKey('payroll-reverse', movementId) },
        body: {
            actualPaymentDate: result.actualPaymentDate,
            amount: Number(result.amount),
            accountId: Number(result.accountId),
            paymentMethod: result.paymentMethod,
            categoryId: Number(result.categoryId),
            reason: result.reason
        }
    });
    if (!data?.success) throw new Error(data?.error || 'Не вдалося створити сторно');
    return true;
}

async function handlePayrollInstallmentAction(button) {
    if (button.disabled) return;
    const action = button.dataset.payrollInstallmentAction;
    const id = Number(button.dataset.installmentId || button.dataset.movementId || 0);
    if (!action || !id) return;
    button.disabled = true;
    try {
        if (action === 'approve') await approvePayrollInstallmentFromUi(id);
        if (action === 'cancel') await cancelPayrollAdvanceFromUi(id);
        if (action === 'schedule') await updatePayrollScheduleFromUi(id, button.dataset.currentDate || '');
        if (action === 'confirm') await confirmPayrollPaymentFromUi(id, Number(button.dataset.balance || 0));
        if (action === 'reverse') await reversePayrollMovementFromUi(id, Number(button.dataset.amount || 0));
        showNotification('Payroll дію виконано', 'success');
        await loadSalary();
    } catch (error) {
        const message = error?.message || 'Payroll дія не виконана';
        showNotification(message.includes('409') ? 'Конфлікт payroll дії. Оновіть дані і повторіть.' : message, 'error');
    } finally {
        if (button.isConnected) button.disabled = false;
    }
}

function renderPayrollInstallmentActions(installment = {}) {
    const id = Number(installment.id || 0);
    if (!id) return '';
    const workflow = installment.workflowStatus || installment.workflow_status || 'draft';
    const status = installment.settlementStatus || workflow;
    const balance = payrollAmount(installment.outstandingAmount ?? installment.outstanding_amount ?? installment.balanceAmount ?? 0);
    const canAccrual = hrCanUsePayrollAction('manage_payroll_accrual');
    const canApprove = hrCanUsePayrollAction('approve_payroll_installment');
    const canConfirm = hrCanUsePayrollAction('confirm_payroll_payment');
    const blockers = payrollInstallmentBlockers(installment);
    const blockerTitle = blockers.length ? blockers.map(payrollBlockerMessage).join(' ') : '';
    const buttons = [];
    if (canAccrual && workflow === 'draft') {
        buttons.push(`<button type="button" class="hr-payroll-installment-action" data-payroll-installment-action="schedule" data-installment-id="${id}" data-current-date="${escapeHtml(installment.scheduledPaymentDate || '')}">Планова дата</button>`);
    }
    if (canApprove && workflow === 'draft') {
        buttons.push(`<button type="button" class="hr-payroll-installment-action" data-payroll-installment-action="approve" data-installment-id="${id}" ${blockers.length ? `disabled title="${escapeHtml(blockerTitle)}" aria-disabled="true"` : ''}>Погодити</button>`);
        if (installment.kind === 'advance') {
            buttons.push(`<button type="button" class="hr-payroll-installment-action is-danger" data-payroll-installment-action="cancel" data-installment-id="${id}">Скасувати аванс</button>`);
        }
    }
    if (canConfirm && ['approved', 'overdue', 'partially_paid'].includes(status) && balance > 0) {
        buttons.push(`<button type="button" class="hr-payroll-installment-action is-primary" data-payroll-installment-action="confirm" data-installment-id="${id}" data-balance="${balance}">Підтвердити виплату</button>`);
    }
    return buttons.length ? `<div class="hr-payroll-installment-actions">${buttons.join('')}</div>` : '';
}

function renderPayrollMovementHistory(installment = {}) {
    const movements = payrollMovements(installment);
    if (!movements.length) return '<div class="hr-payroll-installment-empty">Фактичних виплат ще немає.</div>';
    const canReverse = hrCanUsePayrollAction('reverse_payroll_payment');
    return `<div class="hr-payroll-payment-history">${movements.map(movement => {
        const isPayment = movement.movementType === 'payment';
        const amount = payrollAmount(movement.amount);
        const recordedAt = formatPayrollEventTime(movement.createdAt || movement.created_at) || '—';
        const recordedAtLabel = isPayment ? 'підтверджено' : 'сторно створено';
        return `<div class="hr-payroll-payment-row ${isPayment ? '' : 'is-reversal'}">
            <span>${escapeHtml(isPayment ? 'payment' : 'reversal')} · ${payrollDisplayDate(movement.actualPaymentDate)}</span>
            <strong>${isPayment ? '' : '−'}${fmtMoney(amount)}</strong>
            <small>${escapeHtml(movement.actorUsername || '—')} · ${escapeHtml(recordedAtLabel)} ${escapeHtml(recordedAt)} · finance #${escapeHtml(movement.financeTransactionId || '—')}</small>
            ${canReverse && isPayment ? `<button type="button" class="hr-payroll-installment-action is-danger" data-payroll-installment-action="reverse" data-movement-id="${Number(movement.id)}" data-amount="${amount}">Сторно</button>` : ''}
        </div>`;
    }).join('')}</div>`;
}

function renderSalaryInstallments(row = {}) {
    const installments = payrollInstallments(row);
    if (!installments.length) {
        const reportId = row.payroll_report_id ?? row.reportId ?? null;
        const settlement = row.payroll_settlement || row.payrollSettlement || {};
        const legacy = settlement.legacy || null;
        if (!reportId) {
            return '<section class="hr-payroll-installments is-legacy"><div class="hr-payroll-installment-empty">Нарахування за цей місяць ще не створено.</div></section>';
        }
        const legacyMessage = legacy?.message
            || (legacy?.historicalStatus === 'legacy_accounted'
                ? 'Історично враховано; факт виплати користувачем не підтверджено'
                : `Історичний статус: ${legacy?.historicalStatus || legacy?.reportStatus || row.payroll_status || 'невідомий'}. Факт виплати не підтверджено.`);
        return `<section class="hr-payroll-installments is-legacy">
            <div class="hr-payroll-installment-empty">${escapeHtml(legacyMessage)}</div>
        </section>`;
    }
    return `<section class="hr-payroll-installments" aria-label="Факт виплати зарплати">
        ${installments.map(installment => {
            const status = installment.settlementStatus || installment.workflowStatus || 'draft';
            const movements = payrollMovements(installment);
            const paidDates = [...new Set(movements
                .filter(movement => movement.movementType === 'payment')
                .map(movement => payrollDisplayDate(movement.actualPaymentDate))
                .filter(date => date && date !== '—'))];
            const approvedBy = installment.approvedByUsername
                ? `${installment.approvedByUsername}${installment.approvedByRole ? ` · ${installment.approvedByRole}` : ''}`
                : '—';
            return `<article class="hr-payroll-installment ${payrollStatusTone(status)}">
                <header>
                    <div>
                        <strong>${escapeHtml(PAYROLL_INSTALLMENT_KIND_LABELS[installment.kind] || installment.kind || 'Частина')}</strong>
                        <span>${payrollDisplayDate(installment.earningFrom)} – ${payrollDisplayDate(installment.earningTo)}</span>
                    </div>
                    <span class="hr-payroll-installment-status">${escapeHtml(PAYROLL_INSTALLMENT_STATUS_LABELS[status] || status)}</span>
                </header>
                <div class="hr-payroll-installment-grid">
                    <div><span>calculated</span><strong>${fmtMoney(payrollAmount(installment.calculatedAmount))}</strong></div>
                    <div><span>paid</span><strong>${fmtMoney(payrollAmount(installment.paidAmount))}</strong></div>
                    <div><span>balance</span><strong>${fmtMoney(payrollAmount(installment.outstandingAmount))}</strong></div>
                    <div><span>план</span><strong>${payrollDisplayDate(installment.scheduledPaymentDate)}</strong></div>
                    <div><span>факт</span><strong>${escapeHtml(paidDates.join(', ') || '—')}</strong></div>
                    <div><span>погодив</span><strong>${escapeHtml(approvedBy)}</strong><small>${escapeHtml(formatPayrollEventTime(installment.approvedAt) || '')}</small></div>
                </div>
                ${renderPayrollInstallmentBlockers(installment)}
                ${renderPayrollInstallmentActions(installment)}
                ${renderPayrollMovementHistory(installment)}
            </article>`;
        }).join('')}
    </section>`;
}

function renderSalaryEmployeeItem(s = {}, itemIndex = 0, groupIndex = 0) {
    const staffDepartment = payrollStaffDepartmentSubtitle(s);
    const daysWorked = Number(s.days_worked || 0);
    const hoursWorked = Number(s.hours_worked || 0);
    const baseSalary = Number(s.base_salary || 0);
    const additionalPay = Number(s.additional_pay || 0);
    const overtimePay = Number(s.overtime_pay || 0);
    const kpiBonus = Number(s.kpi_bonus || s.kpi_bonus_amount || 0);
    const bonuses = Number(s.bonuses || 0) + Number(s.tips || 0);
    const deductions = Number(s.deductions || 0) + Number(s.penalties || 0);
    const advances = Number(s.advances || 0);
    const totalSalary = Number(s.total_salary || 0);
    const paidAmount = nullablePayrollAmount(s.paid_amount);
    const balanceAmount = nullablePayrollAmount(s.outstanding_amount ?? s.balance_amount);
    const transparency = salaryTransparency(s);
    const detailId = `payroll-salary-detail-${groupIndex}-${itemIndex}`;

    return `<article class="hr-payroll-item hr-payroll-salary-item">
        <div class="hr-payroll-item-summary hr-payroll-salary-summary">
            <div class="hr-payroll-identity">
                <strong>${escapeHtml(s.staff_name || 'Без імені')}</strong>
                <span>${escapeHtml(staffDepartment)}</span>
            </div>
            <div class="hr-payroll-primary-metric">
                <span class="hr-payroll-field-label">Час</span>
                <strong>${daysWorked} дн · ${hoursWorked} год</strong>
            </div>
            <div class="hr-payroll-primary-metric">
                <span class="hr-payroll-field-label">Базова</span>
                <strong>${fmtMoney(baseSalary)}</strong>
            </div>
            <div class="hr-payroll-primary-metric hr-payroll-primary-metric--total">
                <span class="hr-payroll-field-label">Нараховано</span>
                <strong>${fmtMoney(totalSalary)}</strong>
            </div>
            <div class="hr-payroll-primary-metric">
                <span class="hr-payroll-field-label">Виплачено</span>
                <strong>${formatPayrollFactAmount(paidAmount)}</strong>
            </div>
            <div class="hr-payroll-primary-metric">
                <span class="hr-payroll-field-label">Залишок</span>
                <strong>${formatPayrollFactAmount(balanceAmount)}</strong>
            </div>
            <button type="button" class="hr-payroll-detail-toggle" data-payroll-detail-toggle aria-expanded="false" aria-controls="${detailId}">
                <span data-payroll-detail-label>Деталі</span>
                <span class="hr-payroll-detail-caret" aria-hidden="true"></span>
            </button>
        </div>
        <div id="${detailId}" class="hr-payroll-details" hidden>
            <section class="hr-payroll-rate-detail">
                <span class="hr-payroll-field-label">Професійні ставки та розподіл</span>
                <div class="hr-payroll-rate-summary">${renderSalaryRateSummary(s)}</div>
            </section>
            <section class="hr-payroll-role-hours" aria-label="Фізичні та оплачувані години професій">
                <div><span>Фізичні години</span><strong>${Number(transparency.physicalHours || 0).toLocaleString('uk-UA')} год</strong></div>
                <div><span>Основна професія</span><strong>${Number(transparency.baseRoleHours || 0).toLocaleString('uk-UA')} год</strong></div>
                <div><span>Додаткова професія</span><strong>${Number(transparency.additionalRoleHours || 0).toLocaleString('uk-UA')} год</strong></div>
                <p>Оплачувані години професій можуть перевищувати фізичні години через одночасну роботу.</p>
            </section>
            <section class="hr-payroll-additional-detail">
                <span class="hr-payroll-field-label">Одночасна додаткова оплата</span>
                ${renderSalaryAdditionalRoleDetails(s)}
            </section>
            ${renderSalaryInstallments(s)}
            <div class="hr-payroll-detail-grid">
                <div class="hr-payroll-detail-card is-positive"><span>Додаткова професія</span><strong>${additionalPay ? `+${fmtMoney(additionalPay)}` : '—'}</strong></div>
                <div class="hr-payroll-detail-card"><span>Переробки</span><strong>${overtimePay ? fmtMoney(overtimePay) : '—'}</strong></div>
                <div class="hr-payroll-detail-card is-positive"><span>KPI score</span><strong>інфо</strong><small>Не конвертується в гроші автоматично</small></div>
                <div class="hr-payroll-detail-card is-positive"><span>Ручний KPI bonus</span><strong>${kpiBonus ? `+${fmtMoney(kpiBonus)}` : '—'}</strong><small>Тільки фінальна зарплата</small></div>
                <div class="hr-payroll-detail-card is-positive"><span>Бонуси та чайові</span><strong>${bonuses ? `+${fmtMoney(bonuses)}` : '—'}</strong><small>Загальна бонусна частина</small></div>
                <div class="hr-payroll-detail-card is-negative"><span>Утримання та штрафи</span><strong>${deductions ? `−${fmtMoney(deductions)}` : '—'}</strong></div>
                <div class="hr-payroll-detail-card is-negative"><span>ЗРС</span><strong>${advances ? `−${fmtMoney(advances)}` : '—'}</strong></div>
            </div>
        </div>
    </article>`;
}

function renderSalaryRows(rows = []) {
    const message = payrollViewState.salary.allRows.length
        ? 'За поточними фільтрами працівників не знайдено'
        : 'Немає даних про зарплату за вибраний період';
    renderPayrollGroupedList('salary', document.getElementById('salaryList'), rows, {
        emptyMessage: message,
        renderItem: renderSalaryEmployeeItem
    });
}

function renderSalary(data) {
    salaryLoadState = { status: 'ready', context: salaryAccessContext() };
    const totals = data.totals || {};
    payrollViewState.salary.allRows = Array.isArray(data.data) ? data.data : [];
    renderSalaryPeriodControls(data);
    document.getElementById('salaryTotals').innerHTML = `
        <div class="hr-summary">
            <div class="hr-summary-card"><div class="value">${(totals.total_salary || 0).toLocaleString('uk-UA')} ₴</div><div class="label">Всього</div></div>
            <div class="hr-summary-card green"><div class="value">${(totals.total_base || 0).toLocaleString('uk-UA')} ₴</div><div class="label">Базова</div></div>
            <div class="hr-summary-card green"><div class="value">${(totals.total_additional || 0).toLocaleString('uk-UA')} ₴</div><div class="label">Одночасна доплата</div></div>
            <div class="hr-summary-card"><div class="value">${(totals.total_overtime || 0).toLocaleString('uk-UA')} ₴</div><div class="label">Переробки</div></div>
            <div class="hr-summary-card green"><div class="value">${(totals.total_bonuses || 0).toLocaleString('uk-UA')} ₴</div><div class="label">Бонуси</div></div>
            <div class="hr-summary-card green"><div class="value">${(totals.total_kpi_bonus || 0).toLocaleString('uk-UA')} ₴</div><div class="label">Ручний KPI bonus</div></div>
            <div class="hr-summary-card red"><div class="value">${(totals.total_deductions || 0).toLocaleString('uk-UA')} ₴</div><div class="label">Утримання</div></div>
            <div class="hr-summary-card red"><div class="value">${(totals.total_advances || 0).toLocaleString('uk-UA')} ₴</div><div class="label">ЗРС</div></div>
            <div class="hr-summary-card green"><div class="value">${formatPayrollFactAmount(totals.total_paid)}</div><div class="label">Виплачено</div></div>
            <div class="hr-summary-card"><div class="value">${formatPayrollFactAmount(totals.total_balance)}</div><div class="label">Залишок</div></div>
        </div>
    `;

    renderPayrollVisibleRows('salary');
}

const PAYROLL_PROFILE_WEEKDAYS = Object.freeze([
    { iso: 1, short: 'Пн' },
    { iso: 2, short: 'Вт' },
    { iso: 3, short: 'Ср' },
    { iso: 4, short: 'Чт' },
    { iso: 5, short: 'Пт' },
    { iso: 6, short: 'Сб' },
    { iso: 7, short: 'Нд' }
]);

function payrollProfileNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function payrollProfileRateUnitLabel(unit = 'hour') {
    return {
        hour: 'за годину',
        day: 'за вихід',
        month: 'місячний оклад'
    }[normalizeStaffRateUnit(unit)] || unit || '—';
}

function payrollProfileCurrentVersion(profile = {}, date = todayStr()) {
    if (profile.status === 'draft') return null;
    const versions = [...(profile.versions || []), profile.currentVersion, profile.current_version,
        profile.latestVersion, profile.latest_version].filter(Boolean);
    return versions.filter(version => {
        const from = String(version.effectiveFrom || version.effective_from || '').slice(0, 10);
        const to = String(version.effectiveTo || version.effective_to || '').slice(0, 10);
        return from && from <= date && (!to || to >= date);
    }).sort((a, b) => String(b.effectiveFrom || b.effective_from).localeCompare(String(a.effectiveFrom || a.effective_from))
        || Number(b.versionNumber || b.version_number || 0) - Number(a.versionNumber || a.version_number || 0))[0] || null;
}

function staffPayrollConditionsDate() {
    return document.getElementById('editPayrollConditionsDate')?.value || hrTodayKyivDate();
}

function payrollProfilePaymentHint(unit) {
    return { hour: 'Оплата за годину фактичної роботи.', day: 'Оплата за один вихід.',
        month: 'Місячний оклад. Нарахування виконується за чинними правилами зарплати.' }[unit] || '';
}

function staffPayrollFutureConditions(professionKey, date = staffPayrollConditionsDate()) {
    const key = normalizeProfessionKey(professionKey);
    const dates = new Set();
    const add = value => { if (value && value > date) dates.add(value); };
    staffPayrollProfileState.assignments.filter(row => staffPayrollAssignmentProfessionKey(row) === key).forEach(row => {
        add(staffPayrollAssignmentFrom(row));
        const end = staffPayrollAssignmentTo(row);
        if (end) add(addDaysString(end, 1));
    });
    staffPayrollProfileState.profiles.filter(profile => staffPayrollProfileProfessionKey(profile) === key).forEach(profile => {
        (profile.versions || []).forEach(version => {
            add(String(version.effectiveFrom || version.effective_from || '').slice(0, 10));
            const end = String(version.effectiveTo || version.effective_to || '').slice(0, 10);
            if (end) add(addDaysString(end, 1));
        });
    });
    const rows = [];
    let previous = staffPayrollEffectiveProfileForProfession(key, date);
    for (const changeDate of [...dates].sort()) {
        const current = staffPayrollEffectiveProfileForProfession(key, changeDate);
        if (current.profile?.id !== previous.profile?.id || current.version?.id !== previous.version?.id || current.source !== previous.source) {
            rows.push({ date: changeDate, ...current });
        }
        previous = current;
    }
    return rows;
}

function renderStaffPayrollFutureConditions(professionKey) {
    const rows = staffPayrollFutureConditions(professionKey);
    if (!rows.length) return '';
    return '<details class="hr-staff-payroll-profile-diff"><summary>Заплановані зміни: ' + rows.length + '</summary>'
        + rows.map(row => '<p>' + escapeHtml(row.date) + ' · ' + escapeHtml(row.profile?.title || 'Умови профілю не визначено')
            + (row.version ? ' · ' + escapeHtml(formatStaffRate(row.version.defaultRate ?? row.version.default_rate,
                row.version.rateUnit || row.version.rate_unit)) : '') + ' · ' + escapeHtml(staffPayrollProfileSourceLabel(row.source)) + '</p>').join('')
        + '</details>';
}

function payrollProfileLatestVersion(profile = {}) {
    return profile.latestVersion || profile.latest_version || payrollProfileCurrentVersion(profile);
}

function payrollProfileDayRateMap(version = {}) {
    const map = new Map();
    (version.dayRates || version.day_rates || []).forEach(rate => {
        const day = Number(rate.isoWeekday ?? rate.iso_weekday);
        const value = payrollProfileNumber(rate.rate, NaN);
        if (day >= 1 && day <= 7 && Number.isFinite(value)) map.set(day, value);
    });
    return map;
}

function payrollProfileRateForDay(version = {}, isoWeekday = 1) {
    const overrides = payrollProfileDayRateMap(version);
    if (overrides.has(Number(isoWeekday))) return overrides.get(Number(isoWeekday));
    return payrollProfileNumber(version.defaultRate ?? version.default_rate, 0);
}

function payrollProfileMoney(value) {
    return `${payrollProfileNumber(value).toLocaleString('uk-UA')} ₴`;
}

function payrollProfileVersionLabel(version = null) {
    if (!version) return 'немає активної версії';
    const number = Number((version.versionNumber ?? version.version_number) || 1);
    const from = version.effectiveFrom || version.effective_from || '—';
    const to = version.effectiveTo || version.effective_to || '';
    return `v${number} · з ${from}${to ? ` до ${to}` : ''}`;
}

function payrollProfileUsageCount(profile = {}) {
    return payrollProfileNumber(profile.affectedStaffCount ?? profile.affected_staff_count, 0);
}

function payrollProfileActiveAssignmentCount(profile = {}) {
    return payrollProfileNumber(profile.activeAssignmentCount ?? profile.active_assignment_count, 0);
}

function payrollProfileDefaultStaffCount(profile = {}) {
    return payrollProfileNumber(profile.defaultStaffCount ?? profile.default_staff_count, 0);
}

function payrollProfileIsReady(profile = {}) {
    const version = payrollProfileCurrentVersion(profile);
    return profile.status === 'active' && Boolean(version) && payrollProfileNumber(version.defaultRate ?? version.default_rate, 0) > 0;
}

function payrollProfileIsUsed(profile = {}) {
    return payrollProfileUsageCount(profile) > 0;
}

function payrollProfileOwnerLabel(profile = {}) {
    return profile.ownerStaffName || profile.owner_staff_name || '';
}

function payrollProfileKindLabel(kind = '') {
    return kind === 'personal' ? 'Персональні' : 'Спільні для професії';
}

function payrollProfileStatusLabel(status = '') {
    return {
        draft: 'Чернетка',
        active: 'Чинний',
        archived: 'Архівний'
    }[status] || status || '—';
}

function payrollProfileSearchHaystack(profile = {}) {
    return normalizeSearchText([
        profile.id,
        profile.title,
        profile.professionKey || profile.profession_key,
        profile.professionTitle || profile.profession_title,
        professionTitle(profile.professionKey || profile.profession_key),
        profile.profileKind || profile.profile_kind,
        profile.status,
        payrollProfileOwnerLabel(profile),
        profile.sourceProfileTitle || profile.source_profile_title
    ].filter(Boolean).join(' '));
}

function payrollProfileMatchesFilters(profile = {}) {
    const state = payrollProfilesState;
    const professionKey = normalizeProfessionKey(profile.professionKey || profile.profession_key);
    if (state.profession !== 'all' && professionKey !== state.profession) return false;
    const kind = profile.profileKind || profile.profile_kind || 'shared';
    if (state.kind !== 'all' && kind !== state.kind) return false;
    if (state.status !== 'all' && profile.status !== state.status) return false;
    const used = payrollProfileIsUsed(profile);
    if (state.usage === 'used' && !used) return false;
    if (state.usage === 'unused' && used) return false;
    const ready = payrollProfileIsReady(profile);
    if (state.readiness === 'ready' && !ready) return false;
    if (state.readiness === 'legacy' && ready) return false;
    const query = normalizeSearchText(state.query);
    return !query || payrollProfileSearchHaystack(profile).includes(query);
}

function payrollProfileFilteredRows() {
    return payrollProfilesState.profiles.filter(payrollProfileMatchesFilters);
}

function payrollProfileProfessionOptions() {
    const keys = new Set(payrollProfilesState.profiles.map(profile => normalizeProfessionKey(profile.professionKey || profile.profession_key)).filter(Boolean));
    hrProfessions.forEach(profession => {
        const key = normalizeProfessionKey(profession.key);
        if (key) keys.add(key);
    });
    return [...keys]
        .map(key => ({ key, label: professionTitle(key) || key }))
        .sort((a, b) => a.label.localeCompare(b.label, 'uk'));
}

function renderPayrollProfileFilterOptions() {
    const select = document.getElementById('payrollProfileProfessionFilter');
    if (!select) return;
    const current = payrollProfilesState.profession || 'all';
    select.innerHTML = '<option value="all">Усі професії</option>' + payrollProfileProfessionOptions()
        .map(option => `<option value="${escapeHtml(option.key)}">${escapeHtml(option.label)}</option>`)
        .join('');
    select.value = [...select.options].some(option => option.value === current) ? current : 'all';
    payrollProfilesState.profession = select.value;
}

function syncPayrollProfileFilterControls(visibleRows = null) {
    const rows = Array.isArray(visibleRows) ? visibleRows : payrollProfileFilteredRows();
    const state = payrollProfilesState;
    const search = document.getElementById('payrollProfileSearch');
    const profession = document.getElementById('payrollProfileProfessionFilter');
    const kind = document.getElementById('payrollProfileKindFilter');
    const status = document.getElementById('payrollProfileStatusFilter');
    const usage = document.getElementById('payrollProfileUsageFilter');
    const readiness = document.getElementById('payrollProfileReadinessFilter');
    const info = document.getElementById('payrollProfilesFilterInfo');
    const reset = document.getElementById('payrollProfilesFilterReset');
    const hasFilters = Boolean(normalizeSearchText(state.query))
        || state.profession !== 'all'
        || state.kind !== 'all'
        || state.status !== 'all'
        || state.usage !== 'all'
        || state.readiness !== 'all';
    if (search && search.value !== state.query) search.value = state.query;
    if (profession && profession.value !== state.profession) profession.value = state.profession;
    if (kind && kind.value !== state.kind) kind.value = state.kind;
    if (status && status.value !== state.status) status.value = state.status;
    if (usage && usage.value !== state.usage) usage.value = state.usage;
    if (readiness && readiness.value !== state.readiness) readiness.value = state.readiness;
    if (info) {
        info.textContent = state.loadStatus === 'ready' ? (hasFilters
            ? `Знайдено ${rows.length} із ${state.profiles.length}`
            : `${state.profiles.length} профілів`) : '— профілів';
    }
    if (reset) reset.hidden = !hasFilters;
}

function resetPayrollProfileFilters() {
    Object.assign(payrollProfilesState, {
        query: '',
        profession: 'all',
        kind: 'all',
        status: 'all',
        usage: 'all',
        readiness: 'all'
    });
    renderPayrollProfilesCatalog();
}

function payrollProfileVersionDayChips(version = null) {
    if (!version) return '<span class="hr-payroll-profile-day is-empty">Немає версії</span>';
    const unit = normalizeStaffRateUnit(version.rateUnit || version.rate_unit);
    if (unit === 'month') return '<span class="hr-payroll-profile-day is-empty">Для month overrides не застосовуються</span>';
    const defaultRate = payrollProfileNumber(version.defaultRate ?? version.default_rate, 0);
    const overrides = payrollProfileDayRateMap(version);
    return PAYROLL_PROFILE_WEEKDAYS.map(day => {
        const hasOverride = overrides.has(day.iso);
        const rate = hasOverride ? overrides.get(day.iso) : defaultRate;
        return `<span class="hr-payroll-profile-day${hasOverride ? ' is-override' : ''}">
            <strong>${day.short}</strong>${payrollProfileMoney(rate)}
        </span>`;
    }).join('');
}

function renderPayrollProfilesSummary(rows = []) {
    const root = document.getElementById('payrollProfilesSummary');
    if (!root) return;
    if (payrollProfilesState.loadStatus !== 'ready') {
        root.innerHTML = '<div class="hr-payroll-profile-empty-state">Кількість профілів і працівників невідома.</div>';
        return;
    }
    const all = payrollProfilesState.profiles;
    const shared = all.filter(profile => (profile.profileKind || profile.profile_kind) === 'shared').length;
    const personal = all.filter(profile => (profile.profileKind || profile.profile_kind) === 'personal').length;
    const archived = all.filter(profile => profile.status === 'archived').length;
    const ready = all.filter(payrollProfileIsReady).length;
    const affected = rows.reduce((sum, profile) => sum + payrollProfileUsageCount(profile), 0);
    root.innerHTML = `
        <div class="hr-summary">
            <div class="hr-summary-card"><div class="value">${all.length}</div><div class="label">Усього профілів</div></div>
            <div class="hr-summary-card green"><div class="value">${shared}</div><div class="label">Shared</div></div>
            <div class="hr-summary-card"><div class="value">${personal}</div><div class="label">Personal</div></div>
            <div class="hr-summary-card green"><div class="value">${ready}</div><div class="label">Profile-ready</div></div>
            <div class="hr-summary-card"><div class="value">${affected}</div><div class="label">Людей у фільтрі</div></div>
            <div class="hr-summary-card red"><div class="value">${archived}</div><div class="label">Архів</div></div>
        </div>`;
}

function renderPayrollProfileCard(profile = {}) {
    const selected = Number(profile.id) === Number(payrollProfilesState.selectedProfileId);
    const version = payrollProfileCurrentVersion(profile);
    const kind = profile.profileKind || profile.profile_kind || 'shared';
    const professionKey = normalizeProfessionKey(profile.professionKey || profile.profession_key);
    const affected = payrollProfileUsageCount(profile);
    const defaultStaff = payrollProfileDefaultStaffCount(profile);
    const assignments = payrollProfileActiveAssignmentCount(profile);
    const status = profile.status || 'draft';
    const ready = payrollProfileIsReady(profile);
    const owner = payrollProfileOwnerLabel(profile);
    const sourceTitle = profile.sourceProfileTitle || profile.source_profile_title;
    const sourceId = profile.sourceProfileId || profile.source_profile_id;
    return `<article class="hr-payroll-profile-card${selected ? ' is-selected' : ''} is-${escapeHtml(status)}" data-payroll-profile-id="${Number(profile.id)}">
        <header class="hr-payroll-profile-card-header">
            <div>
                <button type="button" class="hr-payroll-profile-title" data-profile-select="${Number(profile.id)}">${escapeHtml(profile.title || `Профіль #${profile.id}`)}</button>
                <div class="hr-payroll-profile-meta">${escapeHtml(professionTitle(professionKey) || professionKey || 'Без професії')}${owner ? ` · ${escapeHtml(owner)}` : ''}</div>
            </div>
            <div class="hr-payroll-profile-badges">
                <span class="hr-payroll-profile-badge">${escapeHtml(payrollProfileKindLabel(kind))}</span>
                <span class="hr-payroll-profile-badge is-${escapeHtml(status)}">${escapeHtml(payrollProfileStatusLabel(status))}</span>
                ${profile.isDefaultForProfession || profile.is_default_for_profession ? '<span class="hr-payroll-profile-badge is-default">Типовий для професії</span>' : ''}
                <span class="hr-payroll-profile-badge ${ready ? 'is-ready' : 'is-legacy'}">${ready ? 'profile-ready' : 'legacy gap'}</span>
            </div>
        </header>
        <div class="hr-payroll-profile-rate-grid">
            <div><span>Базова ставка</span><strong>${version ? payrollProfileMoney(version.defaultRate ?? version.default_rate) : '—'}</strong></div>
            <div><span>Одиниця</span><strong>${version ? escapeHtml(payrollProfileRateUnitLabel(version.rateUnit || version.rate_unit)) : '—'}</strong></div>
            <div><span>Версія</span><strong>${escapeHtml(payrollProfileVersionLabel(version))}</strong></div>
            <div><span>Працівники</span><strong>${affected}</strong><small>${assignments ? `${assignments} explicit` : ''}${defaultStaff ? `${assignments ? ' · ' : ''}${defaultStaff} default` : ''}</small></div>
        </div>
        <div class="hr-payroll-profile-day-grid">${payrollProfileVersionDayChips(version)}</div>
        ${hrCanUsePayrollAction('manage_payroll_rules') && profile.status !== 'archived' ? `<button type="button" data-pay-rules-profile="${Number(profile.id)}">Правила розрахунку й компоненти</button>` : ''}
        <footer class="hr-payroll-profile-card-footer">
            <span>${sourceTitle ? `Клон з #${Number(sourceId)} · ${escapeHtml(sourceTitle)}` : 'Джерело: власний профіль'}</span>
            <div class="hr-payroll-profile-actions">
                <button type="button" data-profile-action="version" data-profile-id="${Number(profile.id)}"${status === 'archived' ? ' disabled' : ''}>${status === 'draft' ? 'Умови чернетки' : 'Нова версія'}</button>
                <button type="button" data-profile-action="clone" data-profile-id="${Number(profile.id)}"${status !== 'active' ? ' disabled' : ''}>Клон</button>
                <button type="button" data-profile-action="compare" data-profile-id="${Number(profile.id)}"${kind !== 'personal' || !sourceId ? ' disabled' : ''}>Порівняти</button>
                <button type="button" data-profile-action="archive" data-profile-id="${Number(profile.id)}"${status === 'archived' ? ' disabled' : ''}>Архів</button>
            </div>
        </footer>
    </article>`;
}

function renderPayrollProfilesList(rows = []) {
    const root = document.getElementById('payrollProfilesList');
    if (!root) return;
    if (payrollProfilesState.loading) {
        root.innerHTML = '<div class="hr-payroll-profile-empty-state">Завантажуємо зарплатні профілі...</div>';
        return;
    }
    if (payrollProfilesState.loadStatus === 'idle') {
        root.innerHTML = '<div class="hr-payroll-profile-empty-state">Зарплатні профілі ще не завантажені.</div>';
        return;
    }
    if (payrollProfilesState.loadStatus === 'error' || payrollProfilesState.loadStatus === 'restricted') {
        root.innerHTML = `<div class="hr-payroll-profile-empty-state" role="alert">${escapeHtml(payrollProfilesState.loadError)} <button type="button" data-payroll-profiles-retry>Повторити</button></div>`;
        root.querySelector('[data-payroll-profiles-retry]')?.addEventListener('click', () => void loadPayrollProfilesCatalog());
        return;
    }
    if (!rows.length) {
        root.innerHTML = '<div class="hr-payroll-profile-empty-state">Профілів за вибраними фільтрами не знайдено.</div>';
        return;
    }
    root.innerHTML = rows.map(renderPayrollProfileCard).join('');
}

function payrollProfileById(profileId) {
    const id = Number(profileId);
    return payrollProfilesState.profiles.find(profile => Number(profile.id) === id) || null;
}

function payrollProfilePersonalChildren(profile = {}) {
    const id = Number(profile.id);
    return payrollProfilesState.profiles.filter(item =>
        Number(item.sourceProfileId || item.source_profile_id || 0) === id
        && (item.profileKind || item.profile_kind) === 'personal'
        && item.status !== 'archived'
    );
}

function payrollProfileNextEffectiveDate(profile = {}) {
    const latest = payrollProfileLatestVersion(profile);
    const today = todayStr();
    const latestFrom = latest?.effectiveFrom || latest?.effective_from;
    if (!latestFrom || latestFrom < today) return today;
    const date = new Date(`${latestFrom}T00:00:00`);
    if (Number.isNaN(date.getTime())) return today;
    date.setDate(date.getDate() + 1);
    return formatDate(date);
}

function renderPayrollProfileVersionForm(profile = {}) {
    const version = payrollProfileCurrentVersion(profile) || payrollProfileLatestVersion(profile);
    const draft = profile.status === 'draft';
    const unit = normalizeStaffRateUnit(version?.rateUnit || version?.rate_unit || 'hour');
    const defaultRate = version ? payrollProfileNumber(version.defaultRate ?? version.default_rate) : '';
    const overrides = payrollProfileDayRateMap(version || {});
    const effectiveFrom = draft && version ? version.effectiveFrom : payrollProfileNextEffectiveDate(profile);
    return `<form id="payrollProfileVersionForm" class="hr-payroll-profile-editor" data-profile-id="${Number(profile.id)}">
        <div class="hr-payroll-profile-editor-title">
            <strong>${draft ? 'Умови чернетки' : 'Нова версія умов'}</strong>
            <span>${draft ? 'Чернетку можна призначити після активації.' : 'Зміна створює нову історичну версію.'}</span>
        </div>
        <div class="hr-payroll-profile-form-grid">
            <label>Одиниця оплати
                <select name="rateUnit">
                    <option value="hour"${unit === 'hour' ? ' selected' : ''}>Погодинна оплата</option>
                    <option value="day"${unit === 'day' ? ' selected' : ''}>За вихід</option>
                    <option value="month"${unit === 'month' ? ' selected' : ''}>Місячний оклад</option>
                </select>
            </label>
            <label>Базова ставка
                <input type="number" name="defaultRate" min="0.01" step="0.01" value="${escapeHtml(defaultRate)}" required>
            </label>
            <label>Дата початку
                <input type="date" name="effectiveFrom" value="${escapeHtml(effectiveFrom)}" required>
            </label>
            <label>Причина зміни
                <input type="text" name="changeReason" maxlength="240" placeholder="Напр. підвищення вихідних ставок" required>
            </label>
        </div>
        <div class="hr-payroll-profile-quick-fill">
            <label>Пн–Пт швидко
                <input type="number" name="quickWeekdayRate" min="0" step="0.01" placeholder="ставка">
            </label>
            <button type="button" data-payroll-profile-quick-fill="weekday">Заповнити Пн–Пт</button>
            <label>Сб–Нд швидко
                <input type="number" name="quickWeekendRate" min="0" step="0.01" placeholder="ставка">
            </label>
            <button type="button" data-payroll-profile-quick-fill="weekend">Заповнити Сб–Нд</button>
        </div>
        <div class="hr-payroll-profile-day-editor">
            ${PAYROLL_PROFILE_WEEKDAYS.map(day => `<label>${day.short}
                <input type="number" name="dayRate${day.iso}" min="0" step="0.01" value="${overrides.has(day.iso) ? escapeHtml(overrides.get(day.iso)) : ''}" placeholder="default">
            </label>`).join('')}
        </div>
        <div id="payrollProfileImpactPreview" class="hr-payroll-profile-impact"></div>
        <p data-payroll-rule-summary role="status">${escapeHtml(window.HrPayRules?.describe(version?.payRules) || '')}</p>
        <button type="button" class="btn-secondary" data-profile-action="edit-rules" data-profile-id="${Number(profile.id)}">Правила розрахунку</button>
        ${draft ? '' : `<button type="button" class="btn-secondary" data-profile-action="impact" data-profile-id="${Number(profile.id)}">Forecast впливу</button>`}
        <button type="submit" class="btn-add">${draft ? 'Зберегти умови чернетки' : 'Створити версію'}</button>
    </form>`;
}

function payrollProfileDiffLabel(field = {}) {
    if (field.field === 'rate_unit') return 'Одиниця оплати';
    if (field.field === 'default_rate') return 'Базова ставка';
    if (String(field.field || '').startsWith('day_rates.')) {
        const day = PAYROLL_PROFILE_WEEKDAYS.find(item => item.iso === Number(field.isoWeekday));
        return `Override ${day?.short || field.isoWeekday}`;
    }
    return field.field || 'Поле';
}

function payrollProfileDiffValue(value) {
    if (value === null || value === undefined || value === '') return 'немає';
    if (typeof value === 'number') return payrollProfileMoney(value);
    return String(value);
}

function renderPayrollProfileComparison(profile = {}) {
    const compare = payrollProfilesState.compare;
    const sourceId = Number(profile.sourceProfileId || profile.source_profile_id || 0);
    if (!sourceId) {
        return '<div class="hr-payroll-profile-compare-empty">Порівняння доступне тільки для персонального клону з source_profile_id.</div>';
    }
    if (!compare || Number(compare.profile?.id || compare.profile_id || profile.id) !== Number(profile.id)) {
        return '<button type="button" class="hr-payroll-profile-compare-load" data-profile-action="compare" data-profile-id="' + Number(profile.id) + '">Показати diff з базою</button>';
    }
    const fields = compare.diff?.fields || [];
    if (!fields.length) {
        return `<div class="hr-payroll-profile-compare-empty">Персональний профіль синхронний з базою <strong>${escapeHtml(compare.sourceProfile?.title || '')}</strong>.</div>`;
    }
    return `<form id="payrollProfileSyncForm" class="hr-payroll-profile-compare" data-profile-id="${Number(profile.id)}">
        <div class="hr-payroll-profile-editor-title">
            <strong>Порівняння з базою</strong>
            <span>${escapeHtml(compare.sourceProfile?.title || 'Базовий профіль')} → ${escapeHtml(profile.title || '')}</span>
        </div>
        <div class="hr-payroll-profile-diff-list">
            ${fields.map(field => `<label class="hr-payroll-profile-diff-row">
                <input type="checkbox" name="selectedChanges" value="${escapeHtml(field.field)}" checked>
                <span><strong>${escapeHtml(payrollProfileDiffLabel(field))}</strong>${escapeHtml(payrollProfileDiffValue(field.from))} → ${escapeHtml(payrollProfileDiffValue(field.to))}</span>
            </label>`).join('')}
        </div>
        <div class="hr-payroll-profile-form-grid">
            <label>Дата синхронізації
                <input type="date" name="effectiveFrom" value="${escapeHtml(payrollProfileNextEffectiveDate(profile))}" required>
            </label>
            <label>Причина
                <input type="text" name="changeReason" maxlength="240" value="Manual sync from base profile" required>
            </label>
        </div>
        <button type="submit" class="btn-add">Синхронізувати вибране</button>
    </form>`;
}

function renderPayrollProfileInspector() {
    const root = document.getElementById('payrollProfileInspector');
    if (!root) return;
    if (payrollProfilesState.loadStatus !== 'ready') {
        root.innerHTML = '<div class="hr-payroll-profile-empty-state">Картка профілю доступна після успішного завантаження каталогу й співробітників.</div>';
        return;
    }
    const profile = payrollProfileById(payrollProfilesState.selectedProfileId);
    if (!profile) {
        root.innerHTML = '<div class="hr-payroll-profile-empty-state">Виберіть профіль у каталозі, щоб редагувати ставку, створити клон або порівняти умови.</div>';
        return;
    }
    const version = profile.status === 'draft' ? payrollProfileLatestVersion(profile) : payrollProfileCurrentVersion(profile);
    const professionKey = normalizeProfessionKey(profile.professionKey || profile.profession_key);
    const personalChildren = payrollProfilePersonalChildren(profile);
    root.innerHTML = `<section class="hr-payroll-profile-inspector-card">
        <div class="hr-payroll-profile-inspector-head">
            <div>
                <strong>${escapeHtml(profile.title || `Профіль #${profile.id}`)}</strong>
                <span>ID ${Number(profile.id)} · ${escapeHtml(professionTitle(professionKey) || professionKey)}</span>
            </div>
            <button type="button" data-profile-action="clone" data-profile-id="${Number(profile.id)}"${profile.status !== 'active' ? ' disabled' : ''}>Клонувати</button>
        </div>
        <div class="hr-payroll-profile-inspector-stats">
            <div><span>${profile.status === 'draft' ? 'Збережена чернетка' : 'Активна версія'}</span><strong>${escapeHtml(payrollProfileVersionLabel(version))}</strong></div>
            <div><span>Використовується</span><strong>${payrollProfileUsageCount(profile)} працівників</strong></div>
            <div><span>Персональні клони</span><strong>${personalChildren.length}</strong></div>
        </div>
        <div class="hr-payroll-profile-day-grid">${payrollProfileVersionDayChips(version)}</div>
        ${version ? `<p>${escapeHtml(window.HrPayRules?.describe(version.payRules) || '')}</p>` : ''}
    </section>
    ${!hrCanUsePayrollAction('manage_payroll_rules')
        ? '<div class="hr-payroll-profile-empty-state">Умови доступні лише для перегляду.</div>'
        : profile.status === 'archived'
            ? '<div class="hr-payroll-profile-empty-state">Архівний профіль не можна змінювати. Історичні умови збережені.</div>'
            : renderPayrollProfileVersionForm(profile) + (profile.status === 'draft' && version
                ? `<button type="button" class="btn-add" data-profile-action="activate" data-profile-id="${Number(profile.id)}">Активувати профіль</button>`
                : '')}
    ${renderPayrollProfileComparison(profile)}`;
    if (!hrCanUsePayrollAction('manage_payroll_rules')) {
        root.querySelectorAll('[data-profile-action="clone"], [data-profile-action="archive"], #payrollProfileSyncForm button[type="submit"]').forEach(button => { button.disabled = true; });
    }
    updatePayrollProfileImpactPreview(root.querySelector('#payrollProfileVersionForm'));
}

function renderPayrollProfilesCatalog() {
    for (const id of ['btnNewPayrollProfile', 'btnPayrollProfileDiagnostics', 'btnPayrollProfileForecast', 'btnPayrollProfileBulk']) {
        const button = document.getElementById(id);
        if (!button) continue;
        if (payrollProfilesState.loadStatus !== 'ready' && !button.disabled) {
            button.disabled = true;
            button.dataset.payrollUnavailableDisabled = 'true';
        } else if (payrollProfilesState.loadStatus === 'ready' && button.dataset.payrollUnavailableDisabled === 'true') {
            button.disabled = false;
            delete button.dataset.payrollUnavailableDisabled;
        }
    }
    for (const id of ['btnNewPayrollProfile', 'btnPayrollProfileBulk']) {
        const button = document.getElementById(id);
        if (button) button.disabled = payrollProfilesState.loadStatus !== 'ready' || !hrCanUsePayrollAction('manage_payroll_rules');
    }
    renderPayrollProfileFilterOptions();
    const rows = payrollProfileFilteredRows();
    if (payrollProfilesState.selectedProfileId && !payrollProfileById(payrollProfilesState.selectedProfileId)) {
        payrollProfilesState.selectedProfileId = null;
        payrollProfilesState.compare = null;
    }
    if (payrollProfilesState.selectedProfileId && !rows.some(profile => Number(profile.id) === Number(payrollProfilesState.selectedProfileId))) {
        payrollProfilesState.selectedProfileId = rows.length ? Number(rows[0].id) : null;
        payrollProfilesState.compare = null;
    }
    if (!payrollProfilesState.selectedProfileId && rows.length) {
        payrollProfilesState.selectedProfileId = Number(rows[0].id);
    }
    syncPayrollProfileFilterControls(rows);
    renderPayrollProfilesSummary(rows);
    renderPayrollProfilesList(rows);
    renderPayrollProfileInspector();
}

async function loadPayrollProfilesCatalog(options = {}) {
    const requestSeq = ++payrollProfilesState.requestSeq;
    const context = salaryAccessContext();
    payrollProfilesState.context = context;
    payrollProfilesState.loading = true;
    payrollProfilesState.loadStatus = 'loading';
    payrollProfilesState.loadError = '';
    payrollProfilesState.profiles = [];
    payrollProfilesState.staff = [];
    payrollProfilesState.selectedProfileId = null;
    payrollProfilesState.compare = null;
    renderPayrollProfilesCatalog();
    const [profilesResult, staffResult] = await Promise.allSettled([
        hrFetch('/payroll-profiles?include_archived=true'),
        hrFetch('/staff?active=true'),
        ensureProfessionsLoaded({ silent: true })
    ]);
    if (requestSeq !== payrollProfilesState.requestSeq || context !== salaryAccessContext()) return;
    const profilesResponse = profilesResult.status === 'fulfilled' ? profilesResult.value : { success: false, error: profilesResult.reason?.message };
    const staffResponse = staffResult.status === 'fulfilled' ? staffResult.value : { success: false, error: staffResult.reason?.message };
    payrollProfilesState.loading = false;
    if (!profilesResponse?.success || !Array.isArray(profilesResponse.data) || !staffResponse?.success || !Array.isArray(staffResponse.data)) {
        const failed = !profilesResponse?.success || !Array.isArray(profilesResponse.data) ? profilesResponse : staffResponse;
        const resource = failed === profilesResponse ? 'зарплатні профілі' : 'список співробітників для профілів';
        payrollProfilesState.loadStatus = failed?.status === 403 ? 'restricted' : 'error';
        payrollProfilesState.loadError = failed?.status === 403
            ? `${resource} недоступні для цього бізнесу або вашої ролі.`
            : `Не вдалося завантажити ${resource}: ${failed?.error || 'некоректна відповідь'}.`;
        showNotification(payrollProfilesState.loadError, 'error');
        renderPayrollProfilesCatalog();
        return;
    }
    payrollProfilesState.loadStatus = 'ready';
    payrollProfilesState.profiles = profilesResponse.data;
    payrollProfilesState.staff = staffResponse.data;
    if (options.selectId) payrollProfilesState.selectedProfileId = Number(options.selectId);
    renderPayrollProfilesCatalog();
}

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged', 'roleSwitched', 'permissions:lifecycle', 'crm:auth-cleared']) {
    window.addEventListener(eventName, () => {
        if (payrollProfilesState.loadStatus === 'idle') return;
        payrollProfilesState.requestSeq += 1;
        payrollProfilesState.loading = false;
        payrollProfilesState.loadStatus = 'error';
        payrollProfilesState.loadError = 'Бізнес або доступ змінився. Оновіть зарплатні профілі.';
        payrollProfilesState.profiles = [];
        payrollProfilesState.staff = [];
        payrollProfilesState.selectedProfileId = null;
        payrollProfilesState.compare = null;
        renderPayrollProfilesCatalog();
    });
}

function payrollProfileDraftFromForm(form) {
    if (!form) return null;
    const data = new FormData(form);
    const rateUnit = normalizeStaffRateUnit(data.get('rateUnit') || 'hour');
    const defaultRate = payrollProfileNumber(data.get('defaultRate'), NaN);
    const effectiveFrom = String(data.get('effectiveFrom') || '').trim();
    const changeReason = String(data.get('changeReason') || '').trim();
    const dayRates = [];
    if (rateUnit !== 'month') {
        PAYROLL_PROFILE_WEEKDAYS.forEach(day => {
            const raw = String(data.get(`dayRate${day.iso}`) || '').trim();
            if (!raw) return;
            const rate = payrollProfileNumber(raw, NaN);
            if (Number.isFinite(rate) && rate > 0 && rate !== defaultRate) {
                dayRates.push({ isoWeekday: day.iso, rate });
            }
        });
    }
    const rules = form.dataset.rulesUnit === rateUnit ? { payRules: JSON.parse(form.dataset.payRules) } : {};
    return { rateUnit, defaultRate, effectiveFrom, changeReason, dayRates, ...rules };
}

async function editPayrollProfileRules(form, profileId) {
    const profile = payrollProfileById(profileId);
    if (!form || !profile || !window.HrPayRules || !hrCanUsePayrollAction('manage_payroll_rules')) return;
    const version = payrollProfileCurrentVersion(profile) || payrollProfileLatestVersion(profile);
    const rateUnit = form.elements.rateUnit.value;
    const prior = form.dataset.rulesUnit === rateUnit ? JSON.parse(form.dataset.payRules) : version?.payRules;
    const terms = { rateUnit, payRules: prior || null };
    const result = await formModal('Правила розрахунку профілю', window.HrPayRules.fields(terms), {
        okText: 'Застосувати до форми', className: 'hr-pay-rule-form', validate: values => window.HrPayRules.validate(values, terms)
    });
    if (!result || !form.isConnected) return;
    const payRules = window.HrPayRules.collect(result, terms);
    form.dataset.rulesUnit = rateUnit;
    form.dataset.payRules = JSON.stringify(payRules);
    form.querySelector('[data-payroll-rule-summary]').textContent = window.HrPayRules.describe(payRules);
}

function payrollProfileDraftRateForDay(draft = {}, isoWeekday = 1) {
    const override = (draft.dayRates || []).find(rate => Number(rate.isoWeekday) === Number(isoWeekday));
    return override ? payrollProfileNumber(override.rate) : payrollProfileNumber(draft.defaultRate);
}

function payrollProfileImpactHtml(profile = {}, draft = {}) {
    const current = payrollProfileCurrentVersion(profile);
    const affected = payrollProfileUsageCount(profile);
    const personalChildren = payrollProfilePersonalChildren(profile).length;
    const oldDefault = current ? payrollProfileNumber(current.defaultRate ?? current.default_rate, 0) : 0;
    const newDefault = payrollProfileNumber(draft.defaultRate, 0);
    const delta = (newDefault - oldDefault) * affected;
    const changedDays = PAYROLL_PROFILE_WEEKDAYS.filter(day => {
        const oldRate = current ? payrollProfileRateForDay(current, day.iso) : 0;
        const newRate = draft.rateUnit === 'month' ? newDefault : payrollProfileDraftRateForDay(draft, day.iso);
        return oldRate !== newRate;
    });
    return `<div class="hr-payroll-profile-impact-grid">
        <div><span>Affected staff</span><strong>${affected}</strong></div>
        <div><span>Поточна базова</span><strong>${payrollProfileMoney(oldDefault)}</strong></div>
        <div><span>Нова базова</span><strong>${payrollProfileMoney(newDefault)}</strong></div>
        <div><span>Орієнтовна зміна фонду</span><strong>${delta >= 0 ? '+' : ''}${payrollProfileMoney(delta)}</strong><small>за 1 ${escapeHtml(payrollProfileRateUnitLabel(draft.rateUnit))} × staff</small></div>
        <div><span>Змінені дні</span><strong>${changedDays.length ? changedDays.map(day => day.short).join(', ') : 'немає'}</strong></div>
        <div><span>Personal не зміняться</span><strong>${personalChildren}</strong></div>
    </div>`;
}

function updatePayrollProfileImpactPreview(form = null) {
    if (!form) return;
    const profile = payrollProfileById(form.dataset.profileId);
    const target = form.querySelector('#payrollProfileImpactPreview') || document.getElementById('payrollProfileImpactPreview');
    if (!profile || !target) return;
    const draft = payrollProfileDraftFromForm(form);
    if (!draft || !Number.isFinite(draft.defaultRate)) {
        target.innerHTML = '<div class="hr-payroll-profile-impact-note">Вкажіть ставку, щоб побачити вплив до активації.</div>';
        return;
    }
    target.innerHTML = payrollProfileImpactHtml(profile, draft);
}

function applyPayrollProfileQuickFill(form, mode) {
    if (!form) return;
    const source = form.elements[mode === 'weekend' ? 'quickWeekendRate' : 'quickWeekdayRate'];
    const value = source?.value || '';
    const days = mode === 'weekend' ? [6, 7] : [1, 2, 3, 4, 5];
    days.forEach(day => {
        const input = form.elements[`dayRate${day}`];
        if (input) input.value = value;
    });
    updatePayrollProfileImpactPreview(form);
}

async function savePayrollProfileVersionFromEditor(event) {
    event.preventDefault();
    const form = event.target;
    const profile = payrollProfileById(form.dataset.profileId);
    if (!profile) return;
    const version = payrollProfileCurrentVersion(profile) || payrollProfileLatestVersion(profile);
    const draft = payrollProfileDraftFromForm(form);
    if (!draft || !Number.isFinite(draft.defaultRate) || draft.defaultRate <= 0) {
        showNotification('Вкажіть додатну базову ставку', 'error');
        return;
    }
    if (!draft.effectiveFrom) {
        showNotification('Вкажіть дату початку версії', 'error');
        return;
    }
    if (!draft.changeReason) {
        showNotification('Вкажіть причину зміни', 'error');
        return;
    }
    if (version?.payRules && version.rateUnit !== draft.rateUnit && !Object.hasOwn(draft, 'payRules')) {
        showNotification('Перегляньте правила розрахунку для нової одиниці оплати', 'warning');
        return;
    }
    if (profile.status === 'draft' && version) {
        draft.expectedVersionId = version.id;
        draft.expectedDraftUpdatedAt = version.updatedAt;
    }
    const confirmed = profile.status === 'draft' || await confirmHrAction(`Активувати нову версію профілю "${profile.title}" з ${draft.effectiveFrom}?\n\nAffected staff: ${payrollProfileUsageCount(profile)}\nPersonal клони не зміняться: ${payrollProfilePersonalChildren(profile).length}`, {
        type: 'warning',
        okText: 'Створити версію'
    });
    if (!confirmed) return;
    const button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    const response = await hrFetch(`/payroll-profiles/${Number(profile.id)}/versions`, {
        method: 'POST',
        body: draft
    });
    if (button) button.disabled = false;
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося створити версію профілю', 'error');
        return;
    }
    showNotification(profile.status === 'draft' ? 'Умови чернетки збережено' : 'Нову версію зарплатного профілю створено', 'success');
    payrollProfilesState.compare = null;
    await loadPayrollProfilesCatalog({ selectId: profile.id });
}

function staffProfessionKeysForPayrollProfileUi(staff = {}) {
    const keys = [staff.role_type, staff.roleType, staff.profession_key, staff.professionKey];
    const secondary = staff.secondary_professions ?? staff.secondaryProfessions;
    if (Array.isArray(secondary)) keys.push(...secondary);
    return [...new Set(keys.map(normalizeProfessionKey).filter(Boolean))];
}

function payrollProfileStaffOptions(profile = {}) {
    const professionKey = normalizeProfessionKey(profile.professionKey || profile.profession_key);
    const matching = payrollProfilesState.staff.filter(staff => staffProfessionKeysForPayrollProfileUi(staff).includes(professionKey));
    const source = matching.length ? matching : payrollProfilesState.staff;
    return source.map(staff => ({
        value: Number(staff.id),
        label: `${staff.name || `Staff #${staff.id}`}${staff.role_type ? ` · ${professionTitle(staff.role_type)}` : ''}`
    }));
}

async function createPayrollProfileFromCatalog() {
    if (!hrCanUsePayrollAction('manage_payroll_rules')) return;
    await ensureProfessionsLoaded({ silent: true });
    const professionOptions = payrollProfileProfessionOptions().map(option => ({ value: option.key, label: option.label }));
    if (!professionOptions.length) {
        showNotification('Спочатку створіть професію в HR → Професії', 'warning');
        return;
    }
    const result = await formModal('Новий варіант оплати професії', [
        { key: 'title', label: 'Назва профілю', required: true, placeholder: 'Інструктор на батутах' },
        { key: 'professionKey', label: 'Професія', type: 'select', options: professionOptions, required: true, defaultValue: payrollProfilesState.profession !== 'all' ? payrollProfilesState.profession : professionOptions[0]?.value },
        { key: 'rateUnit', label: 'Одиниця оплати', type: 'select', options: [
            { value: 'hour', label: 'Погодинна оплата' },
            { value: 'day', label: 'За вихід' },
            { value: 'month', label: 'Місячний оклад' }
        ], defaultValue: 'hour' },
        { key: 'defaultRate', label: 'Базова ставка', type: 'number', required: true, placeholder: '150' },
        { key: 'weekdayRate', label: 'Пн–Пт override', type: 'number', placeholder: 'порожньо = default' },
        { key: 'weekendRate', label: 'Сб–Нд override', type: 'number', placeholder: 'порожньо = default' },
        ...(window.HrPayRules?.fields({ rateUnit: 'hour' }) || []),
        { key: 'effectiveFrom', label: 'Дата початку', type: 'date', required: true, defaultValue: hrTodayKyivDate() },
        { key: 'status', label: 'Як зберегти профіль', type: 'select', options: [
            { value: 'active', label: 'Активувати з обраної дати' },
            { value: 'draft', label: 'Зберегти чернетку' }
        ], defaultValue: 'active' },
        { key: 'isDefault', label: 'Типовий варіант професії', type: 'select', options: [
            { value: 'true', label: 'Так' },
            { value: 'false', label: 'Ні' }
        ], defaultValue: 'false', hiddenWhen: values => values.status === 'draft' },
        { key: 'changeReason', label: 'Причина', required: true, placeholder: 'Початкові умови оплати' }
    ], { icon: '💸', okText: 'Зберегти профіль', className: 'hr-pay-rule-form', validate: values => window.HrPayRules?.validate(values, { rateUnit: 'hour' }) });
    if (!result) return;
    const defaultRate = payrollProfileNumber(result.defaultRate, NaN);
    if (!Number.isFinite(defaultRate) || defaultRate <= 0) {
        showNotification('Базова ставка має бути додатною', 'error');
        return;
    }
    if (result.status !== 'draft' && result.isDefault === 'true' && payrollProfilesState.profiles.some(profile => profile.status === 'active'
        && staffPayrollProfileProfessionKey(profile) === normalizeProfessionKey(result.professionKey)
        && (profile.isDefaultForProfession || profile.is_default_for_profession))) {
        showNotification('У професії вже є типовий варіант. Для зміни його ставок створіть нову версію з датою початку.', 'warning');
        return;
    }
    const rateUnit = normalizeStaffRateUnit(result.rateUnit);
    const dayRates = [];
    if (rateUnit !== 'month') {
        const weekdayRate = payrollProfileNumber(result.weekdayRate, NaN);
        const weekendRate = payrollProfileNumber(result.weekendRate, NaN);
        if (Number.isFinite(weekdayRate) && weekdayRate > 0 && weekdayRate !== defaultRate) {
            [1, 2, 3, 4, 5].forEach(isoWeekday => dayRates.push({ isoWeekday, rate: weekdayRate }));
        }
        if (Number.isFinite(weekendRate) && weekendRate > 0 && weekendRate !== defaultRate) {
            [6, 7].forEach(isoWeekday => dayRates.push({ isoWeekday, rate: weekendRate }));
        }
    }
    const response = await hrFetch('/payroll-profiles', {
        method: 'POST',
        body: {
            title: result.title,
            professionKey: result.professionKey,
            profileKind: 'shared',
            isDefaultForProfession: result.status !== 'draft' && result.isDefault === 'true',
            status: result.status || 'active',
            rateUnit,
            defaultRate,
            effectiveFrom: result.effectiveFrom,
            changeReason: result.changeReason,
            dayRates,
            payRules: window.HrPayRules?.collect(result, { rateUnit: 'hour' })
        }
    });
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося створити профіль', 'error');
        return;
    }
    showNotification(result.status === 'draft' ? 'Чернетку профілю збережено' : 'Зарплатний профіль створено', 'success');
    await loadPayrollProfilesCatalog({ selectId: response.data?.id });
}

async function activatePayrollProfileFromCatalog(profileId, button) {
    const profile = payrollProfileById(profileId);
    const version = profile?.status === 'draft' && payrollProfileLatestVersion(profile);
    if (!version || !hrCanUsePayrollAction('manage_payroll_rules')) return;
    const result = await formModal('Активація профілю', [
        { key: 'summary', type: 'note', text: `${profile.title} · ${payrollProfileMoney(version.defaultRate)} · з ${version.effectiveFrom}` },
        { key: 'rules', type: 'note', text: window.HrPayRules.describe(version.payRules) },
        { key: 'reason', label: 'Причина активації', required: true }
    ], { okText: 'Активувати профіль', className: 'hr-pay-rule-form' });
    if (!result) return;
    button.disabled = true;
    try {
        const response = await hrFetch(`/payroll-profiles/${Number(profileId)}/versions`, {
            method: 'POST', body: { action: 'activate_draft', expectedVersionId: version.id, expectedDraftUpdatedAt: version.updatedAt,
                effectiveFrom: version.effectiveFrom, reason: result.reason }
        });
        if (!response?.success) {
            showNotification(response?.error || 'Не вдалося активувати профіль', 'error');
            return;
        }
        showNotification('Профіль активовано', 'success');
        await loadPayrollProfilesCatalog({ selectId: profileId });
    } finally {
        button.disabled = false;
    }
}

async function clonePayrollProfileFromCatalog(profileId) {
    const profile = payrollProfileById(profileId);
    if (!profile) return;
    const staffOptions = payrollProfileStaffOptions(profile);
    if (!staffOptions.length) {
        showNotification('Немає активних співробітників для персонального профілю', 'warning');
        return;
    }
    const result = await formModal(`Клон профілю · ${profile.title}`, [
        { key: 'ownerStaffId', label: 'Працівник', type: 'select', options: staffOptions, required: true },
        { key: 'title', label: 'Назва клону', placeholder: `${profile.title} · ім'я` },
        { key: 'effectiveFrom', label: 'Дата старту', type: 'date', required: true, defaultValue: todayStr() },
        { key: 'assign', label: 'Одразу призначити', type: 'select', options: [
            { value: 'true', label: 'Так, explicit assignment' },
            { value: 'false', label: 'Ні, тільки створити профіль' }
        ], defaultValue: 'true' },
        { key: 'reason', label: 'Причина', required: true, placeholder: 'Індивідуальні умови оплати' }
    ], { icon: '👤', okText: 'Створити клон' });
    if (!result) return;
    const response = await hrFetch(`/payroll-profiles/${Number(profile.id)}/clone`, {
        method: 'POST',
        body: {
            ownerStaffId: Number(result.ownerStaffId),
            title: result.title || null,
            effectiveFrom: result.effectiveFrom,
            assign: result.assign === 'true',
            assignmentKind: 'explicit',
            reason: result.reason
        }
    });
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося створити персональний клон', 'error');
        return;
    }
    const created = response.data?.profile || response.data;
    showNotification('Персональний зарплатний профіль створено', 'success');
    await loadPayrollProfilesCatalog({ selectId: created?.id || profile.id });
}

async function comparePayrollProfileFromCatalog(profileId) {
    const profile = payrollProfileById(profileId);
    if (!profile) return;
    const response = await hrFetch(`/payroll-profiles/${Number(profile.id)}/sync-from-base`, {
        method: 'POST',
        body: { apply: false }
    });
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося побудувати порівняння', 'error');
        return;
    }
    payrollProfilesState.selectedProfileId = Number(profile.id);
    payrollProfilesState.compare = response.data;
    renderPayrollProfilesCatalog();
}

async function syncPayrollProfileFromComparison(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const profile = payrollProfileById(form.dataset.profileId);
    if (!profile) return;
    const selectedChanges = Array.from(form.querySelectorAll('input[name="selectedChanges"]:checked')).map(input => input.value);
    const data = new FormData(form);
    if (!selectedChanges.length) {
        showNotification('Виберіть хоча б одну зміну для синхронізації', 'warning');
        return;
    }
    const response = await hrFetch(`/payroll-profiles/${Number(profile.id)}/sync-from-base`, {
        method: 'POST',
        body: {
            apply: true,
            selectedChanges,
            effectiveFrom: data.get('effectiveFrom'),
            changeReason: data.get('changeReason')
        }
    });
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося синхронізувати профіль', 'error');
        return;
    }
    showNotification('Персональний профіль синхронізовано', 'success');
    payrollProfilesState.compare = null;
    await loadPayrollProfilesCatalog({ selectId: profile.id });
}

async function archivePayrollProfileFromCatalog(profileId) {
    const profile = payrollProfileById(profileId);
    if (!profile || profile.status === 'archived') return;
    const assignmentCount = payrollProfileActiveAssignmentCount(profile);
    const affected = payrollProfileUsageCount(profile);
    const result = await formModal(`Архівувати · ${profile.title}`, [
        { key: 'note', type: 'note', text: `Активні explicit/temporary призначення: ${assignmentCount}. Усього affected staff за каталогом: ${affected}. Якщо є активні призначення, backend заблокує архівацію.` },
        { key: 'reason', label: 'Причина архівації', required: true, placeholder: 'Профіль більше не використовується' }
    ], { icon: '🗄️', type: 'warning', okText: 'Архівувати' });
    if (!result) return;
    const response = await hrFetch(`/payroll-profiles/${Number(profile.id)}/archive`, {
        method: 'PUT',
        body: { reason: result.reason }
    });
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося архівувати профіль', 'error');
        return;
    }
    showNotification(response.data?.archived === false ? 'Профіль уже був в архіві' : 'Профіль архівовано', 'success');
    payrollProfilesState.compare = null;
    await loadPayrollProfilesCatalog();
}

function selectedPayrollProfileOrFirst() {
    return payrollProfileById(payrollProfilesState.selectedProfileId) || payrollProfilesState.profiles.find(profile => profile.status !== 'archived') || payrollProfilesState.profiles[0] || null;
}

function payrollProfileForecastRange(days = 13) {
    const from = todayStr();
    return { from, to: addDaysString(from, days) };
}

function payrollProfileResultLines(items = [], mapper, limit = 12) {
    const rows = (Array.isArray(items) ? items : []).slice(0, limit).map(mapper).filter(Boolean);
    const extra = Array.isArray(items) && items.length > limit ? `\n…ще ${items.length - limit}` : '';
    return `${rows.join('\n')}${extra}`;
}

function payrollProfileReviewNote(issues = []) {
    const messages = [...new Set(issues.map(issue => issue.message || issue.code).filter(Boolean))];
    return messages.length ? `ПОТРІБНА ПЕРЕВІРКА. Показана сума неповна; відсутні дані не є нулем.\n${messages.slice(0, 12).join('\n')}` : '';
}

function payrollProfileAssumptionsNote(items = []) {
    const details = [...new Set(items.map(item => {
        const effect = item.impact === 'commission_omitted' ? 'Комісію не включено до суми.' : 'Використано поточне значення.';
        return `${window.HrPayRules.describeReview(item.condition, item)}. ${effect}`;
    }))];
    return details.length ? 'Умови, які потребують перевірки\n' + details.slice(0, 12).join('\n') : '';
}

async function showPayrollProfileDiagnostics() {
    const result = await formModal('Діагностика зарплатних профілів', [
        { key: 'asOfDate', label: 'Дата перевірки', type: 'date', defaultValue: todayStr(), required: true },
        { key: 'note', type: 'note', text: 'Перевірка read-only: профілі, призначення, legacy fallback і перетини. Дані payroll/finance не створюються.' }
    ], { icon: '🧪', okText: 'Запустити' });
    if (!result) return;
    const response = await hrFetch(`/payroll-profiles/diagnostics?asOfDate=${encodeURIComponent(result.asOfDate)}`);
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося запустити діагностику', 'error');
        return;
    }
    const data = response.data || {};
    const summary = data.summary || {};
    const lines = payrollProfileResultLines(data.issues, issue => (
        `• [${issue.severity}] ${issue.type}: ${issue.staffName || issue.profileTitle || issue.professionKey || ''} ${issue.message || ''}`.trim()
    ), 18);
    await formModal('Результат діагностики профілів', [
        { key: 'note', type: 'note', text: `Дата: ${data.asOfDate}\nУсього проблем: ${summary.total || 0}\nBlocking: ${summary.blocking || 0}\n\n${lines || 'Критичних проблем не знайдено.'}` }
    ], { icon: '🧪', okText: 'Закрити' });
}

async function showPayrollProfileForecast() {
    const range = payrollProfileForecastRange(13);
    const professionOptions = [{ value: '', label: 'Усі професії' }, ...payrollProfileProfessionOptions().map(option => ({ value: option.key, label: option.label }))];
    const result = await formModal('Forecast фонду зарплати', [
        { key: 'from', label: 'З дати', type: 'date', defaultValue: range.from, required: true },
        { key: 'to', label: 'До дати', type: 'date', defaultValue: range.to, required: true },
        { key: 'professionKey', label: 'Професія', type: 'select', options: professionOptions },
        { key: 'includeActual', label: 'Plan vs actual', type: 'select', options: [
            { value: 'false', label: 'Тільки план hr_shifts' },
            { value: 'true', label: 'Порівняти з attendance' }
        ], defaultValue: 'false' },
        { key: 'note', type: 'note', text: 'Forecast використовує hr_shifts і той самий payroll resolver, що й commit. Це read-only preview.' }
    ], { icon: '📈', okText: 'Порахувати' });
    if (!result) return;
    const params = new URLSearchParams({
        from: result.from,
        to: result.to,
        includeActual: result.includeActual === 'true' ? 'true' : 'false'
    });
    if (result.professionKey) params.set('professionKey', result.professionKey);
    const response = await hrFetch(`/payroll-profiles/forecast?${params.toString()}`);
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося порахувати forecast', 'error');
        return;
    }
    const data = response.data || {};
    const totals = data.totals || {};
    const professions = payrollProfileResultLines(data.byProfession, item => `• ${professionTitle(item.profession_key) || item.profession_key}: ${payrollProfileMoney(item.amount)} · ${payrollProfileNumber(item.hours).toLocaleString('uk-UA')} год`, 8);
    const days = payrollProfileResultLines(data.expensiveDays, item => `• ${item.date}: ${payrollProfileMoney(item.amount)}`, 8);
    const actual = data.actual?.planVsActual
        ? `\n\nPlan vs actual:\nПлан: ${payrollProfileMoney(data.actual.planVsActual.plannedSalary)}\nФакт: ${payrollProfileMoney(data.actual.planVsActual.actualSalary)}\nΔ: ${payrollProfileMoney(data.actual.planVsActual.delta)}`
        : '';
    const assumptions = payrollProfileAssumptionsNote([...(data.rows || []), ...(data.actual?.rows || [])]
        .flatMap(row => row.condition_assumptions || []));
    await formModal('Forecast фонду зарплати', [
        ...((data.rows || []).some(row => row.blocking_issues?.length) || (data.actual?.rows || []).some(row => row.blocking_issues?.length)
            ? [{ key: 'review', type: 'note', text: payrollProfileReviewNote([...(data.rows || []), ...(data.actual?.rows || [])].flatMap(row => row.blocking_issues || [])) }] : []),
        ...(assumptions ? [{ key: 'assumptions', type: 'note', text: assumptions }] : []),
        { key: 'note', type: 'note', text: `Період: ${data.period?.from || result.from} — ${data.period?.to || result.to}\nStaff: ${totals.staff || 0}\nПланові години: ${payrollProfileNumber(totals.planned_hours).toLocaleString('uk-UA')}\nФонд: ${payrollProfileMoney(totals.total_salary)}\n\nПо професіях:\n${professions || 'Немає планових змін.'}\n\nНайдорожчі дні:\n${days || 'Немає даних.'}${actual}` }
    ], { icon: '📈', okText: 'Закрити' });
}

async function showPayrollProfileImpactForecast(profileId) {
    const profile = payrollProfileById(profileId) || selectedPayrollProfileOrFirst();
    if (!profile) return;
    const version = payrollProfileCurrentVersion(profile);
    if (!version) {
        showNotification('Для impact preview потрібна активна версія профілю', 'warning');
        return;
    }
    const range = payrollProfileForecastRange(30);
    const result = await formModal(`Impact preview · ${profile.title}`, [
        { key: 'from', label: 'Період з', type: 'date', defaultValue: range.from, required: true },
        { key: 'to', label: 'Період до', type: 'date', defaultValue: range.to, required: true },
        { key: 'rateUnit', label: 'Одиниця', type: 'select', options: [
            { value: 'hour', label: 'Погодинна оплата' },
            { value: 'day', label: 'За вихід' },
            { value: 'month', label: 'Місячний оклад' }
        ], defaultValue: version.rateUnit || version.rate_unit || 'hour' },
        { key: 'defaultRate', label: 'Нова базова ставка', type: 'number', defaultValue: version.defaultRate ?? version.default_rate, required: true },
        { key: 'effectiveFrom', label: 'Дата старту версії', type: 'date', defaultValue: payrollProfileNextEffectiveDate(profile), required: true }
    ], { icon: '📊', okText: 'Показати вплив' });
    if (!result) return;
    const response = await hrFetch(`/payroll-profiles/${Number(profile.id)}/impact-preview`, {
        method: 'POST',
        body: {
            from: result.from,
            to: result.to,
            rateUnit: result.rateUnit,
            defaultRate: Number(result.defaultRate),
            effectiveFrom: result.effectiveFrom,
            changeReason: 'Impact forecast'
        }
    });
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося порахувати impact preview', 'error');
        return;
    }
    const data = response.data || {};
    const exceptions = payrollProfileResultLines(data.personalExceptions, item => `• #${item.id} ${item.title}`, 8);
    await formModal('Impact preview профілю', [
        ...([...(data.current?.rows || []), ...(data.projected?.rows || [])].some(row => row.blocking_issues?.length)
            ? [{ key: 'review', type: 'note', text: payrollProfileReviewNote([...(data.current?.rows || []), ...(data.projected?.rows || [])].flatMap(row => row.blocking_issues || [])) }] : []),
        { key: 'note', type: 'note', text: `Профіль: ${profile.title}\nAffected staff: ${data.affectedStaffCount || 0}\nПоточний фонд: ${payrollProfileMoney(data.currentFund)}\nПрогнозований фонд: ${payrollProfileMoney(data.projectedFund)}\nΔ: ${payrollProfileMoney(data.delta)}\n\nPersonal винятки, які не зміняться:\n${exceptions || 'Немає.'}` }
    ], { icon: '📊', okText: 'Закрити' });
}

async function showPayrollProfileBulkAssign() {
    const profile = selectedPayrollProfileOrFirst();
    if (!profile) {
        showNotification('Спочатку створіть або виберіть зарплатний профіль', 'warning');
        return;
    }
    const professionKey = normalizeProfessionKey(profile.professionKey || profile.profession_key);
    const matchingStaff = payrollProfileStaffOptions(profile);
    const defaultStaffIds = matchingStaff.map(item => item.value).join(', ');
    const result = await formModal(`Bulk assignment · ${profile.title}`, [
        { key: 'profileId', label: 'Profile ID', defaultValue: String(profile.id), required: true },
        { key: 'professionKey', label: 'Професія', defaultValue: professionKey, required: true },
        { key: 'staffIds', label: 'Staff IDs через кому', type: 'textarea', defaultValue: defaultStaffIds, required: true },
        { key: 'effectiveFrom', label: 'Дата старту', type: 'date', defaultValue: todayStr(), required: true },
        { key: 'effectiveTo', label: 'Дата завершення temporary', type: 'date' },
        { key: 'reason', label: 'Причина', required: true, placeholder: 'Bulk payroll profile assignment' },
        { key: 'note', type: 'note', text: 'Перед застосуванням backend зробить preview. Закриті payroll-періоди не перепризначаються.' }
    ], { icon: '🧰', okText: 'Preview bulk' });
    if (!result) return;
    const staffIds = String(result.staffIds || '').split(',').map(item => Number(item.trim())).filter(Number.isInteger);
    const payload = {
        operation: 'assign_profile',
        profileId: Number(result.profileId),
        professionKey: result.professionKey,
        staffIds,
        effectiveFrom: result.effectiveFrom,
        effectiveTo: result.effectiveTo || null,
        assignmentKind: result.effectiveTo ? 'temporary' : 'explicit',
        reason: result.reason
    };
    const preview = await hrFetch('/payroll-profiles/bulk/preview', { method: 'POST', body: payload });
    if (!preview?.success) {
        showNotification(preview?.error || 'Bulk preview не пройшов', 'error');
        return;
    }
    const affected = preview.data?.preview?.affectedStaffCount || 0;
    const confirmed = await confirmHrAction(`Bulk assignment застосує профіль "${profile.title}" для ${affected} staff з ${result.effectiveFrom}.\n\nДля підтвердження backend також вимагає confirmText=ЗАСТОСУВАТИ.`, {
        type: 'warning',
        okText: 'Застосувати bulk'
    });
    if (!confirmed) return;
    const applied = await hrFetch('/payroll-profiles/bulk/apply', {
        method: 'POST',
        body: { ...payload, confirmText: 'ЗАСТОСУВАТИ' }
    });
    if (!applied?.success) {
        showNotification(applied?.error || 'Не вдалося виконати bulk assignment', 'error');
        return;
    }
    showNotification(`Bulk assignment виконано: ${applied.data?.appliedCount || 0}`, 'success');
    await loadPayrollProfilesCatalog({ selectId: profile.id });
}

function selectPayrollProfile(profileId) {
    payrollProfilesState.selectedProfileId = Number(profileId);
    payrollProfilesState.compare = null;
    renderPayrollProfilesCatalog();
}

function bindPayrollProfileCatalogControls() {
    const tab = document.getElementById('tab-profiles');
    if (!tab || tab.dataset.payrollProfilesBound === 'true') return;
    tab.dataset.payrollProfilesBound = 'true';
    document.getElementById('btnRefreshPayrollProfiles')?.addEventListener('click', () => loadPayrollProfilesCatalog({ force: true }));
    document.getElementById('btnNewPayrollProfile')?.addEventListener('click', createPayrollProfileFromCatalog);
    document.getElementById('btnPayrollProfileDiagnostics')?.addEventListener('click', showPayrollProfileDiagnostics);
    document.getElementById('btnPayrollProfileForecast')?.addEventListener('click', showPayrollProfileForecast);
    document.getElementById('btnPayrollProfileBulk')?.addEventListener('click', showPayrollProfileBulkAssign);
    document.getElementById('payrollProfilesFilterReset')?.addEventListener('click', resetPayrollProfileFilters);
    const updateFilter = (key, value) => {
        payrollProfilesState[key] = value;
        renderPayrollProfilesCatalog();
    };
    document.getElementById('payrollProfileSearch')?.addEventListener('input', event => updateFilter('query', event.target.value || ''));
    document.getElementById('payrollProfileProfessionFilter')?.addEventListener('change', event => updateFilter('profession', event.target.value || 'all'));
    document.getElementById('payrollProfileKindFilter')?.addEventListener('change', event => updateFilter('kind', event.target.value || 'all'));
    document.getElementById('payrollProfileStatusFilter')?.addEventListener('change', event => updateFilter('status', event.target.value || 'all'));
    document.getElementById('payrollProfileUsageFilter')?.addEventListener('change', event => updateFilter('usage', event.target.value || 'all'));
    document.getElementById('payrollProfileReadinessFilter')?.addEventListener('change', event => updateFilter('readiness', event.target.value || 'all'));
    tab.addEventListener('click', event => {
        const selectButton = event.target.closest('[data-profile-select]');
        if (selectButton && tab.contains(selectButton)) {
            event.preventDefault();
            selectPayrollProfile(selectButton.dataset.profileSelect);
            return;
        }
        const actionButton = event.target.closest('[data-profile-action]');
        if (!actionButton || !tab.contains(actionButton) || actionButton.disabled) return;
        event.preventDefault();
        const action = actionButton.dataset.profileAction;
        const profileId = actionButton.dataset.profileId;
        if (action === 'version') selectPayrollProfile(profileId);
        else if (action === 'edit-rules') editPayrollProfileRules(actionButton.closest('form'), profileId);
        else if (action === 'activate') activatePayrollProfileFromCatalog(profileId, actionButton);
        else if (action === 'clone') clonePayrollProfileFromCatalog(profileId);
        else if (action === 'compare') comparePayrollProfileFromCatalog(profileId);
        else if (action === 'impact') showPayrollProfileImpactForecast(profileId);
        else if (action === 'archive') archivePayrollProfileFromCatalog(profileId);
    });
    tab.addEventListener('click', event => {
        const quick = event.target.closest('[data-payroll-profile-quick-fill]');
        if (!quick || !tab.contains(quick)) return;
        event.preventDefault();
        applyPayrollProfileQuickFill(quick.closest('form'), quick.dataset.payrollProfileQuickFill);
    });
    tab.addEventListener('input', event => {
        const form = event.target.closest('#payrollProfileVersionForm');
        if (form && tab.contains(form)) updatePayrollProfileImpactPreview(form);
    });
    tab.addEventListener('change', event => {
        const form = event.target.closest('#payrollProfileVersionForm');
        if (form && tab.contains(form)) updatePayrollProfileImpactPreview(form);
    });
    tab.addEventListener('submit', event => {
        if (event.target?.id === 'payrollProfileVersionForm') savePayrollProfileVersionFromEditor(event);
        if (event.target?.id === 'payrollProfileSyncForm') syncPayrollProfileFromComparison(event);
    });
}

let zrsLoadRequestId = 0;
let zrsSearchDebounceTimer = null;
let zrsJournalAbortController = null;
let zrsCreateRequestInFlight = false;
const ZRS_JOURNAL_PAGE_SIZE = 50;
const zrsSalaryContextCache = new Map();
const zrsJournalState = {
    rows: [],
    pagination: { limit: ZRS_JOURNAL_PAGE_SIZE, offset: 0, total: 0, has_more: false },
    summaryRows: [],
    periods: [],
    month: '',
    periodLock: null,
    salaryContext: null,
    journalError: '',
    salaryError: '',
    lastFailedPart: '',
    lastAppendFailed: false
};

function formatZrsDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString('uk-UA', {
        day: '2-digit',
        month: '2-digit',
        year: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Europe/Kyiv'
    });
}

function formatZrsMonth(value) {
    const month = String(value || '').trim();
    if (!/^\d{4}-\d{2}$/.test(month)) return '—';
    const [year, mon] = month.split('-').map(Number);
    return `${MONTHS_SHORT[mon - 1] || String(mon).padStart(2, '0')} ${year}`;
}

function zrsAdjustmentActive(row = {}) {
    const status = String(row.status || 'applied').trim().toLowerCase();
    return status === 'applied';
}

function zrsAdjustmentIsAdvance(row = {}) {
    const type = String(row.type || '').trim().toLowerCase();
    return type === 'zrs' || type === 'advance';
}

function zrsStatusLabel(status) {
    const normalized = String(status || 'applied');
    return {
        applied: 'Застосовано',
        pending_review: 'На погодженні (не в зарплаті)',
        voided: 'Скасовано',
        rejected: 'Відхилено'
    }[normalized] || normalized;
}

function zrsJournalStatusFilterValue() {
    const value = String(document.getElementById('zrsStatusFilter')?.value || 'active').trim().toLowerCase();
    return ['active', 'voided', 'all'].includes(value) ? value : 'active';
}

function currentZrsSearchQuery() {
    return String(document.getElementById('zrsSearch')?.value || '').trim();
}

function normalizeZrsPeriods(periods = [], selectedMonth = '', baselinePeriods = []) {
    const seen = new Set();
    return [selectedMonth, ...baselinePeriods, ...periods]
        .map(period => String(period || '').trim())
        .filter(period => /^\d{4}-\d{2}$/.test(period))
        .filter(period => {
            if (seen.has(period)) return false;
            seen.add(period);
            return true;
        })
        .sort((left, right) => right.localeCompare(left));
}

function renderZrsPeriodOptions(monthSelect, periods = [], selectedMonth = '') {
    if (!monthSelect) return;
    const currentOptions = Array.from(monthSelect.options || []).map(option => option.value);
    const baselinePeriods = [...standardPayrollMonths(), ...currentOptions];
    const stableSelectedMonth = selectedMonth || monthSelect.value || currentSalaryMonth();
    const normalizedPeriods = normalizeZrsPeriods(periods, stableSelectedMonth, baselinePeriods);
    if (!normalizedPeriods.length) return;
    monthSelect.innerHTML = normalizedPeriods
        .map(period => `<option value="${escapeHtml(period)}">${escapeHtml(formatZrsMonth(period))}</option>`)
        .join('');
    monthSelect.value = normalizedPeriods.includes(stableSelectedMonth) ? stableSelectedMonth : normalizedPeriods[0];
}

function zrsSummaryRowsFromAdjustments(adjustments = []) {
    const byStaff = new Map();
    (Array.isArray(adjustments) ? adjustments : [])
        .filter(row => zrsAdjustmentIsAdvance(row) && zrsAdjustmentActive(row))
        .forEach(row => {
            const staffKey = String(row.staff_id || '').trim();
            if (!staffKey) return;
            const current = byStaff.get(staffKey) || {
                staff_id: row.staff_id,
                staff_name: row.staff_name || '',
                zrs_amount: 0,
                active_entry_count: 0
            };
            current.zrs_amount += Number(row.amount || row.zrs_amount || 0);
            current.active_entry_count += 1;
            if (!current.staff_name && row.staff_name) current.staff_name = row.staff_name;
            byStaff.set(staffKey, current);
        });
    return Array.from(byStaff.values());
}

function zrsSalaryCacheKey(month = '') {
    return String(month || '').trim();
}

function invalidateZrsSalaryContext(month = '') {
    const key = zrsSalaryCacheKey(month);
    if (key) zrsSalaryContextCache.delete(key);
    else zrsSalaryContextCache.clear();
}

function zrsPeriodLockFromPayload(adjustmentsData = {}, salaryData = {}) {
    const lock = adjustmentsData?.period_lock || salaryData?.period_lock || zrsJournalState.periodLock || null;
    return lock && typeof lock === 'object' ? lock : null;
}

function zrsJournalPayloadFromState(extra = {}) {
    return {
        success: !zrsJournalState.journalError,
        data: zrsJournalState.rows,
        summary_rows: zrsJournalState.summaryRows || [],
        periods: zrsJournalState.periods,
        period_lock: zrsJournalState.periodLock,
        pagination: zrsJournalState.pagination,
        ...extra
    };
}

function zrsSafeErrorMessage(error, fallback = 'Помилка мережі') {
    if (!error) return fallback;
    if (error.name === 'AbortError') return 'Запит скасовано';
    return error.message || String(error) || fallback;
}

async function fetchZrsResource(path, options = {}) {
    try {
        return await hrFetch(path, options);
    } catch (error) {
        return { success: false, error: zrsSafeErrorMessage(error), aborted: error?.name === 'AbortError' };
    }
}

async function loadZrsSalaryContext(month, options = {}) {
    const key = zrsSalaryCacheKey(month);
    if (!key) return { success: false, error: 'Місяць ЗРС не вибрано' };
    if (!options.force && zrsSalaryContextCache.has(key)) {
        return { ...zrsSalaryContextCache.get(key), fromCache: true };
    }
    const response = await fetchZrsResource(`/salary?month=${encodeURIComponent(key)}`);
    if (response?.success) {
        zrsSalaryContextCache.set(key, response);
    }
    return response;
}

function buildZrsViewModel(adjustmentsData = {}, salaryData = {}, options = {}) {
    const adjustments = (Array.isArray(adjustmentsData.data) ? adjustmentsData.data : []).filter(zrsAdjustmentIsAdvance);
    const salaryContextUnavailable = options.salaryUnavailable === true || salaryData?.success === false;
    const salaryRows = !salaryContextUnavailable && Array.isArray(salaryData.data) ? salaryData.data : [];
    const salaryByStaff = new Map(salaryRows.map(row => [String(row.staff_id), row]));
    const summaryRowsSource = Array.isArray(adjustmentsData.summary_rows) && adjustmentsData.summary_rows.length
        ? adjustmentsData.summary_rows
        : zrsSummaryRowsFromAdjustments(adjustments);

    const zrsRows = summaryRowsSource.map(entry => {
        const staffKey = String(entry.staff_id);
        const salaryRow = salaryByStaff.get(staffKey) || null;
        const amount = Number(entry.zrs_amount ?? entry.amount ?? 0);
        return {
            ...(salaryRow || {}),
            staff_id: entry.staff_id,
            staff_name: salaryRow?.staff_name || entry.staff_name || '',
            advances: amount,
            zrs_amount: amount,
            active_entry_count: Number(entry.active_entry_count || entry.entry_count || 0),
            salary_missing: !salaryRow,
            salary_context_unavailable: salaryContextUnavailable
        };
    }).filter(row => Number(row.zrs_amount || 0) > 0);
    const totalZrs = zrsRows.reduce((sum, row) => sum + Number(row.zrs_amount || 0), 0);
    const activeEntryCount = zrsRows.reduce((sum, row) => sum + Number(row.active_entry_count || 0), 0)
        || adjustments.filter(row => zrsAdjustmentActive(row)).length;
    const netAfterZrs = salaryContextUnavailable ? null : zrsRows.reduce((sum, row) => (
        sum + (row.salary_missing ? 0 : Number(row.total_salary || 0))
    ), 0);
    const backendTotals = adjustmentsData.totals && typeof adjustmentsData.totals === 'object' ? adjustmentsData.totals : {};
    const fallbackVoided = adjustments.filter(row => String(row.status || 'applied') === 'voided');
    const fallbackPending = adjustments.filter(row => String(row.status || 'applied') === 'pending_review');
    const zrsTotals = {
        activeAmount: Number(backendTotals.active_amount ?? totalZrs),
        activeCount: Number(backendTotals.active_count ?? activeEntryCount),
        voidedAmount: Number(backendTotals.voided_amount ?? fallbackVoided.reduce((sum, row) => sum + Number(row.amount || 0), 0)),
        voidedCount: Number(backendTotals.voided_count ?? fallbackVoided.length),
        pendingCount: Number(backendTotals.pending_count ?? fallbackPending.length)
    };


    return {
        adjustments,
        activeAdjustments: adjustments.filter(row => zrsAdjustmentActive(row)),
        zrsRows,
        totalZrs,
        affectedCount: zrsRows.length,
        activeEntryCount,
        netAfterZrs,
        zrsTotals,
        salaryContextUnavailable,
        periods: Array.isArray(adjustmentsData.periods) ? adjustmentsData.periods : [],
        pagination: adjustmentsData.pagination || { limit: adjustments.length, offset: 0, total: adjustments.length, has_more: false }
    };
}

function zrsEmptyRow(message, colspan = 1, tone = '') {
    const color = tone === 'error' ? '#EF4444' : '#94A3B8';
    return `<tr><td colspan="${Number(colspan) || 1}" style="text-align:center;color:${color};">${escapeHtml(message)}</td></tr>`;
}

function renderZrs(adjustmentsData = {}, salaryData = {}, renderState = {}) {
    const journalError = renderState.journalError || zrsJournalState.journalError || '';
    const salaryError = renderState.salaryError || zrsJournalState.salaryError || '';
    const salaryUnavailable = Boolean(salaryError) || salaryData?.success === false;
    const { adjustments, zrsRows, totalZrs, affectedCount, activeEntryCount, netAfterZrs, zrsTotals, pagination, salaryContextUnavailable } =
        buildZrsViewModel(adjustmentsData, salaryData, { salaryUnavailable });
    const lock = zrsPeriodLockFromPayload(adjustmentsData, salaryData);
    const lockKnown = lock && typeof lock.is_locked === 'boolean';
    const isLocked = lockKnown && lock.is_locked === true;
    const canWriteZrs = canManageZrsAdjustments();
    const addBtn = document.getElementById('btnAddZrs');
    const statusEl = document.getElementById('zrsStatus');
    const infoEl = document.getElementById('zrsJournalInfo');
    const retryBtn = document.getElementById('zrsRetry');
    const loadMoreBtn = document.getElementById('zrsLoadMore');
    const paginationEl = document.getElementById('zrsPagination');
    const search = currentZrsSearchQuery();
    const statusFilter = zrsJournalStatusFilterValue();
    const totalJournal = Number(pagination.total ?? adjustments.length);

    if (addBtn) {
        addBtn.hidden = !canWriteZrs;
        addBtn.disabled = !canWriteZrs || !lockKnown || isLocked;
        addBtn.title = !lockKnown ? 'Статус зарплатного періоду ще не завантажено' : '';
    }
    if (retryBtn) retryBtn.hidden = !journalError && !salaryError;
    if (statusEl) {
        statusEl.classList.toggle('is-locked', isLocked);
        statusEl.textContent = !lockKnown
            ? 'Статус періоду невідомий: створення ЗРС тимчасово заблоковано.'
            : isLocked
            ? `Період закрито${lock.locked_by ? ` · ${lock.locked_by}` : ''}`
            : 'Період відкрито: ЗРС можна додавати до нарахування зарплати.';
    }
    if (infoEl) {
        const statusLabel = { active: 'активні', voided: 'скасовані', all: 'усі' }[statusFilter] || 'активні';
        const searchPart = search ? ` · пошук: “${search}”` : '';
        const salaryPart = salaryError ? ` · ${salaryError}` : '';
        const journalPart = journalError ? ` · ${journalError}` : '';
        infoEl.textContent = `Журнал: ${statusLabel} · показано ${adjustments.length} з ${totalJournal}${searchPart}${salaryPart}${journalPart}`;
    }

    document.getElementById('zrsSummary').innerHTML = `
        <div class="hr-summary">
            <div class="hr-summary-card red"><div class="value">${fmtMoney(zrsTotals.activeAmount || totalZrs)}</div><div class="label">Активна сума ЗРС</div></div>
            <div class="hr-summary-card"><div class="value">${affectedCount}</div><div class="label">Працівників із активним ЗРС</div></div>
            <div class="hr-summary-card"><div class="value">${zrsTotals.activeCount || activeEntryCount}</div><div class="label">Активних записів</div></div>
            <div class="hr-summary-card"><div class="value">${fmtMoney(zrsTotals.voidedAmount || 0)}</div><div class="label">Скасовано ЗРС · ${zrsTotals.voidedCount || 0} записів</div></div>
            <div class="hr-summary-card"><div class="value">${zrsTotals.pendingCount || 0}</div><div class="label">На погодженні, не в payroll</div></div>
            <div class="hr-summary-card green"><div class="value">${salaryContextUnavailable ? '—' : fmtMoney(netAfterZrs)}</div><div class="label">${salaryContextUnavailable ? 'Розрахунок зарплати недоступний' : 'До виплати цим працівникам'}</div></div>
        </div>
    `;
    document.getElementById('zrsHead').innerHTML = `<tr>
        <th>Співробітник</th><th>Роль</th><th>ЗРС</th><th>Інші утримання</th><th>Було до ЗРС</th><th>До виплати</th>
    </tr>`;
    document.getElementById('zrsBody').innerHTML = zrsRows.length ? zrsRows.map(row => {
        const advances = Number(row.advances || 0);
        const otherDeductions = salaryContextUnavailable ? null : Number(row.deductions || 0) + Number(row.penalties || 0);
        const beforeZrs = row.salary_missing ? null : Number(row.total_salary || 0) + advances;
        const missingText = salaryContextUnavailable ? 'Розрахунок зарплати недоступний' : 'Немає в розрахунку зарплати';
        return `<tr>
            <td><strong>${escapeHtml(row.staff_name)}</strong>${row.salary_missing ? `<div class="hr-filter-info">${escapeHtml(missingText)}</div>` : ''}</td>
            <td>${escapeHtml(salaryContextUnavailable ? '—' : (ROLE_LABELS[row.role_type] || row.role_type || '—'))}</td>
            <td style="color:#EF4444;">-${fmtMoney(advances)}</td>
            <td>${otherDeductions ? '-' + fmtMoney(otherDeductions) : '—'}</td>
            <td>${beforeZrs === null ? escapeHtml(missingText) : fmtMoney(beforeZrs)}</td>
            <td><strong>${row.salary_missing ? '—' : fmtMoney(Number(row.total_salary || 0))}</strong></td>
        </tr>`;
    }).join('') : zrsEmptyRow(search ? 'За цим пошуком активних ЗРС немає' : 'Активних ЗРС за цей місяць ще немає', 6);

    document.getElementById('zrsJournalHead').innerHTML = `<tr>
        <th scope="col">ID</th><th scope="col">Дата</th><th scope="col">Працівник / staff ID</th><th scope="col">Роль / відділ</th><th scope="col">Сума</th><th scope="col">Payroll month</th><th scope="col">Статус payroll</th><th scope="col">Коментар</th><th scope="col">Хто додав</th><th scope="col">Скасування</th><th scope="col">Причина скасування</th><th scope="col">Дія</th>
    </tr>`;
    document.getElementById('zrsJournalBody').innerHTML = adjustments.length ? adjustments.map(row => {
        const status = String(row.status || 'applied');
        const active = zrsAdjustmentActive(row);
        const adjustmentId = Number(row.adjustment_id || row.id || 0);
        const staffId = Number(row.staff_id || 0);
        const staffName = row.staff_name || '';
        const staffNameEsc = escapeHtml(staffName);
        const roleLabel = row.staff_role ? (ROLE_LABELS[row.staff_role] || row.staff_role) : '—';
        const departmentLabelText = row.staff_department || row.department || '—';
        const createdBy = row.created_by || '—';
        const createdRole = row.created_by_role ? (ROLE_LABELS[row.created_by_role] || row.created_by_role) : '';
        const voidedBy = row.voided_by || row.approved_by || '';
        const voidedAt = row.voided_at || row.approved_at || '';
        const voidRole = row.voided_by_role ? (ROLE_LABELS[row.voided_by_role] || row.voided_by_role) : '';
        const affectsPayroll = row.affects_payroll === true || row.affects_payroll === 'true' || row.affects_payroll === 1;
        const historicalMessage = row.historical_message || row.historicalMessage || '';
        const canVoid = canWriteZrs && lockKnown && !isLocked && active && adjustmentId > 0;
        const createdMeta = `${escapeHtml(createdBy)}${createdRole ? `<br><span class="hr-filter-info">${escapeHtml(createdRole)}</span>` : ''}`;
        const voidMeta = voidedBy || voidedAt || voidRole
            ? `${voidedBy ? escapeHtml(voidedBy) : '—'}${voidRole ? `<br><span class="hr-filter-info">${escapeHtml(voidRole)}</span>` : ''}${voidedAt ? `<br><span class="hr-filter-info">${escapeHtml(formatZrsDate(voidedAt))}</span>` : ''}`
            : '—';
        const payrollStatusText = affectsPayroll ? 'Впливає на payroll' : 'Не впливає на payroll';
        return `<tr class="${active ? '' : 'is-muted'}">
            <td><strong class="zrs-entry-id">#${adjustmentId || '—'}</strong></td>
            <td>${escapeHtml(formatZrsDate(row.created_at))}</td>
            <td><strong>${staffNameEsc}</strong><div class="hr-filter-info">staff ID: ${staffId || '—'}</div></td>
            <td>${escapeHtml(roleLabel)}<div class="hr-filter-info">${escapeHtml(departmentLabelText)}</div></td>
            <td style="color:#EF4444;">-${fmtMoney(Number(row.amount || 0))}</td>
            <td>${escapeHtml(row.month || '—')}</td>
            <td><span class="zrs-status-badge${active ? '' : ' is-muted'}">${escapeHtml(zrsStatusLabel(status))}</span><div class="hr-filter-info">${escapeHtml(payrollStatusText)}</div>${historicalMessage ? `<div class="hr-filter-info">${escapeHtml(historicalMessage)}</div>` : ''}</td>
            <td>${escapeHtml(row.reason || 'ЗРС під зарплату')}</td>
            <td>${createdMeta}</td>
            <td>${voidMeta}</td>
            <td>${escapeHtml(row.void_reason || '—')}</td>
            <td>${canVoid ? `<button type="button" class="zrs-action-btn" aria-label="Скасувати ЗРС #${adjustmentId} для ${staffNameEsc} staff ID ${staffId || '—'}" onclick="voidZrsAdjustment(${adjustmentId})">Скасувати</button>` : '—'}</td>
        </tr>`;
    }).join('') : zrsEmptyRow(search ? 'У журналі немає записів за цим пошуком' : 'Журнал ЗРС порожній для вибраного статусу', 12);

    if (paginationEl) {
        paginationEl.textContent = totalJournal > adjustments.length
            ? `Показано ${adjustments.length} з ${totalJournal}`
            : (totalJournal ? `Показано всі ${totalJournal}` : '');
    }
    if (loadMoreBtn) {
        loadMoreBtn.hidden = !pagination.has_more;
        loadMoreBtn.disabled = false;
    }
}

function renderZrsLoadingState({ append = false, message = '' } = {}) {
    const statusEl = document.getElementById('zrsStatus');
    const addBtn = document.getElementById('btnAddZrs');
    const retryBtn = document.getElementById('zrsRetry');
    const loadMoreBtn = document.getElementById('zrsLoadMore');
    if (statusEl) {
        statusEl.classList.remove('is-locked');
        statusEl.textContent = message || (append ? 'Завантаження наступної сторінки ЗРС...' : 'Завантаження ЗРС...');
    }
    if (addBtn) {
        addBtn.hidden = !canManageZrsAdjustments();
        addBtn.disabled = true;
        addBtn.title = 'Статус зарплатного періоду ще не завантажено';
    }
    if (retryBtn) retryBtn.hidden = true;
    if (loadMoreBtn) loadMoreBtn.disabled = true;
    if (append) return;
    const summaryEl = document.getElementById('zrsSummary');
    const bodyEl = document.getElementById('zrsBody');
    const journalBodyEl = document.getElementById('zrsJournalBody');
    const infoEl = document.getElementById('zrsJournalInfo');
    const paginationEl = document.getElementById('zrsPagination');
    if (summaryEl) summaryEl.innerHTML = '';
    if (infoEl) infoEl.textContent = 'Оновлення журналу...';
    if (paginationEl) paginationEl.textContent = '';
    if (bodyEl) bodyEl.innerHTML = zrsEmptyRow('Завантаження...', 6);
    if (journalBodyEl) journalBodyEl.innerHTML = zrsEmptyRow('Завантаження...', 12);
}

function renderZrsError(message = 'Не вдалося завантажити ЗРС', options = {}) {
    if (options.append && zrsJournalState.rows.length) {
        zrsJournalState.journalError = message;
        zrsJournalState.lastFailedPart = 'journal';
        zrsJournalState.lastAppendFailed = true;
        renderZrs(zrsJournalPayloadFromState({ success: false }), zrsJournalState.salaryContext || {}, { journalError: message });
        return;
    }
    const statusEl = document.getElementById('zrsStatus');
    const addBtn = document.getElementById('btnAddZrs');
    const retryBtn = document.getElementById('zrsRetry');
    const loadMoreBtn = document.getElementById('zrsLoadMore');
    const summaryEl = document.getElementById('zrsSummary');
    const bodyEl = document.getElementById('zrsBody');
    const journalBodyEl = document.getElementById('zrsJournalBody');
    const infoEl = document.getElementById('zrsJournalInfo');
    const paginationEl = document.getElementById('zrsPagination');
    zrsJournalState.rows = [];
    zrsJournalState.summaryRows = [];
    zrsJournalState.pagination = { limit: ZRS_JOURNAL_PAGE_SIZE, offset: 0, total: 0, has_more: false };
    zrsJournalState.periodLock = null;
    zrsJournalState.journalError = message;
    zrsJournalState.lastFailedPart = 'journal';
    zrsJournalState.lastAppendFailed = false;
    if (statusEl) {
        statusEl.classList.remove('is-locked');
        statusEl.textContent = message;
    }
    if (addBtn) {
        addBtn.hidden = !canManageZrsAdjustments();
        addBtn.disabled = true;
        addBtn.title = 'Статус зарплатного періоду невідомий';
    }
    if (retryBtn) retryBtn.hidden = false;
    if (loadMoreBtn) loadMoreBtn.hidden = true;
    if (summaryEl) summaryEl.innerHTML = '';
    if (infoEl) infoEl.textContent = 'Помилка завантаження';
    if (paginationEl) paginationEl.textContent = '';
    if (bodyEl) bodyEl.innerHTML = zrsEmptyRow('Не вдалося завантажити підсумок', 6, 'error');
    if (journalBodyEl) journalBodyEl.innerHTML = zrsEmptyRow('Не вдалося завантажити журнал. Натисніть “Повторити”.', 12, 'error');
}

async function retryZrsSalaryContext() {
    const requestId = ++zrsLoadRequestId;
    const month = zrsJournalState.month || currentZrsMonth();
    if (!month) return;
    renderZrsLoadingState({ append: true, message: 'Повторне завантаження salary context...' });
    const salary = await loadZrsSalaryContext(month, { force: true });
    if (requestId !== zrsLoadRequestId) return;
    if (!salary?.success) {
        const message = salary?.code === 'PAYROLL_ADJUSTMENTS_UNAVAILABLE'
            ? 'Payroll context недоступний: не вдалося достовірно прочитати коригування зарплати.'
            : (salary?.error || 'Розрахунок зарплати недоступний');
        zrsJournalState.salaryContext = null;
        zrsJournalState.salaryError = message;
        zrsJournalState.lastFailedPart = 'salary';
        renderZrs(zrsJournalPayloadFromState(), {}, { salaryError: message });
        showNotification(message, 'error');
        return;
    }
    zrsJournalState.salaryContext = salary;
    zrsJournalState.salaryError = '';
    zrsJournalState.lastFailedPart = '';
    renderZrs(zrsJournalPayloadFromState(), salary);
}

async function loadZrs(options = {}) {
    const append = options?.append === true;
    const retry = options?.retry === true;
    if (retry && zrsJournalState.lastFailedPart === 'salary' && zrsJournalState.rows.length) {
        return retryZrsSalaryContext();
    }
    if (retry && zrsJournalState.lastFailedPart === 'journal') {
        return loadZrs({ append: zrsJournalState.lastAppendFailed, journalOnly: true });
    }
    const requestId = ++zrsLoadRequestId;
    const monthSelect = document.getElementById('zrsMonth');
    const selectedMonth = monthSelect?.value || currentSalaryMonth();
    ensurePayrollMonthOptions(monthSelect, selectedMonth);
    const month = monthSelect?.value || selectedMonth;
    const monthChanged = Boolean(zrsJournalState.month && zrsJournalState.month !== month);
    if (monthChanged) {
        invalidateZrsSalaryContext();
        zrsJournalState.rows = [];
        zrsJournalState.summaryRows = [];
        zrsJournalState.pagination = { limit: ZRS_JOURNAL_PAGE_SIZE, offset: 0, total: 0, has_more: false };
        zrsJournalState.periodLock = null;
        zrsJournalState.salaryContext = null;
        zrsJournalState.salaryError = '';
    }
    zrsJournalState.month = month;
    const offset = append ? zrsJournalState.rows.length : 0;
    const params = new URLSearchParams({
        month,
        type: 'zrs',
        status: zrsJournalStatusFilterValue(),
        limit: String(ZRS_JOURNAL_PAGE_SIZE),
        offset: String(offset),
        include_periods: append || options.journalOnly ? '0' : '1'
    });
    const search = currentZrsSearchQuery();
    if (search) params.set('search', search);

    if (!append && zrsJournalAbortController) zrsJournalAbortController.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    zrsJournalAbortController = controller;
    renderZrsLoadingState({ append });

    const adjustments = await fetchZrsResource(`/salary/adjustments?${params.toString()}`, controller ? { signal: controller.signal } : {});
    if (adjustments?.aborted) return;
    if (requestId !== zrsLoadRequestId || zrsJournalState.month !== month) return;
    if (!adjustments?.success) {
        const message = adjustments?.error || 'Не вдалося завантажити журнал ЗРС. Натисніть “Повторити”.';
        renderZrsError(message, { append });
        showNotification(message, 'error');
        return;
    }

    const rows = Array.isArray(adjustments.data) ? adjustments.data : [];
    zrsJournalState.rows = append ? [...zrsJournalState.rows, ...rows] : rows;
    zrsJournalState.summaryRows = Array.isArray(adjustments.summary_rows) ? adjustments.summary_rows : [];
    zrsJournalState.pagination = adjustments.pagination || { limit: ZRS_JOURNAL_PAGE_SIZE, offset, total: zrsJournalState.rows.length, has_more: false };
    zrsJournalState.periodLock = adjustments.period_lock || null;
    zrsJournalState.journalError = '';
    zrsJournalState.lastAppendFailed = false;
    if (Array.isArray(adjustments.periods) && adjustments.periods.length) {
        zrsJournalState.periods = adjustments.periods;
        renderZrsPeriodOptions(monthSelect, zrsJournalState.periods, month);
    }

    let salary = zrsSalaryContextCache.get(zrsSalaryCacheKey(month)) || zrsJournalState.salaryContext || null;
    const shouldLoadSalary = options.forceSalary === true || (!options.journalOnly && !append && !salary);
    if (shouldLoadSalary) {
        salary = await loadZrsSalaryContext(month, { force: options.forceSalary === true });
        if (requestId !== zrsLoadRequestId || zrsJournalState.month !== month) return;
        if (salary?.success) {
            zrsJournalState.salaryContext = salary;
            zrsJournalState.salaryError = '';
            zrsJournalState.lastFailedPart = '';
        } else {
            const message = salary?.code === 'PAYROLL_ADJUSTMENTS_UNAVAILABLE'
                ? 'Payroll context недоступний: не вдалося достовірно прочитати коригування зарплати.'
                : (salary?.error || 'Розрахунок зарплати недоступний');
            salary = null;
            zrsJournalState.salaryContext = null;
            zrsJournalState.salaryError = message;
            zrsJournalState.lastFailedPart = 'salary';
            showNotification(message, 'error');
        }
    } else if (!salary) {
        zrsJournalState.salaryError = 'Розрахунок зарплати недоступний';
        zrsJournalState.lastFailedPart = 'salary';
    } else {
        zrsJournalState.salaryContext = salary;
        zrsJournalState.salaryError = '';
    }

    renderZrs(
        { ...adjustments, data: zrsJournalState.rows, summary_rows: zrsJournalState.summaryRows, period_lock: zrsJournalState.periodLock, pagination: zrsJournalState.pagination },
        salary || {},
        { salaryError: zrsJournalState.salaryError }
    );
}

function scheduleZrsLoad() {
    clearTimeout(zrsSearchDebounceTimer);
    zrsSearchDebounceTimer = setTimeout(() => loadZrs({ journalOnly: true }), 180);
}

function loadMoreZrsJournal() {
    loadZrs({ append: true, journalOnly: true });
}
function buildZrsStaffOptions(rows = []) {
    const sourceRows = Array.isArray(rows) ? rows : [];
    const normalizedRows = sourceRows.map(row => {
        const value = String(row.id || '').trim();
        const name = String(row.name || '').trim();
        const role = ROLE_LABELS[row.role_type] || row.role_type || '';
        const department = row.department ? departmentLabel(row.department) : '';
        return { value, name, role, department, searchText: name };
    }).filter(row => row.value && row.name);
    const nameCounts = normalizedRows.reduce((counts, row) => {
        const key = normalizeSearchText(row.name);
        counts.set(key, (counts.get(key) || 0) + 1);
        return counts;
    }, new Map());
    return normalizedRows.map(row => {
        const duplicateName = nameCounts.get(normalizeSearchText(row.name)) > 1;
        const details = duplicateName ? [row.role, row.department].filter(Boolean) : [];
        return {
            value: row.value,
            label: details.length ? `${row.name} · ${details.join(' · ')}` : row.name,
            searchText: row.searchText
        };
    });
}

function zrsStaffOptionMatchesQuery(option = {}, query = '') {
    const normalizedQuery = normalizeSearchText(query);
    if (!normalizedQuery) return false;
    const normalizedName = normalizeSearchText(option.searchText || option.label);
    return normalizedName.includes(normalizedQuery)
        || normalizedName.split(' ').some(part => part.startsWith(normalizedQuery));
}

const ZRS_CANONICAL_DEFAULT_REASON = 'ЗРС під зарплату';

function cleanZrsReason(value = '') {
    const normalized = String(value || '').replace(/\u0000/g, '').trim().slice(0, 500);
    return normalized || ZRS_CANONICAL_DEFAULT_REASON;
}

function zrsAmountFromValue(value) {
    const text = String(value || '').trim();
    const amount = Number(text);
    return /^\d+$/.test(text) && Number.isSafeInteger(amount) && amount > 0 ? amount : 0;
}

async function loadZrsCreatePreviewContext(month) {
    const journal = await fetchZrsResource(`/salary/adjustments?month=${encodeURIComponent(month)}&type=advance&status=active&limit=1&offset=0&include_periods=0`);
    const salary = await loadZrsSalaryContext(month).catch(error => ({ success: false, error: zrsSafeErrorMessage(error) }));
    return {
        journal: journal?.success ? journal : null,
        journalError: journal?.success ? '' : (journal?.error || 'Не вдалося завантажити активні ЗРС'),
        salary: salary?.success ? salary : null,
        salaryError: salary?.success ? '' : (salary?.error || 'Розрахунок зарплати недоступний')
    };
}

function zrsPreviewForStaff(context = {}, staff = {}, staffId = 0, amount = 0) {
    const summary = (context.journal?.summary_rows || []).find(row => Number(row.staff_id) === Number(staffId)) || {};
    const salaryRow = (context.salary?.data || []).find(row => Number(row.staff_id) === Number(staffId)) || null;
    const activeZrsAmount = Number(summary.zrs_amount || 0);
    const activeZrsCount = Number(summary.active_entry_count || 0);
    const currentSalary = salaryRow ? Number(salaryRow.total_salary || 0) : null;
    const projectedSalary = currentSalary === null ? null : currentSalary - Number(amount || 0);
    return {
        staffName: staff.name || summary.staff_name || salaryRow?.staff_name || '',
        role: staff.role || salaryRow?.role_type || '',
        department: staff.department || '',
        activeZrsAmount,
        activeZrsCount,
        currentSalary,
        projectedSalary,
        salaryMissing: !salaryRow,
        exceedsSalary: currentSalary !== null && Number(amount || 0) > currentSalary,
        amount: Number(amount || 0)
    };
}

function renderZrsFormPreview(values = {}, context = {}, staffById = new Map(), month = '') {
    const staffId = Number(values.staffId || 0);
    const amount = zrsAmountFromValue(values.amount);
    if (!staffId) return 'Виберіть працівника — тут зʼявиться фінансовий preview перед збереженням.';
    const staff = staffById.get(staffId) || {};
    const preview = zrsPreviewForStaff(context, staff, staffId, amount);
    const details = [preview.role ? (ROLE_LABELS[preview.role] || preview.role) : '', preview.department].filter(Boolean).join(' · ') || 'роль/відділ не вказано';
    const lines = [
        `Працівник: ${preview.staffName || `#${staffId}`}`,
        `Роль/відділ: ${details}`,
        `Payroll month: ${month}`,
        `Активний ЗРС зараз: ${fmtMoney(preview.activeZrsAmount)} · записів: ${preview.activeZrsCount}`,
        `Нова сума: ${amount ? fmtMoney(amount) : 'вкажіть суму'}`
    ];
    if (context.journalError) lines.push(`Увага: ${context.journalError}. поточний підсумок ЗРС може бути недоступний.`);
    if (preview.salaryMissing) {
        lines.push('Увага: працівника немає в salary calculation. Зарплатний залишок не розраховується, 0 не підставляється.');
    } else {
        lines.push(`Поточна зарплата до нового ЗРС: ${fmtMoney(preview.currentSalary)}`);
        lines.push(`Прогноз після нового ЗРС: ${fmtMoney(preview.projectedSalary)}`);
        if (preview.exceedsSalary) lines.push('УВАГА: новий ЗРС перевищує доступну зарплату. Потрібне окреме підтвердження.');
    }
    return lines.join('\n');
}

function zrsConfirmationText(preview = {}, month = '', reason = '') {
    const lines = [
        'Підтвердіть створення ЗРС:',
        `Працівник: ${preview.staffName || '—'}`,
        `Місяць: ${month}`,
        `Сума: ${fmtMoney(preview.amount)}`,
        `Активний ЗРС до операції: ${fmtMoney(preview.activeZrsAmount)} · записів: ${preview.activeZrsCount}`,
        `Прогнозований total ЗРС: ${fmtMoney(preview.activeZrsAmount + preview.amount)}`,
        `Коментар: ${reason || ZRS_CANONICAL_DEFAULT_REASON}`
    ];
    if (preview.salaryMissing) {
        lines.push('Увага: працівника немає в salary calculation. Прогноз зарплатного залишку недоступний.');
    } else {
        lines.push(`Поточна зарплата до нового ЗРС: ${fmtMoney(preview.currentSalary)}`);
        lines.push(`Прогноз після нового ЗРС: ${fmtMoney(preview.projectedSalary)}`);
    }
    return lines.join('\n');
}

async function showZrsForm() {
    if (!hrCanUsePayrollAction('manage_payroll_accrual')) {
        showNotification('Недостатньо прав для коригування зарплати', 'error');
        return;
    }
    if (zrsCreateRequestInFlight) { showNotification('ЗРС уже зберігається. Дочекайтесь завершення.', 'warning'); return; }
    const month = currentZrsMonth();
    if (!month) { showNotification('Виберіть місяць', 'error'); return; }
    const staff = await hrFetch('/staff?active=true');
    if (!staff?.success) return;
    const staffRows = Array.isArray(staff.data) ? staff.data : [];
    const staffById = new Map(staffRows.map(row => [Number(row.id), {
        id: Number(row.id),
        name: row.name || '',
        role: row.role_type || row.role || '',
        department: row.department ? departmentLabel(row.department) : ''
    }]));
    const staffOptions = buildZrsStaffOptions(staffRows);
    if (!staffOptions.length) {
        showNotification('Немає активних співробітників для ЗРС', 'error');
        return;
    }
    const previewContext = await loadZrsCreatePreviewContext(month);
    const filteredStaffOptions = query => {
        const normalizedQuery = normalizeSearchText(query);
        const matches = normalizedQuery ? staffOptions.filter(option => zrsStaffOptionMatchesQuery(option, normalizedQuery)) : [];
        const prompt = normalizedQuery
            ? (matches.length ? `Знайдено: ${matches.length}` : 'Нікого не знайдено')
            : 'Введіть літеру або частину ПІБ';
        return [{ value: '', label: prompt, selected: true, disabled: true }, ...matches];
    };
    const validateZrsFormValues = values => {
        const staffIdValue = String(values.staffId || '').trim();
        if (!/^\d+$/.test(staffIdValue) || !staffOptions.some(option => option.value === staffIdValue)) {
            return { key: 'staffId', message: 'Виберіть співробітника зі списку' };
        }
        if (!zrsAmountFromValue(values.amount)) {
            return { key: 'amount', message: 'Вкажіть позитивну цілу суму ЗРС' };
        }
        return null;
    };
    const result = await formModal('ЗРС під зарплату', [
        { key: 'staffQuery', label: 'Пошук співробітника', type: 'search', required: true, placeholder: 'Введіть першу літеру або частину ПІБ', hint: 'Список співробітників нижче оновлюється під час введення.' },
        { key: 'staffId', label: 'Співробітник', type: 'select', options: filteredStaffOptions(''), dependsOn: 'staffQuery', optionsFor: filteredStaffOptions, required: true },
        { key: 'amount', label: 'Сума ЗРС (₴)', type: 'number', required: true, placeholder: '1000' },
        { key: 'reason', label: 'Коментар', placeholder: ZRS_CANONICAL_DEFAULT_REASON, hint: `Порожній коментар буде збережено як “${ZRS_CANONICAL_DEFAULT_REASON}”. До 500 символів.` },
        { key: 'preview', type: 'dynamicNote', render: values => renderZrsFormPreview(values, previewContext, staffById, month) }
    ], { icon: '💸', validate: validateZrsFormValues, okText: 'Перевірити і зберегти' });
    if (!result) return;
    const staffId = Number(String(result.staffId || '').trim());
    const amount = zrsAmountFromValue(result.amount);
    const reason = cleanZrsReason(result.reason);
    const latestContext = await loadZrsCreatePreviewContext(month);
    if (!latestContext.journal) {
        showNotification(latestContext.journalError || 'Не вдалося перевірити активні ЗРС перед збереженням', 'error');
        return;
    }
    const preview = zrsPreviewForStaff(latestContext, staffById.get(staffId) || {}, staffId, amount);
    if (preview.exceedsSalary) {
        const overConfirmed = await confirmModal(
            `Сума ЗРС ${fmtMoney(amount)} перевищує доступну зарплату ${fmtMoney(preview.currentSalary)}.\nПрогноз після нового ЗРС: ${fmtMoney(preview.projectedSalary)}.\n\nПідтвердьте, що це усвідомлена операція.`,
            { type: 'danger', okText: 'Підтверджую ризик', cancelText: 'Повернутись' }
        );
        if (!overConfirmed) return;
    }
    const confirmed = await confirmModal(zrsConfirmationText(preview, month, reason), {
        type: preview.exceedsSalary ? 'danger' : 'warning',
        okText: 'Створити ЗРС',
        cancelText: 'Скасувати'
    });
    if (!confirmed) return;
    if (zrsCreateRequestInFlight) return;
    zrsCreateRequestInFlight = true;
    try {
        const data = await hrFetch('/salary/adjustment', 'POST', {
            staff_id: staffId,
            month,
            type: 'zrs',
            amount,
            reason
        });
        if (data?.success) {
            showNotification('ЗРС додано і буде вирахувано із зарплати', 'success');
            invalidateZrsSalaryContext(month);
            loadZrs({ forceSalary: true });
            loadSalary();
        } else {
            showNotification(data?.error || 'Не вдалося додати ЗРС', 'error');
        }
    } finally {
        zrsCreateRequestInFlight = false;
    }
}

async function voidZrsAdjustment(adjustmentId) {
    if (!hrCanUsePayrollAction('manage_payroll_accrual')) {
        showNotification('Недостатньо прав для скасування ЗРС', 'error');
        return;
    }
    const id = Number(adjustmentId);
    if (!Number.isFinite(id) || id <= 0) return;
    const result = await formModal('Скасувати ЗРС', [
        { key: 'reason', label: 'Причина', type: 'textarea', required: true, placeholder: 'Наприклад: помилково доданий ЗРС' }
    ], { icon: '!', type: 'warning', okText: 'Скасувати ЗРС' });
    if (!result?.reason?.trim()) return;
    const data = await hrFetch(`/salary/adjustment/${id}/void`, 'PUT', { reason: result.reason.trim() });
    if (data?.success) {
        showNotification('ЗРС скасовано і прибрано з розрахунку зарплати', 'success');
        invalidateZrsSalaryContext(currentZrsMonth());
        await loadZrs({ forceSalary: true });
        await loadSalary();
    } else {
        showNotification(data?.error || 'Не вдалося скасувати ЗРС', 'error');
    }
}

window.voidZrsAdjustment = voidZrsAdjustment;

window.showAdjustmentForm = async function() {
    if (!hrCanUsePayrollAction('manage_payroll_accrual')) {
        showNotification('Недостатньо прав для коригування зарплати', 'error');
        return;
    }
    const staff = await hrFetch('/staff?active=true');
    if (!staff?.success) return;
    const staffOptions = staff.data.map(s => ({ value: String(s.id), label: `${s.name}` }));
    const typeOptions = [
        { value: 'bonus', label: 'Бонус' },
        { value: 'kpi_bonus', label: 'Ручний KPI bonus' },
        { value: 'deduction', label: 'Утримання' },
        { value: 'penalty', label: 'Депреміювання' },
        { value: 'tip', label: 'Чайові' }
    ];
    const result = await formModal('Коригування зарплати', [
        { key: 'staffId', label: 'Співробітник', type: 'select', options: staffOptions, required: true },
        { key: 'type', label: 'Тип', type: 'select', options: typeOptions, defaultValue: 'bonus' },
        { key: 'amount', label: 'Сума (₴)', type: 'number', required: true, placeholder: '500' },
        { key: 'reason', label: 'Причина', placeholder: 'Необов\'язково' }
    ], { icon: '💰' });
    if (!result) return;
    const amount = parseInt(result.amount);
    if (!amount) return;
    const month = document.getElementById('salaryMonth')?.value || '';
    if (result.type === 'kpi_bonus' && !String(result.reason || '').trim()) {
        showNotification('Для KPI-бонусу обовʼязково вкажіть причину', 'error');
        return;
    }

    // For penalty/deduction — show template picker
    if (result.type === 'penalty' || result.type === 'deduction') {
        const tplResult = await showDepremiumPicker(parseInt(result.staffId), amount, result.reason, month);
        if (tplResult === false) return; // cancelled
        if (tplResult) {
            const data = await hrFetch('/salary/adjustment', 'POST', {
                staff_id: parseInt(result.staffId), month, type: result.type,
                amount: tplResult.amount, reason: tplResult.reason, template_id: tplResult.template_id
            });
            if (data?.success) {
                if (data.needsReview) showNotification('Депреміювання створено — потрібне погодження директора', 'warning');
                else showNotification('Депреміювання застосовано', 'success');
                loadSalary();
            }
            return;
        }
    }

    const data = await hrFetch('/salary/adjustment', 'POST', { staff_id: parseInt(result.staffId), month, type: result.type, amount, reason: result.reason || '' });
    if (data?.success) {
        showNotification(result.type === 'kpi_bonus' ? 'Ручний KPI-бонус додано до фінальної зарплати' : 'Коригування додано', 'success');
        loadSalary();
    }
};

// v43.0: Depremium template picker with decision panel
const SEVERITY_LABELS = { low: '🟢 Низький', medium: '🟡 Середній', high: '🟠 Високий', critical: '🔴 Критичний' };
const CATEGORY_LABELS = { attendance: 'Відвідуваність', behavior: 'Поведінка', appearance: 'Зовнішній вигляд', service: 'Обслуговування', safety: 'Безпека', theft: 'Крадіжка', substance: 'Речовини', workplace: 'Робоче місце', phone: 'Телефон', general: 'Загальне' };

async function showDepremiumPicker(staffId, initialAmount, initialReason, month) {
    const tplData = await hrFetch('/depremium-templates');
    if (!tplData?.success || !tplData.data?.length) return null; // no templates, use custom

    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.className = 'hr-modal-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:9500;display:flex;align-items:center;justify-content:center;padding:16px';

        const modal = document.createElement('div');
        modal.style.cssText = 'background:#1E1E38;border-radius:16px;max-width:600px;width:100%;max-height:85vh;overflow-y:auto;padding:24px;color:#E2E8F0;box-shadow:0 20px 60px rgba(0,0,0,0.4)';

        let selectedTpl = null;
        const templates = tplData.data;

        function render(filter = '') {
            const filtered = templates.filter(t => !filter || t.title.toLowerCase().includes(filter) || t.code.toLowerCase().includes(filter) || t.official_reason.toLowerCase().includes(filter));
            modal.innerHTML = `
                <h3 style="margin:0 0 16px;font-size:18px;font-weight:800">📋 Офіційне правило депреміювання</h3>
                <div style="display:grid;grid-template-columns:1.4fr .8fr;gap:8px;margin-bottom:12px">
                    <input id="dpSearch" class="eg-input" placeholder="Пошук: запізнення, телефон..." value="${escapeHtml(filter)}" style="padding:10px 12px;border:1px solid #3D3D5C;border-radius:10px;background:#2A2A4A;color:#E2E8F0;font-size:14px;min-height:44px">
                    <select id="dpCatFilter" style="padding:10px;border:1px solid #3D3D5C;border-radius:10px;background:#2A2A4A;color:#E2E8F0;font-size:13px;min-height:44px">
                        <option value="">Всі категорії</option>
                        ${Object.entries(CATEGORY_LABELS).map(([k,v]) => '<option value="'+k+'">'+v+'</option>').join('')}
                    </select>
                </div>
                <div style="max-height:280px;overflow-y:auto;display:grid;gap:8px;margin-bottom:16px">
                    ${filtered.map(t => `<button type="button" class="dp-tpl-item" data-id="${t.id}" style="width:100%;text-align:left;padding:12px 14px;border-radius:12px;border:1px solid ${selectedTpl?.id===t.id?'#a78bfa':'rgba(255,255,255,0.08)'};background:${selectedTpl?.id===t.id?'rgba(168,85,247,0.15)':'rgba(255,255,255,0.03)'};cursor:pointer;transition:all .15s;color:#E2E8F0">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                            <span style="font-size:11px;font-weight:800;letter-spacing:.08em;color:#c084fc">${escapeHtml(t.code)}</span>
                            <span style="font-size:11px;font-weight:600" class="severity-${t.severity}">${SEVERITY_LABELS[t.severity]||t.severity}</span>
                        </div>
                        <div style="font-size:14px;font-weight:700;margin-bottom:3px">${escapeHtml(t.title)}</div>
                        <div style="font-size:12px;color:#94A3B8;line-height:1.4">${escapeHtml(t.official_reason)}</div>
                        ${t.amount ? '<div style="margin-top:6px;font-size:13px;font-weight:700;color:#fda4af">-'+t.amount+' ₴</div>' : '<div style="margin-top:6px;font-size:12px;color:#fca5a5;font-weight:600">Повне ненарахування / звільнення</div>'}
                    </button>`).join('')}
                    ${!filtered.length ? '<div style="text-align:center;color:#6B7280;padding:20px">Нічого не знайдено</div>' : ''}
                </div>
                <div id="dpDecisionPanel" style="display:${selectedTpl?'block':'none'}">
                    ${selectedTpl ? renderDecisionPanel(selectedTpl) : ''}
                </div>
                <div style="display:flex;gap:8px;margin-top:16px">
                    <button type="button" id="dpApply" style="flex:1;padding:12px;border:none;border-radius:12px;background:${selectedTpl?'#7c3aed':'#3D3D5C'};color:#fff;font-size:14px;font-weight:700;cursor:pointer;min-height:44px;transition:all .15s" ${selectedTpl?'':'disabled'}>Застосувати</button>
                    <button type="button" id="dpCustom" style="padding:12px 20px;border:1px solid #3D3D5C;border-radius:12px;background:transparent;color:#9CA3AF;font-size:13px;cursor:pointer;min-height:44px">Довільна причина</button>
                    <button type="button" id="dpCancel" style="padding:12px 20px;border:1px solid #3D3D5C;border-radius:12px;background:transparent;color:#9CA3AF;font-size:13px;cursor:pointer;min-height:44px">Скасувати</button>
                </div>`;

            // Bind events
            modal.querySelector('#dpSearch')?.addEventListener('input', (e) => render(e.target.value.toLowerCase()));
            modal.querySelectorAll('.dp-tpl-item').forEach(btn => {
                btn.addEventListener('click', () => {
                    selectedTpl = templates.find(t => t.id === parseInt(btn.dataset.id));
                    render(modal.querySelector('#dpSearch')?.value?.toLowerCase() || '');
                    // Load staff history for this template
                    loadStaffHistory(staffId, selectedTpl.id);
                });
            });
            modal.querySelector('#dpApply')?.addEventListener('click', () => {
                if (!selectedTpl) return;
                overlay.remove();
                resolve({ template_id: selectedTpl.id, amount: selectedTpl.amount || initialAmount, reason: selectedTpl.official_reason });
            });
            modal.querySelector('#dpCustom')?.addEventListener('click', () => { overlay.remove(); resolve(null); });
            modal.querySelector('#dpCancel')?.addEventListener('click', () => { overlay.remove(); resolve(false); });
        }

        function renderDecisionPanel(tpl) {
            let warnings = '';
            if (tpl.severity === 'critical') warnings += '<div style="margin-top:8px;padding:8px 12px;border-radius:10px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.25);color:#fca5a5;font-size:12px">🔴 Критичне порушення — потрібне погодження директора</div>';
            if (tpl.requires_manual_review) warnings += '<div style="margin-top:8px;padding:8px 12px;border-radius:10px;background:rgba(250,204,21,0.1);border:1px solid rgba(250,204,21,0.2);color:#fde68a;font-size:12px">⚠️ Потрібне ручне погодження</div>';
            if (tpl.is_repeat_offense) warnings += '<div style="margin-top:8px;padding:8px 12px;border-radius:10px;background:rgba(250,204,21,0.1);border:1px solid rgba(250,204,21,0.2);color:#fde68a;font-size:12px">🔁 Це повторне порушення</div>';
            if (!tpl.can_be_edited) warnings += '<div style="margin-top:8px;padding:8px 12px;border-radius:10px;background:rgba(239,68,68,0.08);border:1px solid rgba(239,68,68,0.2);color:#f87171;font-size:12px">🔒 Суму не можна змінювати</div>';

            return `<div style="padding:14px;border-radius:14px;background:rgba(168,85,247,0.08);border:1px solid rgba(168,85,247,0.2)">
                <div style="font-size:12px;font-weight:800;color:#c084fc;letter-spacing:.08em;margin-bottom:4px">${escapeHtml(tpl.code)}</div>
                <div style="font-size:15px;font-weight:700;margin-bottom:4px">${escapeHtml(tpl.title)}</div>
                <div style="font-size:13px;color:#94A3B8;line-height:1.4;margin-bottom:8px">${escapeHtml(tpl.official_reason)}</div>
                <div style="display:flex;gap:12px;font-size:12px;flex-wrap:wrap">
                    ${tpl.amount ? '<span style="color:#fda4af;font-weight:700">-'+tpl.amount+' ₴</span>' : '<span style="color:#fca5a5;font-weight:700">Повне ненарахування</span>'}
                    <span class="severity-${tpl.severity}">${SEVERITY_LABELS[tpl.severity]||''}</span>
                    <span style="color:#94A3B8">${CATEGORY_LABELS[tpl.discipline_category]||''}</span>
                </div>
                ${warnings}
                <div id="dpStaffHistory" style="margin-top:10px"></div>
            </div>`;
        }

        async function loadStaffHistory(sId, tplId) {
            const el = modal.querySelector('#dpStaffHistory');
            if (!el) return;
            const hist = await hrFetch('/depremium-templates/' + tplId + '/staff-history/' + sId);
            if (!hist?.success || !hist.data?.length) { el.innerHTML = '<div style="font-size:11px;color:#6B7280;margin-top:4px">Попередніх порушень не знайдено</div>'; return; }
            el.innerHTML = '<div style="font-size:11px;font-weight:700;color:#fde68a;margin-bottom:4px">⚠️ Попередні порушення (' + hist.data.length + '):</div>' +
                hist.data.slice(0, 3).map(h => '<div style="font-size:11px;color:#94A3B8;padding:2px 0">' + new Date(h.created_at).toLocaleDateString('uk-UA') + ' — ' + (h.amount || 0) + '₴ — ' + escapeHtml(h.reason || '').substring(0, 50) + '</div>').join('');
        }

        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) { overlay.remove(); resolve(false); } });
        render();
    });
};


// ==========================================
// TAB 8: KPI
// ==========================================

function ensureKpiMonthOptions() {
    const sel = document.getElementById('kpiMonth');
    if (!sel) return null;
    if (!sel.options.length) {
        const now = new Date();
        for (let i = 0; i < 12; i++) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            const val = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            sel.add(new Option(monthOptionLabel(d), val));
        }
    }
    return sel;
}

function num(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}

function kpiPercent(done, total) {
    return total > 0 ? Math.round(done / total * 100) : null;
}

function renderKpiCard(label, value, note, options = {}) {
    return `<div class="hr-kpi-card ${options.placeholder ? 'is-placeholder' : ''}">
        <div class="hr-kpi-card-label">${escapeHtml(label)}</div>
        <div class="hr-kpi-card-value">${escapeHtml(value)}</div>
        <div class="hr-kpi-card-note">${escapeHtml(note)}</div>
    </div>`;
}

function kpiSignal(text, tone = '') {
    return `<span class="hr-kpi-signal ${tone}">${escapeHtml(text)}</span>`;
}

function renderKpiSourceLabel(label, value) {
    return `<span class="hr-kpi-source"><strong>${escapeHtml(label)}</strong>: ${escapeHtml(value)}</span>`;
}

function renderKpiSources({ rows = [], sources: sourceCounts = {} } = {}) {
    const root = document.getElementById('kpiSources');
    if (!root) return;
    const countText = (count, label) => Number(count || 0) > 0 ? `${Number(count)} ${label}` : 'даних ще немає';
    root.innerHTML = [
        renderKpiSourceLabel('HR-зріз', countText(sourceCounts.staffRows || rows.length, 'працівників')),
        renderKpiSourceLabel('Графік / присутність', countText(sourceCounts.scheduleRows, 'активних рядків')),
        renderKpiSourceLabel('Задачі', countText(sourceCounts.taskRows, 'працівників із задачами')),
        renderKpiSourceLabel('Системні задачі', `${Number(sourceCounts.taskMachineExcluded || 0)} виключено · ${Number(sourceCounts.taskMachineAccepted || 0)} прийнято`),
        renderKpiSourceLabel('Онбординг', countText(sourceCounts.onboardingRows, 'процесів')),
        renderKpiSourceLabel('Події / внесок', countText(sourceCounts.contributionRows, 'працівників із подіями'))
    ].join('');
}

function toneForPercent(value, good = 90, warn = 75) {
    if (value === null || value === undefined) return '';
    if (value >= good) return 'good';
    if (value >= warn) return 'warn';
    return 'bad';
}

async function loadKpi() {
    const sel = ensureKpiMonthOptions();
    const month = sel?.value || '';
    const snapshot = await hrFetch(`/kpi?month=${month}`);
    if (!snapshot?.success) {
        const list = document.getElementById('kpiList');
        payrollViewState.kpi.allRows = [];
        renderKpiSources({ rows: [], sources: {} });
        renderPayrollFilterControls('kpi', []);
        if (list) list.innerHTML = '<div class="hr-payroll-empty-state" role="alert">Не вдалося завантажити KPI-зріз</div>';
        return;
    }
    renderKpi({
        month: snapshot.month || month,
        rows: snapshot.data || [],
        sources: snapshot.sources || {}
    });
}

async function loadRatings() {
    return loadKpi();
}

function renderKpiEmployeeItem(row = {}, itemIndex = 0, groupIndex = 0) {
    const attendanceRate = num(row.days_scheduled) > 0 ? num(row.attendance_rate) : null;
    const taskAssigned = num(row.task_kpi?.tasks_assigned);
    const taskDone = num(row.task_kpi?.tasks_done);
    const taskDoneRate = taskAssigned > 0 ? num(row.task_completion_rate) : null;
    const taskExcluded = num(row.task_kpi?.tasks_machine_excluded) + num(row.task_kpi?.tasks_ambiguous_excluded);
    const reliabilityIssues = num(row.late_count) + num(row.days_absent);
    const contribution = row.contribution_kpi || {};
    const development = row.development_kpi || {};
    const kpiScore = num(row.kpi_score);
    const staffDepartment = payrollStaffDepartmentSubtitle(row);
    const detailId = `payroll-kpi-detail-${groupIndex}-${itemIndex}`;
    const attendance = attendanceRate !== null
        ? `${kpiSignal(`${attendanceRate}%`, toneForPercent(attendanceRate))}<span class="kpi-muted">${num(row.days_worked)}/${num(row.days_scheduled)} змін</span>`
        : '<span class="kpi-muted">даних ще немає</span>';

    return `<article class="hr-payroll-item hr-payroll-kpi-item">
        <div class="hr-payroll-item-summary hr-payroll-kpi-summary">
            <div class="hr-payroll-identity">
            <strong>${escapeHtml(row.staff_name)}</strong>
                <span>${escapeHtml(staffDepartment)}</span>
            </div>
            <div class="hr-payroll-primary-metric">
                <span class="hr-payroll-field-label">Загальний бал</span>
                <strong>${kpiSignal(`${kpiScore}%`, toneForPercent(kpiScore, 85, 65))}</strong>
            </div>
            <div class="hr-payroll-primary-metric hr-payroll-kpi-attendance">
                <span class="hr-payroll-field-label">Присутність</span>
                <strong>${attendance}</strong>
            </div>
            <button type="button" class="hr-payroll-detail-toggle" data-payroll-detail-toggle aria-expanded="false" aria-controls="${detailId}">
                <span data-payroll-detail-label>Деталі</span>
                <span class="hr-payroll-detail-caret" aria-hidden="true"></span>
            </button>
        </div>
        <div id="${detailId}" class="hr-payroll-details" hidden>
            <div class="hr-payroll-detail-grid hr-payroll-kpi-detail-grid">
                <section class="hr-payroll-detail-card">
                    <span>Надійність</span>
                    <strong>${kpiSignal(reliabilityIssues ? `${reliabilityIssues} сигналів` : 'без сигналів', reliabilityIssues === 0 ? 'good' : reliabilityIssues <= 2 ? 'warn' : 'bad')}</strong>
                    <small>${num(row.late_count)} запізн. · ${num(row.days_absent)} відсутн.</small>
                </section>
                <section class="hr-payroll-detail-card">
                    <span>Задачі</span>
                    <strong>${taskDoneRate !== null ? kpiSignal(`${taskDoneRate}%`, toneForPercent(taskDoneRate, 85, 65)) : '<span class="kpi-muted">даних ще немає</span>'}</strong>
                    <small>${taskDone}/${taskAssigned} виконано · ${num(row.task_kpi?.tasks_overdue)} простр.${taskExcluded ? ` · ${taskExcluded} системних виключено` : ''}</small>
                    <small>Фактично завершено: ${num(row.task_kpi?.tasks_actually_completed)}</small>
                </section>
                <section class="hr-payroll-detail-card">
                    <span>Внесок</span>
                    <strong>${num(contribution.events_period) > 0 || num(contribution.total_ratings) > 0 ? kpiSignal(`${num(contribution.events_period)} за місяць`, num(contribution.events_period) > 0 ? 'good' : '') : '<span class="kpi-muted">даних ще немає</span>'}</strong>
                    <small>${num(contribution.total_ratings)} оцінок · ${num(contribution.avg_rating).toFixed(1)} сер.</small>
                </section>
                <section class="hr-payroll-detail-card">
                    <span>Розвиток</span>
                    <strong>${num(development.total) > 0 ? kpiSignal(development.percent !== null && development.percent !== undefined ? `${num(development.percent)}%` : `${num(development.active)} активн.`, toneForPercent(development.percent, 90, 60)) : '<span class="kpi-muted">даних ще немає</span>'}</strong>
                    <small>${num(development.completed)}/${num(development.total)} завершено в онбордингу</small>
                </section>
            </div>
        </div>
    </article>`;
}

function renderKpiRows(rows = []) {
    const message = payrollViewState.kpi.allRows.length
        ? 'За поточними фільтрами працівників не знайдено'
        : 'Немає KPI-даних працівників за вибраний період';
    renderPayrollGroupedList('kpi', document.getElementById('kpiList'), rows, {
        emptyMessage: message,
        renderItem: renderKpiEmployeeItem
    });
}

function renderKpi({ rows = [], sources = {} }) {
    const summary = document.getElementById('kpiSummary');
    const list = document.getElementById('kpiList');
    if (!summary || !list) return;
    const allRows = Array.isArray(rows) ? rows : [];
    payrollViewState.kpi.allRows = allRows;
    renderKpiSources({ rows: allRows, sources });

    const totals = allRows.reduce((acc, row) => {
        acc.scheduled += num(row.days_scheduled);
        acc.worked += num(row.days_worked);
        acc.late += num(row.late_count);
        acc.absent += num(row.days_absent);
        acc.overtime += num(row.total_overtime_hours);
        acc.tasksAssigned += num(row.task_kpi?.tasks_assigned);
        acc.tasksDone += num(row.task_kpi?.tasks_done);
        acc.tasksOverdue += num(row.task_kpi?.tasks_overdue);
        acc.tasksMachineExcluded += num(row.task_kpi?.tasks_machine_excluded);
        acc.tasksAmbiguousExcluded += num(row.task_kpi?.tasks_ambiguous_excluded);
        acc.eventsPeriod += num(row.contribution_kpi?.events_period);
        acc.onboardingActive += num(row.development_kpi?.active);
        acc.onboardingTotal += num(row.development_kpi?.total);
        acc.onboardingTotalItems += num(row.development_kpi?.total_items);
        acc.onboardingDoneItems += num(row.development_kpi?.completed_items);
        acc.kpiScoreSum += num(row.kpi_score);
        return acc;
    }, { scheduled: 0, worked: 0, late: 0, absent: 0, overtime: 0, tasksAssigned: 0, tasksDone: 0, tasksOverdue: 0, tasksMachineExcluded: 0, tasksAmbiguousExcluded: 0, eventsPeriod: 0, onboardingActive: 0, onboardingTotal: 0, onboardingTotalItems: 0, onboardingDoneItems: 0, kpiScoreSum: 0 });
    const attendance = kpiPercent(totals.worked, totals.scheduled);
    const taskRate = kpiPercent(totals.tasksDone, totals.tasksAssigned);
    const onboardingRate = kpiPercent(totals.onboardingDoneItems, totals.onboardingTotalItems);
    const averageScore = allRows.length ? Math.round(totals.kpiScoreSum / allRows.length) : null;

    summary.innerHTML = [
        attendance !== null
            ? renderKpiCard('Зміни / присутність', `${attendance}%`, `${totals.worked}/${totals.scheduled} відпрацьованих змін`)
            : renderKpiCard('Зміни / присутність', 'даних ще немає', 'Немає запланованих змін у вибраному місяці', { placeholder: true }),
        allRows.length
            ? renderKpiCard('Надійність', `${totals.late + totals.absent}`, `${totals.late} запізнень · ${totals.absent} відсутностей`)
            : renderKpiCard('Надійність', 'даних ще немає', 'Потрібні записи присутності за період', { placeholder: true }),
        taskRate !== null
            ? renderKpiCard('Активність / виконання', `${taskRate}%`, `${totals.tasksDone}/${totals.tasksAssigned} задач виконано · ${totals.tasksOverdue} прострочено · ${totals.tasksMachineExcluded + totals.tasksAmbiguousExcluded} системних виключено`)
            : renderKpiCard('Активність / виконання', 'даних ще немає', 'Немає привʼязаних задач за період', { placeholder: true }),
        sources.contributionRows
            ? renderKpiCard('Звіти / внесок', String(totals.eventsPeriod), 'Події за вибраний місяць з календаря бронювань')
            : renderKpiCard('Звіти / внесок', 'даних ще немає', 'Потрібен джерельний сигнал внеску або звітів', { placeholder: true }),
        sources.onboardingRows
            ? renderKpiCard('Статус розвитку', onboardingRate !== null ? `${onboardingRate}%` : `${totals.onboardingActive} активн.`, `${totals.onboardingActive} активних процесів онбордингу`)
            : renderKpiCard('Статус розвитку', 'даних ще немає', 'Немає активних або завершених процесів онбордингу', { placeholder: true }),
        averageScore !== null
            ? renderKpiCard('Підсумковий KPI', `${averageScore}%`, 'Середній бал по доступних KPI-сигналах')
            : renderKpiCard('Підсумковий KPI', 'даних ще немає', 'Потрібен хоча б один KPI-сигнал', { placeholder: true })
    ].join('');

    renderPayrollVisibleRows('kpi');
}

// ==========================================
// TAB 9: ONBOARDING (#5)
// ==========================================

async function loadOnboarding() {
    const requestSeq = ++onboardingListRequestSeq;
    const context = salaryAccessContext();
    const el = document.getElementById('onboardingList');
    const startButton = document.getElementById('btnStartOnboarding');
    onboardingListReadOnly = true;
    if (startButton) startButton.hidden = true;
    if (el) {
        el.setAttribute('aria-busy', 'true');
        el.innerHTML = '<div class="hr-onboarding-empty">Завантаження процесів онбордингу...</div>';
    }
    let data;
    try {
        data = await hrFetch('/onboarding');
    } catch (error) {
        data = { success: false, error: error?.message || 'Мережевий збій' };
    }
    if (requestSeq !== onboardingListRequestSeq || context !== salaryAccessContext()) return;
    if (!data?.success || !Array.isArray(data.data)) {
        if (el) {
            el.setAttribute('aria-busy', 'false');
            const message = data?.status === 403
                ? 'Онбординг недоступний для цього бізнесу або вашої ролі.'
                : data?.error || 'Не вдалося завантажити онбординг.';
            el.innerHTML = `<div class="hr-onboarding-empty is-error" role="alert">${escapeHtml(message)}<button type="button" class="btn-secondary" onclick="loadOnboarding()">Повторити</button></div>`;
        }
        return;
    }
    onboardingListReadOnly = data.onboardingAccess?.readOnly === true;
    if (startButton) startButton.hidden = !canManage || onboardingListReadOnly;
    renderOnboarding(data.data, data.onboardingAccess);
}

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged', 'roleSwitched', 'permissions:lifecycle', 'crm:auth-cleared']) {
    window.addEventListener(eventName, () => {
        onboardingListRequestSeq += 1;
        onboardingListReadOnly = true;
        const startButton = document.getElementById('btnStartOnboarding');
        if (startButton) startButton.hidden = true;
        const el = document.getElementById('onboardingList');
        if (!el) return;
        el.setAttribute('aria-busy', 'false');
        el.innerHTML = '<div class="hr-onboarding-empty is-error" role="alert">Бізнес або доступ змінився. Оновіть процеси онбордингу.<button type="button" class="btn-secondary" onclick="loadOnboarding()">Повторити</button></div>';
    });
}

function renderOnboardingProcessCard(process = {}) {
    const professionKey = normalizeProfessionKey(process.profession_key);
    const isGeneral = !professionKey;
    const items = Array.isArray(process.items) ? process.items : [];
    const total = Number(process.total_items || items.length || 0);
    const completed = Number(process.completed_items || items.filter(item => item?.done).length || 0);
    const percent = total ? Math.round((completed / total) * 100) : 0;
    const cancelled = process.status === 'cancelled';
    const status = onboardingStatusLabel(cancelled ? process.status : (process.training_status || process.status));
    const responsible = process.responsible_restricted
        ? 'дані відповідального недоступні'
        : process.responsible_name || process.responsible_username || 'відповідального не призначено';
    const tasks = process.task_summary || {};
    const title = isGeneral ? 'Загальний корпоративний онбординг' : (process.profession_title || professionTitle(professionKey));
    const scopeLabel = isGeneral ? 'Корпоративний setup' : (process.is_primary ? 'Основна професія' : 'Додаткова професія');
    return `<article class="hr-onboarding-process-card ${process.status === 'completed' ? 'is-completed' : ''}">
        <div class="hr-onboarding-process-head">
            <div><span>${escapeHtml(scopeLabel)}</span><h4>${escapeHtml(title)}</h4></div>
            <strong>${percent}%</strong>
        </div>
        <div class="hr-onboarding-process-meta">
            <span>${escapeHtml(status)}</span>
            <span>Відповідальний: ${escapeHtml(responsible)}</span>
            <span>Чекліст: ${completed}/${total}</span>
            ${isGeneral ? '' : `<span>${escapeHtml(onboardingInternshipLabel(process.internship_status))}</span><span>${escapeHtml(onboardingAdmissionLabel(process.admission_status))}</span>`}
            <span>Задачі: ${Number(tasks.active || 0)} активні · ${Number(tasks.completed || 0)} виконано</span>
        </div>
        <div class="hr-onboarding-process-meter" role="progressbar" aria-label="${escapeHtml(title)}: ${percent}%" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>
        <div class="hr-onboarding-process-checklist">
            ${items.length ? items.map((item, index) => {
                const done = Boolean(item?.done || item?.completed_at);
                const itemId = Number(item?.id || index + 1);
                const handler = isGeneral
                    ? `toggleOnboardingItem(${Number(process.id)}, ${itemId}, this.checked, this)`
                    : `toggleProfessionOnboardingItem(${Number(process.staff_id)}, '${escapeJsString(professionKey)}', '${escapeJsString(item.checklist_key || item.key)}', '${escapeJsString(item.title || 'Пункт чекліста')}', this.checked, this)`;
                if (cancelled || !canManage || onboardingListReadOnly) {
                    return `<div class="hr-onboarding-process-check ${done ? 'is-done' : ''}"><span aria-hidden="true">${done ? '✓' : '○'}</span><span>${escapeHtml(item.title || 'Пункт чекліста')}</span></div>`;
                }
                return `<label class="hr-onboarding-process-check ${done ? 'is-done' : ''}"><input type="checkbox" ${done ? 'checked' : ''} onchange="${handler}"><span>${escapeHtml(item.title || 'Пункт чекліста')}</span></label>`;
            }).join('') : '<div class="hr-onboarding-process-empty">Чекліст ще не налаштовано.</div>'}
        </div>
    </article>`;
}

function renderOnboarding(list, access = null) {
    const el = document.getElementById('onboardingList');
    if (!el) return;
    el.setAttribute('aria-busy', 'false');
    const partialNote = access?.partial
        ? '<div class="hr-onboarding-empty" role="note">Доступний загальний онбординг Парку. Професійні процеси поки обмежені.</div>'
        : '';
    if (!Array.isArray(list) || !list.length) {
        el.innerHTML = partialNote + '<div class="hr-onboarding-empty">Доступних процесів онбордингу поки немає.</div>';
        return;
    }
    const groups = new Map();
    list.forEach(process => {
        const key = String(process.staff_id || process.staff_name || 'unknown');
        if (!groups.has(key)) groups.set(key, { name: process.staff_name || 'Працівник', processes: [] });
        groups.get(key).processes.push(process);
    });
    el.innerHTML = partialNote + Array.from(groups.values()).map(group => `<section class="hr-onboarding-staff-group">
        <div class="hr-onboarding-staff-head"><h3>${escapeHtml(group.name)}</h3><span>${group.processes.length} окремих процесів</span></div>
        <div class="hr-onboarding-process-grid">${group.processes.map(renderOnboardingProcessCard).join('')}</div>
    </section>`).join('');
}

window.toggleOnboardingItem = async function(progressId, itemId, done, input = null) {
    if (onboardingListReadOnly || !canManage) {
        if (input) input.checked = !done;
        return;
    }
    if (input) input.disabled = true;
    const data = await hrFetch(`/onboarding/${progressId}/check`, 'PUT', { item_id: itemId, done });
    if (data?.success) await loadOnboarding();
    else {
        if (input) input.checked = !done;
        showNotification(data?.error || 'Не вдалося оновити корпоративний чекліст', 'error');
    }
    if (input?.isConnected) input.disabled = false;
};

window.toggleProfessionOnboardingItem = async function(staffId, professionKey, checklistKey, title, completed, input = null) {
    if (onboardingListReadOnly || !canManage) {
        if (input) input.checked = !completed;
        return;
    }
    if (input) input.disabled = true;
    const data = await hrFetch(`/staff/${staffId}/profession-checklist`, {
        method: 'PUT',
        body: JSON.stringify({ profession_key: professionKey, checklist_key: checklistKey, title, completed })
    });
    if (data?.success) await Promise.all([loadOnboarding(), loadTeam()]);
    else {
        if (input) input.checked = !completed;
        showNotification(data?.error || 'Не вдалося оновити професійний чекліст', 'error');
    }
    if (input?.isConnected) input.disabled = false;
};

window.showStartOnboarding = async function() {
    if (onboardingListReadOnly || !canManage) {
        showNotification('У цьому бізнесі запуск онбордингу недоступний.', 'error');
        return;
    }
    const requestSeq = ++onboardingStartRequestSeq;
    const context = salaryAccessContext();
    const state = document.getElementById('onboardingStartState');
    if (state) { state.hidden = false; state.textContent = 'Перевіряємо дані для запуску онбордингу…'; state.dataset.state = 'loading'; state.setAttribute('role', 'status'); }
    const [staffResult, templatesResult, candidatesResult] = await Promise.allSettled([
        hrFetch('/staff?active=true'),
        hrFetch('/onboarding/templates'),
        hrFetch('/onboarding/responsible-candidates')
    ]);
    if (requestSeq !== onboardingStartRequestSeq || context !== salaryAccessContext()) return;
    const entries = [staffResult, templatesResult, candidatesResult];
    const names = ['список співробітників', 'шаблони онбордингу', 'відповідальних'];
    const failedIndex = entries.findIndex(entry => entry.status !== 'fulfilled' || !entry.value?.success || !Array.isArray(entry.value.data));
    if (failedIndex !== -1) {
        const failed = entries[failedIndex].status === 'fulfilled' ? entries[failedIndex].value : { error: entries[failedIndex].reason?.message };
        const message = failed?.status === 403
            ? `Немає доступу до ${names[failedIndex]} для цього бізнесу або вашої ролі.`
            : `Не вдалося завантажити ${names[failedIndex]}: ${failed?.error || 'некоректна відповідь'}. Натисніть «Запустити окремий процес» ще раз.`;
        if (state) { state.textContent = message; state.dataset.state = 'error'; state.setAttribute('role', 'alert'); }
        showNotification(message, 'error');
        return;
    }
    const [staff, templates, candidates] = entries.map(entry => entry.value);
    onboardingResponsibleCandidates = candidates.data;
    const staffRows = staff.data;
    if (!staffRows.length || !onboardingResponsibleCandidates.length) {
        const message = !staffRows.length ? 'Немає доступних співробітників для запуску онбордингу.' : 'Немає активних відповідальних для запуску онбордингу.';
        if (state) { state.textContent = message; state.dataset.state = 'empty'; }
        showNotification(message, 'warning');
        return;
    }
    if (state) { state.hidden = true; state.textContent = ''; state.dataset.state = 'ready'; }
    const staffOptions = staffRows.map(s => ({ value: String(s.id), label: `${s.name}` }));
    const templateOptions = templates.data.map(t => ({ value: String(t.id), label: `${t.name}` }));
    const responsibleOptions = responsibleCandidateOptions(onboardingResponsibleCandidates[0]?.id);
    if (!responsibleOptions.length) {
        const message = 'Немає активних користувачів для призначення відповідального';
        if (state) { state.hidden = false; state.textContent = message; state.dataset.state = 'empty'; }
        showNotification(message, 'warning');
        return;
    }
    const result = await formModal('Запустити окремий процес онбордингу', [
        { key: 'scope', label: 'Тип процесу', type: 'select', options: [
            ...(templateOptions.length ? [{ value: 'general', label: 'Загальний корпоративний онбординг' }] : []),
            { value: 'profession', label: 'Онбординг конкретної професії' }
        ], required: true },
        { key: 'staffId', label: 'Співробітник', type: 'select', options: staffOptions, required: true },
        {
            key: 'professionKey',
            label: 'Призначена професія',
            type: 'select',
            options: [],
            dependsOn: 'staffId',
            optionsFor: staffId => {
                const person = staffRows.find(item => String(item.id) === String(staffId));
                return staffProfessionKeys(person || {}).map(key => ({ value: key, label: professionTitle(key) }));
            },
            visibleWhen: values => values.scope === 'profession',
            required: true,
            hint: 'У списку доступні тільки професії, вже призначені цьому працівнику.'
        },
        { key: 'templateId', label: 'Корпоративний шаблон', type: 'select', options: templateOptions, visibleWhen: values => values.scope === 'general', required: true },
        { key: 'responsibleUserId', label: 'Відповідальний', type: 'select', options: responsibleOptions, required: true }
    ], {
        icon: '🚀',
        validate: values => values.scope === 'profession' && !values.professionKey
            ? { key: 'professionKey', message: 'Для професійного онбордингу виберіть призначену професію.' }
            : null
    });
    if (!result) return;
    if (requestSeq !== onboardingStartRequestSeq || context !== salaryAccessContext()) {
        if (state) { state.hidden = false; state.textContent = 'Бізнес або доступ змінився. Запустіть онбординг знову.'; state.dataset.state = 'error'; state.setAttribute('role', 'alert'); }
        return;
    }
    const payload = {
        staff_id: parseInt(result.staffId),
        responsible_user_id: parseInt(result.responsibleUserId)
    };
    if (result.scope === 'profession') payload.profession_key = normalizeProfessionKey(result.professionKey);
    else payload.template_id = parseInt(result.templateId);
    let data;
    try {
        data = await hrFetch('/onboarding/start', 'POST', payload);
    } catch (error) {
        data = { success: false, error: error?.message || 'Мережевий збій' };
    }
    if (data?.success) {
        showNotification('Онбординг запущено', 'success');
        void loadOnboarding();
    } else {
        const message = data?.status === 403
            ? 'Немає доступу до запуску онбордингу для цього бізнесу або вашої ролі.'
            : `${data?.error || 'Не вдалося запустити онбординг.'} Перевірте список процесів перед повторною спробою.`;
        if (state) { state.hidden = false; state.textContent = message; state.dataset.state = 'error'; state.setAttribute('role', 'alert'); }
        showNotification(message, 'error');
    }
};

for (const eventName of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessProfileChanged', 'roleSwitched', 'permissions:lifecycle', 'crm:auth-cleared']) {
    window.addEventListener(eventName, () => {
        onboardingStartRequestSeq += 1;
        onboardingCandidatesRequestSeq += 1;
        onboardingResponsibleCandidates = null;
        onboardingCandidatesContext = null;
        const state = document.getElementById('onboardingStartState');
        if (state && !state.hidden) {
            state.textContent = 'Бізнес або доступ змінився. Запустіть онбординг знову.';
            state.dataset.state = 'error';
            state.setAttribute('role', 'alert');
        }
    });
}

async function refreshSalaryReconciliation() {
    if (!hrCanUsePayrollAction('view_payroll')) {
        showNotification('Недостатньо прав для перегляду звірки зарплати', 'error');
        return;
    }
    const month = currentSalaryMonth();
    if (!month) { showNotification('Виберіть місяць', 'error'); return; }
    const period = currentSalaryPeriod();
    if (period?.isCustom) {
        showNotification('Звірка доступна для повного місяця. Натисніть «Місяць».', 'warning');
        return;
    }
    const data = await hrFetch(`/salary/reconciliation?month=${month}`);
    if (!data?.success) {
        showNotification(data?.error || 'Не вдалося оновити звірку', 'error');
        return;
    }
    renderSalaryPeriodControls(data);
    showNotification('Звірку оновлено', 'success');
}

async function setSalaryPeriodLock(locked) {
    if (!hrCanUsePayrollAction('close_payroll_period')) {
        showNotification('Недостатньо прав для закриття зарплатного періоду', 'error');
        return;
    }
    const month = currentSalaryMonth();
    if (!month) { showNotification('Виберіть місяць', 'error'); return; }
    const period = currentSalaryPeriod();
    if (period?.isCustom) {
        showNotification('Закриття періоду доступне тільки для повного місяця. Натисніть «Місяць».', 'warning');
        return;
    }
    if (!locked && salaryPayrollActivationState.legacyReopenDisabled) {
        showNotification(salaryPayrollLegacyBlockedMessage({ code: 'PAYROLL_LEGACY_PERIOD_REOPEN_DISABLED' }), 'warning');
        return;
    }
    const okText = locked ? 'Закрити' : 'Відкрити';
    const message = locked
        ? `Закрити зарплатний період ${month}? Після цього коригування і повторне нарахування будуть заблоковані.`
        : `Відкрити зарплатний період ${month}? Це дозволить коригування і повторну роботу з періодом.`;
    if (!await confirmModal(message, { type: locked ? 'warning' : 'info', okText })) return;
    const data = await hrFetch('/salary/period-lock', 'POST', { month, locked, note: locked ? 'Закрито вручну' : 'Відкрито вручну' });
    if (!data?.success) {
        showNotification(data?.status === 409 ? salaryPayrollLegacyBlockedMessage(data) : (data?.error || 'Не вдалося оновити період'), data?.status === 409 ? 'warning' : 'error');
        return;
    }
    renderSalaryPeriodControls(data);
    showNotification(locked ? 'Період закрито' : 'Період відкрито', 'success');
    loadSalary();
}

async function reverseSalaryPeriod() {
    if (!hrCanUsePayrollAction('reverse_payroll_payment')) {
        showNotification('Недостатньо прав для сторно зарплатних виплат', 'error');
        return;
    }
    const month = currentSalaryMonth();
    if (!month) { showNotification('Виберіть місяць', 'error'); return; }
    const period = currentSalaryPeriod();
    if (period?.isCustom) {
        showNotification('Сторно доступне тільки для повного місяця. Натисніть «Місяць».', 'warning');
        return;
    }
    if (salaryPayrollActivationState.legacyReverseDisabled) {
        showNotification(salaryPayrollLegacyBlockedMessage({ code: 'PAYROLL_LEGACY_REVERSE_DISABLED' }), 'warning');
        return;
    }
    const reason = await promptModal(`Причина сторно зарплати за ${month}`, {
        placeholder: 'Наприклад: виправлення ставок або помилкове нарахування',
        defaultValue: 'Корекція зарплатного періоду'
    });
    if (reason === null) return;
    if (!await confirmModal(`Сторнувати активні нарахування зарплати за ${month}? Будуть створені finance сторно-транзакції.`, { type: 'danger', okText: 'Сторнувати' })) return;
    const data = await hrFetch('/salary/reverse', 'POST', { month, reason });
    if (!data?.success) {
        showNotification(data?.status === 409 ? salaryPayrollLegacyBlockedMessage(data) : (data?.error || 'Не вдалося сторнувати зарплату'), data?.status === 409 ? 'warning' : 'error');
        return;
    }
    showNotification(`Сторновано ${data.count || 0} нарахувань`, 'success');
    loadSalary();
}

// Salary commit uses the same backend payroll calculation as the salary preview.
window.commitSalaries = async function commitSalaries() {
    if (!hrCanUsePayrollAction('manage_payroll_accrual')) {
        showNotification('Недостатньо прав для нарахування зарплати', 'error');
        return;
    }
    const month = document.getElementById('salaryMonth')?.value;
    if (!month) { showNotification('Виберіть місяць', 'error'); return; }
    const period = currentSalaryPeriod();
    if (period?.isCustom) {
        showNotification('Нарахування зарплати доступне тільки для повного місяця. Натисніть «Місяць».', 'warning');
        return;
    }
    const activation = salaryPayrollActivationState;
    if (!activation.active || activation.readOnly || !activation.calculateEndpoint) {
        showNotification('Історичний payroll-період доступний тільки для перегляду.', 'warning');
        return;
    }
    if (!await confirmModal(`Розрахувати зарплати за ${month}?`, { type: 'info', okText: 'Розрахувати' })) return;
    const data = await hrFetch('/salary/installments/calculate', 'POST', { month });
    if (data?.success) {
        normalizeSalaryPayrollActivation(data);
        const generated = data.generated ?? data.count ?? 0;
        const message = data.financeChanged === false
            ? `Зарплату розраховано: ${generated} draft report(s), Finance не змінено`
            : `Зарплати нараховано (${data.committed ?? data.count ?? 0} транзакцій)`;
        showNotification(message, 'success');
        loadSalary();
    } else {
        showNotification(data?.status === 409 ? salaryPayrollLegacyBlockedMessage(data) : (data?.error || 'Помилка нарахування'), data?.status === 409 ? 'warning' : 'error');
    }
};

// ==========================================
// DARK MODE
// ==========================================

function initDarkMode() {
    if (localStorage.getItem('pzp_dark_mode') !== 'false') {
        document.body.classList.add('dark-mode');
        document.documentElement.setAttribute('data-theme', 'dark');
        document.documentElement.style.colorScheme = 'dark';
    }
}

// ==========================================
// VACANCIES
// ==========================================

let currentVacancyId = null;
let currentApplications = [];
let currentVacancies = [];
let activeVacancyWorkspaceTab = 'vacancies';
let vacancyLoadSequence = 0;
let candidateLoadSequence = 0;
let vacancyPlatformTemplates = [];
let vacancyPlatformAiMeta = null;
const VAC_STATUS_LABEL = {
    open: '🟢 Відкрита', paused: '⏸ Призупинена',
    filled: '✅ Заповнена', closed: '❌ Закрита'
};
const APP_STATUS_LABEL = {
    new: '🆕 Новий', contacted: '📞 Зв\'язались', interview: '🎙️ Співбесіда',
    offer: '📝 Оффер', hired: '✅ Найнятий', rejected: '❌ Відхилено'
};
const APP_STATUS_COLOR = {
    new: '#64748B', contacted: '#3B82F6', interview: '#8B5CF6',
    offer: '#F59E0B', hired: '#10B981', rejected: '#EF4444'
};
const RESUME_ACCEPT = '.txt,.md,.csv,.json,.pdf,.doc,.docx,.rtf,.odt';
const FALLBACK_VACANCY_PLATFORM_TEMPLATES = [
    { id: 'workua', label: 'Work.ua', maxChars: 2200, tone: 'структурований, професійний' },
    { id: 'robota', label: 'Robota.ua', maxChars: 2400, tone: 'офіційний, конкретний' },
    { id: 'olx', label: 'OLX Робота', maxChars: 1300, tone: 'короткий і прямий' },
    { id: 'instagram', label: 'Instagram', maxChars: 1100, tone: 'живий, для соцмереж' },
    { id: 'telegram', label: 'Telegram', maxChars: 1400, tone: 'лаконічний, сканований' },
    { id: 'facebook', label: 'Facebook', maxChars: 1600, tone: 'теплий, репутаційний' }
];

function selectedVacancy() {
    return currentVacancies.find(v => parseInt(v.id, 10) === parseInt(currentVacancyId, 10)) || null;
}

function setVacancyWorkspaceTab(tab) {
    const next = ['vacancies', 'responses', 'interviews', 'templates'].includes(tab) ? tab : 'vacancies';
    activeVacancyWorkspaceTab = next;
    document.querySelectorAll('[data-vacancy-tab]').forEach(button => {
        const active = button.dataset.vacancyTab === next;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-vacancy-panel]').forEach(panel => {
        panel.classList.toggle('active', panel.dataset.vacancyPanel === next);
    });
    if (next === 'responses') renderVacancyResponses();
    if (next === 'interviews') renderInterviewResults();
    if (next === 'templates') renderVacancyTemplateStudio();
}

function initVacancyWorkspaceTabs() {
    document.querySelectorAll('[data-vacancy-tab]').forEach(button => {
        if (button.dataset.bound === 'true') return;
        button.dataset.bound = 'true';
        button.addEventListener('click', () => setVacancyWorkspaceTab(button.dataset.vacancyTab));
    });
    const closeBtn = document.getElementById('btnCloseCandidates');
    if (closeBtn && closeBtn.dataset.bound !== 'true') {
        closeBtn.dataset.bound = 'true';
        closeBtn.addEventListener('click', () => {
            const section = document.getElementById('candidatesSection');
            if (section) section.style.display = 'none';
            currentVacancyId = null;
            currentApplications = [];
            renderVacancyResponses();
            renderInterviewResults();
            renderVacancyTemplateStudio();
        });
    }
}

async function loadVacancyPlatformTemplates() {
    if (vacancyPlatformTemplates.length) return vacancyPlatformTemplates;
    const data = await hrFetch('/vacancy-platforms').catch(() => null);
    vacancyPlatformTemplates = Array.isArray(data?.templates) && data.templates.length
        ? data.templates
        : FALLBACK_VACANCY_PLATFORM_TEMPLATES;
    vacancyPlatformAiMeta = data?.ai || null;
    return vacancyPlatformTemplates;
}

function vacancyPlatformTemplateOptions(selected = '') {
    const templates = vacancyPlatformTemplates.length ? vacancyPlatformTemplates : FALLBACK_VACANCY_PLATFORM_TEMPLATES;
    return templates.map(template => {
        const value = template.id;
        return `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(template.label)}</option>`;
    }).join('');
}

function vacancyTemplateSourceOptions(selectedId = '') {
    const options = currentVacancies.map(v => {
        const value = String(v.id);
        const selected = selectedId ? value === String(selectedId) : value === String(currentVacancyId || '');
        return `<option value="${escapeHtml(value)}"${selected ? ' selected' : ''}>${escapeHtml(v.title || 'Вакансія')}</option>`;
    }).join('');
    return `<option value="">Вручну / без вакансії</option>${options}`;
}

function vacancySourcePayload() {
    const sourceSelect = document.getElementById('vacancyTemplateSource');
    const selectedId = sourceSelect?.value || currentVacancyId || '';
    const vacancy = currentVacancies.find(v => String(v.id) === String(selectedId)) || selectedVacancy() || {};
    return {
        id: vacancy.id || null,
        title: vacancy.title || '',
        role_type: vacancy.role_type || '',
        department: vacancy.department || '',
        description: vacancy.description || '',
        requirements: vacancy.requirements || '',
        salary_from: vacancy.salary_from || null,
        salary_to: vacancy.salary_to || null,
        schedule: vacancy.schedule || '',
        work_format: vacancy.work_format || ''
    };
}

function renderVacancyTemplateStudio() {
    const platformSelect = document.getElementById('vacancyPlatformSelect');
    const sourceSelect = document.getElementById('vacancyTemplateSource');
    const meta = document.getElementById('vacancyTemplateAiMeta');
    if (!platformSelect || !sourceSelect) return;
    const currentPlatform = platformSelect.value || vacancyPlatformTemplates[0]?.id || FALLBACK_VACANCY_PLATFORM_TEMPLATES[0].id;
    platformSelect.innerHTML = vacancyPlatformTemplateOptions(currentPlatform);
    sourceSelect.innerHTML = vacancyTemplateSourceOptions(sourceSelect.value);
    if (meta) {
        const configured = vacancyPlatformAiMeta?.configured ? 'AI підключений' : 'AI fallback активний до підключення ключа';
        const model = vacancyPlatformAiMeta?.model || 'mini';
        meta.textContent = `Каркас під форматування mini-моделлю: ${configured}, модель ${model}.`;
    }
}

function selectedVacancyTitle() {
    return selectedVacancy()?.title || 'оберіть вакансію';
}

function renderVacancyResponses() {
    const root = document.getElementById('vacancyResponsesList');
    const hint = document.getElementById('vacancyResponsesHint');
    if (!root) return;
    if (hint) hint.textContent = currentVacancyId
        ? `Відгуки для вакансії: ${selectedVacancyTitle()}`
        : 'Оберіть вакансію у вкладці "Вакансії", щоб бачити відгуки, резюме та джерело кандидата.';
    if (!currentVacancyId) {
        root.innerHTML = '<div class="vacancy-empty-state">Вакансія ще не вибрана. Відкрийте потрібну вакансію у списку.</div>';
        return;
    }
    if (!currentApplications.length) {
        root.innerHTML = '<div class="vacancy-empty-state">Відгуків по цій вакансії ще немає.</div>';
        return;
    }
    root.innerHTML = currentApplications.map(candidate => {
        const files = Array.isArray(candidate.resume_files) ? candidate.resume_files : [];
        const responseText = candidate.raw_application_text || candidate.experience || candidate.notes || 'Текст відгуку ще не доданий.';
        const source = candidate.source || 'manual';
        return `
            <article class="vacancy-response-row">
                <div class="vacancy-response-head">
                    <div>
                        <h4>${escapeHtml(candidate.name || 'Кандидат')}</h4>
                        <span>${escapeHtml(APP_STATUS_LABEL[candidate.status] || candidate.status || 'new')} · джерело: ${escapeHtml(source)}</span>
                    </div>
                    <span>${files.length ? `${files.length} файл(и)` : 'без файлів'}</span>
                </div>
                <p class="vacancy-response-text">${escapeHtml(responseText).slice(0, 700)}</p>
                <div class="kc-actions">
                    <button type="button" class="kc-btn" onclick="openCandidateDetail(${candidate.id})">Картка</button>
                    ${['hired', 'rejected'].includes(candidate.status) ? '' : `
                        <button type="button" class="kc-btn" onclick="moveCandidate(${candidate.id},'interview')">На співбесіду</button>
                        <button type="button" class="kc-btn danger" onclick="moveCandidate(${candidate.id},'rejected')">Відхилити</button>`}
                </div>
            </article>
        `;
    }).join('');
}

function renderInterviewResults() {
    const root = document.getElementById('vacancyInterviewsList');
    const hint = document.getElementById('vacancyInterviewsHint');
    if (!root) return;
    if (hint) hint.textContent = currentVacancyId
        ? `Співбесіди для вакансії: ${selectedVacancyTitle()}`
        : 'Оберіть вакансію у вкладці "Вакансії", щоб бачити результати співбесід.';
    if (!currentVacancyId) {
        root.innerHTML = '<div class="vacancy-empty-state">Вакансія ще не вибрана. Спершу відкрийте її у списку.</div>';
        return;
    }
    const interviews = currentApplications.filter(candidate => (
        ['interview', 'offer', 'hired', 'rejected'].includes(candidate.status)
        || candidate.interview_notes
        || candidate.interview_date
    ));
    if (!interviews.length) {
        root.innerHTML = '<div class="vacancy-empty-state">Співбесіди по цій вакансії ще не зафіксовані.</div>';
        return;
    }
    root.innerHTML = interviews.map(candidate => `
        <article class="vacancy-interview-row">
            <div class="vacancy-interview-head">
                <div>
                    <h4>${escapeHtml(candidate.name || 'Кандидат')}</h4>
                    <span>${escapeHtml(APP_STATUS_LABEL[candidate.status] || candidate.status || 'new')}${candidate.interview_date ? ` · ${new Date(candidate.interview_date).toLocaleDateString('uk-UA')}` : ''}</span>
                </div>
                ${candidate.salary_expectation ? `<span>${escapeHtml(candidate.salary_expectation)} грн</span>` : ''}
            </div>
            <p class="vacancy-interview-notes">${escapeHtml(candidate.interview_notes || candidate.notes || 'Результат співбесіди ще не описаний.').slice(0, 700)}</p>
            <div class="kc-actions">
                <button type="button" class="kc-btn" onclick="openCandidateDetail(${candidate.id})">Картка</button>
                <button type="button" class="kc-btn" onclick="editCandidateInterview(${candidate.id})">Запис співбесіди</button>
                ${['hired', 'rejected'].includes(candidate.status) ? '' : `
                    <button type="button" class="kc-btn" onclick="moveCandidate(${candidate.id},'offer')">Оффер</button>
                    <button type="button" class="kc-btn success" onclick="hireCandidate(${candidate.id}, this)">Найняти</button>
                    <button type="button" class="kc-btn danger" onclick="moveCandidate(${candidate.id},'rejected')">Відхилити</button>`}
            </div>
        </article>
    `).join('');
}

async function formatVacancyPlatformText() {
    const platform = document.getElementById('vacancyPlatformSelect')?.value || 'workua';
    const sourceText = document.getElementById('vacancyTemplateSourceText')?.value || '';
    const output = document.getElementById('vacancyTemplateOutput');
    const status = document.getElementById('vacancyTemplateStatus');
    const button = document.getElementById('btnFormatVacancyPlatform');
    if (status) status.textContent = 'Форматую текст...';
    if (button) button.disabled = true;
    try {
        const data = await hrFetch('/vacancy-platforms/format-preview', {
            method: 'POST',
            body: {
                platform,
                vacancy: vacancySourcePayload(),
                source_text: sourceText
            }
        });
        if (!data?.success) throw new Error(data?.error || 'Не вдалося відформатувати');
        if (output) output.value = data.formatted_text || '';
        if (status) {
            const mode = data.ai_used ? `AI ${data.ai_model || ''}`.trim() : 'шаблонний fallback';
            status.textContent = `Готово: ${mode}, ${data.template?.label || platform}.`;
        }
    } catch (err) {
        if (status) status.textContent = err.message || 'Помилка форматування';
    } finally {
        if (button) button.disabled = false;
    }
}

async function copyVacancyTemplateOutput() {
    const output = document.getElementById('vacancyTemplateOutput');
    const text = output?.value || '';
    if (!text) return;
    await navigator.clipboard?.writeText(text);
    showNotification('Текст вакансії скопійовано', 'success');
}

async function loadVacancies() {
    const loadSequence = ++vacancyLoadSequence;
    const context = teamAccessContext();
    initVacancyWorkspaceTabs();
    await loadVacancyPlatformTemplates();
    if (loadSequence !== vacancyLoadSequence || context !== teamAccessContext()) return;
    renderVacancyTemplateStudio();
    const statusFilter = document.getElementById('vacStatusFilter');
    if (statusFilter) statusFilter.onchange = loadVacancies;
    const status = statusFilter?.value || 'open';
    const list = document.getElementById('vacanciesList');
    if (list) list.innerHTML = '<div style="text-align:center;color:var(--gray-400);padding:24px">⏳</div>';
    const sec = document.getElementById('candidatesSection');
    if (sec) sec.style.display = 'none';
    currentVacancyId = null;
    currentApplications = [];
    renderVacancyResponses();
    renderInterviewResults();

    const data = await hrFetch(`/vacancies?status=${status}`).catch(() => null);
    if (loadSequence !== vacancyLoadSequence || context !== teamAccessContext()) return;
    if (!data?.success) {
        currentVacancies = [];
        document.getElementById('vacStats')?.replaceChildren();
        renderVacancyTemplateStudio();
        if (list) list.textContent = data?.status === 403
            ? 'Вакансії недоступні для поточного доступу.'
            : 'Не вдалося завантажити вакансії.';
        return;
    }
    const vacancies = data.vacancies || [];
    currentVacancies = vacancies;
    renderVacancyTemplateStudio();

    const urgent = vacancies.filter(v => v.priority === 'urgent' && v.status === 'open').length;
    const open = vacancies.filter(v => v.status === 'open').length;
    const totalC = vacancies.reduce((s, v) => s + (parseInt(v.active_candidates) || 0), 0);
    const stats = document.getElementById('vacStats');
    if (stats) stats.innerHTML = `
        <div style="display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px">
            <div class="vac-stat-card"><span class="vac-stat-num">${open}</span><span class="vac-stat-label">Відкритих</span></div>
            ${urgent ? `<div class="vac-stat-card urgent"><span class="vac-stat-num">${urgent}</span><span class="vac-stat-label">🔴 Терміново</span></div>` : ''}
            <div class="vac-stat-card"><span class="vac-stat-num">${totalC}</span><span class="vac-stat-label">Кандидатів</span></div>
        </div>`;

    const ownershipNotice = Number(data.pendingOwnership) > 0
        ? '<p role="status">Частина попередніх вакансій очікує підтвердження належності бізнесу. Зверніться до керівника.</p>'
        : '';
    if (!vacancies.length) {
        if (list) list.innerHTML = ownershipNotice + '<div style="text-align:center;color:var(--gray-400);padding:40px">Вакансій немає. Натисни "+ Вакансія"</div>';
        return;
    }
    if (list) list.innerHTML = ownershipNotice + vacancies.map(v => `
        <div class="hr-vacancy-card" onclick="openCandidates(${v.id}, this.querySelector('.vac-title').textContent)">
            <div class="vac-header">
                ${v.priority === 'urgent' ? '<span class="vac-badge urgent">🔴 ТЕРМІНОВО</span>' : ''}
                <span class="vac-badge">${VAC_STATUS_LABEL[v.status] || v.status}</span>
                <span class="vac-apps" title="Кандидатів">👥 ${v.active_candidates || 0}</span>
            </div>
            <button type="button" class="vac-title">${escapeHtml(v.title)}</button>
            <div class="vac-role">${ROLE_LABELS[v.role_type] || v.role_type}</div>
            ${v.target_hires ? `<div class="vac-meta">Найнято ${Number(v.hired_count || 0)} із ${Number(v.target_hires)}</div>` : '<div class="vac-meta">Headcount не задано · закриття вручну</div>'}
            ${v.schedule ? `<div class="vac-meta">🕐 ${escapeHtml(v.schedule)}</div>` : ''}
            ${v.salary_from || v.salary_to ? `<div class="vac-meta">💰 ${v.salary_from || '?'}–${v.salary_to || '?'} ₴</div>` : ''}
            ${v.description ? `<div class="vac-desc">${escapeHtml(v.description.slice(0, 120))}${v.description.length > 120 ? '…' : ''}</div>` : ''}
            <div class="vac-actions" onclick="event.stopPropagation()">
                <button type="button" class="btn-vac-action" onclick="editVacancy(${v.id})">Редагувати</button>
                ${hrCanUsePayrollAction('manage_payroll_rules') ? `<button type="button" class="btn-vac-action" data-vacancy-pay-rules="${Number(v.id)}">Умови оплати</button>` : ''}
                ${v.status === 'open' ? `<button type="button" class="btn-vac-action" onclick="patchVacancy(${v.id},'paused')">Призупинити</button>` : ''}
                ${v.status !== 'filled' && v.status !== 'closed' ? `<button type="button" class="btn-vac-action filled" onclick="patchVacancy(${v.id},'filled')">Заповнено</button>` : ''}
                ${v.status === 'paused' ? `<button type="button" class="btn-vac-action" onclick="patchVacancy(${v.id},'open')">Відкрити</button>` : ''}
                <button type="button" class="btn-vac-action danger" onclick="patchVacancy(${v.id},'closed')">Закрити</button>
            </div>
        </div>
    `).join('');
    setVacancyWorkspaceTab(activeVacancyWorkspaceTab);
}

async function patchVacancy(id, status) {
    const data = await hrFetch(`/vacancies/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
    if (!data?.success) {
        showNotification(data?.error || 'Не вдалося оновити вакансію', 'error');
        return;
    }
    if (data.auto_filled_by_headcount) {
        showNotification(`Вакансію закрито: найнято ${Number(data.hired_count || 0)} із ${Number(data.target_hires || 0)}`, 'success');
    } else {
        showNotification('Статус вакансії оновлено', 'success');
    }
    await loadVacancies();
}

async function editVacancy(id) {
    const vacancy = currentVacancies.find(item => Number(item.id) === Number(id));
    if (!vacancy) {
        showNotification('Вакансію не знайдено. Оновіть список і повторіть дію.', 'error');
        return;
    }
    const result = await formModal(`Редагувати вакансію · ${vacancy.title}`, [
        { key: 'title', label: 'Назва вакансії', required: true, defaultValue: vacancy.title || '' },
        { key: 'salary_from', label: 'Зарплата від (₴)', type: 'number', defaultValue: vacancy.salary_from ?? '' },
        { key: 'salary_to', label: 'Зарплата до (₴)', type: 'number', defaultValue: vacancy.salary_to ?? '' },
        {
            key: 'target_hires',
            label: 'Потрібно найняти людей',
            type: 'number',
            defaultValue: vacancy.target_hires ?? '',
            hint: 'Залиште порожнім, щоб повернути вакансію в ручний режим.'
        },
        { key: 'schedule', label: 'Графік', defaultValue: vacancy.schedule || '', placeholder: 'Пн-Пт 10:00-18:00' }
    ], {
        icon: '✏️',
        validate: values => {
            const rawTarget = String(values.target_hires || '').trim();
            if (!rawTarget) return null;
            const target = Number(rawTarget);
            if (!Number.isInteger(target) || target <= 0) {
                return { key: 'target_hires', message: 'Headcount має бути додатним цілим числом' };
            }
            return null;
        }
    });
    if (!result) return;
    const rawTarget = String(result.target_hires || '').trim();
    const data = await hrFetch(`/vacancies/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({
            title: result.title.trim(),
            salary_from: String(result.salary_from || '').trim() ? Number(result.salary_from) : null,
            salary_to: String(result.salary_to || '').trim() ? Number(result.salary_to) : null,
            target_hires: rawTarget ? Number(rawTarget) : null,
            schedule: result.schedule.trim() || null
        })
    });
    if (!data?.success) {
        showNotification(data?.error || 'Не вдалося зберегти вакансію', 'error');
        return;
    }
    if (data.auto_filled_by_headcount) {
        showNotification(`Вакансію автоматично закрито: найнято ${Number(data.hired_count || 0)} із ${Number(data.target_hires || 0)}`, 'success');
    } else if (data.target_hires == null) {
        showNotification('Вакансію переведено в ручний режим закриття', 'success');
    } else {
        showNotification(`Headcount оновлено: найнято ${Number(data.hired_count || 0)} із ${Number(data.target_hires)}`, 'success');
    }
    await loadVacancies();
}

async function openCandidates(vacancyId, title) {
    currentVacancyId = vacancyId;
    currentApplications = [];
    renderVacancyResponses();
    renderInterviewResults();
    document.getElementById('candidatesTitle').textContent = `Кандидати: ${title}`;
    document.getElementById('candidatesSection').style.display = 'block';
    const kanban = document.getElementById('candidatesKanban');
    if (kanban) kanban.textContent = 'Завантаження кандидатів…';
    document.getElementById('candidatesSection')?.scrollIntoView({ behavior: 'smooth' });
    document.getElementById('btnAddCandidate').onclick = () => addCandidatePrompt(vacancyId);
    await refreshCandidates();
    renderVacancyTemplateStudio();
}

async function refreshCandidates() {
    const vacancyId = currentVacancyId;
    if (!vacancyId) return;
    const kanban = document.getElementById('candidatesKanban');
    const request = ++candidateLoadSequence;
    const context = teamAccessContext();
    const data = await hrFetch(`/vacancies/${vacancyId}/applications`).catch(() => null);
    if (currentVacancyId !== vacancyId || request !== candidateLoadSequence || context !== teamAccessContext()) return;
    if (!data?.success) {
        const message = data?.status === 403 ? 'Кандидати недоступні для поточного доступу.' : 'Не вдалося завантажити кандидатів.';
        currentApplications = [];
        [kanban, document.getElementById('vacancyResponsesList'), document.getElementById('vacancyInterviewsList')]
            .filter(Boolean).forEach(panel => { panel.textContent = message; });
        return;
    }
    const apps = data.applications || [];
    currentApplications = apps;
    renderVacancyResponses();
    renderInterviewResults();
    const activeStages = ['new', 'contacted', 'interview', 'offer'];
    const statuses = [...activeStages, 'hired', 'rejected'];
    if (!kanban) return;
    kanban.innerHTML = statuses.map(s => `
        <div class="kanban-col">
            <div class="kanban-col-title" style="border-top:3px solid ${APP_STATUS_COLOR[s]}">
                ${APP_STATUS_LABEL[s]} <span class="kanban-count">${apps.filter(a => a.status === s).length}</span>
            </div>
            <div class="kanban-cards">
                ${apps.filter(a => a.status === s).map(a => `
                    <div class="kanban-card">
                        <div class="kc-name">${escapeHtml(a.name)}</div>
                        ${a.phone ? `<div class="kc-meta">📞 ${escapeHtml(a.phone)}</div>` : ''}
                        ${a.telegram_username ? `<div class="kc-meta">✈️ @${escapeHtml(a.telegram_username)}</div>` : ''}
                        ${a.birth_date ? `<div class="kc-meta">🎂 ${new Date(a.birth_date).toLocaleDateString('uk-UA')}</div>` : ''}
                        ${a.address ? `<div class="kc-meta">📍 ${escapeHtml(a.address)}</div>` : ''}
                        ${a.availability ? `<div class="kc-meta">🕒 ${escapeHtml(a.availability)}</div>` : ''}
                        ${a.salary_expectation ? `<div class="kc-meta">💰 ${a.salary_expectation} ₴</div>` : ''}
                        ${a.interview_date ? `<div class="kc-meta">📅 ${new Date(a.interview_date).toLocaleDateString('uk-UA')}</div>` : ''}
                        ${a.experience ? `<div class="kc-meta">${escapeHtml(a.experience).slice(0, 120)}</div>` : ''}
                        ${a.interview_notes ? `<div class="kc-meta">${escapeHtml(a.interview_notes).slice(0, 120)}</div>` : ''}
                        ${candidateResumeBadgeHtml(a)}
                        <div class="kc-actions">
                            <button type="button" class="kc-btn" onclick="openCandidateDetail(${a.id})">Резюме</button>
                            ${activeStages.includes(s) && s !== 'offer' ? `<button type="button" class="kc-btn" onclick="moveCandidate(${a.id},'${nextCandidateStatus(s)}')">→ ${APP_STATUS_LABEL[nextCandidateStatus(s)]}</button>` : ''}
                            ${s === 'offer' ? `<button type="button" class="kc-btn success" onclick="hireCandidate(${a.id}, this)">Найняти</button>` : ''}
                            ${activeStages.includes(s) ? `<button type="button" class="kc-btn danger" onclick="moveCandidate(${a.id},'rejected')">Відхилити</button>` : ''}
                        </div>
                    </div>
                `).join('') || '<div style="color:var(--gray-400);font-size:12px;padding:8px">Порожньо</div>'}
            </div>
        </div>
    `).join('');
}

function candidateResumeBadgeHtml(candidate) {
    const files = Array.isArray(candidate.resume_files) ? candidate.resume_files : [];
    const hasText = Boolean(String(candidate.raw_application_text || '').trim());
    if (!hasText && !files.length) return '';
    const parts = [];
    if (hasText) parts.push('текст');
    if (files.length) parts.push(`${files.length} файл${files.length === 1 ? '' : 'и'}`);
    return `<div class="kc-resume-pill">Резюме: ${escapeHtml(parts.join(' + '))}</div>`;
}

function findCurrentApplication(id) {
    return currentApplications.find(app => parseInt(app.id, 10) === parseInt(id, 10)) || null;
}

function renderResumeFiles(files = []) {
    if (!files.length) {
        return '<div class="candidate-detail-empty">Файли резюме ще не додані.</div>';
    }
    return files.map(file => `
        <div class="candidate-resume-file">
            <div>
                <strong>${escapeHtml(file.original_name || 'resume')}</strong>
                <span>${escapeHtml(file.mime_type || file.file_ext || 'файл')} · ${formatResumeFileSize(file.file_size)}</span>
                <em>${escapeHtml(file.extraction_note || (file.extraction_status === 'extracted' ? 'Текст імпортовано' : 'Збережено як вкладення'))}</em>
            </div>
            <button type="button" class="kc-btn" onclick="downloadResumeFile(${file.application_id}, ${file.id})">Завантажити</button>
        </div>
        ${file.extracted_text ? `<pre class="candidate-resume-extracted">${escapeHtml(file.extracted_text)}</pre>` : ''}
    `).join('');
}

function closeCandidateDetailModal() {
    document.getElementById('candidateDetailModal')?.remove();
}

function openCandidateDetail(id) {
    const candidate = findCurrentApplication(id);
    if (!candidate) return;
    closeCandidateDetailModal();
    const files = Array.isArray(candidate.resume_files) ? candidate.resume_files : [];
    const overlay = document.createElement('div');
    overlay.id = 'candidateDetailModal';
    overlay.className = 'candidate-detail-overlay';
    overlay.innerHTML = `
        <div class="candidate-detail-modal" role="dialog" aria-modal="true" aria-labelledby="candidateDetailTitle">
            <div class="candidate-detail-head">
                <div>
                    <span class="candidate-detail-kicker">Картка кандидата</span>
                    <h3 id="candidateDetailTitle">${escapeHtml(candidate.name || 'Кандидат')}</h3>
                    <p>${escapeHtml(APP_STATUS_LABEL[candidate.status] || candidate.status || '')}</p>
                </div>
                <button type="button" class="candidate-detail-close" onclick="closeCandidateDetailModal()" aria-label="Закрити">×</button>
            </div>
            <div class="candidate-detail-grid">
                <section>
                    <h4>Контакти і рекрутерські нотатки</h4>
                    ${candidate.phone ? `<div class="candidate-detail-row"><span>Телефон</span><strong>${escapeHtml(candidate.phone)}</strong></div>` : ''}
                    ${candidate.telegram_username ? `<div class="candidate-detail-row"><span>Telegram</span><strong>@${escapeHtml(candidate.telegram_username)}</strong></div>` : ''}
                    ${candidate.availability ? `<div class="candidate-detail-row"><span>Доступність</span><strong>${escapeHtml(candidate.availability)}</strong></div>` : ''}
                    ${candidate.experience ? `<p>${escapeHtml(candidate.experience)}</p>` : '<div class="candidate-detail-empty">Досвід не заповнений.</div>'}
                    ${candidate.interview_notes ? `<p><strong>Нотатки:</strong> ${escapeHtml(candidate.interview_notes)}</p>` : ''}
                </section>
                <section>
                    <h4>Текст резюме / анкети</h4>
                    ${candidate.raw_application_text ? `<pre class="candidate-resume-text">${escapeHtml(candidate.raw_application_text)}</pre>` : '<div class="candidate-detail-empty">Текст ще не доданий. Можна вставити вручну або імпортувати з TXT/CSV/MD/JSON файлу.</div>'}
                </section>
                <section class="candidate-detail-wide">
                    <h4>Вкладені файли</h4>
                    ${renderResumeFiles(files)}
                </section>
            </div>
        </div>
    `;
    overlay.addEventListener('click', event => {
        if (event.target === overlay) closeCandidateDetailModal();
    });
    document.body.appendChild(overlay);
}

async function downloadResumeFile(applicationId, fileId) {
    const candidate = findCurrentApplication(applicationId);
    const file = (candidate?.resume_files || []).find(item => parseInt(item.id, 10) === parseInt(fileId, 10));
    const filename = file?.original_name || 'resume';
    const token = localStorage.getItem('pzp_token');
    const touchWindow = typeof openTouchDownloadWindow === 'function'
        ? openTouchDownloadWindow('Файл резюме')
        : null;
    try {
        const request = typeof apiFetchWithAuthRetry === 'function' ? apiFetchWithAuthRetry : fetch;
        const response = await request(`/api/hr/applications/${applicationId}/resume-files/${fileId}/download`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
        if (!response?.ok) {
            showNotification('Не вдалося завантажити файл резюме', 'error');
            if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
            return;
        }
        const blob = await response.blob();
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename || 'resume', { touchWindow, successMessage: 'Файл резюме підготовлено' });
        } else {
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = filename || 'resume';
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
        }
    } catch (err) {
        if (typeof closeTouchDownloadWindow === 'function') closeTouchDownloadWindow(touchWindow);
        showNotification('Не вдалося завантажити файл резюме', 'error');
    }
}

function nextCandidateStatus(s) {
    const chain = ['new', 'contacted', 'interview', 'offer', 'hired'];
    return chain[chain.indexOf(s) + 1] || 'hired';
}

async function moveCandidate(id, status) {
    const data = await hrFetch(`/applications/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }).catch(() => null);
    if (!data?.success) {
        showNotification(data?.error || 'Не вдалося змінити етап кандидата', 'error');
        return;
    }
    await refreshCandidates();
}

async function editCandidateInterview(id) {
    const candidate = findCurrentApplication(id);
    if (!candidate) return;
    const context = teamAccessContext();
    const vacancyId = currentVacancyId;
    const result = await formModal(`Співбесіда · ${candidate.name}`, [
        { key: 'date', label: 'Дата співбесіди', type: 'date', defaultValue: String(candidate.interview_date || '').slice(0, 10) },
        { key: 'notes', label: 'Результат співбесіди', type: 'textarea', defaultValue: escapeHtml(candidate.interview_notes || '') }
    ]);
    if (!result || context !== teamAccessContext() || vacancyId !== currentVacancyId) return;
    const response = await hrFetch(`/applications/${id}`, {
        method: 'PATCH',
        body: { interview_date: result.date || null, interview_notes: String(result.notes || '').trim() || null }
    }).catch(() => null);
    if (context !== teamAccessContext() || vacancyId !== currentVacancyId) return;
    if (!response?.success) {
        showNotification(response?.error || 'Не вдалося зберегти співбесіду', 'error');
        return;
    }
    await refreshCandidates();
}

async function hireCandidate(id, button = null) {
    const candidate = findCurrentApplication(id);
    if (!candidate) {
        showNotification('Заявку не знайдено у поточному списку', 'error');
        return;
    }
    if (candidate.staff_id || candidate.status === 'hired') {
        showNotification('Цю заявку вже застосовано до працівника', 'warning');
        return;
    }
    if (button) {
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
    }
    try {
        const [staffResponse, responsibleResponse] = await Promise.all([
            hrFetch('/staff?active=true'),
            hrFetch('/onboarding/responsible-candidates')
        ]);
        if (!staffResponse?.success || !responsibleResponse?.success) {
            showNotification(staffResponse?.error || responsibleResponse?.error || 'Не вдалося підготувати форму найму', 'error');
            return;
        }
        const professionKey = normalizeProfessionKey(candidate.vacancy_role_type);
        const canSetHireRate = ['hr.payroll.view', 'hr.payroll.manage', 'manage_payroll_rules']
            .every(capability => canUseHrCapability(capability));
        const compensationPreview = canSetHireRate && window.HrCompensationUi
            ? await hrFetch(`/vacancies/${Number(candidate.vacancy_id)}/payroll-template?effectiveFrom=${todayStr()}`).catch(() => null) : null;
        const compensationTemplate = compensationPreview?.success ? compensationPreview.data : null;
        const vacancyHasHeadcount = Number(candidate.vacancy_target_hires) > 0;
        const eligibleStaff = (staffResponse.data || []).filter(staff => !staffProfessionKeys(staff).includes(professionKey));
        const staffOptions = eligibleStaff.map(staff => ({
            value: String(staff.id),
            label: `${staff.name} · ${professionTitle(staff.role_type) || staff.role_type || 'без основної професії'}`
        }));
        const responsibleOptions = (responsibleResponse.data || []).map(user => ({
            value: String(user.id),
            label: `${user.label || user.name || user.username || `User #${user.id}`}${user.role ? ` · ${ROLE_LABELS[user.role] || user.role}` : ''}`
        }));
        const result = await formModal(`Найняти · ${candidate.name}`, [
            ...(canSetHireRate ? [
                { key: 'compensationSummary', type: 'note', text: compensationTemplate?.template
                    ? `Умови вакансії: ${window.HrCompensationUi.summary(compensationTemplate.template)}`
                    : compensationPreview?.success ? 'Умови оплати вакансії ще не задано.' : 'Умови оплати вакансії зараз недоступні. Найм можна виконати без застосування шаблону.' },
                ...(compensationTemplate?.template ? [
                    { key: 'applyCompensation', label: 'Оплата з вакансії', type: 'select', defaultValue: 'no', options: [
                        { value: 'no', label: 'Не застосовувати зараз' }, { value: 'yes', label: 'Створити персональну копію умов вакансії' }
                    ] },
                    { key: 'compensationRate', label: 'Погоджена точна ставка', type: 'number', defaultValue: compensationTemplate.template.defaultRate ?? '',
                        required: true, visibleWhen: values => values.applyCompensation === 'yes' },
                    { key: 'compensationDate', label: 'Дата початку оплати', type: 'date', defaultValue: todayStr(), required: true,
                        visibleWhen: values => values.applyCompensation === 'yes' },
                    { key: 'compensationReason', label: 'Підстава умов оплати', required: true, visibleWhen: values => values.applyCompensation === 'yes' }
                ] : [])
            ] : []),
            {
                key: 'hireMode',
                label: 'Сценарій найму',
                type: 'select',
                options: [
                    { value: 'new_staff', label: 'Створити нового працівника' },
                    { value: 'existing_staff', label: 'Додати професію наявному працівнику' }
                ],
                required: true
            },
            {
                key: 'existingStaffId',
                label: 'Наявний працівник',
                type: 'select',
                options: staffOptions,
                visibleWhen: values => values.hireMode === 'existing_staff',
                required: true,
                hint: `Професія «${professionTitle(professionKey) || professionKey}» буде додана як додаткова. Працівники, яким вона вже призначена, приховані.`
            },
            {
                key: 'department',
                label: 'Відділ нового працівника',
                defaultValue: candidate.vacancy_department || 'animators',
                visibleWhen: values => values.hireMode === 'new_staff',
                required: true
            },
            {
                key: 'salary',
                label: 'Ставка нового працівника',
                type: 'number',
                defaultValue: candidate.salary_expectation || 0,
                visibleWhen: values => values.hireMode === 'new_staff' && canSetHireRate && values.applyCompensation !== 'yes'
            },
            {
                key: 'startOnboarding',
                label: 'Професійний онбординг',
                type: 'select',
                options: [
                    { value: 'yes', label: 'Запустити одразу' },
                    { value: 'no', label: 'Не запускати зараз' }
                ],
                required: true
            },
            {
                key: 'responsibleUserId',
                label: 'Відповідальний за професійний онбординг',
                type: 'select',
                options: responsibleOptions,
                visibleWhen: values => values.startOnboarding === 'yes',
                required: true
            },
            {
                key: 'vacancyAction',
                label: 'Що зробити з вакансією',
                type: 'select',
                options: [
                    { value: 'keep_open', label: 'Залишити вакансію відкритою' },
                    { value: 'mark_filled', label: 'Закрити вакансію як filled' }
                ],
                visibleWhen: () => !vacancyHasHeadcount,
                required: !vacancyHasHeadcount,
                hint: vacancyHasHeadcount
                    ? `CRM автоматично закриє вакансію після ${Number(candidate.vacancy_target_hires)} durable наймів.`
                    : 'Без визначеного headcount CRM не закриває вакансію автоматично.'
            }
        ], {
            icon: '✅',
            okText: 'Підтвердити найм',
            type: 'info',
            validate: values => {
                if (values.hireMode === 'existing_staff' && !staffOptions.length) {
                    return { key: 'existingStaffId', message: 'Немає активних працівників без цієї професії.' };
                }
                if (values.startOnboarding === 'yes' && !responsibleOptions.length) {
                    return { key: 'responsibleUserId', message: 'Немає доступного відповідального для онбордингу.' };
                }
                return null;
            }
        });
        if (!result) return;
        const payload = {
            hire_mode: result.hireMode,
            start_profession_onboarding: result.startOnboarding === 'yes'
        };
        if (result.applyCompensation === 'yes' && compensationTemplate?.template) payload.compensation = {
            apply: true, expectedTemplateHash: compensationTemplate.templateHash,
            effectiveFrom: result.compensationDate, selectedRate: Number(result.compensationRate),
            reason: result.compensationReason, payDecision: 'replace'
        };
        if (!vacancyHasHeadcount) payload.vacancy_action = result.vacancyAction;
        if (result.hireMode === 'existing_staff') payload.existing_staff_id = Number(result.existingStaffId);
        else {
            payload.department = result.department;
            payload.salary = canSetHireRate && !payload.compensation ? Number(result.salary || 0) : 0;
        }
        if (result.startOnboarding === 'yes') payload.responsible_user_id = Number(result.responsibleUserId);
        const res = await hrFetch(`/applications/${id}/hire`, { method: 'POST', body: payload });
        if (!res?.success) {
            showNotification(res?.error || 'Не вдалося виконати найм', 'error');
            return;
        }
        showNotification(res.message || 'Найм завершено', 'success');
        await Promise.all([loadVacancies(), refreshCandidates(), loadTeam()]);
    } catch (error) {
        console.error('Hire candidate error', error);
        showNotification(error.message || 'Не вдалося виконати найм', 'error');
    } finally {
        if (button?.isConnected) {
            button.disabled = false;
            button.setAttribute('aria-busy', 'false');
        }
    }
}

function closeCandidateIntakeModal() {
    document.getElementById('candidateIntakeModal')?.remove();
}

function candidateNameFromFile(file) {
    return String(file?.name || 'Кандидат')
        .replace(/\.[^.]+$/, '')
        .replace(/[_-]+/g, ' ')
        .trim() || 'Кандидат з резюме';
}

function renderCandidateIntakeFiles(input) {
    const list = document.getElementById('candidateResumeFilesList');
    const help = document.getElementById('candidateResumeImportHelp');
    const files = Array.from(input?.files || []);
    if (list) {
        list.innerHTML = files.length
            ? files.map(file => `<span class="candidate-file-chip">${escapeHtml(file.name)} · ${formatResumeFileSize(file.size)}</span>`).join('')
            : '<span class="candidate-file-empty">Файли не вибрані</span>';
    }
    if (help) {
        const hasOnlyText = files.some(file => /\.(txt|md|csv|json)$/i.test(file.name || '') || String(file.type || '').startsWith('text/'));
        help.textContent = files.length
            ? (hasOnlyText ? 'Текстові файли будуть імпортовані у резюме. PDF/DOC/DOCX збережуться як вкладення.' : 'Файли будуть збережені як вкладення; для PDF/DOC/DOCX вставте текст резюме вручну, якщо потрібно.')
            : 'Можна додати текст, файли або обидва варіанти.';
    }
}

function addCandidatePrompt(vacancyId) {
    closeCandidateIntakeModal();
    const overlay = document.createElement('div');
    overlay.id = 'candidateIntakeModal';
    overlay.className = 'candidate-detail-overlay candidate-intake-overlay';
    overlay.innerHTML = `
        <form class="candidate-intake-modal" id="candidateIntakeForm" role="dialog" aria-modal="true" aria-labelledby="candidateIntakeTitle">
            <div class="candidate-detail-head">
                <div>
                    <span class="candidate-detail-kicker">HR вакансії</span>
                    <h3 id="candidateIntakeTitle">Додати кандидата</h3>
                    <p>Заповніть картку вручну, вставте текст резюме або додайте файл.</p>
                </div>
                <button type="button" class="candidate-detail-close" onclick="closeCandidateIntakeModal()" aria-label="Закрити">×</button>
            </div>
            <div class="candidate-intake-grid">
                <label>Ім'я кандидата<input name="name" placeholder="Іван Петренко"></label>
                <label>Телефон<input name="phone" placeholder="+380..."></label>
                <label>Telegram<input name="telegram_username" placeholder="@username"></label>
                <label>Дата народження<input name="birth_date" type="date"></label>
                <label class="wide">Адреса<input name="address" placeholder="Місто, район, вулиця"></label>
                <label class="wide">Доступність<input name="availability" placeholder="Будні після 16:00, вихідні повний день"></label>
                <label class="wide">Досвід<textarea name="experience" rows="3" placeholder="Коротко про досвід і ролі"></textarea></label>
                <label class="wide">Нотатки інтерв'ю<textarea name="interview_notes" rows="3" placeholder="Що важливо перевірити або уточнити"></textarea></label>
                <label class="wide">Текст резюме / анкети<textarea name="raw_application_text" rows="6" placeholder="Вставте резюме, анкету або текст із форми"></textarea></label>
                <div class="candidate-upload-card wide">
                    <div>
                        <strong>Файли резюме</strong>
                        <span id="candidateResumeImportHelp">Можна додати текст, файли або обидва варіанти.</span>
                    </div>
                    <input id="candidateResumeFiles" name="resume_files" type="file" accept="${RESUME_ACCEPT}" multiple>
                    <div id="candidateResumeFilesList" class="candidate-file-list"><span class="candidate-file-empty">Файли не вибрані</span></div>
                </div>
            </div>
            <div class="candidate-intake-actions">
                <span id="candidateIntakeStatus"></span>
                <button type="button" class="btn-secondary" onclick="closeCandidateIntakeModal()">Скасувати</button>
                <button type="submit" class="btn-add">Зберегти кандидата</button>
            </div>
        </form>
    `;
    overlay.addEventListener('click', event => {
        if (event.target === overlay) closeCandidateIntakeModal();
    });
    document.body.appendChild(overlay);
    const fileInput = document.getElementById('candidateResumeFiles');
    fileInput?.addEventListener('change', () => renderCandidateIntakeFiles(fileInput));
    document.getElementById('candidateIntakeForm')?.addEventListener('submit', event => handleCandidateIntakeSubmit(event, vacancyId));
}

async function handleCandidateIntakeSubmit(event, vacancyId) {
    event.preventDefault();
    const form = event.currentTarget;
    const status = document.getElementById('candidateIntakeStatus');
    const submit = form.querySelector('button[type="submit"]');
    const files = Array.from(document.getElementById('candidateResumeFiles')?.files || []);
    const formData = new FormData(form);
    let name = String(formData.get('name') || '').trim();
    if (!name && files.length) name = candidateNameFromFile(files[0]);
    if (!name) {
        if (status) status.textContent = 'Вкажіть імʼя або додайте файл резюме.';
        return;
    }
    if (submit) submit.disabled = true;
    if (status) status.textContent = 'Створюю кандидата...';
    try {
        const created = await hrFetch(`/vacancies/${vacancyId}/applications`, {
            method: 'POST',
            body: {
                name,
                phone: String(formData.get('phone') || '').trim() || null,
                telegram_username: String(formData.get('telegram_username') || '').trim() || null,
                birth_date: formData.get('birth_date') || null,
                address: String(formData.get('address') || '').trim() || null,
                availability: String(formData.get('availability') || '').trim() || null,
                experience: String(formData.get('experience') || '').trim() || null,
                interview_notes: String(formData.get('interview_notes') || '').trim() || null,
                raw_application_text: String(formData.get('raw_application_text') || '').trim() || null
            }
        });
        if (!created?.success || !created.application?.id) {
            throw new Error(created?.error || 'Не вдалося створити кандидата');
        }
        if (files.length) {
            if (status) status.textContent = 'Завантажую резюме...';
            const uploadBody = new FormData();
            files.forEach(file => uploadBody.append('files', file));
            const uploaded = await hrFetch(`/applications/${created.application.id}/resume-files`, {
                method: 'POST',
                body: uploadBody
            });
            if (!uploaded?.success) {
                showNotification(uploaded?.error || 'Кандидата створено, але файл резюме не завантажився', 'error');
            } else if (!uploaded.extracted_text_appended) {
                showNotification('Файл резюме збережено. Для PDF/DOC/DOCX текст можна додати вручну у картці кандидата.', 'info');
            }
        }
        closeCandidateIntakeModal();
        await refreshCandidates();
    } catch (err) {
        if (status) status.textContent = err.message || 'Помилка збереження кандидата';
        if (submit) submit.disabled = false;
    }
}

// Vacancy create button
document.getElementById('btnAddVacancy')?.addEventListener('click', async () => {
    const roleKeys = Object.keys(ROLE_LABELS);
    const roleOptions = roleKeys.map(k => ({ value: k, label: ROLE_LABELS[k] }));
    const result = await formModal('Нова вакансія', [
        { key: 'title', label: 'Назва вакансії', required: true, placeholder: 'Аніматор на свята' },
        { key: 'role_type', label: 'Роль', type: 'select', options: roleOptions, required: true },
        { key: 'salary_from', label: 'Зарплата від (₴)', type: 'number', placeholder: '0' },
        { key: 'salary_to', label: 'Зарплата до (₴)', type: 'number', placeholder: '0' },
        { key: 'target_hires', label: 'Потрібно найняти людей', type: 'number', placeholder: 'Наприклад, 2', hint: 'Залиште порожнім для ручного закриття вакансії.' },
        { key: 'schedule', label: 'Графік', placeholder: 'Пн-Пт 10:00-18:00' }
    ], { icon: '📋' });
    if (!result) return;
    const priority = (await confirmModal('Терміново?', { type: 'danger' })) ? 'urgent' : 'normal';
    hrFetch('/vacancies', {
        method: 'POST',
        body: JSON.stringify({
            title: result.title.trim(),
            role_type: result.role_type,
            salary_from: parseInt(result.salary_from) || null,
            salary_to: parseInt(result.salary_to) || null,
            target_hires: parseInt(result.target_hires) || null,
            schedule: result.schedule || null,
            priority
        })
    }).then(r => { if (r?.success) loadVacancies(); });
});

// ==========================================
// BOOT
// ==========================================

document.addEventListener('DOMContentLoaded', initPage);
