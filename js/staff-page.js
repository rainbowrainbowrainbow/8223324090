/**
 * staff-page.js — Staff schedule page (v39.1)
 *
 * LLM HINT: This is the frontend for the /staff page.
 * Shows a rolling schedule grid: rows = employees grouped by department, columns = days.
 * Click on a cell to edit shift via modal (status, time, note).
 * v39.1: Account linking — ✅/⚠️ indicators, link modal, bulk create, Excel import.
 * API used: GET /api/staff, GET /api/staff/schedule, PUT /api/staff/schedule,
 *   GET /api/staff/link-status and POST /api/staff/:id/link.
 * State is in StaffState object (weekStart, staff[], schedule{}, activeDept).
 */

(function () {
function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderStaffPulseSwitcher() {
    const container = document.getElementById('staffPulseNavItems');
    const switcher = typeof window !== 'undefined' ? window.HrPulseSwitcher : null;
    if (!container || !switcher || typeof switcher.renderStaffNav !== 'function') return;
    const user = typeof AppState !== 'undefined' ? AppState.currentUser : null;
    switcher.renderStaffNav(container, { activeId: 'schedule', user });
}

let staffScheduleInitPromise = null;
let staffScheduleInitialized = false;
let staffScheduleRefreshQueue = Promise.resolve();
let staffScheduleRangeLoadSeq = 0;
let staffScheduleRangeAbortController = null;
let staffPersonalScheduleAbortController = null;
let scheduleCellHistoryAbortController = null;
let staffProfessionCatalogRequestSeq = 0;
let staffRosterRequestSeq = 0;
let staffScheduleAccessGeneration = 0;
let staffScheduleAccessFingerprint = '';
let staffScheduleAccessBlocked = false;
let staffScheduleHostMode = 'standalone';
let staffScheduleLayoutMediaQuery = null;

function staffScheduleMode(options = {}) {
    return options.mode === 'hr' ? 'hr' : 'standalone';
}

function applyStaffScheduleHostMode(mode) {
    const hrMode = mode === 'hr';
    document.documentElement.classList.toggle('staff-schedule-hr-mode', hrMode);
    document.body?.classList.toggle('staff-schedule-hr-mode', hrMode);
}

function ensureStaffScheduleShell(options = {}) {
    const shell = typeof window !== 'undefined' ? window.StaffScheduleShell : null;
    if (!shell || typeof shell.ensure !== 'function') return null;
    const mode = staffScheduleMode(options);
    return shell.ensure({
        host: options.host,
        mode,
        includePulseNav: mode !== 'hr'
    });
}

function shouldAutoInitStaffSchedulePage() {
    return !!document.querySelector('[data-staff-schedule-shell="standalone"]');
}

// ==========================================
// STATE
// ==========================================

const StaffState = {
    weekStart: null,    // First date of the current visible schedule window
    rangeStart: null,   // First date of the current visible schedule range
    rangeEnd: null,     // Last date of the current visible schedule range
    rangeMode: 'rolling',
    rangeLoadState: 'idle',
    rangePending: null,
    rangeRetry: null,
    staff: [],
    schedule: {},       // { staffId_date: entry }
    freelanceReserveSchedule: {},
    scheduleLoadedRange: null,
    scheduleRawEntries: [], // raw rows for health duplicate/overlap checks
    shiftSubstitutionLabels: {},
    typicalPlans: {},    // { staffId: { professionKey, weekday?, weekend? } } — Г24 pale typical plan
    shiftTemplates: {},  // { professionKey: [{ id, name, start, end, weekdays }] } — Г13 «Кастомна зміна»
    attendance: {},      // { staffId_date: payroll-ready hr_time_records/staff_checkins row }
    attendanceSummary: null,
    attendanceUnavailable: false,
    staffingForecast: null,
    staffingForecastBookings: {}, // { date: booking[] } from /api/bookings/:date
    staffingForecastAvailable: false,
    managerAccountability: null,
    accountabilityDeptFilter: 'all',
    accountabilityManagerFilter: 'all',
    scheduleHistory: {}, // { staffId_date: audit entries }
    scheduleHistoryLoadSeq: 0,
    shiftPreferences: {}, // { staffId: preference[] }
    shiftPreferencesLoadSeq: 0,
    scheduleModalSessionSeq: 0,
    departments: {},
    displayGroups: [],
    scheduleCategoryContract: null,
    activeDept: 'all',
    searchQuery: '',
    expandedScheduleGroups: new Set(),
    healthFilter: 'all',
    workModeFilter: 'all',
    includeFreelance: false,
    editingCell: null,  // { staffId, date }
    hoursData: null,    // { staffId: { totalHours, workingDays, ... } }
    showHours: false,
    showLoadView: false,
    showLinkView: false,    // v39.1: account linking overlay
    viewMode: 'schedule',
    canViewSchedule: false,
    canManageSchedule: false,
    scheduleScope: null,
    scheduleEditableStaffIds: [],
    scheduleAccess: null,
    canExportSchedule: false,
    canViewStaff: false,
    canManageStaff: false,
    recoveryReadOnly: false,
    linkData: [],           // v39.1: link-status data
    linkStats: null,        // v39.1: { total, linked, unlinked, freelance }
    allUsers: [],           // v39.1: all users for linking
    professions: [],
    professionsLoadState: 'loading',
    focusedStaffId: null,
    focusScrollPending: false,
    self: null,
    initialSelfScrollPending: false,
    linkingStaffId: null,   // v39.1: staff being linked
    selectedUserId: null,   // v39.1: selected user in link modal
};

const STAFF_SCHEDULE_EXPANDED_GROUPS_STORAGE_KEY = 'pzp_staff_schedule_expanded_groups';

const DEPT_ICONS = {
    animators: 'drama',
    trampoline: 'activity',
    reception: 'bell',
    admin: 'briefcase',
    cafe: 'coffee',
    tech: 'wrench',
    cleaning: 'sparkles',
    security: 'shield'
};

const SCHEDULE_CRM_ICON_SVG = {
    activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/>',
    briefcase: '<path d="M10 6V5a2 2 0 0 1 2-2h0a2 2 0 0 1 2 2v1"/><rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 12h18"/><path d="M9 12v2h6v-2"/>',
    chef: '<path d="M6 13.9A4 4 0 0 1 7 6a5 5 0 0 1 10 0 4 4 0 0 1 1 7.9"/><path d="M6 14h12v6H6z"/><path d="M9 14v6"/><path d="M15 14v6"/>',
    clipboard: '<rect x="8" y="3" width="8" height="4" rx="1"/><path d="M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3"/><path d="M8 12h8"/><path d="M8 16h5"/>',
    coffee: '<path d="M4 8h12v7a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4Z"/><path d="M16 10h2a3 3 0 0 1 0 6h-2"/><path d="M7 3v2"/><path d="M11 3v2"/><path d="M15 3v2"/>',
    coins: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v5c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 11v5c0 1.7 3.1 3 7 3s7-1.3 7-3v-5"/>',
    crown: '<path d="m3 8 4 3 5-7 5 7 4-3-2 11H5Z"/><path d="M5 19h14"/>',
    drama: '<path d="M8 3c2 0 3.5 1 4 2.5C12.5 4 14 3 16 3c2.8 0 5 2.3 5 5.1 0 5.2-6 8.9-9 10.9C9 17 3 13.3 3 8.1 3 5.3 5.2 3 8 3Z"/><path d="M8 9h.01"/><path d="M16 9h.01"/><path d="M9 13c1.2.8 4.8.8 6 0"/>',
    pizza: '<path d="M15 11h.01"/><path d="M11 15h.01"/><path d="M16 16h.01"/><path d="M3 21 21 3a18 18 0 0 1-18 18Z"/><path d="M9 15a6 6 0 0 0 0-6"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="M9 12l2 2 4-5"/>',
    sparkles: '<path d="m12 3 1.7 4.3L18 9l-4.3 1.7L12 15l-1.7-4.3L6 9l4.3-1.7Z"/><path d="m5 16 .8 2.2L8 19l-2.2.8L5 22l-.8-2.2L2 19l2.2-.8Z"/><path d="m19 14 .6 1.4L21 16l-1.4.6L19 18l-.6-1.4L17 16l1.4-.6Z"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    utensils: '<path d="M4 3v8"/><path d="M8 3v8"/><path d="M4 7h4"/><path d="M6 11v10"/><path d="M17 3v18"/><path d="M17 3c2.2 1.3 3 3 3 5s-.8 3.7-3 5"/>',
    wrench: '<path d="M14.7 6.3a4 4 0 0 0-5 5L3 18v3h3l6.7-6.7a4 4 0 0 0 5-5l-2.5 2.5-2.3-2.3Z"/>'
};

function renderScheduleCrmIcon(iconKey, className = 'schedule-crm-icon') {
    const key = String(iconKey || '').trim().replace(/[^a-z0-9_-]/gi, '') || 'users';
    const path = SCHEDULE_CRM_ICON_SVG[key] || SCHEDULE_CRM_ICON_SVG.users;
    return `<span class="${escapeHtml(className)} schedule-crm-icon--${escapeHtml(key)}" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.15" stroke-linecap="round" stroke-linejoin="round" focusable="false">${path}</svg>
    </span>`;
}

const STAFF_SCHEDULE_STATUS_LABELS = {
    working: 'Робочий',
    dayoff: 'Вихідний',
    day_off: 'Вихідний',
    vacation: 'Відпустка',
    sick: 'Лікарняний',
    remote: 'Віддалено',
    unset: 'Не заповнено'
};

const STATUS_ICONS = {
    working: '●',
    dayoff: '○',
    day_off: '○',
    vacation: '✈',
    sick: '✚',
    remote: '◉',
    unset: '·'
};

const SCHEDULE_HEALTH_FILTERS = ['all', 'critical', 'warning', 'ok'];
const SCHEDULE_HEALTH_SEVERITY_RANK = { ok: 0, info: 1, warning: 2, critical: 3 };
const SCHEDULE_HEALTH_SCORE_PENALTY = { critical: 18, warning: 6, info: 2 };
const SCHEDULE_HEALTH_LABELS = {
    critical: 'Critical',
    warning: 'Warnings',
    info: 'Info',
    ok: 'OK'
};
const SCHEDULE_HEALTH_LONG_SHIFT_MINUTES = 12 * 60;
const SCHEDULE_HEALTH_LONG_DAY_MINUTES = 14 * 60;
const SCHEDULE_HEALTH_DEPARTMENT_MIN_WORKING = {
    animators: 1,
    trampoline: 1,
    reception: 1,
    cafe: 1,
    tech: 1,
    cleaning: 1
};
const SCHEDULE_HEALTH_MANAGER_ROLES = new Set(['manager', 'senior_manager', 'admin', 'vice_director', 'art_director']);
const MANAGER_ACCOUNTABILITY_ROLES = new Set(['manager', 'senior_manager', 'admin', 'vice_director', 'art_director']);
const MANAGER_ACCOUNTABILITY_UNAVAILABLE_METRICS = {
    lateReports: 'late_reports_source_missing',
    payrollDiscrepancies: 'payroll_reconciliation_source_missing',
    unapprovedShifts: 'shift_approval_source_missing',
    weeklyTrend: 'historical_accountability_snapshot_missing',
    lastActionDate: 'manager_action_log_source_missing'
};
const MANAGER_ACCOUNTABILITY_MAPPING_SOURCE = 'inferred_from_hr_role_type_same_department';

const SCHEDULE_ATTENDANCE_STATUSES = new Set(['planned', 'checked_in', 'late', 'absent', 'left_early', 'completed', 'manual_review', 'excused', 'open_past', 'on_break']);
const SCHEDULE_ATTENDANCE_LABELS = {
    planned: 'Очікується',
    checked_in: 'Прийшов',
    late: 'Запізнення',
    absent: 'Не вийшов',
    left_early: 'Ранній вихід',
    completed: 'Зміну закрито',
    manual_review: 'Перевірити відмітку',
    excused: 'Поважна причина',
    open_past: 'Зміну не закрито',
    on_break: 'На перерві',
    after_shift: 'Відмічено після зміни'
};
const SCHEDULE_ATTENDANCE_AFTER_SHIFT_STATUSES = new Set(['after_shift', 'after_shift_ok']);
const SCHEDULE_ATTENDANCE_EXCUSED_LABELS = {
    sick: 'Лікарняний',
    vacation: 'Відпустка'
};
const SCHEDULE_ATTENDANCE_LATE_GRACE_MINUTES = 5;
const SCHEDULE_ATTENDANCE_UNDO_SECONDS = 8;
const SCHEDULE_ATTENDANCE_CHANGED_EVENT = 'hr-attendance:changed';

const STAFFING_FORECAST_DEPARTMENTS = ['animators', 'trampoline', 'reception', 'managers', 'tech', 'cafe', 'cleaning'];
const STAFFING_FORECAST_LABELS = {
    animators: 'Аніматори',
    trampoline: 'Батутисти',
    reception: 'Рецепшен',
    managers: 'Менеджери',
    tech: 'Тех/охорона',
    cafe: 'Кафе',
    cleaning: 'Клінінг'
};
const STAFFING_FORECAST_RULES = {
    emptyDay: '0 staff unless active bookings exist',
    animators: '1 per active event, +1 per 12 expected children, respect booking.hosts/secondAnimator',
    trampoline: '1 when booking category/room/program mentions trampoline/batut, +1 per 18 expected children',
    reception: '1 for any active day, +1 when day has 5+ bookings or 3+ peak-time bookings',
    managers: '1 for any active day, +1 when 6+ bookings or 60+ expected guests',
    tech: '1 for any active day, +1 for weekend/evening/high-volume days',
    cafe: '1 when banquet/menu/kitchen/cafe demand exists, +1 for 30+ expected guests',
    cleaning: '1 for any active day, +1 for 5+ bookings or 40+ expected guests'
};
const STAFFING_FORECAST_PEAK_START_MINUTES = 15 * 60;
const STAFFING_FORECAST_PEAK_END_MINUTES = 20 * 60;
const STAFFING_FORECAST_TECH_EVENING_MINUTES = 18 * 60;

// Defensive presentation fallback. The backend schedule category contract overrides it.
const DEPT_SUB_GROUPS = {
    animators: [
        { id: 'animators', key: 'animator,host', label: 'Аніматори', icon: 'drama' }
    ],
    trampoline: [
        { id: 'trampoline', key: 'trampoline_instructor,senior_instructor,instructor,senior_trampoline', label: 'Батутисти', icon: 'activity' }
    ],
    reception: [
        { id: 'reception', key: 'reception', label: 'Рецепція', icon: 'bell' },
        { id: 'managers', key: 'manager,senior_manager', label: 'Менеджери', icon: 'briefcase' }
    ],
    admin: [
        { id: 'leadership', key: 'director,vice_director,deputy_director,art_director,top_manager', label: 'Керівники', icon: 'crown' },
        { id: 'administrators', key: 'admin,administrator', label: 'Адміністратори', icon: 'clipboard' },
        { id: 'accountants', key: 'accountant', label: 'Бухгалтери', icon: 'coins' },
        { id: 'hr', key: 'hr', label: 'HR', icon: 'users' }
    ],
    cafe: [
        { id: 'kitchen', key: 'cook,head_cook,head_chef', label: 'Кухня', icon: 'chef' },
        { id: 'pizzaiolo', key: 'pizzaiolo', label: 'Кухар піци', icon: 'pizza' },
        { id: 'barista', key: 'barista,bartender', label: 'Бариста', icon: 'coffee' },
        { id: 'waiters', key: 'waiter', label: 'Офіціанти', icon: 'utensils' },
        { id: 'dishwash', key: 'dishwasher,dishwash', label: 'Мийка', icon: 'sparkles' },
        { id: 'pastry', key: 'pastry_chef,confectioner,pastry_assistant,head_pastry,pastry_team,pastry_wash', label: 'Кондитерський цех', icon: 'chef' }
    ],
    tech: [
        { id: 'security', key: 'security', label: 'Охорона', icon: 'shield' },
        { id: 'technical_service', key: 'maintenance,technical_director,tech_director,technician,tech,it_specialist,facilities', label: 'Технічна служба', icon: 'wrench' }
    ],
    cleaning: [
        { id: 'cleaners', key: 'cleaner,cleaning', label: 'Прибиральники', icon: 'sparkles' },
        { id: 'wardrobe', key: 'wardrobe', label: 'Гардероб', icon: 'briefcase' }
    ]
};

const SCHEDULE_OTHER_SUB_GROUP = Object.freeze({
    id: 'other',
    key: '',
    professionKeys: Object.freeze([]),
    label: 'Інші',
    icon: 'users'
});

const STAFF_ROLE_OPTIONS = [
    { value: 'animator', label: 'Аніматор' },
    { value: 'trampoline_instructor', label: 'Інструктор батутів' },
    { value: 'senior_instructor', label: 'Адміністратор ігрових зон' },
    { value: 'admin', label: 'Адміністратор' },
    { value: 'reception', label: 'Рецепція' },
    { value: 'manager', label: 'Менеджер' },
    { value: 'senior_manager', label: 'Старший менеджер' },
    { value: 'hr', label: 'HR' },
    { value: 'barista', label: 'Бариста' },
    { value: 'cook', label: 'Кухар' },
    { value: 'pizzaiolo', label: 'Кухар піци' },
    { value: 'waiter', label: 'Офіціант' },
    { value: 'pastry_chef', label: 'Шеф-кондитер' },
    { value: 'confectioner', label: 'Кондитер' },
    { value: 'pastry_assistant', label: 'Помічник кондитера' },
    { value: 'dishwasher', label: 'Мийка' },
    { value: 'cleaner', label: 'Прибиральник' },
    { value: 'wardrobe', label: 'Гардероб' },
    { value: 'security', label: 'Охорона' },
    { value: 'maintenance', label: 'Технічний директор' },
    { value: 'it_specialist', label: 'IT / техпідтримка' }
];

function normalizeProfessionKey(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '_')
        .replace(/[^a-z0-9_:-]/g, '')
        .slice(0, 64);
}

function departmentSubGroupRoleKeys(subGroup = {}) {
    const source = Array.isArray(subGroup.professionKeys)
        ? subGroup.professionKeys
        : String(subGroup.key || '').split(',');
    return source.map(normalizeProfessionKey).filter(Boolean);
}

function departmentSubGroupDepartmentKeys(subGroup = {}) {
    return String(subGroup.departments || subGroup.department || '')
        .split(',')
        .map(value => String(value || '').trim())
        .filter(Boolean);
}

function shouldRenderDepartmentSubGroups(deptStaff = [], subGroups = null) {
    return Array.isArray(subGroups) && subGroups.length > 0 && Array.isArray(deptStaff) && deptStaff.length > 0;
}

function normalizeScheduleStatus(value) {
    const status = String(value || '').trim().toLowerCase();
    if (!status) return 'unset';
    if (status === 'day_off') return 'dayoff';
    return STAFF_SCHEDULE_STATUS_LABELS[status] ? status : status;
}

function parseProfessionArray(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return [];
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
        try {
            const parsed = JSON.parse(trimmed);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    return trimmed.split(/[\n,;]+/).map(item => item.trim()).filter(Boolean);
}

function staffSecondaryProfessions(staff = {}) {
    const primary = normalizeProfessionKey(staff.role_type);
    const seen = new Set([primary].filter(Boolean));
    return parseProfessionArray(staff.secondary_professions || staff.secondaryProfessions)
        .map(normalizeProfessionKey)
        .filter(key => key && !seen.has(key) && seen.add(key));
}

function staffProfessionKeys(staff = {}) {
    const seen = new Set();
    return [staff.role_type || staff.roleType, ...staffSecondaryProfessions(staff)]
        .map(normalizeProfessionKey)
        .filter(key => key && !seen.has(key) && seen.add(key));
}

function normalizeScheduleStaffId(value) {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function uniqueScheduleStaffById(staffList = []) {
    const seen = new Set();
    const unique = [];
    for (const staff of (Array.isArray(staffList) ? staffList : [])) {
        const id = normalizeScheduleStaffId(staff?.id);
        if (id === null || seen.has(id)) continue;
        seen.add(id);
        unique.push(staff);
    }
    return unique;
}

function professionLabel(key) {
    const normalized = normalizeProfessionKey(key);
    const profession = StaffState.professions.find(item => normalizeProfessionKey(item.key) === normalized);
    const option = STAFF_ROLE_OPTIONS.find(item => item.value === normalized);
    if (normalized === 'pizzaiolo' && ['піцайоло', 'піцейола', 'pizzaiolo'].includes(String(profession?.title || '').trim().toLowerCase())) {
        return option.label;
    }
    if (profession?.title) return profession.title;
    return option?.label || normalized;
}

function staffCardRoleSummary(staff = {}) {
    const primary = staff.role_type ? professionLabel(staff.role_type) : '';
    const secondary = staffSecondaryProfessions(staff)
        .map(professionLabel)
        .filter(Boolean)
        .slice(0, 2);
    const role = primary || staff.position || '';
    return secondary.length ? `${role} + ${secondary.join(', ')}` : role;
}

function renderStaffCardAvatar(staff = {}, initials = '', fallbackColor = '#6366F1') {
    const photoUrl = String(staff.profile_avatar_url || staff.photo_url || staff.photoUrl || '').trim();
    const avatar = renderPersonAvatar(photoUrl, staff.name || initials);
    return `<div class="emp-avatar${photoUrl ? ' emp-avatar-photo' : ''}" style="background:${escapeHtml(fallbackColor)}">${avatar}</div>`;
}

function staffCardTrainingReadiness(staff = {}) {
    const readiness = staff.training_readiness || staff.trainingReadiness;
    if (!readiness || typeof readiness !== 'object') {
        return { hasData: false, total: 0, completed: 0, percent: 0 };
    }
    const rawTotal = Number(readiness.total);
    const rawCompleted = Number(readiness.completed);
    const total = Number.isFinite(rawTotal) ? Math.max(0, rawTotal) : 0;
    const completed = Number.isFinite(rawCompleted) ? Math.max(0, rawCompleted) : 0;
    const rawPercent = Number(readiness.percent);
    const percent = total
        ? Math.max(0, Math.min(100, Number.isFinite(rawPercent) ? rawPercent : Math.round((completed / total) * 100)))
        : 0;
    return { hasData: true, total, completed, percent };
}

function renderStaffCardReadinessBadge(staff = {}) {
    const readiness = staffCardTrainingReadiness(staff);
    if (!readiness.hasData || !readiness.total) {
        const title = readiness.hasData
            ? 'Готовність: немає достовірних даних — чеклісти навчання не налаштовані'
            : 'Готовність: немає даних';
        return `<span class="staff-card-badge neutral" data-staff-readiness-state="unknown" title="${escapeHtml(title)}">Немає даних</span>`;
    }
    const state = readiness.percent >= 85 ? 'ok' : (readiness.percent >= 45 ? 'neutral' : 'warn');
    const readinessState = readiness.percent >= 85 ? 'ready' : (readiness.percent >= 45 ? 'partial' : 'low');
    const title = `Готовність навчання: ${readiness.completed}/${readiness.total}`;
    return `<span class="staff-card-badge ${state}" data-staff-readiness-state="${readinessState}" title="${escapeHtml(title)}">${readiness.percent}%</span>`;
}

function renderStaffCardBadges(staff = {}) {
    const accountBadge = staff.has_account
        ? '<span class="staff-card-badge ok" title="CRM акаунт: є">CRM</span>'
        : '<span class="staff-card-badge warn" title="CRM акаунт: не привʼязано">CRM</span>';
    const faceBadge = staff.has_face_descriptor
        ? '<span class="staff-card-badge ok" title="Фото для камери: є">📸</span>'
        : '<span class="staff-card-badge warn" title="Фото для камери: немає">📸</span>';
    const pool = String(staff.hr_pool_status || '').trim();
    const poolBadge = pool && pool !== 'core'
        ? `<span class="staff-card-badge neutral" title="HR пул: ${escapeHtml(pool)}">${escapeHtml(pool)}</span>`
        : '';
    const freelanceBadge = staff.is_freelance
        ? '<span class="staff-card-badge neutral freelance" title="Старий фріланс-слот">Слот</span>'
        : '';
    return `${accountBadge}${faceBadge}${renderStaffCardReadinessBadge(staff)}${poolBadge}${freelanceBadge}`;
}

function staffProfessionOptions(staff = {}, current = '') {
    const selected = normalizeProfessionKey(current);
    const seen = new Set();
    const keys = [staff.role_type, ...staffSecondaryProfessions(staff), selected]
        .map(normalizeProfessionKey)
        .filter(key => key && !seen.has(key) && seen.add(key));
    return keys.map(key => ({
        value: key,
        label: professionLabel(key),
        selected: selected ? key === selected : key === normalizeProfessionKey(staff.role_type)
    }));
}

function staffHasProfession(staff = {}, key = '') {
    const normalized = normalizeProfessionKey(key);
    if (!normalized) return false;
    return normalizeProfessionKey(staff.role_type) === normalized
        || staffSecondaryProfessions(staff).includes(normalized);
}

function scheduleStaffDisplayName(staff = {}) {
    return String(staff.display_name || staff.displayName || staff.name || '').trim() || 'Співробітник';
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
    if (value instanceof Date) return formatDateStr(value);
    const match = String(value).match(/^\d{4}-\d{2}-\d{2}/);
    return match ? match[0] : '';
}

function staffPoolStatusForSchedule(staff = {}) {
    return String(staff.hr_pool_status || staff.hrPoolStatus || 'core').trim().toLowerCase() || 'core';
}

function isScheduleableStaffForUi(staff = {}, date = '') {
    if (!staff) return false;
    if (!staffUiBoolean(staff.is_active ?? staff.isActive, true)) return false;
    if (staffPoolStatusForSchedule(staff) !== 'core') return false;
    if (staffUiBoolean(staff.is_freelance ?? staff.isFreelance, false)) return false;
    // Г29: «Показувати в графіку» off in the person card hides the row and its counts.
    if (!staffUiBoolean(staff.show_in_schedule ?? staff.showInSchedule, true)) return false;
    const targetDate = staffUiDate(date) || todayStr();
    const terminationDate = staffUiDate(staff.termination_date || staff.terminationDate);
    if (terminationDate && targetDate && terminationDate <= targetDate) return false;
    return true;
}

function scheduleableStaffForUi(staffList = [], date = '') {
    return uniqueScheduleStaffById(
        (Array.isArray(staffList) ? staffList : [])
            .filter(staff => isScheduleableStaffForUi(staff, date))
    );
}

function scheduleableStaffErrorMessage(result = {}, fallback = 'Помилка збереження') {
    const code = String(result?.code || '').trim();
    if (code === 'STAFF_INACTIVE') return 'Працівник неактивний і не може бути доданий в активний графік.';
    if (code === 'STAFF_BLACKLISTED') return 'Працівник у чорному списку і не може бути доданий в активний графік.';
    if (code === 'STAFF_NOT_CORE_POOL') return 'Працівник не в основній команді і не може бути доданий в активний графік.';
    if (code === 'STAFF_FREELANCE_NOT_ALLOWED') return 'Для нового виходу виберіть активну картку працівника. Старий фріланс-слот доступний в історії.';
    if (code === 'STAFF_TERMINATED') return 'Працівник звільнений на дату цієї зміни.';
    if (code === 'STAFF_NOT_SCHEDULEABLE') return 'Працівник не доступний для активного графіка на цю дату.';
    if (code === 'FREELANCE_PLAN_IN_USE') return 'У плані дня є фріланс, а працівник уже відмітив прихід. Фактичні години уточнюються в табелі HR.';
    if (code === 'HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION') return STAFF_SCHEDULE_PLAN_ERROR_MESSAGES.HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION;
    if (code === 'HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT') return STAFF_SCHEDULE_PLAN_ERROR_MESSAGES.HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT;
    return result?.error || fallback;
}

function isReplacementEntry(entry = {}) {
    return Boolean(entry?.original_staff_id);
}

function scheduleEntryKey(entry = {}) {
    if (!entry?.staff_id || !entry?.date) return '';
    return `${entry.staff_id}_${entry.date}`;
}

const STAFF_FULL_SHIFT_MINUTES = 8 * 60;
const STAFF_WEEKEND_FULL_SHIFT_MINUTES = 10 * 60;

function scheduleTimeToMinutes(value) {
    const match = String(value || '').match(/^(\d{1,2}):(\d{2})/);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
        return null;
    }
    return hours * 60 + minutes;
}

const STAFF_SCHEDULE_MAX_SEGMENTS = 12;
let staffScheduleSegmentClientSeq = 0;

function normalizeSchedulePlanTime(value) {
    const minutes = scheduleTimeToMinutes(value);
    if (minutes === null) return '';
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function normalizeSchedulePlanTimeInput(input) {
    const value = input?.value.trim() || '';
    if (!input?.hasAttribute('data-plan-time')) return normalizeSchedulePlanTime(value);
    const match = value.match(/^(\d{1,2}):?(\d{2})$/);
    return match ? normalizeSchedulePlanTime(match[1] + ':' + match[2]) : '';
}

function schedulePlanDefaultDate(scope, options = {}) {
    const explicitDate = staffUiDate(options.date || options.shiftDate || options.shift_date || options.scheduleDate || options.schedule_date);
    if (explicitDate) return explicitDate;
    if (scope === 'schedule') return staffUiDate(StaffState.editingCell?.date);
    if (scope === 'fill') {
        const selectedDays = new Set(Array.from(document.querySelectorAll('#fillDaysRow input[type=checkbox]:checked'))
            .map(checkbox => Number(checkbox.value))
            .filter(Number.isInteger));
        const date = getScheduleDates().find(item => !selectedDays.size || selectedDays.has(item.getDay()));
        return date ? formatDateStr(date) : '';
    }
    return '';
}

function schedulePlanDefaultPreferences(scope) {
    if (scope === 'schedule') {
        const staffId = Number(StaffState.editingCell?.staffId);
        const preferences = StaffState.shiftPreferences[staffId];
        return Array.isArray(preferences) ? preferences : [];
    }
    if (scope === 'fill') {
        const selected = document.getElementById('fillStaffSelect')?.value || '';
        const staffId = selected === 'all' ? null : normalizeScheduleStaffId(selected);
        const preferences = staffId ? StaffState.shiftPreferences[staffId] : null;
        return Array.isArray(preferences) ? preferences : [];
    }
    return [];
}

function scheduleShiftPreferencesForProfession(preferences = [], professionKey = '') {
    const normalizedProfession = normalizeProfessionKey(professionKey);
    if (!normalizedProfession) return [];
    const savedByDayType = new Map((Array.isArray(preferences) ? preferences : [])
        .map(normalizeScheduleShiftPreference)
        .filter(row => row && row.professionKey === normalizedProfession)
        .map(row => [row.dayType, row]));
    return SCHEDULE_SHIFT_PREFERENCE_DAY_TYPES.map(dayType => (
        savedByDayType.get(dayType) || fallbackScheduleShiftPreference(normalizedProfession, dayType)
    ));
}

function scheduleShiftPreferenceForProfessionDate(preferences = [], professionKey = '', date = '') {
    const dayType = scheduleShiftPreferenceDayType(date);
    return scheduleShiftPreferencesForProfession(preferences, professionKey)
        .find(row => row.dayType === dayType)
        || fallbackScheduleShiftPreference(professionKey, dayType);
}

function schedulePlanDefaultSegmentTimes(scope, professionKey = '', options = {}) {
    const date = schedulePlanDefaultDate(scope, options);
    const preferences = Array.isArray(options.preferences)
        ? options.preferences
        : schedulePlanDefaultPreferences(scope);
    const preference = scheduleShiftPreferenceForProfessionDate(preferences, professionKey, date);
    return {
        shiftStart: preference.startTime || '11:00',
        shiftEnd: preference.endTime || '20:00'
    };
}

function scheduleSegmentDurationMinutes(shiftStart, shiftEnd) {
    const start = scheduleTimeToMinutes(shiftStart);
    const rawEnd = scheduleTimeToMinutes(shiftEnd);
    if (start === null || rawEnd === null) return null;
    if (start === rawEnd) return 0;
    return (rawEnd <= start ? rawEnd + (24 * 60) : rawEnd) - start;
}

function scheduleSegmentClientKey(segment = {}) {
    const existing = String(segment.clientKey || '').trim();
    if (existing) return existing;
    staffScheduleSegmentClientSeq += 1;
    return `segment-${staffScheduleSegmentClientSeq}`;
}

function normalizeScheduleSegmentForUi(segment = {}, fallbackProfessionKey = '', options = {}) {
    const additionalRoleSource = Array.isArray(segment.additionalRoles)
        ? segment.additionalRoles
        : (Array.isArray(segment.additional_roles) ? segment.additional_roles : []);
    const additionalRoles = additionalRoleSource.map(role => ({
        professionKey: normalizeProfessionKey(role.professionKey || role.profession_key),
        compensationMode: String(role.compensationMode || role.compensation_mode || 'unpaid'),
        payMultiplier: role.payMultiplier ?? role.pay_multiplier ?? null,
        policyVersion: role.policyVersion || role.policy_version || null,
        intervalStart: normalizeSchedulePlanTime(role.intervalStart || role.interval_start),
        intervalEnd: normalizeSchedulePlanTime(role.intervalEnd || role.interval_end),
        breakPeriod: role.breakPeriod || '',
        periodChoice: role.periodChoice || ''
    })).filter(role => role.professionKey);
    const additionalSource = segment.additionalProfessionKeys || segment.additional_profession_keys || [];
    const additionalProfessionKeys = parseProfessionArray(additionalSource)
        .map(normalizeProfessionKey)
        .filter(Boolean);
    additionalRoles.forEach(role => additionalProfessionKeys.push(role.professionKey));
    const professionKey = normalizeProfessionKey(segment.professionKey || segment.profession_key || fallbackProfessionKey);
    const defaultTimes = schedulePlanDefaultSegmentTimes(options.scope, professionKey, {
        ...options,
        date: options.date || segment.date || segment.shift_date || segment.schedule_date
    });
    return {
        id: segment.id ?? null,
        clientKey: scheduleSegmentClientKey(segment),
        professionKey,
        workMode: (segment.workMode ?? segment.work_mode) === 'freelance' ? 'freelance' : 'regular',
        shiftStart: options.keepEmptyTimes && segment.shiftStart === '' ? '' : normalizeSchedulePlanTime(segment.shiftStart || segment.shift_start || segment.planned_start) || defaultTimes.shiftStart,
        shiftEnd: options.keepEmptyTimes && segment.shiftEnd === '' ? '' : normalizeSchedulePlanTime(segment.shiftEnd || segment.shift_end || segment.planned_end) || defaultTimes.shiftEnd,
        startDayOffset: segment.startDayOffset ?? segment.start_day_offset ?? undefined,
        endDayOffset: segment.endDayOffset ?? segment.end_day_offset ?? undefined,
        breakMinutes: Math.max(0, Number.parseInt(segment.breakMinutes ?? segment.break_minutes ?? 0, 10) || 0),
        note: String(segment.note ?? segment.notes ?? '').trim(),
        shiftTemplateId: scheduleSegmentTemplateRef(segment.shiftTemplateId ?? segment.shift_template_id),
        additionalRoles,
        additionalProfessionKeys: [...new Set(additionalProfessionKeys)]
    };
}

function sortScheduleSegmentsForUi(segments = [], fallbackProfessionKey = '', options = {}) {
    return segments
        .map((segment, inputIndex) => {
            const normalized = normalizeScheduleSegmentForUi(segment, fallbackProfessionKey, options);
            const bounds = scheduleSegmentAbsoluteBounds(normalized);
            return {
                segment: normalized,
                inputIndex,
                startMinutes: bounds?.start ?? Number.MAX_SAFE_INTEGER,
                endMinutes: bounds?.end ?? Number.MAX_SAFE_INTEGER
            };
        })
        .sort((left, right) => left.startMinutes - right.startMinutes
            || left.endMinutes - right.endMinutes
            || String(left.segment.professionKey).localeCompare(String(right.segment.professionKey), 'en')
            || left.inputIndex - right.inputIndex)
        .map(item => item.segment);
}

function scheduleEntrySegmentsForUi(entry = null, fallbackProfessionKey = '') {
    const rawSegments = Array.isArray(entry?.segments) ? entry.segments : [];
    const entryDate = entry?.date || entry?.shift_date || entry?.schedule_date;
    if (rawSegments.length) {
        return sortScheduleSegmentsForUi(rawSegments, fallbackProfessionKey, { date: entryDate });
    }
    if (entry && ['working', 'remote'].includes(normalizeScheduleStatus(entry.status)) && entry.shift_start && entry.shift_end) {
        return [normalizeScheduleSegmentForUi({
            professionKey: entry.primary_profession_key || entry.primaryProfessionKey || entry.profession_key || fallbackProfessionKey,
            shiftStart: entry.shift_start,
            shiftEnd: entry.shift_end,
            breakMinutes: entry.break_minutes || 0
        }, fallbackProfessionKey, { date: entryDate })];
    }
    return [];
}


function formatScheduleMinutes(minutes) {
    const safeMinutes = Math.max(0, Number(minutes || 0));
    const hours = Math.floor(safeMinutes / 60);
    const remainder = safeMinutes % 60;
    return remainder ? `${hours} год ${remainder} хв` : `${hours} год`;
}

function formatShiftLoadRatio(value) {
    if (!Number.isFinite(value) || value <= 0) return '';
    return String(Math.round(value * 100) / 100).replace(/\.0$/, '');
}

function scheduleShiftLoadDate(value) {
    if (value instanceof Date && Number.isFinite(value.getTime())) return value;
    const raw = String(value || '').trim();
    if (!raw) return null;
    const date = new Date(raw.length === 10 ? `${raw}T00:00:00` : raw);
    return Number.isFinite(date.getTime()) ? date : null;
}

function scheduleShiftLoadFullShiftMinutes(entry = {}) {
    const date = scheduleShiftLoadDate(entry.date || entry.shift_date || entry.schedule_date);
    if (date && [0, 6].includes(date.getDay())) return STAFF_WEEKEND_FULL_SHIFT_MINUTES;
    return STAFF_FULL_SHIFT_MINUTES;
}

function scheduleShiftLoadMeta(entry = {}) {
    const status = normalizeScheduleStatus(entry.status);
    if (!['working', 'remote'].includes(status)) return { bucket: '', className: '', label: '', minutes: 0, ratio: null };
    const explicitPlannedMinutes = Number(entry.planned_minutes ?? entry.plannedMinutes);
    let minutes = Number.isFinite(explicitPlannedMinutes) && explicitPlannedMinutes >= 0
        ? explicitPlannedMinutes
        : null;
    if (minutes === null) {
        const start = scheduleTimeToMinutes(entry.shift_start);
        const end = scheduleTimeToMinutes(entry.shift_end);
        if (start === null || end === null) return { bucket: '', className: '', label: '', minutes: 0, ratio: null };
        minutes = end - start;
        if (minutes <= 0) minutes += 24 * 60;
    }
    if (minutes <= 0) return { bucket: '', className: '', label: '', minutes: 0, ratio: null };
    const exactRatio = minutes / scheduleShiftLoadFullShiftMinutes(entry);
    const roundedRatio = Math.max(0.25, Math.round(exactRatio * 4) / 4);
    let bucket = 'full';
    if (roundedRatio <= 0.25) bucket = 'quarter';
    else if (roundedRatio <= 0.5) bucket = 'half';
    else if (roundedRatio <= 0.75) bucket = 'three-quarter';
    else if (roundedRatio <= 1) bucket = 'full';
    else if (roundedRatio <= 1.25) bucket = 'long';
    else bucket = 'extra-long';
    const label = formatShiftLoadRatio(roundedRatio);
    return {
        bucket,
        className: `shift-load-${bucket}`,
        label,
        minutes,
        ratio: roundedRatio,
        showBadge: bucket !== 'full'
    };
}

function scheduleReplacementCandidates(staffId) {
    return uniqueScheduleStaffById(StaffState.staff).filter(person =>
        Number(person.id) !== Number(staffId) && canManageStaffScheduleRecord(person.id));
}

function scheduleShiftDateLabel(date, dayOffset = 0) {
    const parsed = parseScheduleDateInput(date);
    if (!parsed || !dayOffset) return '';
    const next = shiftScheduleDate(parsed, dayOffset);
    return STAFF_SCHEDULE_DAYS_UK[next.getDay()].toLowerCase();
}

function scheduleSegmentEndsNextDay(segment = {}) {
    const bounds = scheduleSegmentAbsoluteBounds(segment);
    return Boolean(bounds && bounds.end > 1440 && !(segment.startDayOffset === 1));
}

// Night shifts that started yesterday and still run this morning («з нічної до 06:00»).
function scheduleOvernightCarry(staffId, date) {
    const parsed = parseScheduleDateInput(date);
    if (!parsed) return null;
    const previous = formatDateStr(shiftScheduleDate(parsed, -1));
    const entry = StaffState.schedule?.[`${staffId}_${previous}`];
    if (!entry || !['working', 'remote'].includes(normalizeScheduleStatus(entry.status))) return null;
    const segment = scheduleEntrySegmentsForUi(entry, entry.profession_key)
        .filter(scheduleSegmentEndsNextDay)
        .at(-1);
    if (!segment) return null;
    return { end: segment.shiftEnd, label: `з нічної до ${segment.shiftEnd}`, segment };
}

function scheduleSegmentPlanLabel(segment, date = '') {
    const nextDay = scheduleSegmentEndsNextDay(segment) ? scheduleShiftDateLabel(date, 1) : '';
    return `${segment.shiftStart}–${segment.shiftEnd}${nextDay ? ` (до ${nextDay} ${segment.shiftEnd})` : ''}`;
}

function scheduleSegmentGaps(segments = []) {
    const gaps = [];
    for (let index = 1; index < segments.length; index += 1) {
        const previous = scheduleSegmentAbsoluteBounds(segments[index - 1]);
        const next = scheduleSegmentAbsoluteBounds(segments[index]);
        if (previous && next && next.start > previous.end) {
            gaps.push({ index, start: segments[index - 1].shiftEnd, end: segments[index].shiftStart });
        }
    }
    return gaps;
}

// What fills the time between two blocks of a row: the day's other work by name, or a real pause.
function scheduleGapParts(previous, next, daySegments = []) {
    const from = scheduleSegmentAbsoluteBounds(previous)?.end;
    const to = scheduleSegmentAbsoluteBounds(next)?.start;
    if (!(from < to)) return [];
    const range = (start, end) => scheduleShortTimeRange(scheduleMinutesToTime(start), scheduleMinutesToTime(end));
    const covered = daySegments.map(segment => ({ segment, bounds: scheduleSegmentAbsoluteBounds(segment) }))
        .filter(item => item.bounds && item.bounds.start < to && item.bounds.end > from)
        .sort((left, right) => left.bounds.start - right.bounds.start);
    const parts = [];
    let cursor = from;
    for (const { segment, bounds } of covered) {
        const start = Math.max(cursor, bounds.start);
        const end = Math.min(to, bounds.end);
        if (end <= start) continue;
        if (start > cursor) parts.push(`пауза ${range(cursor, start)}`);
        parts.push(`${professionLabel(segment.professionKey)} ${range(start, end)}`);
        cursor = end;
    }
    if (cursor < to) parts.push(`пауза ${range(cursor, to)}`);
    return parts;
}

function scheduleEntryTitle(emp, date, entry, shiftStart, shiftEnd, dayEntry = null) {
    const parts = [`${scheduleStaffDisplayName(emp) || emp.name} · ${date}`];
    const segments = scheduleEntrySegmentsForUi(entry, entry?.profession_key || emp.role_type);
    if (segments.length) {
        const gaps = scheduleSegmentGaps(segments);
        segments.forEach((segment, index) => {
            const gap = gaps.find(item => item.index === index);
            if (gap) parts.push(...scheduleGapParts(segments[index - 1], segment, scheduleEntrySegmentsForUi(dayEntry, emp.role_type))
                .map(part => part[0].toUpperCase() + part.slice(1)));
            const additional = segment.additionalProfessionKeys.length
                ? ` + ${segment.additionalProfessionKeys.map(professionLabel).join(', ')}`
                : '';
            const workMode = segment.workMode === 'freelance' ? ' · Фріланс' : '';
            const prefix = segments.length > 1 ? `Блок ${index + 1}: ` : '';
            parts.push(`${prefix}${scheduleSegmentPlanLabel(segment, date)} ${professionLabel(segment.professionKey)}${additional}${workMode}`);
        });
        parts.push(`Оплачувано: ${formatScheduleMinutes(entry?.planned_minutes ?? entry?.plannedMinutes ?? schedulePlanMetrics(segments).plannedMinutes)}`);
    } else if (shiftStart && shiftEnd) {
        parts.push(`${String(shiftStart).slice(0, 5)}–${String(shiftEnd).slice(0, 5)}`);
    }
    const loadMeta = scheduleShiftLoadMeta({ ...entry, date, shift_start: shiftStart, shift_end: shiftEnd });
    if (loadMeta.label && loadMeta.showBadge) parts.push(`Навантаження ${loadMeta.label}×`);
    if (isReplacementEntry(entry)) {
        parts.push(`Заміна за: ${entry.original_staff_name || 'працівника'}`);
        if (entry.replacement_reason) parts.push(`Причина: ${entry.replacement_reason}`);
    }
    if (entry?.note) parts.push(`Примітка: ${entry.note}`);
    return parts.join('\n');
}

function scheduleCellAriaLabel(emp, date, entry, status, shiftStart, shiftEnd, attendanceDetails = {}, healthIssues = [], substitutionLabels = [], overnightCarry = null, dayEntry = null) {
    const employeeName = String(emp.display_name || emp.name || '').trim() || 'Співробітник';
    const statusLabel = status === 'unset'
        ? 'Не заповнено'
        : (STAFF_SCHEDULE_STATUS_LABELS[status] || status);
    const parts = [
        `Графік: ${employeeName}`,
        `дата ${date}`,
        `статус ${statusLabel}`
    ];
    if (overnightCarry) parts.push(overnightCarry.label);
    const segments = scheduleEntrySegmentsForUi(entry, entry?.profession_key || emp.role_type);
    if (segments.length) {
        const gaps = scheduleSegmentGaps(segments);
        segments.forEach((segment, index) => {
            const gap = gaps.find(item => item.index === index);
            if (gap) parts.push(...scheduleGapParts(segments[index - 1], segment, scheduleEntrySegmentsForUi(dayEntry, emp.role_type)));
            const additionalRoles = segment.additionalProfessionKeys
                .map(professionLabel)
                .filter(Boolean);
            const roleLabel = [professionLabel(segment.professionKey), ...additionalRoles].filter(Boolean).join(', додатково ');
            const freelance = segment.workMode === 'freelance' ? ', фріланс' : '';
            parts.push(`блок ${index + 1}: ${scheduleSegmentPlanLabel(segment, date)}, ${roleLabel}${freelance}`);
        });
    } else if (shiftStart && shiftEnd) {
        parts.push(`час ${String(shiftStart).slice(0, 5)}–${String(shiftEnd).slice(0, 5)}`);
    }
    if (isReplacementEntry(entry)) {
        parts.push(`заміна за ${entry.original_staff_name || 'співробітника'}`);
    }
    if (entry?.note) parts.push(`примітка: ${entry.note}`);
    if (attendanceDetails.status && attendanceDetails.text) {
        parts.push(`відмітка: ${attendanceDetails.text}`);
    }
    parts.push(...substitutionLabels);
    const healthSummary = scheduleHealthIssueSummary(healthIssues);
    if (healthSummary) parts.push(healthSummary);
    parts.push(canManageStaffScheduleRecord(emp.id) ? 'Enter або пробіл відкриває редагування' : 'Enter або пробіл відкриває перегляд');
    return parts.join('. ');
}

function scheduleCompactSegmentTime(value) {
    const normalized = normalizeSchedulePlanTime(value);
    if (!normalized) return '';
    return normalized.endsWith(':00') ? normalized.slice(0, 2) : normalized;
}

// Г12: «11–20» only when BOTH ends are whole hours; if either end has minutes both ends are written as ГГ:ХХ.
function scheduleCompactTimePair(start, end) {
    const from = normalizeSchedulePlanTime(start);
    const to = normalizeSchedulePlanTime(end);
    if (!from || !to) return [from ? scheduleCompactSegmentTime(from) : '', to ? scheduleCompactSegmentTime(to) : ''];
    const wholeHours = from.endsWith(':00') && to.endsWith(':00');
    return wholeHours ? [from.slice(0, 2), to.slice(0, 2)] : [from, to];
}

function scheduleShortTimeRange(start, end) {
    const [from, to] = scheduleCompactTimePair(start, end);
    return from && to ? `${from}–${to}` : `${start || '…'}–${end || '…'}`;
}

// Segment label for people: short hours plus the «+1 день» markers of overnight blocks.
function scheduleSegmentShortLabel(segment) {
    const nextDay = ' (+1 день)';
    const [from, to] = scheduleCompactTimePair(segment.shiftStart, segment.shiftEnd);
    return `${from || segment.shiftStart}${segment.startDayOffset === 1 ? nextDay : ''}–${to || segment.shiftEnd}${segment.endDayOffset === 1 ? nextDay : ''}`;
}

function renderScheduleCellSegments(entry, fallbackProfessionKey, sectionProfessionKey, fullRange = false, date = '', dayEntry = null) {
    const segments = scheduleEntrySegmentsForUi(entry, fallbackProfessionKey);
    if (!segments.length) return '';
    const freelanceMarkHtml = '<abbr class="sch-freelance-mark" title="Фріланс">ФР</abbr>';
    if (fullRange) {
        // Month overview: start over end in two short lines; details live in the tooltip and aria-label.
        const first = segments[0];
        const last = segments.at(-1);
        const [monthFrom, monthTo] = scheduleCompactTimePair(first.shiftStart, last.shiftEnd);
        const nextDay = segments.some(scheduleSegmentEndsNextDay) ? '<span class="sch-next-day" aria-hidden="true">+1</span>' : '';
        const freelanceMark = segments.some(segment => segment.workMode === 'freelance') ? freelanceMarkHtml : '';
        return `<span class="sch-month-summary" data-schedule-blocks="${segments.length}">
            <span class="sch-month-time">${escapeHtml(monthFrom)}</span>
            <span class="sch-month-time">${escapeHtml(monthTo)}${nextDay}</span>
            ${freelanceMark}
        </span>`;
    }
    const normalizedSectionProfession = normalizeProfessionKey(sectionProfessionKey);
    const segmentMatchesSection = segment => Boolean(normalizedSectionProfession && (
        segment.professionKey === normalizedSectionProfession
        || segment.additionalProfessionKeys.includes(normalizedSectionProfession)
    ));
    const visibleSegments = segments.slice(0, 2);
    const hiddenSegments = segments.slice(2);
    const hasVisibleSectionMatch = visibleSegments.some(segmentMatchesSection);
    const hasHiddenSectionMatch = hiddenSegments.some(segmentMatchesSection);
    const gaps = scheduleSegmentGaps(segments);
    const segmentSummary = segment => {
        const compactTime = scheduleShortTimeRange(segment.shiftStart, segment.shiftEnd);
        const roleSummary = [
            professionLabel(segment.professionKey),
            ...segment.additionalProfessionKeys.map(professionLabel)
        ].filter(Boolean).join(' + ');
        const modeLabel = segment.workMode === 'freelance' ? ' · Фріланс' : '';
        return { compactTime, roleSummary, text: `${scheduleSegmentPlanLabel(segment, date)} · ${roleSummary}${modeLabel}` };
    };
    const visible = visibleSegments.map((segment, index) => {
        const matchesSection = segmentMatchesSection(segment);
        const additional = segment.additionalProfessionKeys.length
            ? ` +${segment.additionalProfessionKeys.length}`
            : '';
        const summary = segmentSummary(segment);
        const freelanceMark = segment.workMode === 'freelance' ? freelanceMarkHtml : '';
        const nextDayLabel = scheduleSegmentEndsNextDay(segment) ? scheduleShiftDateLabel(date, 1) : '';
        const nextDay = nextDayLabel ? `<span class="sch-next-day">до ${escapeHtml(nextDayLabel)}</span>` : '';
        const segmentRef = segment.id ? ' data-schedule-segment-ref="' + Number(segment.id) + '"'
            + (segment.workMode === 'freelance' ? ' data-schedule-freelance-ref="' + Number(segment.id) + '"' : '') : '';
        const gap = gaps.find(item => item.index === index);
        const gapText = gap
            ? scheduleGapParts(segments[index - 1], segment, dayEntry ? scheduleEntrySegmentsForUi(dayEntry, fallbackProfessionKey) : []).join(' · ')
            : '';
        const gapLine = gapText
            ? `<span class="sch-segment-gap" title="${escapeHtml(`Між змінами: ${gapText}`)}">${escapeHtml(gapText)}</span>`
            : '';
        return `${gapLine}<span class="sch-segment-line ${matchesSection ? 'is-section-role' : ''}${segment.workMode === 'freelance' ? ' is-freelance' : ''}" title="${escapeHtml(summary.text)}"${segmentRef}>
            <span class="sch-time" data-schedule-compact-time="${escapeHtml(summary.compactTime)}">${escapeHtml(summary.compactTime)}</span>${nextDay}${freelanceMark}
            <span class="sch-profession">${escapeHtml(professionLabel(segment.professionKey))}${escapeHtml(additional)}</span>
        </span>`;
    }).join('');
    const hiddenSummary = hiddenSegments.map(segment => segmentSummary(segment).text).join(' | ');
    const hiddenRef = hiddenSegments[0]?.id ? ` data-schedule-segment-ref="${Number(hiddenSegments[0].id)}"`
        + (hiddenSegments[0].workMode === 'freelance' ? ` data-schedule-freelance-ref="${Number(hiddenSegments[0].id)}"` : '') : '';
    const hiddenFreelanceMark = hiddenSegments.some(segment => segment.workMode === 'freelance')
        ? ' · ' + freelanceMarkHtml : '';
    const more = hiddenSegments.length
        ? `<span class="sch-segment-more ${hasHiddenSectionMatch ? 'is-section-role' : ''}"${hiddenRef} title="${escapeHtml(hiddenSummary)}">+${hiddenSegments.length}${hiddenFreelanceMark}</span>`
        : '';
    return `<span class="sch-segment-lines ${hasVisibleSectionMatch ? 'has-section-match' : ''}${segments.length > 1 ? ' is-multi' : ''}">${visible}${more}</span>`;
}

function scheduleHealthCellKey(staffId, date) {
    return `${Number(staffId)}_${date}`;
}

function scheduleHealthIsWorkStatus(status) {
    return ['working', 'remote'].includes(normalizeScheduleStatus(status));
}

function scheduleHealthIsOffStatus(status) {
    return ['dayoff', 'vacation', 'sick'].includes(normalizeScheduleStatus(status));
}

function scheduleHealthSeverity(issues = []) {
    return (issues || []).reduce((worst, issue) => (
        SCHEDULE_HEALTH_SEVERITY_RANK[issue.severity] > SCHEDULE_HEALTH_SEVERITY_RANK[worst]
            ? issue.severity
            : worst
    ), 'ok');
}

function scheduleHealthScore(issues = []) {
    const penalty = (issues || []).reduce((sum, issue) => sum + (SCHEDULE_HEALTH_SCORE_PENALTY[issue.severity] || 0), 0);
    return Math.max(0, Math.min(100, 100 - penalty));
}

function scheduleHealthShiftRange(entry = {}) {
    const start = scheduleTimeToMinutes(entry.shift_start);
    const endRaw = scheduleTimeToMinutes(entry.shift_end);
    if (start === null || endRaw === null) return null;
    const end = endRaw <= start ? endRaw + (24 * 60) : endRaw;
    return { start, end };
}

function scheduleHealthRangesOverlap(a, b) {
    if (!a || !b) return false;
    return Math.max(a.start, b.start) < Math.min(a.end, b.end);
}

function scheduleHealthShiftProfessionKey(staff = {}, entry = {}) {
    const explicitProfession = normalizeProfessionKey(entry.profession_key || entry.professionKey);
    if (explicitProfession) return explicitProfession;
    return normalizeProfessionKey(staff.role_type || staff.roleType);
}

function scheduleHealthSegmentRange(segment = {}) {
    const start = scheduleTimeToMinutes(segment.shiftStart || segment.shift_start || segment.start);
    const endRaw = scheduleTimeToMinutes(segment.shiftEnd || segment.shift_end || segment.end);
    if (start === null || endRaw === null || start === endRaw) return null;
    return { start, end: endRaw <= start ? endRaw + (24 * 60) : endRaw };
}

function scheduleHealthSegmentRoles(segment = {}) {
    return [...new Set([
        segment.professionKey || segment.profession_key,
        ...(segment.additionalProfessionKeys || segment.additional_profession_keys || [])
    ].map(normalizeProfessionKey).filter(Boolean))];
}

function scheduleHealthBookingFitsSegments(booking = {}, segments = [], professionKey = 'animator') {
    const start = staffingForecastBookingTimeMinutes(booking);
    if (start === null) return false;
    const end = start + Math.max(0, Number(booking.duration || 0));
    return (segments || []).some(segment => {
        if (!scheduleHealthSegmentRoles(segment).includes(professionKey)) return false;
        const range = scheduleHealthSegmentRange(segment);
        return range && start >= range.start && end <= range.end;
    });
}

function scheduleHealthShiftDepartment(staff = {}, entry = {}) {
    return scheduleProfessionDisplayGroupKey(scheduleHealthShiftProfessionKey(staff, entry));
}

function isScheduleManagerStaff(staff = {}, entry = null) {
    if (entry) return SCHEDULE_HEALTH_MANAGER_ROLES.has(scheduleHealthShiftProfessionKey(staff, entry));
    const keys = [staff.role_type || staff.roleType, ...staffSecondaryProfessions(staff)]
        .map(normalizeProfessionKey)
        .filter(Boolean);
    return keys.some(key => SCHEDULE_HEALTH_MANAGER_ROLES.has(key));
}

function scheduleHealthPush(map, key, issue) {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(issue);
}

function scheduleHealthIssueSummary(issues = [], limit = 3) {
    return (issues || [])
        .slice(0, limit)
        .map(issue => issue.title || issue.detail || issue.code)
        .filter(Boolean)
        .join(' | ');
}

function scheduleHealthIssueDetail(issue = {}) {
    return [issue.title, issue.detail].filter(Boolean).join(': ');
}

function scheduleHealthCounts(issues = []) {
    return (issues || []).reduce((acc, issue) => {
        acc[issue.severity] = (acc[issue.severity] || 0) + 1;
        return acc;
    }, { critical: 0, warning: 0, info: 0 });
}

function scheduleHealthIssue({ code, severity = 'warning', scope = 'row', title, detail, staff = null, staffId = null, date = '', department = '' }) {
    const resolvedStaffId = Number(staff?.id ?? staffId);
    const staffName = String(staff?.display_name || staff?.name || '').trim();
    return {
        code,
        severity,
        scope,
        title,
        detail,
        staffId: Number.isFinite(resolvedStaffId) ? resolvedStaffId : null,
        staffName,
        date,
        department,
        id: ''
    };
}

function buildScheduleHealth(dates = getScheduleDates(), visibleStaff = scheduleVisibleStaff(), options = {}) {
    const dateKeys = dates.map(formatDateStr);
    const dateSet = new Set(dateKeys);
    const uniqueVisibleStaff = uniqueScheduleStaffById(visibleStaff || []);
    const staffById = new Map(uniqueVisibleStaff.map(staff => [Number(staff.id), staff]));
    const issues = [];
    const rowIssuesByStaff = new Map();
    const staffIssuesByStaff = new Map();
    const cellIssuesByKey = new Map();
    const dayIssuesByDate = new Map();
    const departmentIssuesByKey = new Map();
    const rawEntriesByCell = new Map();
    const workingCountByDepartmentDate = new Map();

    const addIssue = (issue) => {
        if (!issue?.code) return;
        const normalized = { ...issue, id: `${issue.code}:${issues.length + 1}` };
        issues.push(normalized);
        if (normalized.staffId !== null && normalized.staffId !== undefined) {
            scheduleHealthPush(staffIssuesByStaff, Number(normalized.staffId), normalized);
            if (normalized.scope === 'row') scheduleHealthPush(rowIssuesByStaff, Number(normalized.staffId), normalized);
            if (normalized.scope === 'cell' && normalized.date) {
                scheduleHealthPush(cellIssuesByKey, scheduleHealthCellKey(normalized.staffId, normalized.date), normalized);
            }
        }
        if (normalized.date) scheduleHealthPush(dayIssuesByDate, normalized.date, normalized);
        if (normalized.department) scheduleHealthPush(departmentIssuesByKey, normalized.department, normalized);
    };

    const rawEntries = (StaffState.scheduleRawEntries || [])
        .filter(entry => staffById.has(Number(entry.staff_id)) && dateSet.has(entry.date));

    for (const entry of rawEntries) {
        const key = scheduleHealthCellKey(entry.staff_id, entry.date);
        scheduleHealthPush(rawEntriesByCell, key, entry);
    }

    for (const staff of uniqueVisibleStaff) {
        const department = scheduleDisplayDepartmentKey(staff);
        const pool = String(staff.hr_pool_status || '').trim();
        const readiness = staffCardTrainingReadiness(staff);
        const hasRole = Boolean(normalizeProfessionKey(staff.role_type) || staffSecondaryProfessions(staff).length);

        if (staff.is_active === false) {
            addIssue(scheduleHealthIssue({ code: 'staff_inactive', severity: 'critical', scope: 'row', title: 'Працівник неактивний', detail: 'Працівник не активний, але присутній у видимому графіку.', staff, department }));
        }
        if (pool === 'blacklisted' || pool === 'offboarded' || pool === 'dismissed' || staff.termination_date) {
            addIssue(scheduleHealthIssue({ code: 'staff_blacklisted_or_offboarded', severity: 'critical', scope: 'row', title: 'Звільнений або у чорному списку', detail: 'Працівник звільнений або у чорному списку, але є в активному графіку.', staff, department }));
        }
        if (staff.is_freelance && !StaffState.includeFreelance) {
            addIssue(scheduleHealthIssue({ code: 'freelance_without_explicit_mode', severity: 'critical', scope: 'row', title: 'Фріланс без явного режиму', detail: 'Рядок фрілансера показано без увімкненого режиму «Фріланс».', staff, department }));
        }
        if (staff.has_account !== true) {
            addIssue(scheduleHealthIssue({ code: 'missing_account', severity: 'warning', scope: 'row', title: 'Немає акаунта CRM', detail: 'Працівник не привʼязаний до акаунта CRM.', staff, department }));
        }
        if (readiness.hasData && readiness.total > 0 && readiness.percent < 45) {
            addIssue(scheduleHealthIssue({ code: 'low_readiness', severity: 'warning', scope: 'row', title: 'Низька готовність', detail: `Готовність навчання ${readiness.percent}%.`, staff, department }));
        } else if (readiness.hasData && readiness.total > 0 && readiness.percent < 85) {
            addIssue(scheduleHealthIssue({ code: 'partial_readiness', severity: 'info', scope: 'row', title: 'Часткова готовність', detail: `Готовність навчання ${readiness.percent}%.`, staff, department }));
        }
        if (!hasRole) {
            addIssue(scheduleHealthIssue({ code: 'staff_without_role', severity: 'warning', scope: 'row', title: 'Не задано роль', detail: 'У картці працівника не задана роль/професія.', staff, department }));
        }

        for (const date of dateKeys) {
            const entry = StaffState.schedule[`${staff.id}_${date}`];
            if (!entry) continue;
            const status = normalizeScheduleStatus(entry.status);
            if (!scheduleHealthIsWorkStatus(status)) continue;
            const segments = scheduleEntrySegmentsForUi(entry, staff.role_type);
            const segmentDepartments = [...new Set(segments
                .flatMap(scheduleHealthSegmentRoles)
                .map(scheduleProfessionDisplayGroupKey)
                .filter(Boolean))];
            const shiftDepartment = segmentDepartments[0] || scheduleHealthShiftDepartment(staff, entry);
            const issueDepartment = shiftDepartment || department;
            for (const segmentDepartment of segmentDepartments.length ? segmentDepartments : [shiftDepartment].filter(Boolean)) {
                const countKey = `${segmentDepartment}:${date}`;
                workingCountByDepartmentDate.set(countKey, (workingCountByDepartmentDate.get(countKey) || 0) + 1);
            }

            if (staff.is_active === false || pool === 'blacklisted' || pool === 'offboarded' || staff.termination_date) {
                addIssue(scheduleHealthIssue({ code: 'planned_inactive_staff', severity: 'critical', scope: 'cell', title: 'У графіку неактивний працівник', detail: 'На зміну поставлений неактивний або звільнений працівник.', staff, date, department: issueDepartment }));
            }

            const professionKeys = [...new Set(segments.flatMap(scheduleHealthSegmentRoles))];
            if (!professionKeys.length) {
                addIssue(scheduleHealthIssue({ code: 'shift_without_role', severity: 'warning', scope: 'cell', title: 'Зміна без ролі', detail: 'Робоча зміна не має професії/ролі.', staff, date, department: issueDepartment }));
            } else if (professionKeys.some(professionKey => !staffHasProfession(staff, professionKey))) {
                addIssue(scheduleHealthIssue({ code: 'profession_mismatch', severity: 'critical', scope: 'cell', title: 'Професія не збігається', detail: 'Професія зміни не відповідає професіям у HR-картці працівника.', staff, date, department: issueDepartment }));
            }

            const loadMeta = scheduleShiftLoadMeta({ ...entry, status, date });
            if (loadMeta.minutes > SCHEDULE_HEALTH_LONG_DAY_MINUTES) {
                addIssue(scheduleHealthIssue({ code: 'long_total_day', severity: 'warning', scope: 'cell', title: 'Дуже довгий день', detail: `Сумарний оплачуваний план триває ${Math.round(loadMeta.minutes / 60)} годин.`, staff, date, department: issueDepartment }));
            }
            const ranges = segments.map(segment => ({ segment, range: scheduleHealthSegmentRange(segment) }));
            if (ranges.some(item => item.range && (item.range.end - item.range.start) > SCHEDULE_HEALTH_LONG_SHIFT_MINUTES)) {
                addIssue(scheduleHealthIssue({ code: 'long_segment', severity: 'warning', scope: 'cell', title: 'Дуже довгий блок', detail: 'Окремий часовий блок перевищує 12 годин.', staff, date, department: issueDepartment }));
            }
            let segmentOverlap = false;
            for (let left = 0; left < ranges.length && !segmentOverlap; left += 1) {
                for (let right = left + 1; right < ranges.length; right += 1) {
                    if (scheduleHealthRangesOverlap(ranges[left].range, ranges[right].range)) {
                        segmentOverlap = true;
                        break;
                    }
                }
            }
            if (segmentOverlap) {
                addIssue(scheduleHealthIssue({ code: 'overlapping_segments', severity: 'critical', scope: 'cell', title: 'Блоки накладаються', detail: 'Оплачувані часові блоки одного дня перетинаються.', staff, date, department: issueDepartment }));
            }
            const animatorSegments = segments.filter(segment => scheduleHealthSegmentRoles(segment).includes('animator'));
            if (animatorSegments.length) {
                const outsideBookings = (StaffState.staffingForecastBookings[date] || []).filter(booking => {
                    const lineId = booking.lineId || booking.line_id || booking.resourceId || booking.resource_id;
                    return String(lineId || '') === String(staff.id)
                        && staffingForecastIsActiveBooking(booking)
                        && !scheduleHealthBookingFitsSegments(booking, animatorSegments, 'animator');
                });
                if (outsideBookings.length) {
                    addIssue(scheduleHealthIssue({ code: 'booking_outside_availability', severity: 'critical', scope: 'cell', title: 'Бронювання поза доступністю', detail: `${outsideBookings.length} існуючих бронювань потрапили у прогалину; їх не видалено, потрібна ручна перевірка.`, staff, date, department: issueDepartment }));
                }
            }
        }
    }

    for (const [cellKey, entries] of rawEntriesByCell.entries()) {
        if (entries.length < 2) continue;
        const first = entries[0];
        const staff = staffById.get(Number(first.staff_id));
        if (!staff) continue;
        const department = scheduleHealthShiftDepartment(staff, first) || scheduleDisplayDepartmentKey(staff);
        const statuses = entries.map(entry => normalizeScheduleStatus(entry.status));

        addIssue(scheduleHealthIssue({ code: 'duplicate_shift', severity: 'critical', scope: 'cell', title: 'Дубль зміни', detail: 'Для одного працівника в один день знайдено кілька рядків графіка.', staff, date: first.date, department }));

        if (statuses.some(scheduleHealthIsWorkStatus) && statuses.some(scheduleHealthIsOffStatus)) {
            addIssue(scheduleHealthIssue({ code: 'planned_off_conflict', severity: 'critical', scope: 'cell', title: 'Зміна у вихідний або відпустку', detail: 'У той самий день є робоча зміна і вихідний, відпустка або лікарняний.', staff, date: first.date, department }));
        }

        const workingEntries = entries.filter(entry => scheduleHealthIsWorkStatus(entry.status));
        let hasOverlap = false;
        for (let i = 0; i < workingEntries.length && !hasOverlap; i++) {
            for (let j = i + 1; j < workingEntries.length; j++) {
                if (scheduleHealthRangesOverlap(scheduleHealthShiftRange(workingEntries[i]), scheduleHealthShiftRange(workingEntries[j]))) {
                    hasOverlap = true;
                    break;
                }
            }
        }
        if (hasOverlap) {
            addIssue(scheduleHealthIssue({ code: 'overlapping_shift', severity: 'critical', scope: 'cell', title: 'Зміни накладаються', detail: 'Зміни одного працівника перетинаються по часу.', staff, date: first.date, department }));
        }
    }

    const grouped = groupStaffByScheduleDepartment(visibleStaff || [], {
        department: options.department,
        grouping: 'membership'
    });
    for (const [department, deptStaff] of Object.entries(grouped)) {
        const minWorking = SCHEDULE_HEALTH_DEPARTMENT_MIN_WORKING[department] || 0;
        if (!minWorking) continue;
        for (const date of dateKeys) {
            const entries = deptStaff.map(staff => StaffState.schedule[`${staff.id}_${date}`]).filter(Boolean);
            if (!entries.length) continue;
            const workingCount = workingCountByDepartmentDate.get(`${department}:${date}`) || 0;
            if (workingCount < minWorking) {
                addIssue(scheduleHealthIssue({
                    code: 'department_understaffed',
                    severity: 'warning',
                    scope: 'department',
                    title: 'У відділі бракує людей',
                    detail: `${scheduleDisplayDepartmentLabel(department)}: ${workingCount}/${minWorking} людей у роботі.`,
                    date,
                    department
                }));
            }
        }
    }

    for (const date of dateKeys) {
        const hasVisibleWork = uniqueVisibleStaff.some(staff => scheduleHealthIsWorkStatus(StaffState.schedule[`${staff.id}_${date}`]?.status));
        if (!hasVisibleWork) continue;
        const managerPool = StaffState.activeDept === 'all' || StaffState.activeDept === 'reception'
            ? uniqueVisibleStaff
            : StaffState.staff;
        const hasManager = managerPool.some(staff => {
            const entry = StaffState.schedule[`${staff.id}_${date}`];
            return scheduleHealthIsWorkStatus(entry?.status) && isScheduleManagerStaff(staff, entry);
        });
        if (!hasManager) {
            addIssue(scheduleHealthIssue({
                code: 'no_responsible_manager',
                severity: 'warning',
                scope: 'department',
                title: 'Немає відповідального менеджера',
                detail: 'На день є робочі зміни, але не знайдено відповідального менеджера у графіку.',
                date,
                department: StaffState.activeDept === 'all' ? 'all' : StaffState.activeDept
            }));
        }
    }

    const counts = scheduleHealthCounts(issues);
    const score = scheduleHealthScore(issues);
    const dayScores = dateKeys.map(date => {
        const dayIssues = dayIssuesByDate.get(date) || [];
        return { date, score: scheduleHealthScore(dayIssues), severity: scheduleHealthSeverity(dayIssues), count: dayIssues.length };
    });
    const departmentScores = Object.keys(grouped).map(department => {
        const deptIssues = departmentIssuesByKey.get(department) || [];
        return {
            department,
            label: scheduleDisplayDepartmentLabel(department),
            score: scheduleHealthScore(deptIssues),
            severity: scheduleHealthSeverity(deptIssues),
            count: deptIssues.length
        };
    });
    const hasScheduleData = rawEntries.length > 0 || (visibleStaff || []).some(staff => dateKeys.some(date => StaffState.schedule[`${staff.id}_${date}`]));
    const health = {
        score,
        severity: scheduleHealthSeverity(issues),
        counts,
        issues,
        rowIssuesByStaff,
        staffIssuesByStaff,
        cellIssuesByKey,
        dayScores,
        departmentScores,
        hasScheduleData,
        visibleStaffCount: (visibleStaff || []).length,
        okStaffCount: 0
    };
    health.okStaffCount = (visibleStaff || []).filter(staff => !scheduleHealthIssuesForStaff(health, staff.id).length).length;
    return health;
}

function scheduleHealthIssuesForStaff(health, staffId) {
    return health?.staffIssuesByStaff?.get(Number(staffId)) || [];
}

function scheduleHealthRowIssues(health, staffId) {
    return health?.rowIssuesByStaff?.get(Number(staffId)) || [];
}

function scheduleHealthCellIssues(health, staffId, date) {
    return health?.cellIssuesByKey?.get(scheduleHealthCellKey(staffId, date)) || [];
}

function scheduleHealthFilteredStaff(staffList = [], health = null) {
    const filter = SCHEDULE_HEALTH_FILTERS.includes(StaffState.healthFilter) ? StaffState.healthFilter : 'all';
    if (filter !== StaffState.healthFilter) StaffState.healthFilter = filter;
    if (filter === 'all' || !health) return staffList;
    return staffList.filter(staff => {
        const issues = scheduleHealthIssuesForStaff(health, staff.id);
        if (filter === 'ok') return issues.length === 0;
        return issues.some(issue => issue.severity === filter);
    });
}

function scheduleHealthIssuesForActiveFilter(health = null) {
    if (!health) return [];
    const filter = SCHEDULE_HEALTH_FILTERS.includes(StaffState.healthFilter) ? StaffState.healthFilter : 'all';
    if (filter === 'all') return health.issues;
    if (filter === 'ok') return [];
    return health.issues.filter(issue => issue.severity === filter);
}

function renderScheduleHealthBadges(issues = [], scope = 'cell') {
    if (!issues?.length) return '';
    const sorted = [...issues].sort((a, b) => (
        SCHEDULE_HEALTH_SEVERITY_RANK[b.severity] - SCHEDULE_HEALTH_SEVERITY_RANK[a.severity]
    ));
    const counts = scheduleHealthCounts(sorted);
    const severity = scheduleHealthSeverity(sorted);
    const count = sorted.length;
    const mark = severity === 'critical' ? '!' : (severity === 'warning' ? '!' : 'i');
    const countLabel = count > 9 ? '9+' : String(count);
    const countSummary = [
        counts.critical ? `критичних: ${counts.critical}` : '',
        counts.warning ? `попереджень: ${counts.warning}` : '',
        counts.info ? `підказок: ${counts.info}` : ''
    ].filter(Boolean).join(', ');
    const details = sorted.map(scheduleHealthIssueDetail).filter(Boolean);
    const detail = [countSummary || `проблем: ${count}`, ...details].join(' | ');
    const ariaLabel = `Стан графіка: ${({ critical: 'критично', warning: 'попередження', info: 'підказка' }[severity] || severity)}, проблем: ${count}. ${details.join('; ') || countSummary}`;
    return `<span class="schedule-health-badges schedule-health-badges-${scope}">
        <button type="button" class="schedule-health-badge schedule-health-badge-compact is-${severity}" data-health-detail="${escapeHtml(detail)}" title="${escapeHtml(detail)}" aria-label="${escapeHtml(ariaLabel)}">
            <span class="schedule-health-badge-mark" aria-hidden="true">${mark}</span>
            <span class="schedule-health-badge-count" aria-hidden="true">${countLabel}</span>
        </button>
    </span>`;
}

function renderScheduleHealthIssueList(health = null) {
    if (!health) return '';
    if (!health.hasScheduleData) {
        return '<div class="schedule-health-empty">Немає заповнених змін у видимому періоді. Health показує тільки HR-card ризики працівників.</div>';
    }
    const issues = scheduleHealthIssuesForActiveFilter(health)
        .sort((a, b) => SCHEDULE_HEALTH_SEVERITY_RANK[b.severity] - SCHEDULE_HEALTH_SEVERITY_RANK[a.severity])
        .slice(0, 6);
    if (!issues.length) {
        return '<div class="schedule-health-empty">Для цього health-фільтра немає активних issues.</div>';
    }
    return `<div class="schedule-health-issues">
        ${issues.map(issue => {
            const detail = scheduleHealthIssueDetail(issue);
            const meta = [issue.staffName, issue.date, issue.department && issue.department !== 'all' ? scheduleDisplayDepartmentLabel(issue.department) : '']
                .filter(Boolean)
                .join(' · ');
            return `<button type="button" class="schedule-health-issue is-${issue.severity}" data-health-detail="${escapeHtml(detail)}">
                <span class="schedule-health-issue-level">${escapeHtml(SCHEDULE_HEALTH_LABELS[issue.severity] || issue.severity)}</span>
                <span class="schedule-health-issue-title">${escapeHtml(issue.title || issue.code)}</span>
                ${meta ? `<span class="schedule-health-issue-meta">${escapeHtml(meta)}</span>` : ''}
            </button>`;
        }).join('')}
    </div>`;
}

function renderScheduleHealthPanel(health = null) {
    const container = document.getElementById('scheduleHealthPanel');
    if (!container || !health) return;
    const counts = health.counts || { critical: 0, warning: 0, info: 0 };
    const filterCounts = {
        all: health.visibleStaffCount,
        critical: counts.critical || 0,
        warning: counts.warning || 0,
        ok: health.okStaffCount || 0
    };
    const filterLabels = { all: 'All', critical: 'Critical', warning: 'Warnings', ok: 'OK' };
    const dayHtml = health.dayScores.map(day => `
        <span class="schedule-health-pill is-${day.severity}" title="${day.count} issues">
            ${escapeHtml(day.date.slice(5))}<b>${day.score}</b>
        </span>
    `).join('');
    const departmentHtml = health.departmentScores.map(dept => `
        <span class="schedule-health-pill is-${dept.severity}" title="${dept.count} issues">
            ${escapeHtml(dept.label)}<b>${dept.score}</b>
        </span>
    `).join('');

    container.innerHTML = `
        <div class="schedule-health-head">
            <div class="schedule-health-score is-${health.severity}">
                <span>Health</span>
                <b>${health.score}</b>
            </div>
            <div class="schedule-health-counts">
                <span class="is-critical">${counts.critical || 0} critical</span>
                <span class="is-warning">${counts.warning || 0} warnings</span>
                <span class="is-info">${counts.info || 0} info</span>
            </div>
            <div class="schedule-health-filter-bar" role="group" aria-label="Фільтр стану графіка">
                ${SCHEDULE_HEALTH_FILTERS.map(key => `
                    <button type="button" class="schedule-health-filter ${StaffState.healthFilter === key ? 'active' : ''}" data-health-filter="${key}">
                        ${filterLabels[key]} <b>${filterCounts[key] || 0}</b>
                    </button>
                `).join('')}
            </div>
        </div>
        <div class="schedule-health-metrics">
            <div class="schedule-health-strip" aria-label="Health by day">${dayHtml}</div>
            ${departmentHtml ? `<div class="schedule-health-strip" aria-label="Health by department">${departmentHtml}</div>` : ''}
        </div>
        ${renderScheduleHealthIssueList(health)}
    `;
    container.querySelectorAll('[data-health-filter]').forEach(button => {
        button.addEventListener('click', () => {
            const next = button.dataset.healthFilter;
            if (!SCHEDULE_HEALTH_FILTERS.includes(next)) return;
            StaffState.healthFilter = next;
            renderSchedule();
        });
    });
    bindScheduleHealthDetailButtons(container);
}

function bindScheduleHealthDetailButtons(root = document) {
    root.querySelectorAll('[data-health-detail]').forEach(button => {
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const detail = button.dataset.healthDetail || button.getAttribute('title') || '';
            if (detail && typeof showNotification === 'function') {
                showNotification(detail, 'warning');
            }
        });
    });
}

function staffingForecastLabel(key) {
    return STAFFING_FORECAST_LABELS[key] || scheduleDisplayDepartmentLabel(key) || key;
}

function staffingForecastObject(value) {
    if (!value) return {};
    if (typeof value === 'object') return value;
    if (typeof value !== 'string') return {};
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
        return {};
    }
}

function staffingForecastNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
}

function staffingForecastBool(value) {
    if (value === true || value === 1) return true;
    const text = String(value || '').trim().toLowerCase();
    return ['1', 'true', 'yes', 'y', 'так'].includes(text);
}

function staffingForecastBookingText(booking = {}) {
    return [
        booking.category,
        booking.programName,
        booking.program_name,
        booking.programCode,
        booking.program_code,
        booking.label,
        booking.room,
        booking.status
    ].filter(Boolean).join(' ').toLowerCase();
}

function staffingForecastExpectedGuests(booking = {}) {
    const extra = staffingForecastObject(booking.extraData || booking.extra_data);
    const bookingPackage = staffingForecastObject(booking.bookingPackage || booking.booking_package || extra.bookingPackage || extra.package);
    const counts = staffingForecastObject(bookingPackage.counts || extra.counts);
    const banquetTotal = staffingForecastNumber(booking.banquetGuests || booking.banquet_guests)
        + staffingForecastNumber(booking.banquetAdults || booking.banquet_adults);
    const packageTotal = staffingForecastNumber(counts.children || counts.kids)
        + staffingForecastNumber(counts.adults);
    const candidates = [
        booking.expectedGuestCount,
        booking.expected_guest_count,
        booking.guestCount,
        booking.guest_count,
        booking.guests,
        booking.kidsCount,
        booking.kids_count,
        booking.childrenCount,
        booking.children_count,
        booking.banquetGuests,
        booking.banquet_guests,
        booking.banquetAdults,
        booking.banquet_adults,
        extra.expectedGuestCount,
        extra.guestCount,
        extra.guests,
        extra.kidsCount,
        extra.children,
        extra.adults,
        counts.guests,
        counts.total,
        banquetTotal,
        packageTotal
    ].map(staffingForecastNumber).filter(Boolean);
    return Math.max(8, ...candidates, 0);
}

function staffingForecastHostCount(booking = {}) {
    const hosts = booking.hosts;
    if (Array.isArray(hosts)) return Math.max(1, hosts.length);
    const numeric = staffingForecastNumber(hosts);
    if (numeric) return Math.max(1, Math.round(numeric));
    if (typeof hosts === 'string' && hosts.trim()) {
        return Math.max(1, hosts.split(',').map(item => item.trim()).filter(Boolean).length);
    }
    return 1;
}

function staffingForecastBookingTimeMinutes(booking = {}) {
    return scheduleTimeToMinutes(booking.time || booking.startTime || booking.start_time || booking.startsAt || booking.starts_at);
}

function staffingForecastIsActiveBooking(booking = {}) {
    const status = String(booking.status || '').trim().toLowerCase();
    return !['cancelled', 'canceled', 'declined', 'deleted', 'archived', 'rejected', 'void'].includes(status);
}

function staffingForecastIsTrampolineBooking(booking = {}) {
    return /trampoline|batut|батут/.test(staffingForecastBookingText(booking));
}

function staffingForecastIsCafeBooking(booking = {}) {
    const text = staffingForecastBookingText(booking);
    return /cafe|kitchen|banquet|menu|pizza|food|кафе|кух|банкет|меню|піц/.test(text)
        || staffingForecastNumber(booking.banquetGuests || booking.banquet_guests) > 0
        || staffingForecastNumber(booking.banquetAdults || booking.banquet_adults) > 0;
}

function staffingForecastDayRecommendation(date, bookings = []) {
    const activeBookings = (bookings || []).filter(staffingForecastIsActiveBooking);
    const recommended = STAFFING_FORECAST_DEPARTMENTS.reduce((acc, key) => ({ ...acc, [key]: 0 }), {});
    if (!activeBookings.length) {
        return { date, recommended, bookingCount: 0, expectedGuests: 0, peakBookings: 0, source: 'empty_day' };
    }

    const day = new Date(`${date}T00:00:00`).getDay();
    const isWeekend = day === 0 || day === 6;
    let expectedGuests = 0;
    let peakBookings = 0;
    let eveningBookings = 0;
    let cafeGuests = 0;

    for (const booking of activeBookings) {
        const guests = staffingForecastExpectedGuests(booking);
        const minutes = staffingForecastBookingTimeMinutes(booking);
        expectedGuests += guests;
        if (minutes !== null && minutes >= STAFFING_FORECAST_PEAK_START_MINUTES && minutes < STAFFING_FORECAST_PEAK_END_MINUTES) {
            peakBookings += 1;
        }
        if (minutes !== null && minutes >= STAFFING_FORECAST_TECH_EVENING_MINUTES) {
            eveningBookings += 1;
        }
        const hostDemand = Math.max(staffingForecastHostCount(booking), Math.ceil(guests / 12));
        recommended.animators += Math.max(staffingForecastBool(booking.secondAnimator || booking.second_animator) ? 2 : 1, hostDemand);
        if (staffingForecastIsTrampolineBooking(booking)) {
            recommended.trampoline += Math.max(1, Math.ceil(guests / 18));
        }
        if (staffingForecastIsCafeBooking(booking)) {
            cafeGuests += guests;
        }
    }

    recommended.reception = 1 + (activeBookings.length >= 5 || peakBookings >= 3 ? 1 : 0);
    recommended.managers = 1 + (activeBookings.length >= 6 || expectedGuests >= 60 ? 1 : 0);
    recommended.tech = 1 + (isWeekend || eveningBookings >= 2 || expectedGuests >= 70 ? 1 : 0);
    recommended.cafe = cafeGuests ? 1 + (cafeGuests >= 30 ? 1 : 0) : 0;
    recommended.cleaning = 1 + (activeBookings.length >= 5 || expectedGuests >= 40 ? 1 : 0);

    return {
        date,
        recommended,
        bookingCount: activeBookings.length,
        expectedGuests,
        peakBookings,
        source: 'bookings_timeline_heuristics_v1'
    };
}

function staffingForecastDepartmentForProfession(professionKey, staff = {}) {
    const normalized = normalizeProfessionKey(professionKey);
    if (['manager', 'senior_manager'].includes(normalized)) return 'managers';
    const displayGroup = scheduleProfessionDisplayGroupKey(normalized);
    if (displayGroup === 'admin') return 'managers';
    if (STAFFING_FORECAST_DEPARTMENTS.includes(displayGroup)) return displayGroup;
    const department = scheduleDisplayDepartmentKey(staff);
    return STAFFING_FORECAST_DEPARTMENTS.includes(department) ? department : '';
}

function staffingForecastVisibleDepartments() {
    if (StaffState.activeDept === 'reception') return ['reception', 'managers'];
    if (StaffState.activeDept === 'tech') return ['tech'];
    if (STAFFING_FORECAST_DEPARTMENTS.includes(StaffState.activeDept)) return [StaffState.activeDept];
    return STAFFING_FORECAST_DEPARTMENTS;
}

function staffingForecastScheduledCounts(date, staffList = [], atMinutes = null) {
    const counts = STAFFING_FORECAST_DEPARTMENTS.reduce((acc, key) => ({ ...acc, [key]: 0 }), {});
    const staffByDepartment = STAFFING_FORECAST_DEPARTMENTS.reduce((acc, key) => ({ ...acc, [key]: new Set() }), {});
    for (const staff of staffList || []) {
        const entry = StaffState.schedule[`${staff.id}_${date}`];
        if (!entry || !scheduleHealthIsWorkStatus(entry.status)) continue;
        const segments = scheduleEntrySegmentsForUi(entry, staff.role_type);
        for (const segment of segments) {
            const range = scheduleHealthSegmentRange(segment);
            if (!range) continue;
            if (Number.isFinite(atMinutes) && !(atMinutes >= range.start && atMinutes < range.end)) continue;
            for (const role of scheduleHealthSegmentRoles(segment)) {
                const department = staffingForecastDepartmentForProfession(role, staff);
                if (department && staffByDepartment[department]) staffByDepartment[department].add(Number(staff.id));
            }
        }
    }
    for (const department of STAFFING_FORECAST_DEPARTMENTS) counts[department] = staffByDepartment[department].size;
    return counts;
}

function staffingForecastCoverageMinutes(bookings = []) {
    const minutes = new Set();
    for (const booking of (bookings || []).filter(staffingForecastIsActiveBooking)) {
        const start = staffingForecastBookingTimeMinutes(booking);
        if (start === null) continue;
        const end = start + Math.max(30, Number(booking.duration || 0));
        minutes.add(start);
        for (let cursor = Math.ceil(start / 30) * 30; cursor < end; cursor += 30) minutes.add(cursor);
    }
    return [...minutes].sort((left, right) => left - right);
}

function staffingForecastBookingActiveAt(booking = {}, minute) {
    const start = staffingForecastBookingTimeMinutes(booking);
    if (start === null) return false;
    const end = start + Math.max(30, Number(booking.duration || 0));
    return minute >= start && minute < end;
}

function staffingForecastGap(recommended = {}, scheduled = {}, departmentKeys = STAFFING_FORECAST_DEPARTMENTS) {
    return departmentKeys.reduce((acc, key) => {
        const need = Number(recommended[key] || 0);
        const planned = Number(scheduled[key] || 0);
        acc[key] = {
            recommended: need,
            scheduled: planned,
            missing: Math.max(0, need - planned),
            overstaffed: Math.max(0, planned - need)
        };
        return acc;
    }, {});
}

function buildStaffingDemandForecast(dates = getScheduleDates(), visibleStaff = scheduleVisibleStaff()) {
    const departmentKeys = staffingForecastVisibleDepartments();
    const days = (dates || []).map(dateObj => {
        const date = typeof dateObj === 'string' ? dateObj : formatDateStr(dateObj);
        const bookings = (StaffState.staffingForecastBookings[date] || []).filter(staffingForecastIsActiveBooking);
        const recommendation = staffingForecastDayRecommendation(date, bookings);
        const coverageSlots = staffingForecastCoverageMinutes(bookings).map(minute => {
            const activeBookings = bookings.filter(booking => staffingForecastBookingActiveAt(booking, minute));
            const slotRecommendation = staffingForecastDayRecommendation(date, activeBookings);
            const scheduled = staffingForecastScheduledCounts(date, visibleStaff, minute);
            return {
                minute,
                time: `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`,
                bookingCount: activeBookings.length,
                recommended: slotRecommendation.recommended,
                scheduled,
                gaps: staffingForecastGap(slotRecommendation.recommended, scheduled, departmentKeys)
            };
        });
        const fallbackScheduled = staffingForecastScheduledCounts(date, visibleStaff);
        const gaps = departmentKeys.reduce((acc, key) => {
            if (!coverageSlots.length) {
                acc[key] = staffingForecastGap(recommendation.recommended, fallbackScheduled, [key])[key];
                return acc;
            }
            acc[key] = coverageSlots
                .map(slot => slot.gaps[key])
                .sort((left, right) => right.missing - left.missing || right.recommended - left.recommended || left.scheduled - right.scheduled)[0];
            return acc;
        }, {});
        const scheduled = departmentKeys.reduce((acc, key) => ({ ...acc, [key]: gaps[key]?.scheduled || 0 }), {});
        const missing = Object.values(gaps).reduce((sum, gap) => sum + gap.missing, 0);
        const overstaffed = Object.values(gaps).reduce((sum, gap) => sum + gap.overstaffed, 0);
        return {
            date,
            ...recommendation,
            scheduled,
            gaps,
            coverageSlots,
            missing,
            overstaffed,
            severity: missing > 0 ? 'critical' : (overstaffed > 0 ? 'warning' : 'ok')
        };
    });
    const totals = departmentKeys.reduce((acc, key) => {
        acc[key] = days.reduce((sum, day) => {
            const gap = day.gaps[key] || {};
            return {
                recommended: sum.recommended + (gap.recommended || 0),
                scheduled: sum.scheduled + (gap.scheduled || 0),
                missing: sum.missing + (gap.missing || 0),
                overstaffed: sum.overstaffed + (gap.overstaffed || 0)
            };
        }, { recommended: 0, scheduled: 0, missing: 0, overstaffed: 0 });
        return acc;
    }, {});
    return {
        source: 'bookings_timeline_windows_v2',
        rules: STAFFING_FORECAST_RULES,
        departmentKeys,
        days,
        totals,
        bookingCount: days.reduce((sum, day) => sum + day.bookingCount, 0),
        expectedGuests: days.reduce((sum, day) => sum + day.expectedGuests, 0),
        totalMissing: Object.values(totals).reduce((sum, gap) => sum + gap.missing, 0),
        totalOverstaffed: Object.values(totals).reduce((sum, gap) => sum + gap.overstaffed, 0),
        hasSourceData: StaffState.staffingForecastAvailable
    };
}

function renderStaffingForecastGapChip(key, gap = {}) {
    const state = gap.missing ? 'is-missing' : (gap.overstaffed ? 'is-overstaffed' : 'is-ok');
    const delta = gap.missing ? `-${gap.missing}` : (gap.overstaffed ? `+${gap.overstaffed}` : 'ok');
    return `<span class="forecast-gap-chip ${state}" title="${escapeHtml(staffingForecastLabel(key))}: scheduled ${gap.scheduled || 0}, recommended ${gap.recommended || 0}">
        <span>${escapeHtml(staffingForecastLabel(key))}</span>
        <b>${gap.scheduled || 0}/${gap.recommended || 0}</b>
        <small>${escapeHtml(delta)}</small>
    </span>`;
}

function renderStaffingForecastPanel(forecast = null) {
    const container = document.getElementById('scheduleForecastPanel');
    if (!container) return;
    if (!forecast) {
        container.innerHTML = '';
        return;
    }
    if (!forecast.hasSourceData) {
        container.innerHTML = '<div class="forecast-empty">Staffing forecast unavailable: bookings/timeline data was not loaded. Schedule is unchanged.</div>';
        return;
    }
    const totalsHtml = forecast.departmentKeys
        .map(key => renderStaffingForecastGapChip(key, forecast.totals[key]))
        .join('');
    const daysHtml = forecast.days.map(day => {
        const dayGaps = forecast.departmentKeys
            .map(key => renderStaffingForecastGapChip(key, day.gaps[key]))
            .join('');
        const uncoveredSlots = (day.coverageSlots || []).filter(slot => (
            Object.values(slot.gaps || {}).some(gap => Number(gap.missing || 0) > 0)
        ));
        return `<div class="forecast-day-card is-${day.severity}">
            <div class="forecast-day-head">
                <span>${escapeHtml(day.date.slice(5))}</span>
                <b>${day.missing ? `${day.missing} missing` : 'covered'}</b>
            </div>
            <div class="forecast-day-meta">
                <span>${day.bookingCount} bookings</span>
                <span>${day.expectedGuests} guests</span>
                <span>${day.coverageSlots?.length || 0} time windows</span>
                ${day.overstaffed ? `<span>${day.overstaffed} over</span>` : ''}
            </div>
            ${uncoveredSlots.length ? `<div class="forecast-day-meta">Needs coverage: ${uncoveredSlots.slice(0, 4).map(slot => escapeHtml(slot.time)).join(', ')}</div>` : ''}
            <div class="forecast-day-gaps">${dayGaps}</div>
        </div>`;
    }).join('');
    const rulesHtml = Object.entries(forecast.rules || {})
        .map(([key, rule]) => `<li><b>${escapeHtml(staffingForecastLabel(key))}</b>: ${escapeHtml(rule)}</li>`)
        .join('');
    container.innerHTML = `
        <div class="forecast-head">
            <div>
                <span class="forecast-kicker">Demand forecast</span>
                <b>${forecast.totalMissing ? `${forecast.totalMissing} missing shifts` : 'No staffing gap'}</b>
            </div>
            <div class="forecast-source">${escapeHtml(forecast.source)}</div>
        </div>
        <div class="forecast-total-row">${totalsHtml}</div>
        <div class="forecast-days">${daysHtml}</div>
        <details class="forecast-rules">
            <summary>Rules</summary>
            <ul>${rulesHtml}</ul>
        </details>
    `;
}

function managerAccountabilityStaffName(staff = {}) {
    return String(staff.display_name || staff.name || '').trim() || 'Manager';
}

function isManagerAccountabilityStaff(staff = {}) {
    const keys = [staff.role_type, ...staffSecondaryProfessions(staff)]
        .map(normalizeProfessionKey)
        .filter(Boolean);
    return keys.some(key => MANAGER_ACCOUNTABILITY_ROLES.has(key));
}

function managerAccountabilityDepartmentKeys(staffList = []) {
    const grouped = groupStaffByScheduleDepartment(staffList || [], { grouping: 'membership' });
    return scheduleDepartmentRenderOrder(grouped);
}

function managerAccountabilityManagersForDepartment(department, managers = []) {
    return managers.filter(manager => {
        const rawDepartment = String(manager.department || '').trim();
        return rawDepartment === department || scheduleDisplayDepartmentKey(manager) === department;
    });
}

function managerAccountabilityLowReadiness(staffList = []) {
    return (staffList || []).filter(staff => {
        const readiness = staffCardTrainingReadiness(staff);
        return readiness.hasData && readiness.total > 0 && readiness.percent < 45;
    }).length;
}

function managerAccountabilityAttendanceCounts(dates = [], deptStaff = []) {
    const counts = { noShows: 0, unresolvedAttendance: 0 };
    for (const staff of deptStaff || []) {
        for (const dateObj of dates || []) {
            const date = typeof dateObj === 'string' ? dateObj : formatDateStr(dateObj);
            const entry = StaffState.schedule[`${staff.id}_${date}`];
            const record = scheduleAttendanceRecord(staff.id, date);
            const status = scheduleAttendanceStatus(entry, record, date);
            if (status === 'absent') counts.noShows += 1;
            if (status === 'manual_review' || status === 'left_early') counts.unresolvedAttendance += 1;
        }
    }
    return counts;
}

function managerAccountabilityDepartmentIssues(health = null, department = '') {
    const issues = (health?.issues || []).filter(issue => issue.department === department);
    return {
        issues,
        critical: issues.filter(issue => issue.severity === 'critical').length,
        warning: issues.filter(issue => issue.severity === 'warning').length
    };
}

function managerAccountabilityHealthScore(health = null, department = '') {
    const score = (health?.departmentScores || []).find(item => item.department === department);
    return score || {
        department,
        label: scheduleDisplayDepartmentLabel(department),
        score: 100,
        severity: 'ok',
        count: 0
    };
}

function managerAccountabilityMetric(value, source = 'available') {
    return {
        value,
        available: source === 'available',
        source
    };
}

function buildManagerAccountability(dates = getScheduleDates(), staffList = StaffState.staff, health = null) {
    const grouped = groupStaffByScheduleDepartment(staffList || [], { grouping: 'membership' });
    const departmentKeys = managerAccountabilityDepartmentKeys(staffList);
    const managers = (staffList || []).filter(isManagerAccountabilityStaff);
    const departments = departmentKeys.map(department => {
        const deptStaff = grouped[department] || [];
        const assignedManagers = managerAccountabilityManagersForDepartment(department, managers);
        const issues = managerAccountabilityDepartmentIssues(health, department);
        const healthScore = managerAccountabilityHealthScore(health, department);
        const attendance = managerAccountabilityAttendanceCounts(dates, deptStaff);
        const lowReadiness = managerAccountabilityLowReadiness(deptStaff);
        return {
            department,
            label: scheduleDisplayDepartmentLabel(department),
            assignedManagers,
            managerSource: assignedManagers.length ? MANAGER_ACCOUNTABILITY_MAPPING_SOURCE : 'explicit_department_manager_mapping_missing',
            healthScore,
            openCriticalIssues: managerAccountabilityMetric(issues.critical),
            warningIssues: managerAccountabilityMetric(issues.warning),
            lateReports: managerAccountabilityMetric(null, MANAGER_ACCOUNTABILITY_UNAVAILABLE_METRICS.lateReports),
            payrollDiscrepancies: managerAccountabilityMetric(null, MANAGER_ACCOUNTABILITY_UNAVAILABLE_METRICS.payrollDiscrepancies),
            noShows: managerAccountabilityMetric(attendance.noShows),
            unresolvedAttendance: managerAccountabilityMetric(attendance.unresolvedAttendance),
            unapprovedShifts: managerAccountabilityMetric(null, MANAGER_ACCOUNTABILITY_UNAVAILABLE_METRICS.unapprovedShifts),
            lowReadiness: managerAccountabilityMetric(lowReadiness),
            unresolvedIssues: issues.critical + issues.warning + attendance.noShows + attendance.unresolvedAttendance + lowReadiness
        };
    });

    const managerRows = managers.map(manager => {
        const responsibleDepartments = departments.filter(dept => (
            dept.assignedManagers.some(item => Number(item.id) === Number(manager.id))
        ));
        const unresolvedIssues = responsibleDepartments.reduce((sum, dept) => sum + dept.unresolvedIssues, 0);
        return {
            id: Number(manager.id),
            name: managerAccountabilityStaffName(manager),
            role: professionLabel(manager.role_type) || manager.position || '',
            departments: responsibleDepartments.map(dept => dept.department),
            unresolvedIssues,
            weeklyTrend: managerAccountabilityMetric(null, MANAGER_ACCOUNTABILITY_UNAVAILABLE_METRICS.weeklyTrend),
            lastActionDate: managerAccountabilityMetric(null, MANAGER_ACCOUNTABILITY_UNAVAILABLE_METRICS.lastActionDate),
            profileHref: `/hr?employee=${encodeURIComponent(manager.id)}`
        };
    });

    return {
        source: 'staff_schedule_health_attendance_hr_cards',
        mappingSource: MANAGER_ACCOUNTABILITY_MAPPING_SOURCE,
        departments,
        managers: managerRows,
        hasExplicitDepartmentManagerMapping: false,
        missingSources: Object.values(MANAGER_ACCOUNTABILITY_UNAVAILABLE_METRICS),
        dateRange: dates.map(dateObj => (typeof dateObj === 'string' ? dateObj : formatDateStr(dateObj)))
    };
}

function renderManagerAccountabilityMetric(metric = {}, label = '') {
    if (!metric.available) {
        return `<span class="accountability-metric is-unavailable" title="${escapeHtml(metric.source || 'source unavailable')}">
            <b>N/A</b><span>${escapeHtml(label)}</span>
        </span>`;
    }
    const value = Number(metric.value || 0);
    const state = value > 0 ? 'is-attention' : 'is-ok';
    return `<span class="accountability-metric ${state}">
        <b>${value}</b><span>${escapeHtml(label)}</span>
    </span>`;
}

function managerAccountabilityFilteredDepartments(accountability = null) {
    if (!accountability) return [];
    const deptFilter = StaffState.accountabilityDeptFilter || 'all';
    const managerFilter = StaffState.accountabilityManagerFilter || 'all';
    return (accountability.departments || []).filter(row => {
        if (deptFilter !== 'all' && row.department !== deptFilter) return false;
        if (managerFilter === 'unassigned') return row.assignedManagers.length === 0;
        if (managerFilter !== 'all') {
            return row.assignedManagers.some(manager => String(manager.id) === managerFilter);
        }
        return true;
    });
}

function renderManagerAccountabilityPanel(accountability = null) {
    const container = document.getElementById('managerAccountabilityPanel');
    if (!container) return;
    if (!accountability) {
        container.innerHTML = '';
        return;
    }
    const rows = managerAccountabilityFilteredDepartments(accountability);
    const deptOptions = (accountability.departments || []).map(row => (
        `<option value="${escapeHtml(row.department)}" ${StaffState.accountabilityDeptFilter === row.department ? 'selected' : ''}>${escapeHtml(row.label)}</option>`
    )).join('');
    const managerOptions = (accountability.managers || []).map(manager => (
        `<option value="${escapeHtml(manager.id)}" ${String(StaffState.accountabilityManagerFilter) === String(manager.id) ? 'selected' : ''}>${escapeHtml(manager.name)}</option>`
    )).join('');
    const bodyHtml = rows.length ? rows.map(row => {
        const managerHtml = row.assignedManagers.length
            ? row.assignedManagers.map(manager => `<a href="/hr?employee=${encodeURIComponent(manager.id)}">${escapeHtml(managerAccountabilityStaffName(manager))}</a>`).join(', ')
            : '<span class="accountability-unassigned">Не призначено</span>';
        return `<tr class="${row.openCriticalIssues.value > 0 ? 'has-critical' : ''}">
            <td>
                <button type="button" class="accountability-dept-link" data-accountability-dept="${escapeHtml(row.department)}">
                    ${escapeHtml(row.label)}
                </button>
                <small>${escapeHtml(row.managerSource)}</small>
            </td>
            <td>${managerHtml}</td>
            <td><span class="accountability-health is-${escapeHtml(row.healthScore.severity)}">${row.healthScore.score}</span></td>
            <td>
                ${renderManagerAccountabilityMetric(row.openCriticalIssues, 'critical')}
                ${renderManagerAccountabilityMetric(row.warningIssues, 'warnings')}
            </td>
            <td>
                ${renderManagerAccountabilityMetric(row.noShows, 'no-shows')}
                ${renderManagerAccountabilityMetric(row.unresolvedAttendance, 'attendance')}
            </td>
            <td>
                ${renderManagerAccountabilityMetric(row.lateReports, 'late reports')}
                ${renderManagerAccountabilityMetric(row.payrollDiscrepancies, 'payroll')}
            </td>
            <td>
                ${renderManagerAccountabilityMetric(row.unapprovedShifts, 'unapproved')}
                ${renderManagerAccountabilityMetric(row.lowReadiness, 'low readiness')}
            </td>
            <td class="accountability-actions">
                <button type="button" data-accountability-dept="${escapeHtml(row.department)}">Графік</button>
                <a href="/reports.html">Reports</a>
                <a href="/hr.html">HR</a>
            </td>
        </tr>`;
    }).join('') : '<tr><td colspan="8" class="accountability-empty">Немає відділів для поточного accountability filter.</td></tr>';

    const managerRows = (accountability.managers || []).map(manager => {
        const deptLabels = manager.departments.length
            ? manager.departments.map(dept => scheduleDisplayDepartmentLabel(dept)).join(', ')
            : 'Немає inferred-відділів';
        return `<div class="accountability-manager-row">
            <a href="${escapeHtml(manager.profileHref)}">${escapeHtml(manager.name)}</a>
            <span>${escapeHtml(deptLabels)}</span>
            ${renderManagerAccountabilityMetric(managerAccountabilityMetric(manager.unresolvedIssues), 'unresolved')}
            ${renderManagerAccountabilityMetric(manager.weeklyTrend, 'trend')}
            ${renderManagerAccountabilityMetric(manager.lastActionDate, 'last action')}
        </div>`;
    }).join('');

    container.innerHTML = `
        <div class="accountability-head">
            <div>
                <span class="accountability-kicker">Manager accountability</span>
                <b>${rows.reduce((sum, row) => sum + row.unresolvedIssues, 0)} unresolved issues</b>
            </div>
            <div class="accountability-filters">
                <select data-accountability-filter="department" aria-label="Accountability department filter">
                    <option value="all" ${StaffState.accountabilityDeptFilter === 'all' ? 'selected' : ''}>Всі відділи</option>
                    ${deptOptions}
                </select>
                <select data-accountability-filter="manager" aria-label="Accountability manager filter">
                    <option value="all" ${StaffState.accountabilityManagerFilter === 'all' ? 'selected' : ''}>Всі managers</option>
                    <option value="unassigned" ${StaffState.accountabilityManagerFilter === 'unassigned' ? 'selected' : ''}>Без manager</option>
                    ${managerOptions}
                </select>
            </div>
        </div>
        <div class="accountability-note">
            Explicit manager→department mapping is missing. Assigned manager is inferred from HR role_type and same display department; unavailable metrics are not counted as zero.
        </div>
        <div class="accountability-table-wrap">
            <table class="accountability-table">
                <thead>
                    <tr>
                        <th>Відділ</th>
                        <th>Manager</th>
                        <th>Health</th>
                        <th>Issues</th>
                        <th>Attendance</th>
                        <th>Reports/payroll</th>
                        <th>Shifts/readiness</th>
                        <th>Drill-down</th>
                    </tr>
                </thead>
                <tbody>${bodyHtml}</tbody>
            </table>
        </div>
        <div class="accountability-manager-list">
            ${managerRows || '<div class="accountability-empty">Немає manager/senior_manager у поточному staff pool.</div>'}
        </div>
    `;

    container.querySelectorAll('[data-accountability-filter]').forEach(select => {
        select.addEventListener('change', () => {
            if (select.dataset.accountabilityFilter === 'department') {
                StaffState.accountabilityDeptFilter = select.value || 'all';
            } else {
                StaffState.accountabilityManagerFilter = select.value || 'all';
            }
            renderManagerAccountabilityPanel(StaffState.managerAccountability);
        });
    });
    container.querySelectorAll('[data-accountability-dept]').forEach(button => {
        button.addEventListener('click', () => {
            const department = button.dataset.accountabilityDept || 'all';
            StaffState.activeDept = department;
            StaffState.accountabilityDeptFilter = department;
            renderDeptFilter();
            renderSchedule();
            document.getElementById('scheduleWrapper')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    });
}

function replaceScheduleStateEntry(previousEntry, nextEntry) {
    if (previousEntry) {
        const oldKey = scheduleEntryKey(previousEntry);
        if (oldKey) delete StaffState.schedule[oldKey];
    }
    if (nextEntry) {
        const normalizedEntry = { ...nextEntry, status: normalizeScheduleStatus(nextEntry.status) };
        const newKey = scheduleEntryKey(normalizedEntry);
        if (newKey) StaffState.schedule[newKey] = normalizedEntry;
    }
}

function replaceScheduleRawStateEntry(previousEntry, nextEntry) {
    const previousKey = scheduleEntryKey(previousEntry || {});
    const rows = Array.isArray(StaffState.scheduleRawEntries) ? StaffState.scheduleRawEntries : [];
    const remaining = previousKey
        ? rows.filter(entry => scheduleEntryKey(entry) !== previousKey)
        : [...rows];
    if (nextEntry) remaining.push({ ...nextEntry, status: normalizeScheduleStatus(nextEntry.status) });
    StaffState.scheduleRawEntries = remaining;
}

const LEGACY_DEPARTMENT_FALLBACK = {
    animators: 'Аніматори',
    trampoline: 'Батутисти',
    admin: 'Адміністрація',
    cafe: 'Кафе',
    tech: 'Технічний відділ',
    cleaning: 'Прибирання',
    security: 'Охорона'
};

const SCHEDULE_DEPARTMENT_ORDER = ['animators', 'trampoline', 'reception', 'admin', 'cafe', 'tech', 'cleaning', 'ungrouped'];
const SCHEDULE_RECEPTION_ROLE_KEYS = new Set(['reception', 'manager', 'senior_manager']);
const SCHEDULE_COPY_RAW_DEPARTMENT_SAFE = new Set(['animators', 'trampoline', 'cafe', 'cleaning']);
const SCHEDULE_COPY_EXPLICIT_STAFF_CATEGORIES = new Set(['reception', 'tech', 'admin']);
// Profession-to-group business rules come from the backend schedule category contract.

function normalizeScheduleDisplayGroupKey(value) {
    const key = String(value || '').trim().toLowerCase().replace(/\s+/g, '_');
    return SCHEDULE_DEPARTMENT_ORDER.includes(key) ? key : '';
}

function normalizeScheduleDisplayGroups(groups = []) {
    if (!Array.isArray(groups)) return [];
    return groups
        .map((group, index) => {
            const source = group && typeof group === 'object' ? group : {};
            const key = normalizeScheduleDisplayGroupKey(source.key || source.value || source.id);
            const label = String(source.label || source.name || '').trim();
            const order = Number.isFinite(Number(source.order)) ? Number(source.order) : index;
            return key ? { key, label: label || LEGACY_DEPARTMENT_FALLBACK[key] || key, order } : null;
        })
        .filter(Boolean)
        .sort((a, b) => a.order - b.order || SCHEDULE_DEPARTMENT_ORDER.indexOf(a.key) - SCHEDULE_DEPARTMENT_ORDER.indexOf(b.key));
}

function normalizeScheduleCategoryContract(value = {}) {
    const source = value && typeof value === 'object' ? value : {};
    const professionRules = {};
    for (const [rawKey, rawRule] of Object.entries(source.professionRules || source.profession_rules || {})) {
        const professionKey = normalizeProfessionKey(rawKey);
        const rule = rawRule && typeof rawRule === 'object' ? rawRule : {};
        const displayGroup = normalizeScheduleDisplayGroupKey(rule.displayGroup || rule.display_group);
        if (!professionKey || !displayGroup) continue;
        professionRules[professionKey] = {
            professionKey,
            displayGroup,
            subgroupKey: normalizeProfessionKey(rule.subgroupKey || rule.subgroup_key),
            subgroupLabel: String(rule.subgroupLabel || rule.subgroup_label || '').trim()
        };
    }

    const subGroups = {};
    for (const [rawGroup, rawSubGroups] of Object.entries(source.subGroups || source.sub_groups || {})) {
        const displayGroup = normalizeScheduleDisplayGroupKey(rawGroup);
        if (!displayGroup || !Array.isArray(rawSubGroups)) continue;
        subGroups[displayGroup] = rawSubGroups.map(rawSubGroup => {
            const item = rawSubGroup && typeof rawSubGroup === 'object' ? rawSubGroup : {};
            const professionKeys = (Array.isArray(item.professionKeys) ? item.professionKeys : item.profession_keys || [])
                .map(normalizeProfessionKey)
                .filter(Boolean);
            return {
                id: normalizeProfessionKey(item.key || item.id),
                key: professionKeys.join(','),
                professionKeys,
                label: String(item.label || '').trim(),
                icon: String(item.icon || '').trim()
            };
        }).filter(item => item.id && item.label && item.professionKeys.length);
    }

    return {
        version: Number(source.version) || 0,
        professionRules,
        subGroups
    };
}

function scheduleSubGroupsForDepartment(departmentKey = '') {
    const normalized = normalizeScheduleDisplayGroupKey(departmentKey);
    const backendSubGroups = StaffState.scheduleCategoryContract?.subGroups?.[normalized];
    return Array.isArray(backendSubGroups) && backendSubGroups.length
        ? backendSubGroups
        : (DEPT_SUB_GROUPS[normalized] || []);
}

function scheduleDisplayGroupOrder() {
    const apiOrder = (StaffState.displayGroups || []).map(group => group.key).filter(Boolean);
    return apiOrder.length ? apiOrder : SCHEDULE_DEPARTMENT_ORDER;
}

function getDepartmentOptionsFromStaffState() {
    const source = StaffState.departments && Object.keys(StaffState.departments).length
        ? StaffState.departments
        : LEGACY_DEPARTMENT_FALLBACK;
    return Object.entries(source).map(([value, label]) => ({ value, label }));
}

function scheduleCanonicalDisplayGroupKey(staff = {}) {
    const backendGroup = normalizeScheduleDisplayGroupKey(staff.display_group || staff.displayGroup);
    if (backendGroup) return backendGroup;
    return normalizeScheduleDisplayGroupKey(legacyScheduleDisplayDepartmentKey(staff)) || 'admin';
}

function scheduleDisplayDepartmentKey(staff = {}) {
    return scheduleCanonicalDisplayGroupKey(staff);
}

function legacyScheduleDisplayDepartmentKey(staff = {}) {
    const roleKey = normalizeProfessionKey(staff.role_type);
    if (SCHEDULE_RECEPTION_ROLE_KEYS.has(roleKey)) return 'reception';
    const department = String(staff.department || '').trim();
    if (department === 'security') return 'tech';
    return department || 'admin';
}

function scheduleDepartmentLabels() {
    const apiDepartmentLabels = {};
    for (const [key, value] of Object.entries(StaffState.departments || {})) {
        const label = String(value || '').trim();
        if (label && !/^\d+$/.test(label)) apiDepartmentLabels[key] = label;
    }
    const displayGroupLabels = {};
    for (const group of (StaffState.displayGroups || [])) {
        if (group.key && group.label) displayGroupLabels[group.key] = group.label;
    }
    return {
        ...LEGACY_DEPARTMENT_FALLBACK,
        ...apiDepartmentLabels,
        reception: 'Рецепшен',
        tech: 'Технічний відділ',
        ungrouped: 'Без групи',
        ...displayGroupLabels
    };
}

function scheduleDisplayDepartmentLabel(departmentKey) {
    return scheduleDepartmentLabels()[departmentKey] || departmentKey;
}

function scheduleProfessionDisplayGroupKey(professionKey) {
    const key = normalizeProfessionKey(professionKey);
    if (!key) return '';
    const rule = StaffState.scheduleCategoryContract?.professionRules?.[key];
    return normalizeScheduleDisplayGroupKey(rule?.displayGroup || rule?.display_group);
}

function staffScheduleDepartmentKeys(staff = {}) {
    const keys = [];
    const seen = new Set();
    const add = (key) => {
        const normalized = normalizeScheduleDisplayGroupKey(key);
        if (!normalized || seen.has(normalized)) return;
        seen.add(normalized);
        keys.push(normalized);
    };
    add(scheduleCanonicalDisplayGroupKey(staff));
    const backendGroups = Array.isArray(staff.display_groups)
        ? staff.display_groups
        : (Array.isArray(staff.displayGroups) ? staff.displayGroups : []);
    backendGroups.forEach(add);
    if (!backendGroups.length) {
        for (const professionKey of staffProfessionKeys(staff)) {
            add(scheduleProfessionDisplayGroupKey(professionKey));
        }
    }
    return keys.length ? keys : ['admin'];
}

function staffMatchesScheduleDepartment(staff = {}, departmentKey = '') {
    const normalized = normalizeScheduleDisplayGroupKey(departmentKey);
    return Boolean(normalized && staffScheduleDepartmentKeys(staff).includes(normalized));
}

function scheduleDepartmentCountMap(staffList = StaffState.staff) {
    const counts = new Map();
    for (const staff of uniqueScheduleStaffById(scheduleableStaffForUi(staffList || []))) {
        for (const key of staffScheduleDepartmentKeys(staff)) {
            counts.set(key, (counts.get(key) || 0) + 1);
        }
    }
    return counts;
}

function shouldSkipScheduleSubGroup(departmentKey = '', subGroup = {}) {
    const parentKey = normalizeScheduleDisplayGroupKey(departmentKey);
    const parentLabel = normalizeScheduleSearchText(scheduleDisplayDepartmentLabel(parentKey));
    const subGroupLabel = normalizeScheduleSearchText(subGroup.label);
    return Boolean(parentLabel && subGroupLabel && parentLabel === subGroupLabel);
}

function scheduleSubGroupIdentity(subGroup = {}) {
    const roleKeys = departmentSubGroupRoleKeys(subGroup).sort().join(',');
    const departmentKeys = departmentSubGroupDepartmentKeys(subGroup).sort().join(',');
    const label = normalizeScheduleSearchText(subGroup.label);
    if (roleKeys) return `role:${roleKeys}`;
    if (departmentKeys) return `department:${departmentKeys}`;
    return label ? `label:${label}` : '';
}

function compareScheduleSubGroupCandidates(left = {}, right = {}) {
    const leftRoleCount = departmentSubGroupRoleKeys(left).length || Number.MAX_SAFE_INTEGER;
    const rightRoleCount = departmentSubGroupRoleKeys(right).length || Number.MAX_SAFE_INTEGER;
    if (leftRoleCount !== rightRoleCount) return leftRoleCount - rightRoleCount;
    const leftDepartmentCount = departmentSubGroupDepartmentKeys(left).length || Number.MAX_SAFE_INTEGER;
    const rightDepartmentCount = departmentSubGroupDepartmentKeys(right).length || Number.MAX_SAFE_INTEGER;
    if (leftDepartmentCount !== rightDepartmentCount) return leftDepartmentCount - rightDepartmentCount;
    return scheduleSubGroupIdentity(left).localeCompare(scheduleSubGroupIdentity(right), 'uk');
}

function scheduleSubGroupProfessionCandidates(staff = {}, activeDepartment = '') {
    const primary = normalizeProfessionKey(staff.role_type || staff.roleType);
    const secondary = staffSecondaryProfessions(staff);
    const normalizedDepartment = normalizeScheduleDisplayGroupKey(activeDepartment);
    if (!normalizedDepartment) return [primary, ...secondary].filter(Boolean);

    const candidates = [];
    if (primary && scheduleProfessionDisplayGroupKey(primary) === normalizedDepartment) candidates.push(primary);
    for (const professionKey of secondary) {
        if (scheduleProfessionDisplayGroupKey(professionKey) === normalizedDepartment) candidates.push(professionKey);
    }
    return candidates;
}

function scheduleProfessionKeyForDepartment(staff = {}, departmentKey = '') {
    const normalizedDepartment = normalizeScheduleDisplayGroupKey(departmentKey);
    const matchingProfessions = scheduleSubGroupProfessionCandidates(staff, normalizedDepartment);
    return matchingProfessions[0]
        || normalizeProfessionKey(staff.role_type || staff.roleType)
        || staffProfessionKeys(staff)[0]
        || '';
}

function resolveScheduleSubGroup(staff = {}, departmentKey = '', context = {}) {
    const subGroups = Array.isArray(context.subGroups)
        ? context.subGroups
        : scheduleSubGroupsForDepartment(departmentKey);
    if (!subGroups.length) return null;

    if (scheduleCanonicalDisplayGroupKey(staff) === normalizeScheduleDisplayGroupKey(departmentKey)) {
        const canonicalSubgroup = normalizeProfessionKey(staff.display_subgroup || staff.displaySubgroup);
        const matchingGroup = canonicalSubgroup && subGroups.find(group => (group.id || group.key) === canonicalSubgroup);
        if (matchingGroup) return matchingGroup;
    }

    const requestedDepartment = String(context.activeDepartment ?? StaffState.activeDept ?? 'all').trim();
    const activeDepartment = requestedDepartment && requestedDepartment !== 'all'
        ? normalizeScheduleDisplayGroupKey(requestedDepartment)
        : '';
    const professionCandidates = scheduleSubGroupProfessionCandidates(staff, activeDepartment);

    for (const professionKey of professionCandidates) {
        const matchingGroups = subGroups
            .filter(subGroup => departmentSubGroupRoleKeys(subGroup).includes(professionKey))
            .sort(compareScheduleSubGroupCandidates);
        if (matchingGroups.length) return matchingGroups[0];
    }

    const rawDepartment = String(staff.department || '').trim();
    const departmentGroups = subGroups
        .filter(subGroup => departmentSubGroupDepartmentKeys(subGroup).includes(rawDepartment))
        .sort(compareScheduleSubGroupCandidates);
    return departmentGroups[0] || null;
}

function partitionScheduleStaffBySubGroup(departmentKey = '', deptStaff = [], subGroups = null, context = {}) {
    if (!shouldRenderDepartmentSubGroups(deptStaff, subGroups)) {
        return { groups: [], ungrouped: uniqueScheduleStaffById(deptStaff || []), ownershipByStaffId: new Map() };
    }

    const groupBuckets = new Map();
    const ownershipByStaffId = new Map();
    const ungrouped = [];
    for (const staff of uniqueScheduleStaffById(deptStaff || [])) {
        const staffId = normalizeScheduleStaffId(staff.id);
        const subGroup = resolveScheduleSubGroup(staff, departmentKey, { ...context, subGroups });
        if (!subGroup) {
            ungrouped.push(staff);
            continue;
        }
        const identity = scheduleSubGroupIdentity(subGroup);
        if (!identity) {
            ungrouped.push(staff);
            continue;
        }
        if (!groupBuckets.has(identity)) groupBuckets.set(identity, []);
        groupBuckets.get(identity).push(staff);
        ownershipByStaffId.set(staffId, subGroup);
    }

    const groups = (subGroups || [])
        .map(subGroup => ({ subGroup, staff: groupBuckets.get(scheduleSubGroupIdentity(subGroup)) || [] }))
        .filter(group => group.staff.length > 0);
    return { groups, ungrouped, ownershipByStaffId };
}

function scheduleRenderableSubGroupBuckets(departmentKey = '', partition = {}) {
    const groups = (Array.isArray(partition.groups) ? partition.groups : [])
        .filter(group => !shouldSkipScheduleSubGroup(departmentKey, group.subGroup));
    const ungrouped = uniqueScheduleStaffById(partition.ungrouped || []);
    if (ungrouped.length && departmentKey !== 'ungrouped') {
        groups.push({ subGroup: SCHEDULE_OTHER_SUB_GROUP, staff: ungrouped });
    }
    return groups;
}

function normalizeScheduleSearchText(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ');
}

function scheduleVisibleDateKeys() {
    return getScheduleDates().map(formatDateStr);
}

function scheduleEntrySearchParts(entry = null) {
    if (!entry) return [];
    const status = normalizeScheduleStatus(entry.status);
    const professionKey = normalizeProfessionKey(entry.profession_key || entry.professionKey);
    const start = entry.shift_start ? String(entry.shift_start).slice(0, 5) : '';
    const end = entry.shift_end ? String(entry.shift_end).slice(0, 5) : '';
    const segmentParts = scheduleEntrySegmentsForUi(entry, professionKey).flatMap(segment => [
        segment.professionKey,
        professionLabel(segment.professionKey),
        ...segment.additionalProfessionKeys,
        ...segment.additionalProfessionKeys.map(professionLabel),
        segment.shiftStart,
        segment.shiftEnd,
        `${segment.shiftStart}-${segment.shiftEnd}`,
        segment.note
    ]);
    return [
        status,
        STAFF_SCHEDULE_STATUS_LABELS[status] || status,
        professionKey,
        professionKey ? professionLabel(professionKey) : '',
        start,
        end,
        start && end ? `${start}-${end}` : '',
        ...segmentParts
    ];
}

function scheduleStaffSearchHaystack(staff = {}) {
    const displayGroup = scheduleCanonicalDisplayGroupKey(staff);
    const membershipGroups = staffScheduleDepartmentKeys(staff);
    const secondaryKeys = staffSecondaryProfessions(staff);
    const rawSecondary = parseProfessionArray(staff.secondary_professions || staff.secondaryProfessions);
    const todayEntry = StaffState.schedule[`${staff.id}_${todayStr()}`];
    const todayStatus = normalizeScheduleStatus(todayEntry?.status || 'unset');
    const visibleEntryParts = scheduleVisibleDateKeys().flatMap(date => {
        const entry = StaffState.schedule[`${staff.id}_${date}`];
        return scheduleEntrySearchParts(entry);
    });

    return normalizeScheduleSearchText([
        staff.display_name,
        staff.displayName,
        staff.name,
        staff.position,
        staff.role_type,
        staff.roleType,
        staff.role_type ? professionLabel(staff.role_type) : '',
        ...rawSecondary,
        ...secondaryKeys,
        ...secondaryKeys.map(professionLabel),
        staff.department,
        staff.display_group,
        staff.displayGroup,
        displayGroup,
        scheduleDisplayDepartmentLabel(displayGroup),
        ...membershipGroups,
        ...membershipGroups.map(scheduleDisplayDepartmentLabel),
        todayStatus,
        STAFF_SCHEDULE_STATUS_LABELS[todayStatus] || todayStatus,
        ...scheduleEntrySearchParts(todayEntry),
        ...visibleEntryParts
    ].filter(Boolean).join(' '));
}

function scheduleStaffVisibleWithoutSearch(staffList = StaffState.staff) {
    const scheduleable = uniqueScheduleStaffById(scheduleableStaffForUi(staffList || []));
    if (StaffState.activeDept === 'all') return scheduleable;
    return uniqueScheduleStaffById(
        scheduleable.filter(staff => staffMatchesScheduleDepartment(staff, StaffState.activeDept))
    );
}

function scheduleVisibleStaff(staffList = StaffState.staff) {
    const visible = scheduleStaffVisibleWithoutSearch(staffList);
    const query = normalizeScheduleSearchText(StaffState.searchQuery);
    if (!query) return uniqueScheduleStaffById(visible);
    return uniqueScheduleStaffById(
        visible.filter(staff => scheduleStaffSearchHaystack(staff).includes(query))
    );
}

function scheduleFinalVisibleStaffSnapshot(staffList = StaffState.staff, dates = getScheduleDates()) {
    const workMode = StaffState.workModeFilter || 'all';
    const base = uniqueScheduleStaffById(scheduleVisibleStaff(staffList)).filter(staff =>
        workMode === 'all' || dates.some(date => {
            const entry = StaffState.schedule[`${staff.id}_${formatDateStr(date)}`];
            return scheduleEntrySegmentsForUi(entry).some(segment => segment.workMode === workMode);
        })
    );
    const health = buildScheduleHealth(dates, base, { department: StaffState.activeDept });
    const visible = uniqueScheduleStaffById(scheduleHealthFilteredStaff(base, health));
    return { base, health, visible };
}

function scheduleDepartmentOptions() {
    const labels = scheduleDepartmentLabels();
    const counts = scheduleDepartmentCountMap(StaffState.staff);
    const ordered = [];
    const seen = new Set();
    for (const key of scheduleDisplayGroupOrder()) {
        if (!labels[key] && !counts.has(key)) continue;
        ordered.push({ value: key, label: labels[key] || key, count: counts.get(key) || 0 });
        seen.add(key);
    }
    for (const key of counts.keys()) {
        if (seen.has(key)) continue;
        ordered.push({ value: key, label: labels[key] || key, count: counts.get(key) || 0 });
    }
    return ordered;
}

function scheduleStaffGroupingDepartmentKeys(staff = {}, options = {}) {
    const activeDepartment = normalizeScheduleDisplayGroupKey(options.department || options.activeDepartment || '');
    if (activeDepartment && activeDepartment !== 'all') {
        return staffMatchesScheduleDepartment(staff, activeDepartment) ? [activeDepartment] : [];
    }
    if (options.grouping === 'membership') return staffScheduleDepartmentKeys(staff);
    return [scheduleCanonicalDisplayGroupKey(staff)];
}

function groupStaffByScheduleDepartment(staffList = StaffState.staff, options = {}) {
    const grouped = {};
    const groupedIds = new Map();
    for (const staff of uniqueScheduleStaffById(staffList)) {
        const staffId = normalizeScheduleStaffId(staff.id);
        for (const key of scheduleStaffGroupingDepartmentKeys(staff, options)) {
            if (!grouped[key]) grouped[key] = [];
            if (!groupedIds.has(key)) groupedIds.set(key, new Set());
            if (groupedIds.get(key).has(staffId)) continue;
            groupedIds.get(key).add(staffId);
            grouped[key].push(staff);
        }
    }
    return grouped;
}

function scheduleDepartmentRenderOrder(grouped = {}) {
    const ordered = scheduleDisplayGroupOrder().filter(key => grouped[key]);
    const seen = new Set(ordered);
    for (const key of Object.keys(grouped)) {
        if (!seen.has(key)) ordered.push(key);
    }
    return ordered;
}

function scheduleGroupStateKey(value = '') {
    return normalizeScheduleDisplayGroupKey(value) || String(value || '').trim();
}

function scheduleExpandedGroupKeysFromStorage() {
    try {
        const raw = localStorage.getItem(STAFF_SCHEDULE_EXPANDED_GROUPS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(parsed)) return [];
        const seen = new Set();
        return parsed
            .map(scheduleGroupStateKey)
            .filter(key => key && !seen.has(key) && seen.add(key));
    } catch {
        return [];
    }
}

function hydrateScheduleExpandedGroups() {
    StaffState.expandedScheduleGroups = new Set(scheduleExpandedGroupKeysFromStorage());
}

function persistScheduleExpandedGroups() {
    try {
        const keys = Array.from(StaffState.expandedScheduleGroups instanceof Set ? StaffState.expandedScheduleGroups : [])
            .map(scheduleGroupStateKey)
            .filter(Boolean)
            .sort();
        if (keys.length) {
            localStorage.setItem(STAFF_SCHEDULE_EXPANDED_GROUPS_STORAGE_KEY, JSON.stringify(keys));
        } else {
            localStorage.removeItem(STAFF_SCHEDULE_EXPANDED_GROUPS_STORAGE_KEY);
        }
    } catch {}
}

function scheduleSearchAutoExpandsGroups() {
    return Boolean(normalizeScheduleSearchText(StaffState.searchQuery));
}

function isScheduleGroupExpanded(departmentKey = '') {
    const key = scheduleGroupStateKey(departmentKey);
    return Boolean(key && StaffState.expandedScheduleGroups instanceof Set && StaffState.expandedScheduleGroups.has(key));
}

function isScheduleGroupExpandedForRender(departmentKey = '') {
    return scheduleSearchAutoExpandsGroups() || isScheduleGroupExpanded(departmentKey);
}

function setScheduleGroupExpanded(departmentKey = '', expanded = true) {
    const key = scheduleGroupStateKey(departmentKey);
    if (!key) return false;
    if (!(StaffState.expandedScheduleGroups instanceof Set)) {
        StaffState.expandedScheduleGroups = new Set();
    }
    if (expanded) StaffState.expandedScheduleGroups.add(key);
    else StaffState.expandedScheduleGroups.delete(key);
    persistScheduleExpandedGroups();
    return true;
}

function toggleScheduleGroup(departmentKey = '') {
    const key = scheduleGroupStateKey(departmentKey);
    if (!key) return false;
    setScheduleGroupExpanded(key, !isScheduleGroupExpanded(key));
    renderSchedule();
    return true;
}

function scheduleCopyWeekModeForDepartment(department = StaffState.activeDept) {
    if (department === 'all') return 'all';
    if (SCHEDULE_COPY_RAW_DEPARTMENT_SAFE.has(department)) return 'raw_department';
    return 'explicit_staff_ids';
}

function scheduleCopyWeekVisibleStaffIds() {
    return uniqueScheduleStaffById(scheduleVisibleStaff())
        .map(staff => normalizeScheduleStaffId(staff.id))
        .filter(id => id !== null);
}

function scheduleCopyWeekPayload(fromMonday, toMonday, options = {}) {
    const scope = options.scope || {};
    const department = scope.department || StaffState.activeDept || 'all';
    const mode = scope.mode || scheduleCopyWeekModeForDepartment(department);
    const body = {
        fromMonday,
        toMonday,
        displayGroup: department,
        dryRun: Boolean(options.dryRun)
    };
    if (mode === 'raw_department') {
        body.department = department;
    } else if (mode === 'explicit_staff_ids') {
        body.staffIds = Array.isArray(scope.staffIds) ? [...scope.staffIds] : scheduleCopyWeekVisibleStaffIds();
        if (!body.staffIds.length) {
            return {
                error: 'Немає видимих працівників для копіювання цієї категорії.',
                body,
                mode
            };
        }
    }
    if (options.rejectConflicts) body.rejectConflicts = true;
    return { body, mode };
}

const STAFF_SCHEDULE_DAYS_UK = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const STAFF_SCHEDULE_MONTHS_UK = ['січ', 'лют', 'бер', 'кві', 'тра', 'чер', 'лип', 'сер', 'вер', 'жов', 'лис', 'гру'];
const STAFF_SCHEDULE_WINDOW_DAYS = 9;
const STAFF_SCHEDULE_TODAY_OFFSET_DAYS = 1;
const STAFF_SCHEDULE_MAX_RANGE_DAYS = 31;
// A 31-day month has a 16-day second half; keep both half-month presets fitted.
const STAFF_SCHEDULE_LONG_RANGE_DAYS = 16;
const STAFF_SCHEDULE_BULK_CONFIRM_ENTRY_THRESHOLD = 40;
let staffScheduleMonthDensity = 'compact';
// One set of breakpoints for the schedule; css/staff-schedule-toolbar.css uses the same two values.
const STAFF_SCHEDULE_BREAKPOINTS = Object.freeze({ phone: 768, narrow: 480 });
// /staff treats a phone as a phone in both orientations; the schedule embedded in HR keeps the width rule.
const STAFF_SCHEDULE_PHONE_QUERY = [
    `(max-width: ${STAFF_SCHEDULE_BREAKPOINTS.phone}px)`,
    ...(shouldAutoInitStaffSchedulePage()
        ? ['(pointer: coarse) and (max-height: 500px)']
        : [])
].join(', ');

function isScheduleScreenPhone() {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia(STAFF_SCHEDULE_PHONE_QUERY).matches;
}

const STAFF_SCHEDULE_LAYOUT = {
    schedule: {
        desktop: { minWidth: 900, stickyColumn: 240, dayColumn: 144 },
        mobile: { minWidth: 900, stickyColumn: 192, dayColumn: 128 },
        // A monthly view is an overview: keep every day visible on a standard
        // desktop workspace instead of making the user hunt through a long row.
        fullRange: {
            desktop: { minWidth: 900, stickyColumn: 220, dayColumn: 30 },
            mobile: { minWidth: 900, stickyColumn: 192, dayColumn: 42 }
        },
        detailedMonth: {
            desktop: { minWidth: 900, stickyColumn: 240, dayColumn: 152 },
            mobile: { minWidth: 900, stickyColumn: 192, dayColumn: 136 }
        }
    },
    load: {
        desktop: { minWidth: 900, stickyColumn: 156, dayColumn: 82, trailingColumn: 92 },
        mobile: { minWidth: 900, stickyColumn: 130, dayColumn: 72, trailingColumn: 84 }
    }
};

function isScheduleCompactMonth(dayCount) {
    return dayCount >= 28 && staffScheduleMonthDensity === 'compact';
}

function syncScheduleMonthDensityControls(dayCount) {
    const controls = document.getElementById('scheduleMonthDensity');
    if (!controls) return;
    // Density only changes the table; the day list has nothing to compact.
    const dayList = document.getElementById('scheduleDisplayMode')?.dataset.selected === 'day';
    controls.hidden = dayCount < 28 || StaffState.showLoadView || dayList;
    controls.querySelectorAll('[data-schedule-month-density]').forEach(button => {
        const active = button.dataset.scheduleMonthDensity === staffScheduleMonthDensity;
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
        if (button.dataset.scheduleMonthDensityBound === 'true') return;
        button.addEventListener('click', () => {
            if (staffScheduleMonthDensity === button.dataset.scheduleMonthDensity) return;
            staffScheduleMonthDensity = button.dataset.scheduleMonthDensity;
            renderSchedule();
        });
        button.dataset.scheduleMonthDensityBound = 'true';
    });
}

function syncScheduleRangeLayout(wrapperId, dates = [], variant = 'schedule') {
    const wrapper = document.getElementById(wrapperId);
    if (!wrapper) return;
    const table = wrapper.querySelector('.schedule-table');
    const dayCount = Array.isArray(dates) ? dates.length : 0;
    const layout = STAFF_SCHEDULE_LAYOUT[variant] || STAFF_SCHEDULE_LAYOUT.schedule;
    const fullRange = dayCount >= 28;
    const rangeLayout = fullRange && variant === 'schedule' && staffScheduleMonthDensity === 'detailed'
        ? layout.detailedMonth
        : (fullRange && layout.fullRange ? layout.fullRange : layout);
    const compactViewport = isScheduleScreenPhone();
    const baseConfig = rangeLayout[compactViewport ? 'mobile' : 'desktop'] || rangeLayout.desktop || rangeLayout;
    // 15+ day periods give the day columns room: a narrower name column (A-34).
    const denseRange = variant === 'schedule' && dayCount >= 15 && !fullRange;
    const config = denseRange
        ? { ...baseConfig, stickyColumn: Math.min(baseConfig.stickyColumn, compactViewport ? 192 : 180) }
        : baseConfig;
    const longRange = dayCount > STAFF_SCHEDULE_LONG_RANGE_DAYS;
    const tableMinWidth = Math.max(
        config.minWidth,
        config.stickyColumn + (dayCount * config.dayColumn) + (config.trailingColumn || 0)
    );

    wrapper.classList.toggle('is-long-range', longRange);
    wrapper.classList.toggle('is-full-range', fullRange);
    wrapper.classList.toggle('is-dense-range', denseRange);
    if (variant === 'schedule') {
        wrapper.classList.toggle('is-compact-month', isScheduleCompactMonth(dayCount));
        syncScheduleMonthDensityControls(dayCount);
    }
    wrapper.dataset.scheduleDayCount = String(dayCount);
    wrapper.style.setProperty('--schedule-visible-days', String(dayCount));
    wrapper.style.setProperty('--schedule-sticky-column-width', `${config.stickyColumn}px`);
    wrapper.style.setProperty('--schedule-day-column-width', `${config.dayColumn}px`);
    wrapper.style.setProperty('--schedule-table-min-width', `${longRange ? tableMinWidth : config.minWidth}px`);
    if (config.trailingColumn) wrapper.style.setProperty('--schedule-trailing-column-width', `${config.trailingColumn}px`);
    else wrapper.style.removeProperty('--schedule-trailing-column-width');
    if (table) table.dataset.scheduleDayCount = String(dayCount);
}

function syncScheduleLayoutsForCurrentViewport() {
    const dates = getScheduleDates();
    syncScheduleRangeLayout('scheduleWrapper', dates, 'schedule');
    syncScheduleRangeLayout('loadViewWrapper', dates, 'load');
}

function bindScheduleLayoutViewportSync() {
    if (staffScheduleLayoutMediaQuery || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    staffScheduleLayoutMediaQuery = window.matchMedia(STAFF_SCHEDULE_PHONE_QUERY);
    const handleViewportClassChange = () => {
        syncScheduleCompactShell();
        syncScheduleToolbarPlacement();
        syncScheduleLayoutsForCurrentViewport();
    };
    if (typeof staffScheduleLayoutMediaQuery.addEventListener === 'function') {
        staffScheduleLayoutMediaQuery.addEventListener('change', handleViewportClassChange);
    } else if (typeof staffScheduleLayoutMediaQuery.addListener === 'function') {
        staffScheduleLayoutMediaQuery.addListener(handleViewportClassChange);
    }
}

// ==========================================
// HELPERS
// ==========================================

function showNotification(message, type = '') {
    let c = document.getElementById('toastContainer');
    if (!c) { c = document.createElement('div'); c.id = 'toastContainer'; c.className = 'toast-container'; document.body.appendChild(c); }
    const t = document.createElement('div');
    t.className = 'toast' + (type ? ' ' + type : '');
    t.textContent = message;
    c.appendChild(t);
    setTimeout(() => { t.classList.add('toast-exit'); setTimeout(() => t.remove(), 300); }, 3000);
}

function getMonday(d) {
    const date = new Date(d);
    const day = date.getDay();
    const diff = date.getDate() - day + (day === 0 ? -6 : 1);
    date.setDate(diff);
    date.setHours(0, 0, 0, 0);
    return date;
}

function getScheduleFocusStart(d) {
    const date = new Date(d);
    date.setDate(date.getDate() - STAFF_SCHEDULE_TODAY_OFFSET_DAYS);
    date.setHours(0, 0, 0, 0);
    return date;
}

function formatDateStr(d) {
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function getWeekDates(startDate) {
    const dates = [];
    for (let i = 0; i < STAFF_SCHEDULE_WINDOW_DAYS; i++) {
        const d = new Date(startDate);
        d.setDate(startDate.getDate() + i);
        dates.push(d);
    }
    return dates;
}

function getScheduleRangeEnd(dates) {
    return dates[dates.length - 1];
}

function cloneScheduleDate(value) {
    const source = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(source.getTime())) return null;
    const date = new Date(source);
    date.setHours(0, 0, 0, 0);
    return date;
}

function parseScheduleDateInput(value) {
    if (value instanceof Date) return cloneScheduleDate(value);
    const raw = String(value || '').trim();
    if (!raw) return null;
    const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
        const year = Number(match[1]);
        const month = Number(match[2]) - 1;
        const day = Number(match[3]);
        const date = new Date(year, month, day);
        date.setHours(0, 0, 0, 0);
        if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return null;
        return date;
    }
    return cloneScheduleDate(raw);
}

function scheduleRangeDayCount(from, to) {
    const start = cloneScheduleDate(from);
    const end = cloneScheduleDate(to);
    if (!start || !end) return 0;
    return Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
}

function getScheduleWindowRange(startDate) {
    const start = cloneScheduleDate(startDate) || getScheduleFocusStart(new Date());
    const dates = getWeekDates(start);
    return { start: dates[0], end: getScheduleRangeEnd(dates) };
}

function scheduleCurrentRange() {
    const start = cloneScheduleDate(StaffState.rangeStart || StaffState.weekStart);
    const end = cloneScheduleDate(StaffState.rangeEnd);
    if (start && end && start <= end) return { start, end };
    return getScheduleWindowRange(start || getScheduleFocusStart(new Date()));
}

function scheduleRangeCandidate(startValue, endValue, mode = 'custom') {
    const start = cloneScheduleDate(startValue);
    const end = cloneScheduleDate(endValue);
    if (!start || !end || start > end) return null;
    return {
        start,
        end,
        from: formatDateStr(start),
        to: formatDateStr(end),
        mode: mode || 'custom'
    };
}

function schedulePendingRange() {
    const pending = StaffState.rangePending;
    return pending ? scheduleRangeCandidate(pending.start, pending.end, pending.mode) : null;
}

function scheduleNavigationRange() {
    return schedulePendingRange() || scheduleCurrentRange();
}

function scheduleNavigationMode() {
    return schedulePendingRange()?.mode || StaffState.rangeMode || 'rolling';
}

function scheduleCommittedRangeKey() {
    const start = cloneScheduleDate(StaffState.rangeStart);
    const end = cloneScheduleDate(StaffState.rangeEnd);
    if (!start || !end || start > end) return '';
    return `${formatDateStr(start)}:${formatDateStr(end)}`;
}

function scheduleLoadedRangeMatchesCurrent() {
    const key = scheduleCommittedRangeKey();
    if (!key || !StaffState.scheduleLoadedRange) return false;
    return key === `${StaffState.scheduleLoadedRange.from}:${StaffState.scheduleLoadedRange.to}`;
}

function scheduleHasCommittedRange() {
    return scheduleLoadedRangeMatchesCurrent();
}

function scheduleRangeDataReady() {
    return ['ready', 'empty'].includes(StaffState.rangeLoadState)
        && scheduleLoadedRangeMatchesCurrent();
}

function getScheduleDates(startValue = null, endValue = null) {
    const range = startValue && endValue
        ? { start: cloneScheduleDate(startValue), end: cloneScheduleDate(endValue) }
        : scheduleCurrentRange();
    const start = cloneScheduleDate(range.start);
    const end = cloneScheduleDate(range.end);
    if (!start || !end || start > end) {
        return getWeekDates(getScheduleFocusStart(new Date()));
    }
    const dates = [];
    for (const current = new Date(start); current <= end && dates.length < STAFF_SCHEDULE_MAX_RANGE_DAYS; current.setDate(current.getDate() + 1)) {
        dates.push(new Date(current));
    }
    return dates;
}

function validateScheduleRange(startValue, endValue) {
    const start = parseScheduleDateInput(startValue);
    const end = parseScheduleDateInput(endValue);
    if (!start || !end) {
        return { ok: false, error: 'Оберіть коректні дати періоду' };
    }
    if (start > end) {
        return { ok: false, error: 'Дата початку має бути не пізніше дати завершення' };
    }
    const days = scheduleRangeDayCount(start, end);
    if (days > STAFF_SCHEDULE_MAX_RANGE_DAYS) {
        return { ok: false, error: `Максимальний період графіка — ${STAFF_SCHEDULE_MAX_RANGE_DAYS} день` };
    }
    return { ok: true, start, end, days };
}

function setScheduleRangeState(startValue, endValue, mode = 'custom') {
    const start = cloneScheduleDate(startValue);
    const end = cloneScheduleDate(endValue);
    StaffState.rangeStart = start;
    StaffState.rangeEnd = end;
    StaffState.rangeMode = mode || 'custom';
    StaffState.weekStart = start;
}

function formatSchedulePresetDayRange(presetRange = {}) {
    if (!presetRange.start || !presetRange.end) return '';
    return `${presetRange.start.getDate()}-${presetRange.end.getDate()}`;
}

function syncScheduleRangePresetLabel(button) {
    const preset = button?.dataset?.scheduleRangePreset || '';
    if (!['first-half', 'second-half'].includes(preset)) return;
    const presetRange = schedulePresetRange(preset);
    const label = formatSchedulePresetDayRange(presetRange);
    if (!label) return;
    button.textContent = label;
    button.title = `Показати ${label} число місяця`;
    button.setAttribute('aria-label', `Показати ${label} число місяця`);
}

function syncScheduleRangeControls() {
    const fromInput = document.getElementById('scheduleDateFrom');
    const toInput = document.getElementById('scheduleDateTo');
    if (!fromInput && !toInput) return;
    const fallbackRange = schedulePendingRange()
        || (StaffState.rangeRetry ? scheduleRangeCandidate(StaffState.rangeRetry.start, StaffState.rangeRetry.end, StaffState.rangeRetry.mode) : null)
        || scheduleCurrentRange();
    const range = scheduleHasCommittedRange() ? scheduleCurrentRange() : fallbackRange;
    const activeMode = scheduleHasCommittedRange()
        ? StaffState.rangeMode
        : (schedulePendingRange()?.mode || StaffState.rangeRetry?.mode || '');
    if (fromInput) fromInput.value = formatDateStr(range.start);
    if (toInput) toInput.value = formatDateStr(range.end);
    document.querySelectorAll('[data-schedule-range-preset]').forEach(button => {
        // «Тиждень» is the rolling window (yesterday + the next days); the rest match their own mode.
        const active = schedulePresetMode(button.dataset.scheduleRangePreset) === activeMode;
        syncScheduleRangePresetLabel(button);
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

function schedulePresetMode(preset) {
    return preset === 'week' ? 'rolling' : preset;
}

function scheduleWeekPresetStart(baseDate = schedulePresetBaseDate()) {
    const range = scheduleNavigationRange();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    // Keep the visible context: the week around today when today is in view, else from the period start.
    if (range.start && range.end && today >= range.start && today <= range.end) return getScheduleFocusStart(today);
    return cloneScheduleDate(baseDate) || getScheduleFocusStart(today);
}

function schedulePresetBaseDate() {
    return cloneScheduleDate(schedulePendingRange()?.start || StaffState.rangeStart || StaffState.weekStart) || new Date();
}

function scheduleMonthRange(baseDate = schedulePresetBaseDate()) {
    const base = cloneScheduleDate(baseDate) || new Date();
    const start = new Date(base.getFullYear(), base.getMonth(), 1);
    const end = new Date(base.getFullYear(), base.getMonth() + 1, 0);
    start.setHours(0, 0, 0, 0);
    end.setHours(0, 0, 0, 0);
    return { start, end };
}

function schedulePresetRange(preset, baseDate = schedulePresetBaseDate()) {
    const month = scheduleMonthRange(baseDate);
    if (preset === 'first-half') {
        const end = new Date(month.start.getFullYear(), month.start.getMonth(), Math.min(15, month.end.getDate()));
        end.setHours(0, 0, 0, 0);
        return { start: month.start, end };
    }
    if (preset === 'second-half') {
        const start = new Date(month.start.getFullYear(), month.start.getMonth(), Math.min(16, month.end.getDate()));
        start.setHours(0, 0, 0, 0);
        return { start, end: month.end };
    }
    if (preset === 'month') return month;
    return null;
}

function scheduleNavigationStepDays() {
    const mode = scheduleNavigationMode();
    if (mode === 'rolling' || !mode) return 7;
    const range = scheduleNavigationRange();
    return Math.max(1, scheduleRangeDayCount(range.start, range.end));
}

function shiftSchedulePresetRange(direction) {
    const mode = scheduleNavigationMode();
    if (!['first-half', 'second-half', 'month'].includes(mode)) return null;
    const range = scheduleNavigationRange();
    const base = new Date(range.start.getFullYear(), range.start.getMonth() + direction, 1);
    base.setHours(0, 0, 0, 0);
    return schedulePresetRange(mode, base);
}

function shiftScheduleDate(dateValue, days) {
    const date = cloneScheduleDate(dateValue) || getScheduleFocusStart(new Date());
    date.setDate(date.getDate() + days);
    return date;
}

function formatScheduleRangeLabel(from, to) {
    if (!from || !to) return '-';
    const fromLabel = `${from.getDate()} ${STAFF_SCHEDULE_MONTHS_UK[from.getMonth()]}`;
    const toLabel = `${to.getDate()} ${STAFF_SCHEDULE_MONTHS_UK[to.getMonth()]} ${to.getFullYear()}`;
    if (from.getFullYear() !== to.getFullYear()) {
        return `${fromLabel} ${from.getFullYear()} — ${toLabel}`;
    }
    return `${fromLabel} — ${toLabel}`;
}

// Phone toolbar has room for a compact label only: «10–18 гру», «28 лис – 4 гру».
function formatScheduleRangeShortLabel(from, to) {
    if (!from || !to) return '-';
    const toMonth = STAFF_SCHEDULE_MONTHS_UK[to.getMonth()];
    if (from.getFullYear() === to.getFullYear() && from.getMonth() === to.getMonth()) {
        return from.getDate() === to.getDate() ? `${to.getDate()} ${toMonth}` : `${from.getDate()}–${to.getDate()} ${toMonth}`;
    }
    return `${from.getDate()} ${STAFF_SCHEDULE_MONTHS_UK[from.getMonth()]} – ${to.getDate()} ${toMonth}`;
}

function scheduleCurrentRangeLabel() {
    const range = scheduleCurrentRange();
    return formatScheduleRangeLabel(range.start, range.end);
}

function syncScheduleRangeActionAvailability() {
    const ready = scheduleRangeDataReady();
    const myRowButton = document.getElementById('scheduleMyRowBtn');
    if (myRowButton) {
        myRowButton.hidden = !StaffState.self;
        myRowButton.disabled = !ready;
    }
    [
        ['exportExcelBtn', ready && StaffState.canExportSchedule],
        ['printBtn', ready],
        ['scheduleAddFreelanceBtn', ready && StaffState.canManageSchedule]
    ].forEach(([id, enabled]) => {
        const button = document.getElementById(id);
        if (!button) return;
        button.disabled = !enabled;
        button.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    });

    ['fillWeekBtn', 'copyWeekBtn'].forEach(id => {
        const button = document.getElementById(id);
        if (!button) return;
        const enabled = ready && StaffState.canManageSchedule && !(id === 'copyWeekBtn' && staffCopyWeekPending);
        button.disabled = !enabled;
        button.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    });
    syncScheduleMoreMenuItems();
}

function setScheduleRangeLoadState(state, options = {}) {
    const normalizedState = ['idle', 'loading', 'error', 'empty', 'ready'].includes(state) ? state : 'idle';
    StaffState.rangeLoadState = normalizedState;

    const hasCommittedRange = scheduleHasCommittedRange();
    const busy = normalizedState === 'loading';
    const locked = !scheduleRangeDataReady();
    const region = document.getElementById('scheduleDataRegion');
    if (region) {
        region.dataset.scheduleState = normalizedState;
        region.dataset.hasCommittedRange = hasCommittedRange ? 'true' : 'false';
        region.setAttribute('aria-busy', busy ? 'true' : 'false');
    }

    ['scheduleWrapper', 'loadViewWrapper'].forEach(id => {
        const wrapper = document.getElementById(id);
        if (!wrapper) return;
        wrapper.setAttribute('aria-busy', busy ? 'true' : 'false');
        if (locked) {
            wrapper.setAttribute('inert', '');
            wrapper.setAttribute('aria-disabled', 'true');
        } else {
            wrapper.removeAttribute('inert');
            wrapper.removeAttribute('aria-disabled');
        }
    });

    const panel = document.getElementById('scheduleRangeState');
    const title = document.getElementById('scheduleRangeStateTitle');
    const message = document.getElementById('scheduleRangeStateMessage');
    const retryButton = document.getElementById('scheduleRangeRetryBtn');
    if (panel) {
        panel.dataset.state = normalizedState;
        panel.hidden = ['idle', 'ready'].includes(normalizedState);
        // Loading stays a screen-reader status only: the visible cue is on the period button,
        // so the table does not jump down and back on every ‹ ›.
        panel.classList.toggle('is-quiet', normalizedState === 'loading');
        panel.setAttribute('role', normalizedState === 'error' ? 'alert' : 'status');
    }
    const periodButton = document.getElementById('weekLabel');
    if (periodButton) {
        if (busy) periodButton.dataset.loading = 'true';
        else delete periodButton.dataset.loading;
        periodButton.setAttribute('aria-busy', busy ? 'true' : 'false');
    }
    if (retryButton) retryButton.hidden = normalizedState !== 'error' || !StaffState.rangeRetry;

    const requestedRange = options.range || schedulePendingRange() || StaffState.rangeRetry;
    const requestedLabel = requestedRange?.start && requestedRange?.end
        ? formatScheduleRangeLabel(requestedRange.start, requestedRange.end)
        : '';
    if (normalizedState === 'loading') {
        if (title) title.textContent = 'Завантажуємо графік';
        if (message) message.textContent = requestedLabel ? `Період: ${requestedLabel}.` : 'Очікуємо дані вибраного періоду.';
    } else if (normalizedState === 'error') {
        const confirmedCopy = hasCommittedRange
            ? ` Показано підтверджений період ${scheduleCurrentRangeLabel()}.`
            : ' Дані графіка не показано.';
        const errorCopy = String(options.error || '').trim();
        if (title) title.textContent = 'Період не завантажено';
        if (message) message.textContent = `Не вдалося завантажити ${requestedLabel || 'вибраний період'}.${confirmedCopy}${errorCopy ? ` ${errorCopy}` : ''}`;
    } else if (normalizedState === 'empty') {
        if (title) title.textContent = 'За цей період змін ще немає';
        if (message) message.textContent = StaffState.canManageSchedule
            ? 'Графік успішно завантажено. Клітинки можна заповнювати.' : '';
    } else {
        if (title) title.textContent = '';
        if (message) message.textContent = '';
    }

    syncScheduleRangeActionAvailability();
}

function restoreScheduleCommittedRangeUi() {
    if (scheduleHasCommittedRange()) {
        renderWeekLabel();
        return;
    }
    const label = document.getElementById('weekLabel');
    if (label) label.textContent = 'Період не підтверджено';
    syncScheduleRangeControls();
    syncScheduleBulkActionLabels();
    updateScheduleHeaderMetrics();
}

async function retryScheduleRangeLoad() {
    const retry = StaffState.rangeRetry;
    if (!retry) return false;
    const loaded = await goToScheduleRange(retry.start, retry.end, retry.mode, retry.options);
    const focus = retry.options?.freelanceFocus;
    if (loaded && focus) return focusScheduleFreelance(focus.staffId, focus.date, { rangeLoaded: true });
    return loaded;
}

function isScheduleCustomRangeMode() {
    return Boolean(StaffState.rangeMode && StaffState.rangeMode !== 'rolling');
}

// Copy-week copies 7 days from one Monday to another. The dialog names both weeks, so it works
// from any visible period: the source is one of the Monday-based weeks the period touches.
function scheduleCopyWeekSourceOptions(range = scheduleCurrentRange()) {
    const weeks = [];
    const start = cloneScheduleDate(range?.start);
    const end = cloneScheduleDate(range?.end);
    if (!start || !end || start > end) return weeks;
    for (let monday = getMonday(start); monday <= end && weeks.length < 6; monday = shiftScheduleDate(monday, 7)) {
        weeks.push(cloneScheduleDate(monday));
    }
    return weeks;
}

function scheduleCopyWeekDefaultSource(weeks = scheduleCopyWeekSourceOptions()) {
    const todayMonday = formatDateStr(getMonday(new Date()));
    return weeks.find(monday => formatDateStr(monday) === todayMonday) || weeks[0] || null;
}

function formatScheduleWeekLabel(monday, { long = false } = {}) {
    const start = parseScheduleDateInput(monday);
    if (!start) return '';
    const end = shiftScheduleDate(start, 6);
    const month = date => long
        ? new Intl.DateTimeFormat('uk-UA', { month: 'long', day: 'numeric' }).format(date).replace(/^\d+\s*/, '')
        : STAFF_SCHEDULE_MONTHS_UK[date.getMonth()];
    if (start.getMonth() === end.getMonth()) return `${start.getDate()}–${end.getDate()} ${month(end)}`;
    return `${start.getDate()} ${month(start)} – ${end.getDate()} ${month(end)}`;
}

function formatScheduleWeekPair(sourceMonday, targetMonday, options = {}) {
    const source = formatScheduleWeekLabel(sourceMonday, options);
    const target = formatScheduleWeekLabel(targetMonday, options);
    const sourceMonth = source.split(' ').pop();
    const sharedMonth = !source.includes(' – ') && !target.includes(' – ') && sourceMonth === target.split(' ').pop();
    return `${sharedMonth ? source.slice(0, -sourceMonth.length - 1) : source} → ${target}`;
}

function canCopyWeekInCurrentRange() {
    return scheduleCopyWeekSourceOptions().length > 0;
}

function selectedWeekdayLabels(weekdayNumbers = []) {
    return weekdayNumbers
        .map(day => STAFF_SCHEDULE_DAYS_UK[Number(day)])
        .filter(Boolean)
        .join(', ');
}

function updateFillWeekModalCopy() {
    const rangeLabel = scheduleCurrentRangeLabel();
    const customRange = isScheduleCustomRangeMode();
    const title = customRange ? 'Заповнити період' : 'Заповнити тиждень';
    const hint = customRange
        ? `Буде заповнено тільки видимий період ${rangeLabel}. Дні тижня нижче працюють як фільтр усередині цього періоду.`
        : `Буде заповнено поточний видимий період ${rangeLabel}. Дні тижня нижче працюють як фільтр.`;
    const overlay = document.getElementById('fillWeekOverlay');
    const titleEl = document.getElementById('fillWeekTitle');
    const hintEl = document.getElementById('fillWeekPeriodHint');
    if (overlay) overlay.setAttribute('aria-label', title);
    if (titleEl) titleEl.textContent = title;
    if (hintEl) hintEl.textContent = hint;
}

function syncScheduleBulkActionLabels() {
    const rangeLabel = scheduleCurrentRangeLabel();
    const customRange = isScheduleCustomRangeMode();
    const fillBtn = document.getElementById('fillWeekBtn');
    if (fillBtn) {
        fillBtn.textContent = customRange ? 'Заповнити період' : 'Заповнити тиждень';
        fillBtn.title = customRange
            ? `Масове заповнення видимого періоду ${rangeLabel}`
            : `Масове заповнення поточного періоду ${rangeLabel}`;
    }

    const copyBtn = document.getElementById('copyWeekBtn');
    if (copyBtn) {
        const source = scheduleCopyWeekDefaultSource();
        const hint = copyBtn.querySelector('[data-copy-week-hint]');
        const pair = source ? formatScheduleWeekPair(source, shiftScheduleDate(source, 7)) : '';
        if (hint) hint.textContent = pair;
        copyBtn.classList.toggle('is-disabled', !source);
        copyBtn.dataset.scheduleCopyUnavailable = source ? 'false' : 'true';
        copyBtn.setAttribute('aria-label', source ? `Копіювати тиждень ${pair}` : 'Копіювати тиждень');
        copyBtn.title = source
            ? 'Відкриє вікно: звідки і куди копіювати 7 днів графіка'
            : `Копіювання недоступне для періоду ${rangeLabel}`;
    }
}

const STAFF_SCHEDULE_VIEW_MODES = new Set(['schedule', 'hours', 'load', 'accounts']);

function normalizeScheduleViewMode(mode) {
    return STAFF_SCHEDULE_VIEW_MODES.has(mode) ? mode : 'schedule';
}

function scheduleCurrentViewMode() {
    if (StaffState.showLoadView) return 'load';
    if (StaffState.showLinkView) return 'accounts';
    if (StaffState.showHours) return 'hours';
    return normalizeScheduleViewMode(StaffState.viewMode);
}

// The schedule has no hours/load/accounts switch in its markup any more; the view state is
// kept for the account-link and load renderers that still read it.
function syncScheduleViewSwitch() {}

function removeLinkStatsBar() {
    document.getElementById('linkStatsBar')?.remove();
}

function resetSchedulePrimaryViewMode() {
    StaffState.viewMode = 'schedule';
    StaffState.showHours = false;
    StaffState.showLoadView = false;
    StaffState.showLinkView = false;
    StaffState.hoursData = null;
    removeLinkStatsBar();
    const loadWrapper = document.getElementById('loadViewWrapper');
    const scheduleWrapper = document.getElementById('scheduleWrapper');
    if (loadWrapper) loadWrapper.style.display = 'none';
    if (scheduleWrapper) scheduleWrapper.style.display = '';
    syncScheduleViewSwitch();
}

async function setScheduleViewMode(mode = 'schedule') {
    const nextMode = normalizeScheduleViewMode(mode);
    StaffState.viewMode = nextMode;
    StaffState.showHours = nextMode === 'hours';
    StaffState.showLoadView = nextMode === 'load';
    StaffState.showLinkView = nextMode === 'accounts';

    const loadWrapper = document.getElementById('loadViewWrapper');
    const scheduleWrapper = document.getElementById('scheduleWrapper');
    if (loadWrapper) loadWrapper.style.display = StaffState.showLoadView ? '' : 'none';
    if (scheduleWrapper) scheduleWrapper.style.display = StaffState.showLoadView ? 'none' : '';

    let rangeReloaded = false;
    if (StaffState.showHours && (scheduleHasCommittedRange() || schedulePendingRange())) {
        const target = scheduleNavigationRange();
        rangeReloaded = await goToScheduleRange(target.start, target.end, scheduleNavigationMode());
        if (!rangeReloaded) return;
    } else if (!StaffState.showHours) {
        StaffState.hoursData = null;
    }

    if (StaffState.showLinkView) {
        await fetchLinkStatus();
        renderLinkStatsBar();
    } else {
        removeLinkStatsBar();
    }

    if (!rangeReloaded) {
        syncScheduleViewSwitch();
        if (StaffState.showLoadView) {
            renderLoadView();
        } else {
            renderSchedule();
        }
    }
}

// The toolbar has no view switch any more (A-16), but the retained hours, load and
// accounts modes stay reachable for any [data-schedule-view] trigger on the page.
function bindScheduleViewSwitchControls() {
    const buttons = document.querySelectorAll('[data-schedule-view]');
    if (!buttons.length) {
        resetSchedulePrimaryViewMode();
        return;
    }
    buttons.forEach(button => {
        if (button.dataset.scheduleViewBound === 'true') return;
        button.addEventListener('click', () => setScheduleViewMode(button.dataset.scheduleView));
        button.dataset.scheduleViewBound = 'true';
    });
    syncScheduleViewSwitch();
}

const SCHEDULE_KYIV_CLOCK_FORMAT = typeof Intl !== 'undefined'
    ? new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    })
    : null;

// The park works in Kyiv time: "today" and "past due" must not follow the browser's time zone.
function scheduleKyivNow(now = new Date()) {
    try {
        const parts = Object.fromEntries(SCHEDULE_KYIV_CLOCK_FORMAT.formatToParts(now).map(part => [part.type, part.value]));
        const hours = Number(parts.hour) % 24;
        return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: hours * 60 + Number(parts.minute) };
    } catch {
        return { date: formatDateStr(now), minutes: now.getHours() * 60 + now.getMinutes() };
    }
}

function todayStr() {
    return scheduleKyivNow().date;
}

function normalizeScheduleFocusStaffId(value) {
    const raw = String(value ?? '').trim();
    if (!/^\d+$/.test(raw)) return null;
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function scheduleFocusStaffIdFromLocation() {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search || '');
    return normalizeScheduleFocusStaffId(
        params.get('scheduleStaff')
        || params.get('highlight')
        || params.get('staff')
    );
}

function scheduleStaffById(staffId) {
    const id = normalizeScheduleFocusStaffId(staffId);
    if (!id) return null;
    return StaffState.staff.find(staff => Number(staff.id) === id) || null;
}

function syncScheduleFocusDepartment(staffId) {
    const staff = scheduleStaffById(staffId);
    if (!staff) return false;
    const department = scheduleDisplayDepartmentKey(staff);
    if (department && StaffState.activeDept !== department) {
        StaffState.activeDept = department;
        renderDeptFilter();
    }
    if (department) setScheduleGroupExpanded(department, true);
    return true;
}

function focusScheduleStaffRow(staffId, options = {}) {
    const id = normalizeScheduleFocusStaffId(staffId);
    const tbody = document.getElementById('scheduleBody');
    if (!id || !tbody) return false;

    tbody.querySelectorAll('.is-schedule-focus').forEach(row => row.classList.remove('is-schedule-focus'));
    const row = tbody.querySelector(`[data-schedule-staff-row="${id}"]`);
    if (!row) return false;

    row.classList.add('is-schedule-focus');
    if (options.scroll === false) return true;

    scrollToScheduleTarget(row.querySelector('[data-hr-profile]') || row, { focus: true });
    return true;
}

function scrollToScheduleTarget(target, { focus = false } = {}) {
    const reduceMotion = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const scrollToRow = () => {
        if (!target.isConnected) return;
        target.scrollIntoView({
            block: 'center',
            inline: 'nearest',
            behavior: reduceMotion ? 'instant' : 'smooth'
        });
        if (focus) target.focus({ preventScroll: true });
    };

    if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(scrollToRow);
    } else {
        scrollToRow();
    }
}

function myScheduleDayTarget(dayList) {
    const { staffId, department } = StaffState.self;
    const group = dayList.querySelector(`[data-my-schedule-department="${CSS.escape(department)}"]`);
    const rowSelector = `[data-day-staff="${staffId}"]`;
    return group?.querySelector(rowSelector) || dayList.querySelector(rowSelector) || group?.querySelector('summary');
}

function scrollToMyScheduleRow(options) {
    const { staffId, department } = StaffState.self;
    const dayList = document.querySelector('#scheduleDayList:not([hidden])');
    if (dayList) {
        const target = myScheduleDayTarget(dayList);
        if (target) {
            target.closest('details').open = true;
            scrollToScheduleTarget(target, options);
        }
        return;
    }
    const groupKey = CSS.escape(department);
    const target = document.querySelector(`#scheduleBody [data-schedule-staff-row="${staffId}"][data-schedule-department="${groupKey}"] [data-hr-profile]`)
        || document.querySelector(`#scheduleBody .dept-row[data-dept="${groupKey}"] .schedule-group-toggle`);
    if (target) scrollToScheduleTarget(target, options);
}

async function goToMyScheduleRow() {
    if (!StaffState.self || !scheduleRangeDataReady()) return;
    if (StaffState.showLoadView) await setScheduleViewMode('schedule');
    if (!StaffState.self || !scheduleRangeDataReady()) return;
    const { staffId, department } = StaffState.self;
    const otherDepartmentSelected = StaffState.activeDept !== 'all' && StaffState.activeDept !== department;
    const staff = scheduleStaffById(staffId);
    const targetFilteredOut = staff
        ? !scheduleFinalVisibleStaffSnapshot().visible.some(row => Number(row.id) === staffId)
        : scheduleSearchAutoExpandsGroups() || StaffState.healthFilter !== 'all' || StaffState.workModeFilter !== 'all';
    if (otherDepartmentSelected || targetFilteredOut) {
        StaffState.activeDept = 'all';
        StaffState.searchQuery = '';
        StaffState.healthFilter = 'all';
        StaffState.workModeFilter = 'all';
        renderDeptFilter();
    }
    StaffState.expandedScheduleGroups.add(department);
    renderSchedule();
    scrollToMyScheduleRow({ focus: true });
}

function focusScheduleStaff(staffId, options = {}) {
    const id = normalizeScheduleFocusStaffId(staffId);
    if (!id) return false;
    const layout = document.getElementById('scheduleDisplayMode');
    if (layout) layout.dataset.selected = 'week';

    StaffState.focusedStaffId = id;
    if (options.scroll !== false) StaffState.focusScrollPending = true;
    if (options.syncDepartment !== false) syncScheduleFocusDepartment(id);

    if (options.render !== false && document.getElementById('scheduleBody')) {
        renderSchedule();
    } else if (options.scroll !== false) {
        const applied = focusScheduleStaffRow(id);
        if (applied) StaffState.focusScrollPending = false;
    }

    return true;
}

// ==========================================
// API CALLS
// ==========================================

// The server's scheduleAccess {scope, editableStaffIds, canExport, canCopyAll} is the only source
// for schedule editing, copy/fill week and export (access audit AC-07).
function applyScheduleReadAccess(data) {
    if (!data?.scheduleAccess) return;
    const { scope, readOnly } = data.scheduleAccess;
    StaffState.scheduleAccess = data.scheduleAccess;
    StaffState.scheduleScope = readOnly ? 'read' : scope || null;
    StaffState.scheduleEditableStaffIds = Array.isArray(data.scheduleAccess.editableStaffIds)
        ? data.scheduleAccess.editableStaffIds.map(Number) : [];
    if (data.scheduleAccess.readOnly !== true) {
        StaffState.recoveryReadOnly = false;
        if (typeof syncStaffScheduleCapabilities === 'function') syncStaffScheduleCapabilities();
        return;
    }
    // The legacy Park read lane cannot mutate staff or run the POST workbook export.
    // Server metadata may reduce capabilities, but never grants new permissions.
    StaffState.recoveryReadOnly = true;
    StaffState.canManageSchedule = false;
    StaffState.canManageStaff = false;
    StaffState.canExportSchedule = false;
    ['copyWeekBtn', 'fillWeekBtn', 'exportExcelBtn'].forEach(id => {
        const control = document.getElementById(id);
        if (!control) return;
        control.hidden = true;
        control.disabled = true;
        control.style.display = 'none';
        control.setAttribute('aria-disabled', 'true');
    });
}

function canManageBusinessSchedule() {
    return StaffState.scheduleScope === 'business' && StaffState.scheduleAccess?.canCopyAll === true;
}

function scheduleAccessAllowsEditing() {
    const access = StaffState.scheduleAccess;
    if (!access || access.readOnly === true) return false;
    if (access.scope === 'business') return true;
    return ['profession', 'team'].includes(access.scope) && Array.isArray(access.editableStaffIds)
        && access.editableStaffIds.length > 0;
}

// The server sends {enabled, today, grants} with scheduleAccess, so the lock survives a reload (Г21).
function scheduleDayLockedForClient(date) {
    const lock = StaffState.scheduleAccess?.dayLock;
    if (!date || !lock || lock.enabled === false) return false;
    const today = /^\d{4}-\d{2}-\d{2}$/.test(String(lock.today || '')) ? lock.today : todayStr();
    if (date >= today) return false;
    const grants = Array.isArray(lock.grants) ? lock.grants : [];
    return !grants.some(grant => grant && grant.dateFrom <= date && date <= grant.dateTo
        && (!grant.expiresAt || Date.parse(grant.expiresAt) > Date.now()));
}

function canManageStaffScheduleRecord(staffId = StaffState.editingCell?.staffId, date = null) {
    if (!StaffState.canManageSchedule || StaffState.scheduleScope === 'read') return false;
    if (date && scheduleDayLockedForClient(date)) return false;
    if (canManageBusinessSchedule()) return true;
    return StaffState.scheduleEditableStaffIds.includes(Number(staffId));
}

// Edit right for the «План дня» modal; a closed past day shows why it is read-only.
function scheduleDayPlanCanEdit(staffId, date) {
    const locked = canManageStaffScheduleRecord(staffId) && scheduleDayLockedForClient(date);
    const title = document.getElementById('schModalTitle');
    let notice = document.getElementById('schDayLockNotice');
    if (!notice && title?.parentNode) {
        notice = document.createElement('div');
        notice.id = 'schDayLockNotice';
        notice.className = 'sch-day-lock-notice';
        notice.setAttribute('role', 'note');
        notice.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:8px 0;padding:8px 12px;'
            + 'border-radius:10px;border:1px solid var(--border, rgba(148,163,184,.35));font-size:13px';
        notice.innerHTML = '<span aria-hidden="true">🔒</span><span>День минув — зміни закрито.</span>'
            + '<button type="button" class="btn btn-secondary btn-sm" data-schedule-unlock-request>Відкрити період</button>';
        notice.querySelector('[data-schedule-unlock-request]').addEventListener('click', event => {
            void requestScheduleDayUnlock(notice.dataset.date, event.currentTarget);
        });
        title.parentNode.insertBefore(notice, title.nextSibling);
    }
    if (notice) {
        notice.hidden = !locked;
        notice.dataset.date = date || '';
    }
    return canManageStaffScheduleRecord(staffId, date);
}

// «Відкрити період» (Г21): asks the approvers from settings to reopen a past day for 24 hours.
async function requestScheduleDayUnlock(date, button) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || button?.disabled) return;
    const reason = await promptModal(`Чому потрібно змінити графік за ${date}? Погоджувачі отримають задачу в «Мій день».`, {
        placeholder: 'Причина', okText: 'Надіслати запит'
    });
    if (reason === null || reason === undefined) return;
    if (!String(reason).trim()) {
        showNotification('Вкажіть причину запиту.', 'warning');
        return;
    }
    if (button) { button.disabled = true; button.setAttribute('aria-busy', 'true'); }
    try {
        const res = await staffApiFetch('/api/schedule-unlock/requests', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dateFrom: date, dateTo: date, reason: String(reason).trim() })
        });
        const data = res ? await res.json().catch(() => null) : null;
        if (!res?.ok || !data?.success) {
            showNotification(data?.error || 'Не вдалося надіслати запит на відкриття періоду.', 'error');
            return;
        }
        showNotification(data.existing
            ? 'Запит на цей день уже чекає рішення.'
            : 'Запит надіслано. Після погодження день відкриється на 24 години.', 'success');
    } catch (error) {
        showNotification('Не вдалося надіслати запит на відкриття періоду.', 'error');
    } finally {
        if (button) { button.disabled = false; button.removeAttribute('aria-busy'); }
    }
}

async function fetchHrProfessions() {
    const seq = ++staffProfessionCatalogRequestSeq;
    const context = staffScheduleRequestContext();
    StaffState.professionsLoadState = 'loading';
    try {
        const res = await staffApiFetch('/api/hr/professions');
        if (seq !== staffProfessionCatalogRequestSeq || context !== staffScheduleRequestContext()) return { success: false, stale: true };
        if (!res) return { success: false, stale: true };
        if ([401, 403].includes(res.status)) {
            StaffState.professions = [];
            StaffState.professionsLoadState = 'restricted';
            return { success: false, status: res.status };
        }
        if (!res.ok) throw new Error('Profession catalog unavailable');
        const data = await res.json();
        if (seq !== staffProfessionCatalogRequestSeq || context !== staffScheduleRequestContext()) return { success: false, stale: true };
        if (!data.success || !Array.isArray(data.data)) throw new Error('Invalid profession catalog');
        StaffState.professions = data.data;
        StaffState.professionsLoadState = 'ready';
        return data;
    } catch (err) {
        if (seq !== staffProfessionCatalogRequestSeq || context !== staffScheduleRequestContext()) return { success: false, stale: true };
        console.error('fetchHrProfessions error:', err);
        StaffState.professionsLoadState = 'error';
        return { success: false };
    }
}

async function fetchStaff() {
    const seq = ++staffRosterRequestSeq;
    const context = staffScheduleRequestContext();
    try {
        const res = await staffApiFetch('/api/staff?active=true&includeSelf=true');
        if (!res || seq !== staffRosterRequestSeq || context !== staffScheduleRequestContext()) return { success: false, stale: true };
        const data = await res.json();
        if (seq !== staffRosterRequestSeq || context !== staffScheduleRequestContext()) return { success: false, stale: true };
        if (!res.ok) return { ...data, success: false, status: res.status };
        if (data.success) {
            staffScheduleAccessBlocked = false;
            applyScheduleReadAccess(data);
            StaffState.displayGroups = normalizeScheduleDisplayGroups(data.displayGroups || data.display_groups || StaffState.displayGroups);
            StaffState.scheduleCategoryContract = normalizeScheduleCategoryContract(
                data.scheduleCategoryContract || data.schedule_category_contract || StaffState.scheduleCategoryContract
            );
            StaffState.staff = scheduleableStaffForUi(data.data || []);
            const staffId = normalizeScheduleFocusStaffId(data.self?.staffId);
            const department = normalizeScheduleDisplayGroupKey(data.self?.department);
            StaffState.self = staffId && department ? { staffId, department } : null;
            StaffState.departments = data.departments;
        }
        return data;
    } catch (err) {
        if (seq !== staffRosterRequestSeq || context !== staffScheduleRequestContext()) return { success: false, stale: true };
        console.error('fetchStaff error:', err);
        showNotification('Помилка завантаження персоналу', 'error');
        return { success: false };
    }
}

function isScheduleAbortError(error) {
    return error?.name === 'AbortError';
}

async function parseScheduleReadResponse(response, fallbackError) {
    let data;
    try {
        data = await response.json();
    } catch {
        return {
            success: false,
            status: response.status,
            error: `${fallbackError}: сервер повернув некоректні дані`
        };
    }
    if (!response.ok || data?.success !== true) {
        return {
            success: false,
            status: response.status,
            error: data?.error || `${fallbackError} (HTTP ${response.status})`
        };
    }
    return { success: true, status: response.status, data };
}

async function fetchFreelanceReserve(options = {}) {
    const response = await staffApiFetch('/api/staff?pool=reserve', { signal: options.signal });
    const result = await parseScheduleReadResponse(response, 'Не вдалося завантажити резерв');
    if (!result.success) return result;
    // The pool-specific endpoint selects the candidates even for schedule-only cards.
    const staff = uniqueScheduleStaffById(result.data.data).filter(person => person.is_active === true
        && !person.is_freelance && (person.hr_pool_status == null || person.hr_pool_status === 'reserve'));
    return { success: true, staff };
}

async function fetchSchedule(from, to, options = {}) {
    const context = staffScheduleRequestContext();
    try {
        const res = await staffApiFetch(`/api/staff/schedule?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&include_freelance_reserve=true`, {
            signal: options.signal
        });
        const parsed = await parseScheduleReadResponse(res, 'Не вдалося завантажити графік');
        if (context !== staffScheduleRequestContext()) return { success: false, stale: true };
        if (!parsed.success) return parsed;
        applyScheduleReadAccess(parsed.data);

        const schedule = {};
        const freelanceReserveSchedule = {};
        const scheduleRawEntries = [];
        const entries = parsed.data.data || [];
        const reserveIds = new Set();
        if (StaffState.canManageSchedule && entries.some(entry => entry.hr_pool_status == null
            && entry.segments?.some(segment => segment.workMode === 'freelance'))) {
            const reserve = await fetchFreelanceReserve(options);
            if (context !== staffScheduleRequestContext()) return { success: false, stale: true };
            if (!reserve.success) return reserve;
            for (const person of reserve.staff) reserveIds.add(Number(person.id));
        }
        for (const entry of entries) {
            const normalizedEntry = { ...entry, status: normalizeScheduleStatus(entry.status) };
            if (entry.hr_pool_status === 'reserve' || (entry.hr_pool_status == null && reserveIds.has(Number(entry.staff_id)))) {
                freelanceReserveSchedule[scheduleEntryKey(normalizedEntry)] = normalizedEntry;
                continue;
            }
            scheduleRawEntries.push(normalizedEntry);
            schedule[`${normalizedEntry.staff_id}_${normalizedEntry.date}`] = normalizedEntry;
        }
        const shiftSubstitutionLabels = {};
        for (const item of (parsed.data.shiftSubstitutions || [])) {
            const key = `${item.staff_id}_${item.date}`;
            const label = item.role === 'original'
                ? (item.partial ? 'Частину передано' : 'Зміну передано')
                : (item.partial ? 'Часткова підміна' : 'Підміна');
            (shiftSubstitutionLabels[key] ||= []).push(`${label} №${item.id}`);
        }
        return {
            success: true,
            schedule,
            freelanceReserveSchedule,
            scheduleRawEntries,
            shiftSubstitutionLabels,
            typicalPlans: parsed.data.typicalPlans && typeof parsed.data.typicalPlans === 'object' ? parsed.data.typicalPlans : {},
            shiftTemplates: parsed.data.shiftTemplates && typeof parsed.data.shiftTemplates === 'object' ? parsed.data.shiftTemplates : {},
            displayGroups: normalizeScheduleDisplayGroups(
                parsed.data.displayGroups || parsed.data.display_groups || StaffState.displayGroups
            ),
            scheduleCategoryContract: normalizeScheduleCategoryContract(
                parsed.data.scheduleCategoryContract
                || parsed.data.schedule_category_contract
                || StaffState.scheduleCategoryContract
            )
        };
    } catch (err) {
        if (isScheduleAbortError(err)) return { success: false, aborted: true };
        console.error('fetchSchedule error:', err);
        return { success: false, error: 'Мережева помилка під час завантаження графіка' };
    }
}

async function fetchScheduleAttendance(from, to, options = {}) {
    try {
        const res = await staffApiFetch(`/api/staff/attendance?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
            signal: options.signal
        });
        if (res.status === 403) {
            return {
                success: true,
                attendance: {},
                attendanceSummary: null,
                unavailable: true
            };
        }
        const parsed = await parseScheduleReadResponse(res, 'Не вдалося завантажити attendance');
        if (!parsed.success) return parsed;

        const attendance = {};
        for (const row of (parsed.data.data || [])) {
            const date = String(row.date || '').slice(0, 10);
            if (!row.staff_id || !date) continue;
            attendance[`${row.staff_id}_${date}`] = { ...row, date };
        }
        return {
            success: true,
            attendance,
            attendanceSummary: parsed.data.summary || null,
            unavailable: false
        };
    } catch (err) {
        if (isScheduleAbortError(err)) return { success: false, aborted: true };
        console.error('fetchScheduleAttendance error:', err);
        return { success: false, error: 'Мережева помилка під час завантаження attendance' };
    }
}

function staffingForecastDateKeys(from, to) {
    const fallback = getScheduleDates().map(formatDateStr);
    if (!from || !to) return fallback;
    const start = new Date(`${from}T00:00:00`);
    const end = new Date(`${to}T00:00:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) return fallback;
    const dates = [];
    for (const current = new Date(start); current <= end && dates.length <= 31; current.setDate(current.getDate() + 1)) {
        dates.push(formatDateStr(current));
    }
    return dates.length ? dates : fallback;
}

async function fetchStaffingForecastBookings(from, to) {
    const dates = staffingForecastDateKeys(from, to);
    const nextBookings = {};
    let successCount = 0;
    const token = localStorage.getItem('pzp_token');
    await Promise.all(dates.map(async (date) => {
        try {
            const res = await fetch(`/api/bookings/${encodeURIComponent(date)}`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (!res.ok) throw new Error(`Bookings ${date} ${res.status}`);
            const data = await res.json();
            const rows = Array.isArray(data) ? data : (Array.isArray(data.data) ? data.data : []);
            nextBookings[date] = rows;
            successCount += 1;
        } catch (err) {
            console.warn('fetchStaffingForecastBookings error:', date, err);
            nextBookings[date] = [];
        }
    }));
    StaffState.staffingForecastBookings = nextBookings;
    StaffState.staffingForecastAvailable = successCount > 0;
    return { success: successCount > 0, dates, successCount };
}

async function saveScheduleEntry(staffId, date, shiftStart, shiftEnd, status, note, professionKey = null, dayPlan = null) {
    const payload = { staffId, date, shiftStart, shiftEnd, status, note, professionKey };
    if (dayPlan) {
        payload.segments = dayPlan.segments;
        payload.primaryProfessionKey = dayPlan.primaryProfessionKey;
        if (dayPlan.customFreelanceAmount !== undefined) payload.customFreelanceAmount = dayPlan.customFreelanceAmount;
        if (dayPlan.reserveFreelance) payload.reserveFreelance = true;
        if (dayPlan.expectedUpdatedAt) payload.expectedUpdatedAt = dayPlan.expectedUpdatedAt;
        if (dayPlan.cancelFreelanceSegmentIds?.length) payload.cancelFreelanceSegmentIds = dayPlan.cancelFreelanceSegmentIds;
        if (dayPlan.clearEmptyFreelanceDay) payload.clearEmptyFreelanceDay = true;
    }
    const res = await staffApiFetch('/api/staff/schedule', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
    const result = await res.json();
    if (result?.success !== true && dayPlan?.cancelFreelanceSegmentIds?.length) {
        return { ...result, httpStatus: res.status };
    }
    return result;
}

async function fetchScheduleHistory(staffId, date, options = {}) {
    try {
        const res = await staffApiFetch(`/api/staff/schedule/history/${encodeURIComponent(staffId)}/${encodeURIComponent(date)}?limit=50`, {
            signal: options.signal
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success) return { success: false, data: [], error: data?.error || `HTTP ${res.status}` };
        return { success: true, data: Array.isArray(data.data) ? data.data : [] };
    } catch (err) {
        if (isScheduleAbortError(err)) return { success: false, data: [], aborted: true };
        console.error('fetchScheduleHistory error:', err);
        return { success: false, data: [], error: err?.message || 'Network error' };
    }
}

async function replaceScheduleEntry(scheduleId, replacementStaffId, reason, selection = null) {
    const res = await staffApiFetch(`/api/staff/schedule/${scheduleId}/replace`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            replacement_staff_id: replacementStaffId,
            ...(selection && { selection }),
            reason: reason || null
        })
    });
    return await res.json();
}

async function clearScheduleReplacement(scheduleId) {
    const res = await staffApiFetch(`/api/staff/schedule/${scheduleId}/replacement-clear`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    });
    return await res.json();
}

async function bulkSaveSchedule(entries) {
    const res = await staffApiFetch('/api/staff/schedule/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries })
    });
    return await res.json();
}

async function copyWeekSchedule(fromMonday, toMonday, options = {}) {
    const payload = scheduleCopyWeekPayload(fromMonday, toMonday, options);
    if (payload.error) return { success: false, error: payload.error, copyMode: payload.mode };
    const res = await staffApiFetch('/api/staff/schedule/copy-week', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload.body)
    });
    return await res.json();
}

async function fetchScheduleHours(from, to, options = {}) {
    try {
        const res = await staffApiFetch(`/api/staff/schedule/hours?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, {
            signal: options.signal
        });
        const parsed = await parseScheduleReadResponse(res, 'Не вдалося завантажити години');
        if (!parsed.success) return parsed;
        return { success: true, data: parsed.data.data || null };
    } catch (err) {
        if (isScheduleAbortError(err)) return { success: false, aborted: true };
        console.error('fetchScheduleHours error:', err);
        return { success: false, error: 'Мережева помилка під час завантаження годин' };
    }
}

function scheduleAttendanceRecord(staffId, date) {
    return StaffState.attendance?.[`${staffId}_${date}`] || null;
}

function scheduleAttendanceIsWork(entry = {}) {
    return ['working', 'remote'].includes(normalizeScheduleStatus(entry?.status));
}

function scheduleAttendanceIsExcusedStatus(status) {
    return ['sick', 'vacation', 'day_off', 'dayoff', 'excused'].includes(normalizeScheduleStatus(status));
}

function scheduleAttendanceFormatTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value).slice(0, 5);
    return date.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' });
}

function scheduleAttendancePlannedTimes(entry = {}, record = {}) {
    return {
        start: entry?.shift_start || record?.planned_start || null,
        end: entry?.shift_end || record?.planned_end || null,
        role: entry?.profession_key || null
    };
}

function scheduleAttendanceIsPastDue(date, plannedStart) {
    const now = scheduleKyivNow();
    if (date < now.date) return true;
    if (date > now.date) return false;
    const startMinutes = scheduleTimeToMinutes(plannedStart);
    if (startMinutes === null) return false;
    return now.minutes > startMinutes + SCHEDULE_ATTENDANCE_LATE_GRACE_MINUTES;
}

function scheduleAttendanceBreakIntervals(record = null) {
    const raw = record?.break_intervals ?? record?.breakIntervals;
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) {
        try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
        } catch {
            return [];
        }
    }
    return [];
}

function scheduleAttendanceOpenBreak(record = null) {
    const last = scheduleAttendanceBreakIntervals(record).at(-1);
    return last && (last.startedAt || last.started_at) && !(last.endedAt || last.ended_at) ? last : null;
}

function scheduleAttendanceStatus(entry = null, record = null, date = '') {
    const planned = scheduleAttendancePlannedTimes(entry, record);
    const rawStatus = normalizeScheduleStatus(record?.time_status || record?.status || '');
    const clockIn = record?.clock_in || record?.checkin_at;
    const clockOut = record?.clock_out || record?.checkout_at;
    const lateMinutes = Number(record?.late_minutes || 0);
    const earlyLeaveMinutes = Number(record?.early_leave_minutes || 0);
    const isWork = scheduleAttendanceIsWork(entry);

    if (!entry && !record) return '';
    // Only an attendance mark means "excused"; a planned day off is not an attendance fact.
    if (record && scheduleAttendanceIsExcusedStatus(rawStatus)) return 'excused';
    if (!clockIn && ['absent', 'no_show'].includes(rawStatus)) return 'absent';
    // Г26: a clock-in at or after the planned end is its own state, never lateness.
    if (clockIn && SCHEDULE_ATTENDANCE_AFTER_SHIFT_STATUSES.has(rawStatus)) return 'after_shift';
    if (clockIn && !clockOut) {
        if (scheduleAttendanceOpenBreak(record)) return 'on_break';
        if (date && date < todayStr()) return 'open_past';
        if (lateMinutes > SCHEDULE_ATTENDANCE_LATE_GRACE_MINUTES || rawStatus === 'late') return 'late';
        return 'checked_in';
    }
    if (earlyLeaveMinutes > 0 || rawStatus === 'early_leave') return 'left_early';
    if (clockIn && clockOut) {
        if (lateMinutes > SCHEDULE_ATTENDANCE_LATE_GRACE_MINUTES || rawStatus === 'late') return 'late';
        return 'completed';
    }
    if (record && !clockIn) return 'manual_review';
    if (isWork && scheduleAttendanceIsPastDue(date, planned.start)) return 'absent';
    if (isWork) return 'planned';
    return '';
}

function scheduleAttendanceFactText(details = {}) {
    const arrival = details.actualArrival ? scheduleAttendanceFormatTime(details.actualArrival) : '';
    const leave = details.actualLeave ? scheduleAttendanceFormatTime(details.actualLeave) : '';
    const plannedStart = details.plannedStart ? String(details.plannedStart).slice(0, 5) : '';
    const late = details.isLate ? formatLatenessMinutes(details.lateMinutes, { plus: true }) : '';
    const range = arrival && leave ? `${arrival}–${leave}` : '';
    switch (details.status) {
        case 'planned':
            return { text: plannedStart ? `Очікується з ${plannedStart}` : 'Очікується', shortText: plannedStart ? `з ${plannedStart}` : 'План', tone: 'info' };
        case 'checked_in':
            return { text: arrival ? `Прийшов ${arrival}` : 'Прийшов', shortText: arrival ? `✓ ${arrival}` : '✓', tone: 'ok' };
        case 'on_break':
            return { text: details.breakStartedAt ? `На перерві з ${scheduleAttendanceFormatTime(details.breakStartedAt)}` : 'На перерві', shortText: 'Перерва', tone: 'info' };
        case 'late':
            if (range) return { text: `${late} · ${range}`, shortText: late, tone: 'late' };
            return { text: arrival ? `${late} · прийшов ${arrival}` : late, shortText: late, tone: 'late' };
        case 'left_early': {
            const early = `ранній вихід ${leave}`.trim();
            if (details.isLate) return { text: `${late} · ${early}`, shortText: late, tone: 'late' };
            return { text: range ? `Ранній вихід · ${range}` : 'Ранній вихід', shortText: leave ? `до ${leave}` : 'Раніше', tone: 'info' };
        }
        case 'completed':
            return { text: range ? `Закрито ${range}` : 'Зміну закрито', shortText: '✓', tone: 'ok' };
        case 'open_past':
            return { text: arrival ? `Не закрито · прийшов ${arrival}` : 'Зміну не закрито', shortText: 'Не закр.', tone: 'bad' };
        case 'absent':
            return { text: plannedStart ? `Не вийшов · з ${plannedStart}` : 'Не вийшов', shortText: 'Не вийшов', tone: 'bad' };
        case 'excused':
            return { text: details.label, shortText: details.label === 'Поважна причина' ? 'Поважна' : details.label, tone: 'off' };
        case 'manual_review':
            return { text: 'Перевірити відмітку', shortText: 'Перевір.', tone: 'info' };
        case 'after_shift':
            return { text: details.afterShiftConfirmed ? 'Відмічено після зміни · підтверджено' : 'Відмічено після зміни · чекає підтвердження',
                shortText: 'Після зміни', tone: details.afterShiftConfirmed ? 'off' : 'info' };
        default:
            return { text: details.label || '', shortText: details.label || '', tone: 'off' };
    }
}

// One or two glyphs for the 31-day overview, where a day column is ~30 px wide.
function scheduleAttendanceMiniText(details = {}) {
    if (details.isLate && ['late', 'left_early'].includes(details.status)) return formatLatenessMinutes(details.lateMinutes, { compact: true });
    return {
        planned: '·', checked_in: '✓', completed: '✓', on_break: '‖', left_early: '↓',
        open_past: '!', absent: '✕', excused: 'П', manual_review: '?', after_shift: '»'
    }[details.status] || '';
}

function scheduleAttendanceDetails(entry = null, record = null, date = '') {
    const planned = scheduleAttendancePlannedTimes(entry, record);
    const status = scheduleAttendanceStatus(entry, record, date);
    const rawStatus = normalizeScheduleStatus(record?.time_status || record?.status || '');
    const actualArrival = record?.clock_in || record?.checkin_at || null;
    const actualLeave = record?.clock_out || record?.checkout_at || null;
    const segmentAllocations = Array.isArray(record?.segmentAllocations)
        ? record.segmentAllocations
        : (Array.isArray(record?.segment_allocations) ? record.segment_allocations : []);
    const allocationIssues = Array.isArray(record?.allocationIssues)
        ? record.allocationIssues
        : (Array.isArray(record?.allocation_issues) ? record.allocation_issues : []);
    const lateMinutes = Number(record?.late_minutes || 0);
    const earlyLeaveMinutes = Number(record?.early_leave_minutes || 0);
    const openBreak = scheduleAttendanceOpenBreak(record);
    const details = {
        status,
        label: status === 'excused'
            ? (SCHEDULE_ATTENDANCE_EXCUSED_LABELS[rawStatus] || SCHEDULE_ATTENDANCE_LABELS.excused)
            : (SCHEDULE_ATTENDANCE_LABELS[status] || status),
        plannedStart: planned.start,
        plannedEnd: planned.end,
        plannedRole: planned.role,
        actualArrival,
        actualLeave,
        lateMinutes,
        earlyLeaveMinutes,
        isLate: status !== 'after_shift' && (lateMinutes > SCHEDULE_ATTENDANCE_LATE_GRACE_MINUTES || rawStatus === 'late'),
        afterShiftConfirmed: rawStatus === 'after_shift_ok',
        isEarlyLeave: earlyLeaveMinutes > 0 || rawStatus === 'early_leave',
        onBreak: Boolean(openBreak),
        breakStartedAt: openBreak ? (openBreak.startedAt || openBreak.started_at) : null,
        totalWorkedMinutes: Number(record?.total_worked_minutes || 0),
        plannedMinutes: Number(record?.plannedMinutes ?? record?.planned_minutes ?? entry?.planned_minutes ?? 0),
        actualMinutes: Number(record?.actualMinutes ?? record?.actual_minutes ?? record?.total_worked_minutes ?? 0),
        overtimeMinutes: Number(record?.overtimeMinutes ?? record?.overtime_minutes ?? 0),
        unallocatedGapMinutes: Number(record?.unallocatedGapMinutes ?? record?.unallocated_gap_minutes ?? 0),
        segmentAllocations,
        allocationSource: record?.allocationSource || record?.allocation_source || 'none',
        allocationIssues,
        source: record?.attendance_source || (record ? 'attendance_record' : 'schedule_plan'),
        timeRecordId: record?.time_record_id || null
    };
    const fact = scheduleAttendanceFactText(details);
    details.text = fact.text;
    details.shortText = fact.shortText;
    details.miniText = scheduleAttendanceMiniText(details);
    details.tone = fact.tone;
    details.tooltip = scheduleAttendanceTooltip(details, entry);
    return details;
}

function scheduleAttendanceTooltip(details = {}, entry = null) {
    if (!details.status) return '';
    const segments = scheduleEntrySegmentsForUi(entry, entry?.profession_key);
    const planned = segments.length
        ? segments.map(segment => scheduleSegmentTimeLabel(segment)).join(', ')
        : [details.plannedStart, details.plannedEnd].filter(Boolean).map(value => String(value).slice(0, 5)).join('–');
    const arrival = details.actualArrival ? scheduleAttendanceFormatTime(details.actualArrival) : '';
    const leave = details.actualLeave ? scheduleAttendanceFormatTime(details.actualLeave) : '';
    const allocations = details.segmentAllocations.map(allocation => {
        const role = professionLabel(allocation.professionKey || allocation.profession_key);
        const start = String(allocation.shiftStart || allocation.shift_start || '').slice(0, 5);
        const end = String(allocation.shiftEnd || allocation.shift_end || '').slice(0, 5);
        const minutes = Number(allocation.actualMinutes ?? allocation.actual_minutes ?? 0);
        return `${start}–${end} ${role}: ${formatScheduleMinutes(minutes)}`;
    });
    return [
        `Відмітка: ${details.text || details.label}`,
        planned ? `План: ${planned}` : '',
        arrival ? `Прихід: ${arrival}` : '',
        leave ? `Вихід: ${leave}` : '',
        details.onBreak && details.breakStartedAt ? `Перерва з ${scheduleAttendanceFormatTime(details.breakStartedAt)}` : '',
        details.isLate && details.lateMinutes > 0 ? `Запізнення ${formatLatenessMinutes(details.lateMinutes)}` : '',
        details.isEarlyLeave && details.earlyLeaveMinutes ? `Ранній вихід ${details.earlyLeaveMinutes} хв` : '',
        details.overtimeMinutes ? `Понаднормово ${formatScheduleMinutes(details.overtimeMinutes)}` : '',
        details.actualMinutes > 0 ? `Відпрацьовано ${formatScheduleMinutes(details.actualMinutes)}` : '',
        ...allocations,
        details.unallocatedGapMinutes ? `Поза планом ${formatScheduleMinutes(details.unallocatedGapMinutes)}` : '',
        ...details.allocationIssues.map(issue => issue?.message || 'Потрібна перевірка розподілу часу'),
        details.status === 'open_past' ? 'Вихід не відмічено — закрийте зміну у «Сьогодні» або виправте запис' : ''
    ].filter(Boolean).join('\n');
}

function renderScheduleAttendanceIndicator(staffId, date, entry = null) {
    const record = scheduleAttendanceRecord(staffId, date);
    const details = scheduleAttendanceDetails(entry, record, date);
    if (!details.status) return '';
    // A future plan is already the time line of the cell; only today waits for an arrival.
    if (details.status === 'planned' && date !== todayStr()) return '';
    const warning = details.allocationIssues.length ? '<span class="sch-att-warning" aria-hidden="true">⚠</span>' : '';
    return `<span class="sch-attendance is-${details.status} tone-${details.tone}${details.isLate ? ' is-late-fact' : ''}" title="${escapeHtml(details.tooltip)}">
        <span class="sch-att-text">${warning}${escapeHtml(details.text)}</span>
        <span class="sch-att-short" aria-hidden="true">${warning}${escapeHtml(details.shortText)}</span>
        <span class="sch-att-mini" aria-hidden="true">${escapeHtml(details.miniText)}</span>
    </span>`;
}

function renderScheduleAttendanceSummary(dates = [], staffList = []) {
    const container = document.getElementById('scheduleAttendanceSummary');
    if (!container) return;
    container.innerHTML = '';
    container.hidden = true;
}

// ==========================================
// RENDERING
// ==========================================

function renderDeptFilter() {
    const container = document.getElementById('deptFilter');
    if (!container) return;
    const options = scheduleDepartmentOptions();
    if (StaffState.activeDept !== 'all' && !options.some(option => option.value === StaffState.activeDept)) {
        StaffState.activeDept = 'all';
    }
    // Chips are sized to their text; a department with nobody in it is not offered (the active one stays).
    const renderChip = ({ value, label, count }) => {
        const active = StaffState.activeDept === value;
        const total = Number(count || 0);
        const countLabel = value === 'all' ? `${total} у графіку` : `${total} у відділі`;
        return `<button type="button" class="dept-chip ${active ? 'active' : ''}" data-dept="${escapeHtml(value)}" aria-pressed="${active ? 'true' : 'false'}" aria-label="${escapeHtml(`${label}: ${countLabel}`)}" title="${escapeHtml(`${label}: ${countLabel}`)}" tabindex="${active ? '0' : '-1'}">
            <span class="dept-chip-label">${escapeHtml(label)}</span>
            <strong class="dept-chip-count">${total}</strong>
        </button>`;
    };
    const allCount = uniqueScheduleStaffById(scheduleableStaffForUi(StaffState.staff)).length;
    let html = '<span class="dept-filter-caption" aria-hidden="true">Людей у відділі</span>';
    html += renderChip({ value: 'all', label: 'Всі', count: allCount });
    for (const option of options) {
        if (!Number(option.count || 0) && StaffState.activeDept !== option.value) continue;
        html += renderChip(option);
    }
    container.innerHTML = html;

    if (container.dataset.scheduleDeptFilterBound !== 'true') {
        container.addEventListener('click', event => {
            const chip = event.target.closest('.dept-chip[data-dept]');
            if (!chip || !container.contains(chip)) return;
            selectScheduleDepartment(chip.dataset.dept, { focus: true });
        });
        // One Tab stop for the whole chip row; arrows move between departments.
        container.addEventListener('keydown', event => {
            const chips = [...container.querySelectorAll('.dept-chip[data-dept]')];
            const index = chips.indexOf(event.target.closest?.('.dept-chip'));
            if (index < 0) return;
            const next = { ArrowRight: index + 1, ArrowDown: index + 1, ArrowLeft: index - 1, ArrowUp: index - 1, Home: 0, End: chips.length - 1 }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            const target = chips[(next + chips.length) % chips.length];
            chips.forEach(chip => { chip.tabIndex = chip === target ? 0 : -1; });
            target.focus();
            keepScheduleDepartmentChipVisible(container, target);
        });
        container.dataset.scheduleDeptFilterBound = 'true';
    }
    bindScheduleDepartmentFilterScrollCue(container);
    requestAnimationFrame(() => {
        keepScheduleDepartmentChipVisible(
            container,
            container.querySelector('.dept-chip[aria-pressed="true"]')
        );
        syncScheduleDepartmentFilterScrollCue(container);
    });
    syncScheduleFilterControls();
    updateScheduleHeaderMetrics();
}

function selectScheduleDepartment(department = 'all', options = {}) {
    StaffState.activeDept = department || 'all';
    // Picking a department shows its people at once instead of a collapsed header.
    if (StaffState.activeDept !== 'all') setScheduleGroupExpanded(StaffState.activeDept, true);
    renderDeptFilter();
    renderSchedule();
    if (StaffState.showLoadView) renderLoadView();
    if (options.focus) document.querySelector(`#deptFilter .dept-chip[data-dept="${CSS.escape(StaffState.activeDept)}"]`)?.focus({ preventScroll: true });
}

function keepScheduleDepartmentChipVisible(container, chip) {
    if (!container || !chip) return;
    const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
    if (maxScrollLeft <= 2) return;
    const containerBox = container.getBoundingClientRect();
    const chipBox = chip.getBoundingClientRect();
    const edgeInset = 24;
    let delta = 0;
    if (chipBox.left < containerBox.left + edgeInset) {
        delta = chipBox.left - containerBox.left - edgeInset;
    } else if (chipBox.right > containerBox.right - edgeInset) {
        delta = chipBox.right - containerBox.right + edgeInset;
    }
    if (Math.abs(delta) <= 1) return;
    container.scrollLeft = Math.max(0, Math.min(maxScrollLeft, container.scrollLeft + delta));
}

function syncScheduleDepartmentFilterScrollCue(container = document.getElementById('deptFilter')) {
    if (!container) return;
    const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth);
    container.dataset.canScrollLeft = container.scrollLeft > 2 ? 'true' : 'false';
    container.dataset.canScrollRight = container.scrollLeft < maxScrollLeft - 2 ? 'true' : 'false';
}

function bindScheduleDepartmentFilterScrollCue(container = document.getElementById('deptFilter')) {
    if (!container || container.dataset.scheduleScrollCueBound === 'true') return;
    const sync = () => syncScheduleDepartmentFilterScrollCue(container);
    container.addEventListener('scroll', sync, { passive: true });
    window.addEventListener('resize', sync, { passive: true });
    container.dataset.scheduleScrollCueBound = 'true';
}

function scheduleFiltersAreActive() {
    return Boolean(normalizeScheduleSearchText(StaffState.searchQuery))
        || (StaffState.workModeFilter && StaffState.workModeFilter !== 'all')
        || StaffState.activeDept !== 'all'
        || (StaffState.healthFilter && StaffState.healthFilter !== 'all');
}

function renderScheduleStaffFilterInfo(filteredStaff = null, reserveCount = 0) {
    const info = document.getElementById('scheduleStaffFilterInfo');
    if (!info) return;
    const base = scheduleStaffVisibleWithoutSearch();
    const visible = Array.isArray(filteredStaff) ? filteredStaff : scheduleVisibleStaff();
    const query = normalizeScheduleSearchText(StaffState.searchQuery);
    const filtered = Boolean(query || (StaffState.workModeFilter && StaffState.workModeFilter !== 'all'));
    const summary = filtered
        ? `Показано ${visible.length} з ${base.length}`
        : `${base.length} співробітників у графіку`;
    info.textContent = reserveCount ? `${summary} · З резерву на фрілансі — ${reserveCount}` : summary;
    // The count is visible next to «Фільтри» only while something narrows the list.
    info.dataset.filtered = filtered ? 'true' : 'false';
    syncScheduleFilterControls();
}

function syncScheduleFilterControls() {
    const count = (StaffState.workModeFilter && StaffState.workModeFilter !== 'all' ? 1 : 0)
        + (StaffState.activeDept !== 'all' ? 1 : 0)
        + (StaffState.healthFilter && StaffState.healthFilter !== 'all' ? 1 : 0);
    const badge = document.getElementById('scheduleFiltersCount');
    if (badge) {
        badge.hidden = !count;
        badge.textContent = count ? String(count) : '';
    }
    const button = document.getElementById('scheduleFiltersBtn');
    if (button) button.setAttribute('aria-label', count ? `Фільтри: увімкнено ${count}` : 'Фільтри');
    const reset = document.getElementById('scheduleFiltersResetBtn');
    if (reset) reset.disabled = !scheduleFiltersAreActive();
}

function resetScheduleFilters(options = {}) {
    StaffState.searchQuery = '';
    StaffState.workModeFilter = 'all';
    StaffState.healthFilter = 'all';
    StaffState.activeDept = 'all';
    const search = document.getElementById('scheduleStaffSearch');
    if (search) search.value = '';
    const workMode = document.getElementById('scheduleWorkModeFilter');
    if (workMode) workMode.value = 'all';
    renderDeptFilter();
    renderSchedule();
    if (StaffState.showLoadView) renderLoadView();
    if (options.focus !== false) document.getElementById('scheduleStaffSearch')?.focus({ preventScroll: true });
}

function scheduleEmptyFilterMessage(baseCount = 0) {
    const query = String(StaffState.searchQuery || '').trim();
    const department = StaffState.activeDept === 'all' ? 'Всі' : scheduleDisplayDepartmentLabel(StaffState.activeDept);
    const lead = query ? `Нікого не знайдено за «${query}» у відділі «${department}».` : `Нікого не знайдено у відділі «${department}» за цими фільтрами.`;
    return `${lead} Показано 0 з ${baseCount}.`;
}

function renderScheduleEmptyFilterState(baseCount = 0) {
    const reset = scheduleFiltersAreActive()
        ? '<button type="button" class="btn-page-secondary" data-schedule-reset-filters>Скинути фільтри</button>'
        : '';
    return `<span class="schedule-empty-filter"><span>${escapeHtml(scheduleEmptyFilterMessage(baseCount))}</span>${reset}</span>`;
}

function bindScheduleStaffSearchControls() {
    const workMode = document.getElementById('scheduleWorkModeFilter');
    if (workMode) workMode.value = StaffState.workModeFilter || 'all';
    if (workMode && workMode.dataset.scheduleWorkModeBound !== 'true') {
        workMode.addEventListener('change', () => {
            StaffState.workModeFilter = workMode.value;
            renderSchedule();
        });
        workMode.dataset.scheduleWorkModeBound = 'true';
    }
    const search = document.getElementById('scheduleStaffSearch');
    if (!search) return;
    const stateValue = StaffState.searchQuery || '';
    if (search.value !== stateValue) search.value = stateValue;
    if (search.dataset.scheduleSearchBound === 'true') return;
    search.addEventListener('input', () => {
        StaffState.searchQuery = search.value;
        renderSchedule();
        if (StaffState.showLoadView) renderLoadView();
    });
    search.dataset.scheduleSearchBound = 'true';
}

async function applyScheduleRangeFromInputs() {
    const fromInput = document.getElementById('scheduleDateFrom');
    const toInput = document.getElementById('scheduleDateTo');
    const validation = validateScheduleRange(fromInput?.value, toInput?.value);
    if (!validation.ok) {
        showNotification(validation.error, 'error');
        syncScheduleRangeControls();
        return false;
    }
    return goToScheduleRange(validation.start, validation.end, 'custom');
}

async function applyScheduleRangePreset(preset) {
    if (preset === 'week') {
        const range = getScheduleWindowRange(scheduleWeekPresetStart());
        return goToScheduleRange(range.start, range.end, 'rolling');
    }
    const range = schedulePresetRange(preset);
    if (!range) return false;
    return goToScheduleRange(range.start, range.end, preset);
}

// Popovers of the toolbar (period, filters) and the «Ще» menu share one open/close contract:
// one open at a time, Escape or a click outside closes, focus returns to the button.
const scheduleToolbarPopovers = new Map();

function closeScheduleToolbarPopovers(except = null, options = {}) {
    for (const [trigger, panel] of scheduleToolbarPopovers) {
        if (trigger === except || panel.hidden) continue;
        setScheduleToolbarPopover(trigger, false, options);
    }
}

// The fixed «Мій день» edge tab paints above the toolbar: a dropdown moves aside
// instead of losing its right edge. Phone bottom sheets keep their full width.
function keepScheduleDropdownOffDayTab(panel) {
    panel.style.translate = '';
    const tab = document.querySelector('.crm-day-panel__tab')?.getBoundingClientRect();
    if (!tab?.width || getComputedStyle(panel).position === 'fixed') return;
    const box = panel.getBoundingClientRect();
    if (box.right > tab.left && box.top < tab.bottom && box.bottom > tab.top) {
        panel.style.translate = `${Math.floor(tab.left - box.right - 8)}px`;
    }
}

function setScheduleToolbarPopover(trigger, open, options = {}) {
    const panel = scheduleToolbarPopovers.get(trigger);
    if (!panel) return;
    if (open) closeScheduleToolbarPopovers(trigger, { restoreFocus: false });
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
        panel.dispatchEvent(new CustomEvent('schedule-popover-open'));
        keepScheduleDropdownOffDayTab(panel);
        const first = panel.querySelector('[aria-pressed="true"], [role="menuitem"]:not([hidden]):not(:disabled), button:not([hidden]):not(:disabled), input, select');
        if (options.focus !== false) first?.focus({ preventScroll: true });
    } else if (options.restoreFocus !== false && panel.contains(document.activeElement)) {
        trigger.focus({ preventScroll: true });
    }
}

function bindScheduleToolbarPopover(trigger, panel) {
    if (!trigger || !panel || trigger.dataset.schedulePopoverBound === 'true') return;
    trigger.dataset.schedulePopoverBound = 'true';
    scheduleToolbarPopovers.set(trigger, panel);
    trigger.addEventListener('click', () => setScheduleToolbarPopover(trigger, panel.hidden));
    panel.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        setScheduleToolbarPopover(trigger, false);
    });
    panel.querySelectorAll('[data-schedule-popover-close]').forEach(button => {
        button.addEventListener('click', () => {
            if (panel.id === 'schedulePeriodPopover') syncScheduleRangeControls();
            setScheduleToolbarPopover(trigger, false);
        });
    });
}

function bindScheduleToolbarDismiss() {
    if (document.documentElement.dataset.scheduleToolbarDismissBound === 'true') return;
    document.documentElement.dataset.scheduleToolbarDismissBound = 'true';
    document.addEventListener('pointerdown', event => {
        for (const [trigger, panel] of scheduleToolbarPopovers) {
            if (panel.hidden || !trigger.isConnected) continue;
            if (panel.contains(event.target) || trigger.contains(event.target)) continue;
            setScheduleToolbarPopover(trigger, false, { restoreFocus: false });
        }
    });
    // A chip or filter re-render can drop focus to <body>; Escape must still close the popover.
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        const active = document.activeElement;
        for (const [trigger, panel] of scheduleToolbarPopovers) {
            if (panel.hidden || !trigger.isConnected) continue;
            if (active && active !== document.body && !trigger.contains(active)) continue;
            setScheduleToolbarPopover(trigger, false, { restoreFocus: false });
            trigger.focus({ preventScroll: true });
        }
    });
}

function bindScheduleRangeControls() {
    const toggle = document.getElementById('weekLabel');
    const popover = document.getElementById('schedulePeriodPopover');
    bindScheduleToolbarPopover(toggle, popover);
    popover?.addEventListener('schedule-popover-open', syncScheduleRangeControls);
    const applyBtn = document.getElementById('applyScheduleRangeBtn');
    const fromInput = document.getElementById('scheduleDateFrom');
    const toInput = document.getElementById('scheduleDateTo');
    const applyAndClose = async () => {
        const request = applyScheduleRangeFromInputs();
        if (toggle && fromInput?.value && toInput?.value && validateScheduleRange(fromInput.value, toInput.value).ok) {
            setScheduleToolbarPopover(toggle, false);
        }
        return request;
    };

    syncScheduleRangeControls();
    if (applyBtn && applyBtn.dataset.scheduleRangeBound !== 'true') {
        applyBtn.addEventListener('click', applyAndClose);
        applyBtn.dataset.scheduleRangeBound = 'true';
    }
    [fromInput, toInput].forEach(input => {
        if (!input || input.dataset.scheduleRangeBound === 'true') return;
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                applyAndClose();
            }
        });
        input.dataset.scheduleRangeBound = 'true';
    });
    document.querySelectorAll('[data-schedule-range-preset]').forEach(button => {
        if (button.dataset.scheduleRangeBound === 'true') return;
        button.addEventListener('click', () => {
            const request = applyScheduleRangePreset(button.dataset.scheduleRangePreset);
            if (toggle) setScheduleToolbarPopover(toggle, false);
            return request;
        });
        button.dataset.scheduleRangeBound = 'true';
    });
}

function syncScheduleMoreMenuItems() {
    const ocrPanel = document.getElementById('scheduleOcrPanel');
    const ocrOpen = document.getElementById('scheduleOcrOpenBtn');
    if (ocrOpen) ocrOpen.hidden = !ocrPanel || ocrPanel.hidden;
    const menu = document.getElementById('scheduleMoreMenu');
    if (!menu) return;
    // Other streams append plain buttons to #staffScheduleActions; give them menu semantics.
    menu.querySelectorAll('button:not([role])').forEach(item => item.setAttribute('role', 'menuitem'));
    const markerToggle = menu.querySelector('[data-schedule-marker-toggle]');
    if (markerToggle) {
        const markerBar = document.getElementById('scheduleMarkerBar');
        markerToggle.hidden = !markerBar || markerBar.hidden;
        markerToggle.setAttribute('aria-pressed', document.body.classList.contains('staff-schedule-marker-open') ? 'true' : 'false');
    }
    menu.querySelectorAll('[data-schedule-more-proxy]').forEach(item => {
        const source = document.getElementById(item.dataset.scheduleMoreProxy);
        item.hidden = !source || source.hidden;
        item.disabled = Boolean(source?.disabled);
    });
}

function scheduleMoreMenuItems(menu) {
    return [...menu.querySelectorAll('[role="menuitem"], a[href]')]
        .filter(item => !item.hidden && !item.disabled && item.getClientRects().length);
}

// «Ще» opens to the left; when the wrapped toolbar puts it at the row start, that side is under the sidebar.
function alignScheduleMoreMenu(menu) {
    menu.classList.remove('is-start-aligned');
    const bar = menu.closest('.staff-schedule-command-bar')?.getBoundingClientRect();
    const anchor = menu.parentElement?.getBoundingClientRect();
    const box = menu.getBoundingClientRect();
    if (!bar || !anchor) return;
    menu.classList.toggle('is-start-aligned', box.left < bar.left && anchor.left + box.width <= bar.right);
}

function bindScheduleMoreMenu() {
    const trigger = document.getElementById('scheduleMoreBtn');
    const menu = document.getElementById('scheduleMoreMenu');
    if (!trigger || !menu || menu.dataset.scheduleMoreBound === 'true') return;
    menu.dataset.scheduleMoreBound = 'true';
    menu.addEventListener('schedule-popover-open', () => {
        syncScheduleMoreMenuItems();
        syncScheduleBulkActionLabels();
        alignScheduleMoreMenu(menu);
    });
    bindScheduleToolbarPopover(trigger, menu);
    trigger.addEventListener('keydown', event => {
        if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        setScheduleToolbarPopover(trigger, true, { focus: false });
        const items = scheduleMoreMenuItems(menu);
        (event.key === 'ArrowUp' ? items[items.length - 1] : items[0])?.focus();
    });
    menu.addEventListener('keydown', event => {
        const items = scheduleMoreMenuItems(menu);
        const index = items.indexOf(document.activeElement);
        const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[event.key];
        if (event.key === 'Tab') {
            setScheduleToolbarPopover(trigger, false, { restoreFocus: false });
            return;
        }
        if (next === undefined || !items.length) return;
        event.preventDefault();
        items[(next + items.length) % items.length].focus();
    });
    // Every action closes the menu first; the action's own handler (bound by id) then runs.
    menu.addEventListener('click', event => {
        const item = event.target.closest('[role="menuitem"]');
        if (!item || item.disabled) return;
        setScheduleToolbarPopover(trigger, false, { restoreFocus: false });
        const proxy = item.dataset.scheduleMoreProxy;
        if (proxy) document.getElementById(proxy)?.click();
        // Phones: the marker strip stays folded until it is asked for (it is an editing tool).
        if (item.hasAttribute('data-schedule-marker-toggle')) toggleScheduleBrush();
    });
    document.getElementById('scheduleOcrOpenBtn')?.addEventListener('click', openScheduleOcrDialog);
    const help = document.getElementById('scheduleAttendanceHelpDialog');
    document.getElementById('scheduleAttendanceHelpBtn')?.addEventListener('click', () => help?.showModal());
    help?.addEventListener('click', event => {
        if (event.target === help || event.target.closest('[data-schedule-help-close]')) help.close();
    });
    help?.addEventListener('close', () => trigger.focus());
}

function openScheduleOcrDialog() {
    const dialog = document.getElementById('scheduleOcrDialog');
    const panel = document.getElementById('scheduleOcrPanel');
    if (!dialog || !panel || panel.hidden) return;
    panel.open = true;
    if (!dialog.open) dialog.showModal();
    if (dialog.dataset.scheduleOcrBound !== 'true') {
        dialog.dataset.scheduleOcrBound = 'true';
        dialog.querySelector('[data-schedule-ocr-close]')?.addEventListener('click', () => dialog.close());
        dialog.addEventListener('close', () => document.getElementById('scheduleMoreBtn')?.focus({ preventScroll: true }));
    }
    document.getElementById('scheduleOcrFile')?.focus();
}

// On the phone the department chips live inside «Фільтри»; on wider screens they are a row under the toolbar.
function syncScheduleToolbarPlacement() {
    const chips = document.getElementById('deptFilter');
    const slot = document.querySelector('[data-schedule-filters-depts]');
    const marker = document.querySelector('[data-schedule-marker-slot]');
    if (!chips || !slot || !marker) return;
    if (isScheduleScreenPhone()) {
        if (chips.parentElement !== slot) slot.append(chips);
    } else if (chips.previousElementSibling !== marker) {
        marker.after(chips);
    }
}

function focusScheduleDataStart() {
    const list = document.querySelector('#scheduleDayList:not([hidden])');
    const target = list?.querySelector('[data-day-strip] [aria-pressed="true"], [data-day-staff]')
        || document.getElementById('scheduleWrapper');
    target?.focus({ preventScroll: false });
}

// Phone shell of /staff (Г2): the CRM header goes away, ☰ and the pulse tabs join the toolbar,
// and the rest of the header moves into the drawer.
let scheduleCompactMoves = [];
let scheduleCompactScrollBound = false;
let scheduleCompactScrollY = 0;

function syncScheduleCompactShell() {
    const compact = shouldAutoInitStaffSchedulePage() && isScheduleScreenPhone();
    if (document.body.classList.contains('staff-schedule-compact') === compact) return;
    const row = document.querySelector('.schedule-toolbar-row');
    const toggle = document.getElementById('sidebarToggle');
    const sidebar = document.getElementById('sidebarNav');
    if (!row || !toggle || !sidebar) return;
    if (compact) {
        const move = (node, parent, before = null) => {
            if (!node) return;
            const mark = document.createComment('staff-compact');
            node.before(mark);
            parent.insertBefore(node, before);
            scheduleCompactMoves.push([node, mark]);
        };
        const headerContent = toggle.parentElement;
        const tools = document.createElement('div');
        tools.id = 'staffDrawerTools';
        tools.className = 'staff-drawer-tools';
        sidebar.append(tools);
        const dot = headerContent.querySelector('[data-ws-status-dot]');
        move(toggle, row, row.firstChild);
        move(dot, row, toggle.nextSibling);
        [...headerContent.children].forEach(node => move(node, tools));
        move(document.querySelector('.staff-pulse-nav'), row);
        // The drawer closes before the tool opens its own dialog.
        tools.addEventListener('click', () => sidebar.querySelector('#sidebarMobileClose')?.click(), true);
    } else {
        for (const [node, mark] of scheduleCompactMoves.reverse()) mark.replaceWith(node);
        scheduleCompactMoves = [];
        document.getElementById('staffDrawerTools')?.remove();
    }
    document.body.classList.toggle('staff-schedule-compact', compact);
    document.body.classList.remove('staff-schedule-tabs-hidden');
    bindScheduleCompactScroll();
    trackScheduleBarHeight(compact);
    // The sidebar recalculates its drawer state on resize.
    window.dispatchEvent(new Event('resize'));
}

// The sticky day strip and department headers sit right under the command bar,
// whose height changes when the tabs fold away.
let scheduleBarObserver = null;
function trackScheduleBarHeight(compact) {
    scheduleBarObserver?.disconnect();
    scheduleBarObserver = null;
    const bar = document.querySelector('.staff-schedule-command-bar');
    if (!compact || !bar) {
        document.body.style.removeProperty('--schedule-bar-h');
        return;
    }
    const apply = () => document.body.style.setProperty('--schedule-bar-h', Math.round(bar.getBoundingClientRect().height) + 'px');
    apply();
    if (typeof ResizeObserver === 'function') {
        scheduleBarObserver = new ResizeObserver(apply);
        scheduleBarObserver.observe(bar);
    }
}

// Horizontal swipe on the day list moves to the previous / next day.
// Vertical scrolling wins: a swipe must be mostly horizontal and at least 60px.
function bindScheduleDaySwipe(list) {
    if (list.dataset.daySwipeBound === 'true') return;
    list.dataset.daySwipeBound = 'true';
    let start = null;
    list.addEventListener('pointerdown', event => {
        start = event.pointerType === 'mouse' || event.target.closest('[data-day-strip]')
            ? null : { x: event.clientX, y: event.clientY, id: event.pointerId };
    });
    const finish = event => {
        const origin = start;
        start = null;
        if (!origin || origin.id !== event.pointerId || event.type === 'pointercancel') return;
        const dx = event.clientX - origin.x;
        const dy = event.clientY - origin.y;
        if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        const chips = [...list.querySelectorAll('[data-day-strip] [data-day]')];
        const index = chips.findIndex(chip => chip.getAttribute('aria-pressed') === 'true');
        chips[index + (dx < 0 ? 1 : -1)]?.click();
    };
    list.addEventListener('pointerup', finish);
    list.addEventListener('pointercancel', finish);
}

// Tabs hide while scrolling down and return on the way up.
function bindScheduleCompactScroll() {
    if (scheduleCompactScrollBound) return;
    scheduleCompactScrollBound = true;
    window.addEventListener('scroll', event => {
        if (!document.body.classList.contains('staff-schedule-compact')) return;
        const node = event.target === document ? document.scrollingElement : event.target;
        const wrapper = document.getElementById('scheduleWrapper');
        if (!wrapper || !node || node === wrapper || !node.contains(wrapper)) return;
        const y = node.scrollTop;
        const delta = y - scheduleCompactScrollY;
        if (y > 40 && Math.abs(delta) < 12) return;
        scheduleCompactScrollY = y;
        document.body.classList.toggle('staff-schedule-tabs-hidden', y > 80 && delta > 0);
    }, { passive: true, capture: true });
}

function bindScheduleSearchToggle() {
    const button = document.getElementById('scheduleSearchToggle');
    const row = button?.closest('.schedule-toolbar-row');
    const search = document.getElementById('scheduleStaffSearch');
    if (!button || !row || !search || button.dataset.scheduleSearchToggleBound === 'true') return;
    button.dataset.scheduleSearchToggleBound = 'true';
    const set = open => {
        row.classList.toggle('is-search-open', open);
        button.setAttribute('aria-expanded', String(open));
    };
    button.addEventListener('click', () => {
        const open = !row.classList.contains('is-search-open');
        set(open);
        if (open) search.focus();
        else if (search.value) {
            search.value = '';
            search.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
    search.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || search.value) return;
        set(false);
        button.focus();
    });
    if (StaffState.searchQuery) set(true);
}

function bindScheduleToolbar() {
    bindScheduleToolbarDismiss();
    syncScheduleCompactShell();
    bindScheduleSearchToggle();
    bindScheduleMoreMenu();
    bindScheduleToolbarPopover(document.getElementById('scheduleFiltersBtn'), document.getElementById('scheduleFiltersPanel'));
    const reset = document.getElementById('scheduleFiltersResetBtn');
    if (reset && reset.dataset.scheduleResetBound !== 'true') {
        reset.dataset.scheduleResetBound = 'true';
        reset.addEventListener('click', () => resetScheduleFilters({ focus: false }));
    }
    const region = document.getElementById('scheduleDataRegion');
    if (region && region.dataset.scheduleResetBound !== 'true') {
        region.dataset.scheduleResetBound = 'true';
        region.addEventListener('click', event => {
            if (event.target.closest('[data-schedule-reset-filters]')) resetScheduleFilters();
        });
    }
    const skip = document.querySelector('[data-schedule-skip-link]');
    if (skip && skip.dataset.scheduleSkipBound !== 'true') {
        skip.dataset.scheduleSkipBound = 'true';
        // A hash link would be read as an HR tab route, so move focus directly.
        skip.addEventListener('click', event => {
            event.preventDefault();
            focusScheduleDataStart();
        });
    }
    syncScheduleToolbarPlacement();
    syncScheduleFilterControls();
    syncScheduleMoreMenuItems();
}

function renderWeekLabel() {
    const dates = getScheduleDates();
    const from = dates[0];
    const to = getScheduleRangeEnd(dates);
    const label = formatScheduleRangeLabel(from, to);
    const weekLabel = document.getElementById('weekLabel');
    if (weekLabel) {
        weekLabel.textContent = label;
        weekLabel.dataset.shortLabel = formatScheduleRangeShortLabel(from, to);
        weekLabel.setAttribute('aria-label', `Період: ${label}. Обрати період`);
    }
    syncScheduleRangeControls();
    syncScheduleBulkActionLabels();
    updateScheduleHeaderMetrics();
}

function setScheduleHeaderMetricText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value === null || value === undefined || value === '' ? '-' : String(value);
}

function formatScheduleActiveLabel(active) {
    const count = Number(active || 0);
    if (count === 1) return '1 активний';
    return `${count} активні`;
}

function scheduleHeaderMetricsFromState(summary = null, staffList = null) {
    const period = document.getElementById('weekLabel')?.textContent?.trim() || '-';
    const department = StaffState.activeDept === 'all'
        ? 'Всі'
        : scheduleDisplayDepartmentLabel(StaffState.activeDept);
    const visibleStaff = Array.isArray(staffList) ? staffList : scheduleVisibleStaff();
    const safeVisibleStaff = Array.isArray(visibleStaff) ? visibleStaff : [];
    const activeSummary = summary || summarizeScheduleToday(safeVisibleStaff);
    const active = Number(activeSummary?.working || 0) + Number(activeSummary?.remote || 0);

    return {
        period,
        department,
        visibleStaffCount: safeVisibleStaff.length,
        activeTodayLabel: formatScheduleActiveLabel(active)
    };
}

function updateScheduleHeaderMetrics(summary = null, staffList = null) {
    // Staff header chips come from local schedule state: week label, active department, visible rows, and today's active shifts.
    const metrics = scheduleHeaderMetricsFromState(summary, staffList);

    setScheduleHeaderMetricText('scheduleHeaderPeriod', metrics.period);
    setScheduleHeaderMetricText('scheduleHeaderDepartment', metrics.department);
    setScheduleHeaderMetricText('scheduleHeaderStaffCount', metrics.visibleStaffCount);
    setScheduleHeaderMetricText('scheduleHeaderStatus', metrics.activeTodayLabel);
}

function summarizeScheduleToday(staffList = null) {
    const today = todayStr();
    const filtered = Array.isArray(staffList) ? staffList : scheduleVisibleStaff();
    const safeFiltered = Array.isArray(filtered) ? filtered : [];
    const summary = { date: today, total: safeFiltered.length, working: 0, dayoff: 0, vacation: 0, sick: 0, remote: 0, unset: 0, replacements: 0 };
    for (const s of safeFiltered) {
        const entry = StaffState.schedule[`${s.id}_${today}`];
        if (!entry) {
            summary.unset++;
        } else {
            if (isReplacementEntry(entry)) summary.replacements++;
            if (entry.status === 'working') summary.working++;
            else if (entry.status === 'dayoff') summary.dayoff++;
            else if (entry.status === 'vacation') summary.vacation++;
            else if (entry.status === 'sick') summary.sick++;
            else if (entry.status === 'remote') summary.remote++;
        }
    }
    return summary;
}

function summarizeScheduleRange(staffList = null, dates = getScheduleDates()) {
    const filtered = Array.isArray(staffList) ? staffList : scheduleVisibleStaff();
    const safeDates = Array.isArray(dates) && dates.length ? dates : getScheduleDates();
    const summary = {
        days: safeDates.length,
        total: filtered.length,
        cells: filtered.length * safeDates.length,
        working: 0,
        dayoff: 0,
        vacation: 0,
        sick: 0,
        remote: 0,
        unset: 0,
        replacements: 0
    };
    for (const s of filtered) {
        for (const d of safeDates) {
            const ds = typeof d === 'string' ? d : formatDateStr(d);
            const entry = StaffState.schedule[`${s.id}_${ds}`];
            if (!entry) {
                summary.unset++;
                continue;
            }
            const status = normalizeScheduleStatus(entry.status);
            if (isReplacementEntry(entry)) summary.replacements++;
            if (status === 'working') summary.working++;
            else if (status === 'dayoff') summary.dayoff++;
            else if (status === 'vacation') summary.vacation++;
            else if (status === 'sick') summary.sick++;
            else if (status === 'remote') summary.remote++;
            else summary.unset++;
        }
    }
    return summary;
}

function renderSummary(staffList = null, dates = getScheduleDates()) {
    const container = document.getElementById('scheduleSummary');
    const filtered = Array.isArray(staffList) ? staffList : scheduleVisibleStaff();
    if (container) {
        container.innerHTML = '';
        container.hidden = true;
    }
    updateScheduleHeaderMetrics(summarizeScheduleToday(filtered), filtered);
}

function renderEmpRow(emp, dates, today, health = null, options = {}) {
    const employeeName = scheduleStaffDisplayName(emp);
    const initials = employeeName.split(' ').map(w => w[0]).join('').slice(0, 2);
    const hoursData = StaffState.hoursData?.[emp.id];
    const hoursLabel = hoursData ? `${hoursData.totalHours}г / ${hoursData.workingDays}д` : '';
    const isFreelance = emp.is_freelance;
    const linkBadge = renderLinkBadge(emp);
    const cardBadges = renderStaffCardBadges(emp);
    const rowHealthIssues = scheduleHealthRowIssues(health, emp.id);
    const rowHealthSeverity = scheduleHealthSeverity(rowHealthIssues);
    const rowHealthClass = rowHealthSeverity !== 'ok' ? `has-health-${rowHealthSeverity}` : '';
    const rowHealthBadges = renderScheduleHealthBadges(rowHealthIssues, 'row');
    const roleSummary = staffCardRoleSummary(emp) || emp.position || '';
    const hrLink = renderHrCrosslink(emp);
    const avatarColor = emp.color || (isFreelance ? '#94A3B8' : '#6366F1');
    const focusClass = Number(StaffState.focusedStaffId) === Number(emp.id) ? 'is-schedule-focus' : '';
    const departmentKey = normalizeScheduleDisplayGroupKey(options.department || '');
    const scheduleProfessionKey = scheduleProfessionKeyForDepartment(emp, departmentKey);
    const splitDepartmentKey = departmentKey && staffScheduleDepartmentKeys(emp).length > 1 ? departmentKey : '';
    const departmentAttributes = departmentKey
        ? ` data-schedule-department="${escapeHtml(departmentKey)}"`
        : '';
    const professionAttributes = scheduleProfessionKey
        ? ` data-schedule-profession="${escapeHtml(scheduleProfessionKey)}"`
        : '';
    const subGroup = options.subGroup || null;
    const subGroupIdentity = scheduleSubGroupIdentity(subGroup || {});
    const subGroupAttributes = subGroupIdentity
        ? ` data-schedule-subgroup="${escapeHtml(subGroupIdentity)}" data-schedule-subgroup-label="${escapeHtml(subGroup.label || '')}"`
        : '';
    const focusAttributes = focusClass ? ' aria-current="true"' : '';
    const isSelf = Number(emp.id) === StaffState.self?.staffId;
    const selfBadge = isSelf ? '<span class="schedule-self-badge">Ви</span>' : '';
    let html = `<tr class="${isFreelance ? 'emp-freelance' : ''} ${rowHealthClass} ${focusClass}" data-schedule-staff-row="${Number(emp.id)}"${departmentAttributes}${professionAttributes}${subGroupAttributes}${focusAttributes}>`;
    html += `<td>
        <div class="emp-cell" data-hr-profile="${emp.id}" role="link" tabindex="0"
             title="Відкрити HR профіль: ${escapeHtml(employeeName)}"
             aria-label="Відкрити HR профіль: ${escapeHtml(employeeName)}${isSelf ? ' (Ви)' : ''}">
            ${renderStaffCardAvatar(emp, initials, avatarColor)}
            <div class="emp-info">
                <span class="emp-name"><span class="emp-name-text" title="${escapeHtml(employeeName)}">${escapeHtml(employeeName)}</span>${selfBadge}${hrLink}</span>
                <span class="emp-position" title="${escapeHtml(roleSummary)}">${escapeHtml(roleSummary)} ${linkBadge}</span>
                <span class="emp-readiness">${cardBadges}${rowHealthBadges}</span>
                <span class="emp-hours">${hoursLabel}</span>
            </div>
        </div>
    </td>`;

    for (const d of dates) {
        const ds = formatDateStr(d);
        const isToday = ds === today;
        const isWeekend = d.getDay() === 0 || d.getDay() === 6;
        const dayEntry = StaffState.schedule[`${emp.id}_${ds}`];
        const entry = scheduleEntryForDepartmentRow(dayEntry, emp, splitDepartmentKey);
        const busyElsewhere = Boolean(dayEntry && !entry);
        const status = entry ? entry.status : 'unset';
        const shiftStart = entry?.shift_start;
        const shiftEnd = entry?.shift_end;
        const icon = STATUS_ICONS[status] || '';
        const isReplacement = isReplacementEntry(entry);
        const loadMeta = scheduleShiftLoadMeta({ ...entry, status, date: ds, shift_start: shiftStart, shift_end: shiftEnd });
        const loadClass = loadMeta.className || '';
        const cellHealthIssues = scheduleHealthCellIssues(health, emp.id, ds);
        const cellHealthSeverity = scheduleHealthSeverity(cellHealthIssues);
        const cellHealthClass = cellHealthSeverity !== 'ok' ? `has-health-${cellHealthSeverity}` : '';
        const cellHealthBadges = renderScheduleHealthBadges(cellHealthIssues, 'cell');
        const attendanceRecord = scheduleAttendanceRecord(emp.id, ds);
        const attendanceDetails = scheduleAttendanceDetails(entry, attendanceRecord, ds);
        const overnightCarry = scheduleOvernightCarry(emp.id, ds);
        let primaryContent = '';
        const metaContent = [];
        if ((status === 'working' || status === 'remote') && (shiftStart && shiftEnd || entry?.segments?.length)) {
            primaryContent = renderScheduleCellSegments(
                entry,
                entry?.profession_key || emp.role_type,
                scheduleProfessionKey,
                isScheduleCompactMonth(dates.length),
                ds,
                dayEntry
            );
            if (isReplacement) {
                metaContent.push(`<span class="sch-replacement-badge">Заміна</span>`);
                metaContent.push(`<span class="sch-replacement-from">за ${escapeHtml(entry.original_staff_name || 'працівника')}</span>`);
            }
            if (status === 'remote') metaContent.push(`<span class="sch-label"><span class="sch-icon">${icon}</span> Відд.</span>`);
        } else if (status === 'working') {
            primaryContent = `<span class="sch-label"><span class="sch-icon">${icon}</span> Роб.</span>`;
        } else if (status === 'unset') {
            const typicalPlan = overnightCarry || busyElsewhere ? null : scheduleTypicalPlanForCell(emp.id, ds, scheduleProfessionKey);
            primaryContent = overnightCarry ? '' : typicalPlan
                ? `<span class="sch-label sch-typical-plan" title="Типовий план, ще не підтверджено"><span class="sch-time">${escapeHtml(scheduleShortTimeRange(typicalPlan.startTime, typicalPlan.endTime))}</span> <span class="sch-typical-tag">типова</span></span>`
                : `<span class="sch-label sch-unset"><span class="sch-icon">${icon}</span></span>`;
        } else {
            primaryContent = `<span class="sch-label"><span class="sch-icon">${icon}</span> ${STAFF_SCHEDULE_STATUS_LABELS[status] || status}</span>`;
        }
        const carryContent = overnightCarry
            ? `<span class="sch-overnight-carry" title="${escapeHtml(`Нічна зміна з попереднього дня триває до ${overnightCarry.end}`)}"><span class="sch-carry-word">нічна </span><span class="sch-carry-to">до </span>${escapeHtml(overnightCarry.end)}</span>`
            : '';

        if (entry?.note) {
            metaContent.push(`<span class="sch-note">${escapeHtml(entry.note)}</span>`);
        }
        // The day's blocks are in another department row, and so is the substitution they cover.
        const substitutionLabels = busyElsewhere ? [] : StaffState.shiftSubstitutionLabels?.[`${emp.id}_${ds}`] || [];
        const substitutionContent = substitutionLabels.map(label => `<span class="sch-substitution-label">${escapeHtml(label)}</span>`).join('');
        const attendanceIndicator = renderScheduleAttendanceIndicator(emp.id, ds, entry);
        // Line priority when space is short: time, attendance fact, role, then note/replacement (CSS clamps the rest).
        const cellContent = `${carryContent}<span class="sch-cell-main">${primaryContent}</span>${attendanceIndicator ? `<span class="sch-cell-attendance">${attendanceIndicator}</span>` : ''}${metaContent.length ? `<span class="sch-cell-meta">${metaContent.join('')}</span>` : ''}${substitutionContent}`;

        const cellTitle = [
            scheduleEntryTitle(emp, ds, entry, shiftStart, shiftEnd, dayEntry),
            overnightCarry ? `Нічна зміна: ${overnightCarry.label}` : '',
            attendanceDetails.tooltip || '',
            scheduleHealthIssueSummary(cellHealthIssues)
        ].filter(Boolean).join('\n');
        const cellAriaLabel = scheduleCellAriaLabel(emp, ds, entry, status, shiftStart, shiftEnd, attendanceDetails, cellHealthIssues, substitutionLabels, overnightCarry, dayEntry);
        const dayClasses = `${isToday ? 'today-col' : ''} ${isWeekend ? 'is-weekend' : ''} ${isReplacement ? 'is-replacement' : ''}`;

        html += `<td class="schedule-day-cell status-${status} ${dayClasses} ${cellHealthClass}">
            <div class="sch-cell status-${status} ${loadClass} ${dayClasses} ${cellHealthClass}"
                 role="button" tabindex="0" aria-label="${escapeHtml(cellAriaLabel)}"
                 data-staff="${emp.id}" data-date="${ds}"${departmentAttributes}${professionAttributes}
                 data-shift-load="${loadMeta.bucket || ''}" data-shift-ratio="${loadMeta.label || ''}"
                 data-schedule-id="${entry?.id || ''}" data-hr-shift="${entry?.hr_shift_id || ''}"
                 title="${escapeHtml(cellTitle)}">
                ${cellContent}
            </div>
            ${cellHealthBadges}
        </td>`;
    }
    html += `</tr>`;
    return html;
}

// Which professions belong to a person's row in this department.
// A block of a profession outside the person's departments has no row of its own: the main row keeps it.
function scheduleRowProfessionMatcher(staff = {}, departmentKey = '') {
    const canonical = scheduleCanonicalDisplayGroupKey(staff);
    const ownDepartments = new Set(staffScheduleDepartmentKeys(staff));
    return professionKey => {
        const group = scheduleProfessionDisplayGroupKey(professionKey);
        return group && ownDepartments.has(group) ? group === departmentKey : canonical === departmentKey;
    };
}

// Г16: a person in two departments shows in each department row only the blocks of that department's
// professions. Returns the entry as is, a copy with the matching blocks, or null when every block is elsewhere.
function scheduleEntryForDepartmentRow(entry, staff = {}, departmentKey = '') {
    if (!entry || !departmentKey || !schedulePlanIsWorkingStatus(entry.status)) return entry;
    const belongsHere = scheduleRowProfessionMatcher(staff, departmentKey);
    const segments = scheduleEntrySegmentsForUi(entry, staff.role_type);
    const kept = segments.filter(segment => belongsHere(segment.professionKey));
    if (kept.length === segments.length) return entry;
    if (!kept.length) return null;
    const rawSegments = (Array.isArray(entry.segments) ? entry.segments : [])
        .filter(raw => belongsHere(normalizeProfessionKey(raw.professionKey || raw.profession_key || staff.role_type)));
    return {
        ...entry,
        segments: rawSegments,
        profession_key: kept[0].professionKey,
        shift_start: kept[0].shiftStart,
        shift_end: kept.at(-1).shiftEnd
    };
}

function scheduleCellFromEvent(event, tbody) {
    const target = event.target;
    if (!target || typeof target.closest !== 'function') return null;
    if (target.closest('button, a, input, select, textarea, [data-health-detail]')) return null;
    const cell = target.closest('.sch-cell');
    if (!cell || (tbody && !tbody.contains(cell))) return null;
    return cell;
}

function openScheduleCell(cell, target = null) {
    if (!cell) return;
    if (!scheduleRangeDataReady()) {
        showNotification('Редагування доступне після успішного завантаження періоду', 'error');
        return;
    }
    const staffId = parseInt(cell.dataset.staff, 10);
    if (!Number.isFinite(staffId) || !cell.dataset.date) return;
    const staff = StaffState.staff.find(item => Number(item.id) === staffId);
    const entry = StaffState.schedule[staffId + '_' + cell.dataset.date];
    if (staff && !entry && canManageStaffScheduleRecord(staffId)) {
        chooseFreelanceStaff(cell, { staff, date: cell.dataset.date, department: cell.dataset.scheduleDepartment,
            professionKey: cell.dataset.scheduleProfession || scheduleProfessionKeyForDepartment(staff, cell.dataset.scheduleDepartment) });
        return;
    }
    const freelanceSegmentId = Number(target?.closest('[data-schedule-freelance-ref]')?.dataset.scheduleFreelanceRef);
    if (freelanceSegmentId && openSavedFreelanceCard(cell, staffId, cell.dataset.date, freelanceSegmentId, cell.dataset.scheduleDepartment)) return;
    const selectedSegmentId = Number(target?.closest('[data-schedule-segment-ref]')?.dataset.scheduleSegmentRef) || undefined;
    // Г8: a manager gets the same cell dialog for a filled day as for an empty one; «Детальніше» opens the day plan.
    const quickTarget = staff && scheduleCellQuickDialogTarget(staff, entry, cell, selectedSegmentId);
    if (quickTarget) {
        chooseFreelanceStaff(cell, quickTarget);
        return;
    }
    openEditModal(staffId, cell.dataset.date, {
        selectedSegmentId,
        freelanceSegmentId,
        trigger: cell,
        department: cell.dataset.scheduleDepartment || '',
        professionKey: cell.dataset.scheduleProfession || ''
    });
}

// Option A: a profession row manages only its own work. The cell opens the row's own regular block, or an
// add form with the row's profession when the row has none that day, whatever the person does in other rows.
// The row's freelance, combined and replacement blocks and closed past days stay in the full day plan.
function scheduleCellQuickDialogTarget(staff, entry, cell, selectedSegmentId) {
    const date = cell.dataset.date;
    if (!entry || !canManageStaffScheduleRecord(staff.id, date)) return null;
    const department = cell.dataset.scheduleDepartment || '';
    const rowProfession = cell.dataset.scheduleProfession || scheduleProfessionKeyForDepartment(staff, department);
    const segments = scheduleEntrySegmentsForUi(entry, rowProfession);
    const split = Boolean(department) && staffScheduleDepartmentKeys(staff).length > 1;
    const belongsHere = split ? scheduleRowProfessionMatcher(staff, department) : () => true;
    const rowSegments = segments.filter(segment => belongsHere(segment.professionKey));
    const replacement = entry.original_staff_id || entry.replaced_by;
    if (replacement && (rowSegments.length || !segments.length)) return null;
    const editable = segment => segment.workMode !== 'freelance' && !(segment.additionalRoles || []).length;
    const segment = selectedSegmentId
        ? segments.find(item => Number(item.id) === Number(selectedSegmentId))
        : rowSegments.find(editable);
    if ((selectedSegmentId || rowSegments.length) && !(segment && editable(segment))) return null;
    return { staff, date, department, professionKey: segment?.professionKey || rowProfession, ...(segment ? { segment } : {}) };
}

// «Офіціант + Бариста»: the block's profession and everything combined with it.
function scheduleSegmentRolesLabel(segment) {
    return [segment.professionKey, ...(segment.additionalProfessionKeys || [])].map(professionLabel).filter(Boolean).join(' + ');
}

// «11–14 Офіціант · 14–17 Батути» for the cell dialog.
function scheduleDaySegmentsSummary(segments = []) {
    return segments.map(segment => `${scheduleSegmentShortLabel(segment)} ${scheduleSegmentRolesLabel(segment)}`.trim()).join(' · ');
}

function scheduleBusyIntervals(segments = []) {
    const merged = [];
    for (const bounds of segments.map(scheduleSegmentAbsoluteBounds).filter(Boolean).sort((left, right) => left.start - right.start)) {
        const last = merged.at(-1);
        if (last && bounds.start <= last.end) last.end = Math.max(last.end, bounds.end);
        else merged.push({ start: bounds.start, end: bounds.end });
    }
    return merged;
}

function scheduleTimesAreFree(startTime, endTime, busySegments = []) {
    const bounds = scheduleSegmentAbsoluteBounds({ shiftStart: startTime, shiftEnd: endTime });
    return Boolean(bounds) && scheduleBusyIntervals(busySegments).every(busy => bounds.start >= busy.end || bounds.end <= busy.start);
}

// Hour suggestions that fit the day's free time: full shifts, half of the typical shift by hours (not by pay),
// and the free stretch left inside the typical shift.
function scheduleFitShiftChoices(baseChoices = [], busySegments = []) {
    const busy = scheduleBusyIntervals(busySegments);
    const choices = [];
    const add = (choice, start, end) => {
        if (start >= 24 * 60 || end <= start || busy.some(item => start < item.end && item.start < end)) return;
        const startTime = scheduleMinutesToTime(start);
        const endTime = scheduleMinutesToTime(end);
        if (choices.some(item => item.startTime === startTime && item.endTime === endTime)) return;
        choices.push({ ...choice, startTime, endTime, label: scheduleShortTimeRange(startTime, endTime) });
    };
    const boundsOf = choice => scheduleSegmentAbsoluteBounds({ shiftStart: choice.startTime, shiftEnd: choice.endTime });
    const main = baseChoices.find(choice => choice.typical) || baseChoices[0];
    const typical = main && boundsOf(main);
    if (typical) {
        add(main, typical.start, typical.end);
        const part = { typical: false, hint: main.hint };
        const half = Math.round((typical.end - typical.start) / 10) * 5;
        const free = [];
        let cursor = typical.start;
        for (const item of busy) {
            if (item.start >= typical.end) break;
            if (item.start > cursor) free.push({ start: cursor, end: item.start });
            cursor = Math.max(cursor, item.end);
        }
        if (cursor < typical.end) free.push({ start: cursor, end: typical.end });
        if (free.length === 1 && free[0].start === typical.start && free[0].end === typical.end) {
            add({ ...part, tag: 'пів зміни' }, typical.start, typical.start + half);
            add({ ...part, tag: 'пів зміни' }, typical.start + half, typical.end);
        } else {
            const fitting = free.find(item => item.end - item.start >= half);
            if (fitting) add({ ...part, tag: 'пів зміни' }, fitting.start, fitting.start + half);
            for (const item of free) {
                if (item.end - item.start >= 30) add({ ...part, tag: 'вільний час' }, item.start, item.end);
            }
        }
    }
    for (const choice of baseChoices) {
        const bounds = choice !== main && boundsOf(choice);
        if (bounds) add(choice, bounds.start, bounds.end);
    }
    return choices;
}

// Why two shifts at once cannot become a paid combination, in words for the manager.
function scheduleCombinationBlockerText(blocker = '') {
    const texts = [
        ['понад два', 'У цей час уже кілька інших змін. Суміщати можна лише дві роботи одночасно. Змініть години.'],
        ['нічних', 'Суміщення, що переходить за північ, тут не налаштувати. Змініть години або відкрийте «Детальніше».'],
        ['однакову основну', 'У цей час людина вже працює за цією ж професією. Змініть години.'],
        ['уже має оплачувану', 'У цей час людина вже суміщає дві роботи. Третю одночасно додати не можна. Змініть години.'],
        ['додаткові ролі', 'Ця зміна вже містить суміщення, тому поєднати її ще раз не можна. Змініть години.'],
        ['перерву', 'Перерва не вміщується в такі години. Змініть години або перерву в «Детальніше».']
    ];
    return texts.find(([part]) => String(blocker || '').includes(part))?.[1] || 'Ці дві зміни не можна поєднати. Змініть години.';
}

const SCHEDULE_SERVER_CHECKED_RATE_CODES = new Set(['HR_SHIFT_PAID_ROLE_RATE_CHECK_PENDING',
    'HR_SHIFT_PAID_ROLE_RATE_REQUIRED', 'HR_SHIFT_PAID_ROLE_RATE_UNIT_UNSUPPORTED']);

// Paid combination of overlapping shifts through the day plan's own conversion rules.
function scheduleCombinationProposal(staff, segments = []) {
    const { candidate, blocker } = scheduleOverlapConversionAnalysis(segments);
    if (!candidate) return { error: scheduleCombinationBlockerText(blocker) };
    const rate = scheduleExplicitProfessionRate(staff, candidate.professionKey);
    // A rate this page cannot judge is checked by the server on save.
    if (!rate.available && !SCHEDULE_SERVER_CHECKED_RATE_CODES.has(rate.code)) {
        return { error: `Суміщення з професією «${professionLabel(candidate.professionKey)}» недоступне. ${rate.reason || ''}`.trim() };
    }
    return { candidate };
}

function bindScheduleCellActivation(tbody) {
    if (!tbody || tbody.dataset.scheduleCellActivationBound === 'true') return;
    tbody.addEventListener('click', (event) => {
        openScheduleCell(scheduleCellFromEvent(event, tbody), event.target);
    });
    tbody.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const cell = scheduleCellFromEvent(event, tbody);
        if (!cell) return;
        event.preventDefault();
        event.stopPropagation();
        openScheduleCell(cell);
    });
    tbody.dataset.scheduleCellActivationBound = 'true';
}

function bindScheduleGroupToggles(tbody) {
    if (!tbody || tbody.dataset.scheduleGroupToggleBound === 'true') return;
    tbody.addEventListener('click', (event) => {
        const button = event.target?.closest?.('[data-schedule-group-toggle]');
        if (!button || !tbody.contains(button)) return;
        event.preventDefault();
        event.stopPropagation();
        toggleScheduleGroup(button.dataset.scheduleGroupToggle || '');
    });
    tbody.dataset.scheduleGroupToggleBound = 'true';
}


function scheduleDayCellClasses(date) {
    const day = parseScheduleDateInput(date);
    const weekend = day && (day.getDay() === 0 || day.getDay() === 6);
    return [date === todayStr() ? 'today-col' : '', weekend ? 'is-weekend' : ''].filter(Boolean).join(' ');
}

// Empty day cells keep the today frame and the weekend tint continuous through header rows.
function scheduleDayFillCells(dates = [], today = todayStr(), className = 'schedule-category-fill-cell') {
    return dates.map(day => {
        const date = formatDateStr(day);
        const weekend = day.getDay() === 0 || day.getDay() === 6;
        return `<td class="${className} ${date === today ? 'today-col' : ''} ${weekend ? 'is-weekend' : ''}" aria-hidden="true"></td>`;
    }).join('');
}

// Per-day header of a group: «3/4» on shift out of planned (today and past), «4» planned for future days.
function scheduleGroupDayCount(deptStaff = [], date, today = todayStr(), department = '') {
    let planned = 0;
    let present = 0;
    for (const staff of uniqueScheduleStaffById(deptStaff)) {
        // Г16: a person in two departments counts only where that day's blocks are.
        const splitDepartment = department && staffScheduleDepartmentKeys(staff).length > 1 ? department : '';
        const entry = scheduleEntryForDepartmentRow(StaffState.schedule[`${staff.id}_${date}`], staff, splitDepartment);
        if (!scheduleAttendanceIsWork(entry)) continue;
        planned += 1;
        if (date > today) continue;
        const record = scheduleAttendanceRecord(staff.id, date);
        if (record?.clock_in || record?.checkin_at) present += 1;
    }
    return { planned, present, future: date > today };
}

function renderScheduleGroupDayCounts(department, deptStaff = [], dates = [], today = todayStr()) {
    const label = scheduleDisplayDepartmentLabel(department);
    return dates.map(day => {
        const date = formatDateStr(day);
        const isToday = date === today;
        const isWeekend = day.getDay() === 0 || day.getDay() === 6;
        const { planned, present, future } = scheduleGroupDayCount(deptStaff, date, today, department);
        const classes = `schedule-group-fill-cell schedule-group-day-cell ${isToday ? 'today-col' : ''} ${isWeekend ? 'is-weekend' : ''}`;
        if (!planned) return `<td class="${classes}" aria-hidden="true"></td>`;
        const text = future ? String(planned) : `${present}/${planned}`;
        const title = future
            ? `${label}, ${date}: ${planned} у плані`
            : `${label}, ${date}: ${present} з ${planned} на зміні`;
        const tone = future ? 'is-future' : (present >= planned ? 'is-full' : (present ? 'is-partial' : 'is-empty'));
        return `<td class="${classes}"><span class="schedule-group-day-count ${tone}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${escapeHtml(text)}</span></td>`;
    }).join('');
}

function scheduleFreelanceDepartment(staff, segment) {
    return scheduleProfessionDisplayGroupKey(segment.professionKey) || scheduleDisplayDepartmentKey(staff);
}

// Г18: every freelancer gets an own row in the department (like staff): name, profession, badge.
// Rows are listed only for people with a freelance shift in the period; there is no shared «Фріланс» row.
const scheduleFreelancerRowStaff = new Map();

function scheduleFreelancerRowKey(department, staffId) {
    return department + '_' + Number(staffId);
}

function renderFreelancerRows(department, days) {
    const people = new Map();
    for (const { date, records } of days) {
        for (const record of records) {
            const id = Number(record.staff.id);
            if (!people.has(id)) people.set(id, { staff: record.staff, reserve: false, professionKey: record.segment.professionKey, byDate: new Map() });
            const person = people.get(id);
            person.reserve = person.reserve || Boolean(record.reserve);
            if (!person.byDate.has(date)) person.byDate.set(date, []);
            person.byDate.get(date).push(record);
        }
    }
    const rows = [...people.values()].sort((left, right) => scheduleStaffDisplayName(left.staff)
        .localeCompare(scheduleStaffDisplayName(right.staff), 'uk'));
    return rows.map(({ staff, reserve, professionKey, byDate }) => {
        const id = Number(staff.id);
        const name = scheduleStaffDisplayName(staff);
        const initials = name.split(' ').map(word => word[0]).join('').slice(0, 2);
        const profession = professionLabel(professionKey || staff.role_type) || '';
        const badge = reserve ? 'Резерв' : 'Фріланс';
        const departmentLabel = scheduleDisplayDepartmentLabel(department);
        const canAdd = StaffState.canManageSchedule && canManageStaffScheduleRecord(id);
        scheduleFreelancerRowStaff.set(scheduleFreelancerRowKey(department, id), { staff, reserve, professionKey });
        const attributes = `data-freelance-staff="${id}" data-schedule-department="${escapeHtml(department)}" data-schedule-profession="${escapeHtml(professionKey || '')}"`;
        return `<tr class="schedule-freelancer-row" data-schedule-freelancer="${id}" data-schedule-department="${escapeHtml(department)}" data-schedule-profession="${escapeHtml(professionKey || '')}">
        <td>
            <div class="emp-cell" data-hr-profile="${id}" role="link" tabindex="0"
                 title="Відкрити HR профіль: ${escapeHtml(name)}" aria-label="Відкрити HR профіль: ${escapeHtml(name)}">
                ${renderStaffCardAvatar(staff, initials, staff.color || '#94A3B8')}
                <div class="emp-info">
                    <span class="emp-name"><span class="emp-name-text" title="${escapeHtml(name)}">${escapeHtml(name)}</span></span>
                    <span class="emp-position" title="${escapeHtml(profession)}">${escapeHtml(profession)}</span>
                    <span class="emp-readiness"><span class="schedule-freelancer-badge${reserve ? ' is-reserve' : ''}" title="${escapeHtml(badge + ' · ' + departmentLabel)}">${badge}</span></span>
                </div>
            </div>
        </td>
        ${days.map(({ date }) => {
            const records = byDate.get(date) || [];
            const blocks = records.map(({ segment }) => {
                const interval = scheduleShortTimeRange(segment.shiftStart, segment.shiftEnd);
                const label = [scheduleSegmentTimeLabel(segment), name, date, reserve ? 'резерв' : ''].filter(Boolean).join(' · ');
                const day = segment.startDayOffset === 1 ? '+1 день' : segment.endDayOffset === 1 ? 'Кінець +1 день' : '';
                return `<button type="button" class="schedule-freelance-action" ${attributes}
                    data-freelance-date="${date}" data-freelance-segment="${Number(segment.id)}"
                    aria-label="${escapeHtml(label)}"><span>${escapeHtml(interval)}</span>${day ? '<small>' + day + '</small>' : ''}</button>`;
            }).join('');
            const empty = !records.length && canAdd
                ? `<button type="button" class="schedule-freelance-action schedule-freelancer-empty" ${attributes}
                    data-freelance-date="${date}" aria-label="${escapeHtml('Додати зміну · ' + name + ' · ' + date)}">+</button>`
                : '';
            return `<td class="schedule-day-cell ${scheduleDayCellClasses(date)}">${blocks}${empty}</td>`;
        }).join('')}
    </tr>`;
    }).join('');
}

function openSavedFreelanceCard(trigger, staffId, date, segmentId, department) {
    const key = staffId + '_' + date;
    const reserveEntry = StaffState.freelanceReserveSchedule[key];
    const entry = reserveEntry || StaffState.schedule[key];
    const segment = scheduleEntrySegmentsForUi(entry).find(item => Number(item.id) === segmentId && item.workMode === 'freelance');
    const staff = reserveEntry ? { ...reserveEntry, id: staffId } : scheduleStaffById(staffId);
    if (!segment || !staff) return false;

    const dialog = document.getElementById('scheduleFreelanceCard');
    if (dialog.open) return true;
    const editable = canManageStaffScheduleRecord(staffId);
    const context = staffScheduleRequestContext();
    const range = scheduleCommittedRangeKey();
    const version = scheduleEntryPlanUpdatedAt(entry);
    const actions = dialog.querySelector('[data-card-actions]');
    const close = dialog.querySelector('[data-card-close]');
    const dayPlan = dialog.querySelector('[data-card-day]');
    const confirmation = dialog.querySelector('[data-card-confirm]');
    const edit = dialog.querySelector('[data-card-edit]');
    const cancel = dialog.querySelector('[data-card-cancel]');
    const keep = dialog.querySelector('[data-card-keep]');
    const submit = dialog.querySelector('[data-card-submit]');
    const error = dialog.querySelector('[data-card-error]');
    const note = dialog.querySelector('[data-card-note]');
    let saving = false;
    let stale = false;
    dialog.querySelector('[data-card-person]').textContent = scheduleStaffDisplayName(staff);
    dialog.querySelector('[data-card-period]').textContent = scheduleShiftDateTimeLabel(segment, date);
    const role = dialog.querySelector('[data-card-role]');
    role.textContent = professionLabel(segment.professionKey);
    note.textContent = segment.note ? 'Примітка зміни · ' + segment.note : '';
    note.hidden = !segment.note;
    error.textContent = '';
    const showConfirmation = visible => {
        actions.hidden = visible;
        dayPlan.hidden = visible || stale;
        role.hidden = visible;
        note.hidden = visible || !segment.note;
        confirmation.hidden = !visible;
        submit.disabled = saving || stale;
        keep.disabled = close.disabled = saving;
        edit.hidden = cancel.hidden = !editable || stale;
    };
    showConfirmation(false);
    const isCurrent = () => dialog.open && submit.onclick === cancelShift
        && context === staffScheduleRequestContext() && range === scheduleCommittedRangeKey();
    const reportError = message => {
        error.textContent = message;
        error.focus();
    };
    close.onclick = () => dialog.close();
    cancel.onclick = () => {
        error.textContent = '';
        showConfirmation(true);
        keep.focus();
    };
    keep.onclick = () => {
        showConfirmation(false);
        (stale ? close : cancel).focus();
    };
    dayPlan.onclick = () => {
        dialog.close();
        openEditModal(staffId, date, { trigger, department, professionKey: segment.professionKey,
            selectedSegmentId: segment.id, freelanceSegmentId: segmentId, reserveStaff: reserveEntry ? staff : null });
    };
    edit.onclick = () => {
        dialog.close();
        chooseFreelanceStaff(trigger, { staff, date, department, professionKey: segment.professionKey, reserve: Boolean(reserveEntry), segment });
    };
    dialog.oncancel = event => {
        if (saving || !confirmation.hidden) {
            event.preventDefault();
            if (!saving) keep.click();
        }
    };

    const updateSchedule = updated => {
        if (reserveEntry) {
            delete StaffState.freelanceReserveSchedule[key];
            if (updated?.hr_pool_status === 'reserve') StaffState.freelanceReserveSchedule[key] = updated;
            else if (updated) {
                replaceScheduleStateEntry(null, updated);
                replaceScheduleRawStateEntry(null, updated);
            }
        } else {
            replaceScheduleStateEntry(entry, updated);
            replaceScheduleRawStateEntry(entry, updated);
        }
        renderSchedule();
    };
    const complete = updated => {
        dialog.close();
        updateSchedule(updated);
        const focus = document.querySelector('#scheduleDayList:not([hidden]) select')
            || scheduleCellFocusTarget(staffId, date, trigger, department)
            || document.getElementById('scheduleWrapper');
        focus?.focus();
        showNotification('Фріланс-зміну скасовано');
    };

    async function cancelShift() {
        if (saving || stale || !isCurrent() || !canManageStaffScheduleRecord(staffId)) return;
        saving = true;
        showConfirmation(true);
        dialog.setAttribute('aria-busy', 'true');
        error.textContent = '';
        try {
            const response = await staffApiFetch('/api/staff/schedule', {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ staffId, date, expectedUpdatedAt: version,
                    cancelFreelanceSegmentId: segment.id, reserveFreelance: Boolean(reserveEntry) })
            });
            if (response.status >= 500) throw new Error('Unconfirmed cancellation');
            const result = await response.json();
            if (!isCurrent()) return;
            if (result.success) complete(result.data);
            else {
                stale = ['HR_SHIFT_PLAN_STALE', 'HR_SHIFT_PLAN_VERSION_REQUIRED', 'FREELANCE_CANCELLATION_STALE'].includes(result.code);
                if (stale) {
                    const fresh = await fetchSchedule(date, date).catch(() => null);
                    if (!isCurrent()) return;
                    if (fresh?.success) updateSchedule(fresh.freelanceReserveSchedule[key] || fresh.schedule[key]);
                }
                reportError(scheduleableStaffErrorMessage(result, 'Не вдалося скасувати зміну.'));
            }
        } catch {
            if (!isCurrent()) return;
            const fresh = await fetchSchedule(date, date).catch(() => null);
            if (!isCurrent()) return;
            const updated = fresh?.freelanceReserveSchedule?.[key] || fresh?.schedule?.[key];
            if (fresh?.success && !scheduleEntrySegmentsForUi(updated).some(item => String(item.id) === String(segment.id))) {
                complete(updated);
            } else {
                reportError('Не вдалося підтвердити скасування. Перевірте з’єднання й повторіть спробу.');
            }
        } finally {
            if (submit.onclick === cancelShift) {
                saving = false;
                dialog.removeAttribute('aria-busy');
                showConfirmation(true);
            }
        }
    }
    submit.onclick = cancelShift;
    trigger.focus({ preventScroll: true });
    dialog.showModal();
    return true;
}

function scheduleDayLabel(date, offset = 0, options = { weekday: 'short', day: 'numeric', month: 'long' }) {
    const day = parseScheduleDateInput(date);
    if (!day) return date || '';
    day.setDate(day.getDate() + offset);
    return day.toLocaleDateString('uk-UA', options);
}

function scheduleNightHintText(date, shiftStart, shiftEnd) {
    const start = scheduleTimeToMinutes(shiftStart);
    const end = scheduleTimeToMinutes(shiftEnd);
    if (start === null || end === null || end >= start) return '';
    return `Закінчиться наступного дня — ${scheduleDayLabel(date, 1)} о ${normalizeSchedulePlanTime(shiftEnd)}.`;
}

// One toast format for every schedule save: «Зміну збережено · Ім'я · 10:00–14:00».
function scheduleSavedToastText(staff, status, segments = []) {
    const name = staff?.name || (staff ? scheduleStaffDisplayName(staff) : '');
    const detail = schedulePlanIsWorkingStatus(status) && segments.length
        ? segments.map(scheduleSegmentTimeLabel).join(', ')
        : (STAFF_SCHEDULE_STATUS_LABELS[normalizeScheduleStatus(status)] || '');
    return ['Зміну збережено', name, detail].filter(Boolean).join(' · ');
}

// Г10: the save toast offers «Скасувати» for 7 s. Undo goes back through the same bulk API and only
// when nobody has changed the cell since; an empty cell is emptied again by the guarded server «clear».
function showScheduleSavedUndoToast(text, staffId, date, before, after) {
    const afterVersion = scheduleMarkerVersion(after);
    if (!afterVersion) {
        showNotification(text);
        return;
    }
    const restore = scheduleMarkerRestoreEntry(staffId, date, before);
    const clearGuard = scheduleMarkerClearGuard(after);
    const rangeKey = scheduleCommittedRangeKey();
    let used = false;
    showNotification(text, '', {
        durationMs: 7000,
        actions: [{
            label: 'Скасувати',
            onClick: async () => {
                if (used) return;
                used = true;
                const current = StaffState.schedule[`${staffId}_${date}`] || null;
                if (rangeKey !== scheduleCommittedRangeKey() || scheduleMarkerVersion(current) !== afterVersion) {
                    showNotification('Клітинку вже змінили — скасування пропущено.', 'error');
                    return;
                }
                let result;
                try {
                    result = await bulkSaveSchedule([restore || { staffId, date, clear: true, ...clearGuard }]);
                } catch {
                    result = { success: false };
                }
                if (!result?.success) {
                    showNotification(scheduleableStaffErrorMessage(result || {}, 'Не вдалося скасувати.'), 'error');
                    return;
                }
                await refreshScheduleMarkerCell(staffId, date);
                if (rangeKey === scheduleCommittedRangeKey()) renderSchedule();
                showNotification('Скасовано — клітинку повернуто.');
            }
        }]
    });
}

// «Вихідний» chip type switch: the last chosen type is remembered on this device.
const SCHEDULE_QUICK_OFF_TYPES = Object.freeze({
    dayoff: 'Вихідний',
    vacation: 'Відпустка',
    sick: 'Лікарняний',
    remote: 'Віддалено'
});
const SCHEDULE_QUICK_OFF_STORAGE_KEY = 'eventgenix.schedule.quickOffType';

function scheduleQuickOffType() {
    try {
        const stored = localStorage.getItem(SCHEDULE_QUICK_OFF_STORAGE_KEY);
        return SCHEDULE_QUICK_OFF_TYPES[stored] ? stored : 'dayoff';
    } catch {
        return 'dayoff';
    }
}

function rememberScheduleQuickOffType(value) {
    const type = SCHEDULE_QUICK_OFF_TYPES[value] ? value : 'dayoff';
    try { localStorage.setItem(SCHEDULE_QUICK_OFF_STORAGE_KEY, type); } catch { /* private mode */ }
    return type;
}

function scheduleTypicalShiftChoices(preferences = [], professionKey = '', date = '') {
    const dayType = scheduleShiftPreferenceDayType(date);
    const rows = scheduleShiftPreferencesForProfession(preferences, professionKey)
        .sort((left, right) => Number(right.dayType === dayType) - Number(left.dayType === dayType));
    const seen = new Set();
    return rows.filter(row => {
        const key = row.startTime + '-' + row.endTime;
        if (!row.startTime || !row.endTime || seen.has(key)) return false;
        seen.add(key);
        return true;
    }).map(row => ({
        startTime: row.startTime,
        endTime: row.endTime,
        label: scheduleShortTimeRange(row.startTime, row.endTime),
        // The shift for this day's type is «типова»; the other day type keeps its day label.
        tag: row.dayType === dayType ? 'типова' : (SCHEDULE_SHIFT_PREFERENCE_DAY_LABELS[row.dayType] || ''),
        typical: row.dayType === dayType,
        hint: 'одразу зберегти'
    }));
}

// Г13: ISO weekday (1 = Monday … 7 = Sunday) of a YYYY-MM-DD date; 0 when the date is unknown.
function scheduleIsoWeekday(date = '') {
    const parsed = parseScheduleDateInput(date);
    return parsed ? (parsed.getDay() || 7) : 0;
}

// Г13: the profession's named shift templates that apply on the date's weekday.
function scheduleShiftTemplatesForCell(professionKey = '', date = '') {
    const key = normalizeProfessionKey(professionKey);
    const list = key && Array.isArray(StaffState.shiftTemplates?.[key]) ? StaffState.shiftTemplates[key] : [];
    const weekday = scheduleIsoWeekday(date);
    return list.filter(template => template?.start && template?.end && (!weekday
        || !Array.isArray(template.weekdays) || !template.weekdays.length || template.weekdays.includes(weekday)));
}

// Г13: several templates open a small chooser under the chips (a bottom sheet on a phone, see CSS).
// Г16: the shift role as one-tap pills. The hidden select stays the form field, so its change handlers keep working.
function renderScheduleRolePills(container, select) {
    if (!container || !select) return;
    container.replaceChildren(...[...select.options].map(option => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = 'shiftRolePill';
        input.value = option.value;
        input.checked = option.value === select.value;
        input.onchange = () => {
            if (!input.checked || select.value === option.value) return;
            select.value = option.value;
            select.dispatchEvent(new Event('change'));
        };
        const text = document.createElement('span');
        text.textContent = option.textContent;
        label.append(input, text);
        return label;
    }));
}

function syncScheduleRolePills(form) {
    const select = form?.elements.profession;
    form?.querySelectorAll('[data-shift-role-pills] input').forEach(input => {
        input.checked = input.value === select?.value;
    });
}

// Г20: a fixed-share template is paid as a share of the day rate; show it next to the hours.
// Г20: a saved template is its id; a built-in one without a row yet is 'default' until the save creates it.
function scheduleSegmentTemplateRef(value) {
    if (value === 'default') return 'default';
    return Number(value) > 0 ? Number(value) : null;
}

function scheduleTemplatePayHint(template = {}) {
    if (template.payMode !== 'fixed_share' || !(Number(template.payShare) > 0)) return '';
    return ` · ×${String(Number(template.payShare)).replace('.', ',')}`;
}

function openScheduleTemplateMenu(anchor, templates, onPick) {
    const container = anchor.closest('[data-quick-templates]');
    if (!container) return;
    container.querySelector('.schedule-template-menu')?.remove();
    const menu = document.createElement('div');
    menu.className = 'schedule-template-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Кастомна зміна');
    const title = document.createElement('p');
    title.className = 'schedule-template-menu-title';
    title.textContent = 'Кастомна зміна';
    menu.append(title);
    const close = (focusAnchor = true) => {
        menu.remove();
        anchor.setAttribute('aria-expanded', 'false');
        if (focusAnchor && anchor.isConnected) anchor.focus();
    };
    for (const template of templates) {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'schedule-template-option';
        const name = document.createElement('strong');
        name.textContent = template.name;
        const time = document.createElement('span');
        time.textContent = scheduleShortTimeRange(template.start, template.end) + scheduleTemplatePayHint(template);
        option.append(name, time);
        option.onclick = () => {
            close(false);
            onPick(template);
        };
        menu.append(option);
    }
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn-secondary schedule-template-menu-cancel';
    cancel.textContent = 'Скасувати';
    cancel.onclick = () => close();
    menu.append(cancel);
    menu.onkeydown = event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
    };
    container.append(menu);
    anchor.setAttribute('aria-expanded', 'true');
    menu.querySelector('.schedule-template-option')?.focus();
}

async function chooseFreelanceStaff(button, fixed = null) {
    if (!scheduleRangeDataReady() || !StaffState.canManageSchedule) return;
    const dialog = document.getElementById('scheduleFreelanceStaffDialog');
    if (dialog.open) return;
    const form = dialog.querySelector('form');
    const results = dialog.querySelector('[data-candidate-list]');
    form.reset();
    let saving = false;
    const mode = form.elements.workMode;
    mode.value = fixed?.segment?.workMode || (button.hasAttribute('data-add-freelance') ? 'freelance' : 'regular');
    const error = form.querySelector('[data-shift-error]');
    const existing = form.querySelector('[data-existing-shifts]');
    error.textContent = existing.textContent = '';
    const reportError = message => {
        error.textContent = message;
        error.focus();
    };
    const search = form.elements.candidateSearch;
    const dateInput = form.elements.date;
    const submitButton = form.querySelector('[type="submit"]');
    const status = document.getElementById('scheduleFreelanceStaffStatus');
    const fixedDate = fixed?.date || button.dataset.freelanceDate;
    const freelanceDepartment = fixed?.department || button.dataset.freelanceDepartment;
    const original = fixed?.segment;
    const payChoice = form.querySelector('[data-freelance-pay]');
    const { freelancePayMode, customFreelanceAmount } = form.elements;
    payChoice.hidden = Boolean(original) || mode.value !== 'freelance'
        || !scheduleCanViewPayrollAmounts() || typeof canAccess !== 'function' || !canAccess('manage_payroll_rules');
    const updatePayMode = () => {
        const custom = !payChoice.hidden && freelancePayMode.value === 'custom';
        customFreelanceAmount.disabled = !custom;
        form.querySelector('[data-custom-pay]').hidden = !custom;
    };
    freelancePayMode.onchange = updatePayMode;
    updatePayMode();
    const pinned = fixed && { staff: fixed.staff, professionKey: fixed.professionKey, isReserve: Boolean(fixed.reserve) };
    document.getElementById('scheduleFreelanceStaffTitle').textContent = mode.value === 'freelance'
        ? (original ? 'Редагувати фріланс' : 'Додати фріланс')
        : (original ? 'Редагувати зміну' : 'Додати зміну');
    const disclosure = !fixed && mode.value === 'freelance';
    const toggle = form.querySelector('[data-candidate-toggle]');
    const listGroup = results.closest('.form-group');
    search.closest('.form-group').hidden = Boolean(fixed);
    toggle.hidden = !disclosure;
    search.placeholder = disclosure ? 'Оберіть працівника' : '';
    const expandList = expanded => {
        listGroup.hidden = !expanded;
        toggle.setAttribute('aria-expanded', String(expanded));
    };
    expandList(!fixed && !disclosure);
    let hoursEdited = false;
    let pickedTemplateId = null; // Г20: the shift template the hours came from; cleared when the hours are typed by hand
    let quickStatus = '';
    let offConfirmArmed = '';
    const { shiftStart: startInput, shiftEnd: endInput } = form.elements;
    const nightHint = form.querySelector('[data-quick-night-hint]');
    const timeFields = [form.querySelector('[data-quick-time-fields]'), form.querySelector('#scheduleQuickTimeHint')];
    const setTimeFieldsHidden = hidden => {
        for (const field of timeFields) field.hidden = hidden;
    };
    setTimeFieldsHidden(false);
    const blockHint = form.querySelector('[data-quick-block]');
    const templates = form.querySelector('[data-quick-templates]');
    blockHint.hidden = templates.hidden = true;
    blockHint.textContent = '';
    templates.replaceChildren();
    templates.setAttribute('aria-label', 'Швидкий вибір — зберігає одним натиском');
    const updateNightHint = () => {
        const date = fixed?.date || button.dataset.freelanceDate || form.elements.date.value;
        nightHint.textContent = scheduleNightHintText(date, normalizeSchedulePlanTimeInput(startInput), normalizeSchedulePlanTimeInput(endInput));
        nightHint.hidden = !nightHint.textContent;
    };
    for (const input of [startInput, endInput]) {
        input.setCustomValidity('');
        input.oninput = () => {
            hoursEdited = true;
            pickedTemplateId = null;
            input.setCustomValidity('');
            updateNightHint();
            hideQuestion();
        };
        input.onblur = () => {
            const time = normalizeSchedulePlanTimeInput(input);
            if (time) input.value = time;
            updateNightHint();
        };
    }
    form.elements.profession.onchange = null;
    delete form.elements.profession.dataset.worker;
    const advanced = form.querySelector('[data-full-day-editor]');
    const editingFreelance = original?.workMode === 'freelance';
    const segmentNote = form.elements.segmentNote;
    form.querySelector('[data-quick-shift-note]').hidden = !editingFreelance;
    segmentNote.value = editingFreelance ? original.note || '' : '';
    existing.hidden = editingFreelance;
    advanced.hidden = !fixed || editingFreelance;
    const unsavedHours = () => {
        const unsaved = original ? (form.elements.shiftStart.value !== original.shiftStart || form.elements.shiftEnd.value !== original.shiftEnd
            || mode.value !== original.workMode) : hoursEdited;
        if (unsaved) reportError('Збережіть введені години або закрийте форму, щоб їх відкинути.');
        return unsaved;
    };
    const openDayEditor = () => {
        if (saving) return false;
        // A tapped profession pill is not typed work: only unsaved hours stop the switch.
        if (unsavedHours()) return false;
        dialog.close();
        openEditModal(Number(fixed.staff.id), fixedDate, { trigger: button, department: freelanceDepartment,
            professionKey: fixed.professionKey, selectedSegmentId: original?.id, reserveStaff: fixed.reserve ? fixed.staff : null });
        return true;
    };
    advanced.onclick = fixed ? openDayEditor : null;
    const addAnother = form.querySelector('[data-add-another-shift]');
    addAnother.hidden = !original || Boolean(fixed.reserve) || original.workMode !== 'regular';
    addAnother.onclick = addAnother.hidden ? null : () => {
        if (saving || unsavedHours()) return;
        const professionKey = form.elements.profession.value || fixed.professionKey;
        dialog.close();
        chooseFreelanceStaff(button, { staff: fixed.staff, date: fixed.date, department: fixed.department, professionKey });
    };
    const question = form.querySelector('[data-combination-question]');
    const professionHint = form.querySelector('[data-profession-change]');
    let combinationApproval = null;
    const hideQuestion = () => {
        question.hidden = true;
        combinationApproval = null;
    };
    hideQuestion();
    professionHint.hidden = true;
    // Editing keeps one shift: say out loud that another pill replaces its profession.
    const updateProfessionHint = () => {
        const key = form.elements.profession.value;
        const changed = Boolean(original && !editingFreelance && key && key !== original.professionKey);
        professionHint.hidden = !changed;
        professionHint.textContent = changed ? `Ця зміна стане «${professionLabel(key)}» замість «${professionLabel(original.professionKey)}».`
            + (addAnother.hidden ? '' : ' Щоб додати ще одну роботу, натисніть «+ Ще зміна».') : '';
    };
    if (original) {
        form.elements.shiftStart.value = original.shiftStart;
        form.elements.shiftEnd.value = original.shiftEnd;
    }
    const department = freelanceDepartment || (StaffState.activeDept === 'all' ? '' : StaffState.activeDept);
    const dateField = form.querySelector('[data-freelance-date-field]');
    const { start, end } = scheduleCurrentRange();
    dateField.hidden = dateInput.disabled = Boolean(fixedDate);
    dateInput.autofocus = !fixedDate;
    search.autofocus = Boolean(fixedDate);
    search.value = '';
    dateInput.min = formatDateStr(start);
    dateInput.max = formatDateStr(end);
    document.getElementById('scheduleFreelanceDateHint').textContent = 'Дати графіка: ' + formatScheduleRangeLabel(start, end);
    const today = todayStr();
    const selectedDay = document.querySelector('#scheduleDayList:not([hidden]) select')?.value;
    dateInput.value = fixedDate || selectedDay || (today >= dateInput.min && today <= dateInput.max ? today : dateInput.min);
    const validateDate = () => {
        dateInput.setCustomValidity('');
        // WebKit can omit rangeOverflow when a single day sets min and max to the same value.
        if (!dateInput.disabled && dateInput.value && dateInput.validity.valid
            && (dateInput.value < dateInput.min || dateInput.value > dateInput.max)) {
            dateInput.setCustomValidity('Оберіть дату в завантаженому діапазоні графіка.');
        }
    };
    dateInput.oninput = dateInput.onchange = validateDate;
    validateDate();
    const context = staffScheduleRequestContext();
    const range = scheduleCommittedRangeKey();
    const roster = department
        ? groupStaffByScheduleDepartment(StaffState.staff, { department, grouping: 'canonical' })[department] || []
        : StaffState.staff;
    const candidates = new Map();
    let selectedKey = '';
    const selectedCandidate = () => pinned || candidates.get(disclosure ? selectedKey : results.querySelector('input:checked')?.value);
    const currentEntry = candidate => {
        const records = candidate.isReserve ? StaffState.freelanceReserveSchedule : StaffState.schedule;
        return records[candidate.staff.id + '_' + dateInput.value];
    };
    const openedVersion = original ? scheduleEntryPlanUpdatedAt(currentEntry(pinned)) : null;
    if (original && pinned) {
        // A multi-block day edits only the tapped block: say which one.
        const daySegments = scheduleEntrySegmentsForUi(currentEntry(pinned), original.professionKey);
        const position = daySegments.findIndex(item => original.id ? Number(item.id) === Number(original.id)
            : item.shiftStart === original.shiftStart && item.shiftEnd === original.shiftEnd);
        if (daySegments.length > 1 && position >= 0) {
            blockHint.textContent = `Блок ${position + 1} з ${daySegments.length} · ${scheduleSegmentTimeLabel(daySegments[position])}. Інші блоки дня не зміняться.`;
            blockHint.hidden = false;
        }
    }
    updateNightHint();
    let prefilledFor = '';
    const updateSelection = () => {
        const candidate = selectedCandidate();
        const profession = form.elements.profession;
        const selectedValue = candidate ? String(candidate.staff.id) + ':' + candidate.professionKey : '';
        const previousRole = profession.dataset.worker === selectedValue ? profession.value : '';
        // Г16: every profession of the person is offered, whatever the department; the row's profession comes first.
        const availableRoles = candidate ? (candidate.isReserve ? [candidate.professionKey] :
            [...new Set([candidate.professionKey, ...staffProfessionKeys(candidate.staff)])].filter(Boolean)) : [];
        profession.replaceChildren(...availableRoles.map(key => new Option(professionLabel(key), key)));
        if (availableRoles.includes(previousRole)) profession.value = previousRole;
        profession.dataset.worker = selectedValue;
        form.querySelector('[data-shift-role]').hidden = availableRoles.length < 2;
        renderScheduleRolePills(form.querySelector('[data-shift-role-pills]'), profession);
        const segments = candidate ? scheduleEntrySegmentsForUi(currentEntry(candidate), candidate.professionKey) : [];
        existing.textContent = candidate ? (segments.length ? 'У графіку: ' + scheduleDaySegmentsSummary(segments) : 'На цей день виходів ще немає.') : '';
        submitButton.disabled = saving || !candidate;
        // Г13: the header «Додати зміну» fills in the person's typical shift once they are picked.
        if (!pinned && candidate && !candidate.isReserve && !original && !hoursEdited && mode.value === 'regular') {
            const prefillKey = `${selectedValue}:${profession.value}:${dateInput.value}`;
            if (prefillKey !== prefilledFor) {
                prefilledFor = prefillKey;
                const plan = scheduleTypicalPlanForCell(candidate.staff.id, dateInput.value,
                    profession.value || candidate.professionKey);
                const typical = plan && (scheduleFitShiftChoices([plan], segments)[0] || { startTime: '', endTime: '' });
                if (typical) {
                    startInput.value = typical.startTime;
                    endInput.value = typical.endTime;
                    updateNightHint();
                }
            }
        }
        renderFreelanceTemplates(candidate, profession.value || candidate?.professionKey);
    };
    // Г17: the profession's named shifts fill the hours of a freelance shift (D's templates, Г13).
    // A chip only fills Початок/Завершення; the shift is still saved with the normal button.
    const renderFreelanceTemplates = (candidate, professionKey) => {
        if (mode.value !== 'freelance' || original) return;
        const list = candidate ? scheduleShiftTemplatesForCell(professionKey, dateInput.value || fixedDate) : [];
        if (!list.length) {
            templates.replaceChildren();
            templates.hidden = true;
            return;
        }
        templates.setAttribute('aria-label', 'Шаблони зміни · ' + professionLabel(professionKey));
        templates.replaceChildren(...list.map(template => {
            const chipButton = document.createElement('button');
            chipButton.type = 'button';
            chipButton.className = 'schedule-quick-template is-template';
            const main = document.createElement('strong');
            main.textContent = template.name;
            const small = document.createElement('small');
            small.textContent = scheduleShortTimeRange(template.start, template.end);
            chipButton.append(main, small);
            chipButton.setAttribute('aria-label', template.name + ', ' + small.textContent);
            chipButton.onclick = () => {
                if (saving) return;
                startInput.value = template.start;
                endInput.value = template.end;
                hoursEdited = true;
                updateNightHint();
                endInput.focus({ preventScroll: true });
            };
            return chipButton;
        }));
        templates.hidden = false;
    };
    if (!pinned) form.elements.profession.onchange = updateSelection;
    dateInput.onchange = () => { validateDate(); updateSelection(); };
    const groups = [];
    const coreGroup = { label: department ? 'Основна команда · ' + scheduleDisplayDepartmentLabel(department) : 'Основна команда', options: [] };
    const addOption = (group, value, staff, professionKey) => {
        const label = staff.name || scheduleStaffDisplayName(staff);
        const text = normalizeScheduleSearchText([label, staff.name, professionKey && professionLabel(professionKey)].join(' '));
        group.options.push({ value, label, text });
        if (value) candidates.set(value, { staff, professionKey, isReserve: group !== coreGroup });
    };
    for (const staff of uniqueScheduleStaffById(roster).filter(staff => isScheduleableStaffForUi(staff, fixedDate || dateInput.min))) {
        if (!canManageStaffScheduleRecord(staff.id)) continue;
        addOption(coreGroup, String(staff.id), staff, scheduleProfessionKeyForDepartment(staff, department));
    }
    groups.push(coreGroup);
    let reserveStatus = mode.value === 'freelance' ? 'Завантажуємо резерв…' : '';
    const renderOptions = () => {
        const previous = disclosure ? selectedKey : results.querySelector('input:checked')?.value;
        const query = normalizeScheduleSearchText(disclosure && selectedKey ? '' : search.value);
        const focusedValue = results.contains(document.activeElement) ? document.activeElement.value : null;
        const fragment = document.createDocumentFragment();
        const matches = groups.flatMap(group => group.options.filter(option => option.text.includes(query)));
        const peopleByName = new Map();
        for (const option of matches) {
            const people = peopleByName.get(option.label) || new Set();
            people.add(candidates.get(option.value)?.staff.id);
            peopleByName.set(option.label, people);
        }
        for (const group of groups) {
            const options = group.options.filter(option => option.text.includes(query));
            if (!options.length) continue;
            const section = document.createElement('fieldset');
            const groupHeading = document.createElement('legend');
            groupHeading.textContent = group.label;
            section.append(groupHeading);
            for (const option of options) {
                const label = document.createElement('label');
                const radio = document.createElement('input');
                radio.type = 'radio';
                radio.name = 'staff';
                radio.value = option.value;
                radio.disabled = Boolean(group.disabled);
                radio.checked = Boolean(option.value && option.value === previous);
                const candidate = candidates.get(option.value);
                const person = document.createElement('span');
                const profession = group === coreGroup && candidate?.professionKey;
                person.textContent = [option.label, profession && professionLabel(profession),
                    peopleByName.get(option.label).size > 1 && candidate && `№${candidate.staff.id}`].filter(Boolean).join(' · ');
                label.append(radio, person);
                section.append(label);
            }
            fragment.append(section);
        }
        results.replaceChildren(fragment);
        updateSelection();
        if (focusedValue) [...results.querySelectorAll('input:enabled')].find(option => option.value === focusedValue)?.focus();
        status.textContent = query && !matches.length
            ? ['За цим запитом нікого не знайдено.', reserveStatus].filter(Boolean).join(' ')
            : reserveStatus;
    };
    const openPicker = () => {
        expandList(true);
        if (selectedKey) {
            renderOptions();
            search.select();
        }
    };
    search.onclick = disclosure ? openPicker : null;
    toggle.onclick = () => {
        if (listGroup.hidden) openPicker();
        else expandList(false);
        search.focus();
    };
    search.oninput = () => {
        if (disclosure) {
            selectedKey = '';
            expandList(true);
        }
        renderOptions();
    };
    search.onkeydown = event => {
        if (disclosure && event.key === 'Enter') {
            event.preventDefault();
            openPicker();
        }
        if (event.key !== 'ArrowDown') return;
        if (disclosure) openPicker();
        const first = results.querySelector('input:checked') || results.querySelector('input:enabled');
        if (first) {
            event.preventDefault();
            first.focus();
        }
    };
    results.replaceChildren();
    renderOptions();
    // Keep the selected identity independent of filtering and late reserve responses.
    const chooseOption = event => {
        if (!disclosure) return;
        const radio = event.target.closest('input[name="staff"]');
        if (!radio || radio.disabled || listGroup.hidden) return;
        selectedKey = radio.value;
        const candidate = candidates.get(selectedKey);
        let selectedLabel = radio.closest('label').textContent.trim();
        if (candidate?.isReserve) selectedLabel += ' · ' + professionLabel(candidate.professionKey);
        search.value = selectedLabel;
        expandList(false);
        search.focus();
        updateSelection();
    };
    results.onkeydown = disclosure ? event => {
        const option = event.target.closest('input[name="staff"]:enabled');
        if (!option) return;
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            option.click();
            return;
        }
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const options = [...results.querySelectorAll('input:enabled')];
        options[(options.indexOf(option) + step + options.length) % options.length].focus();
    } : null;
    results.onclick = disclosure ? chooseOption : null;
    results.onchange = disclosure ? chooseOption : updateSelection;
    const departmentLabel = department ? scheduleDisplayDepartmentLabel(department) : 'Усі відділи';
    dialog.querySelector('[data-freelance-date-label]').textContent = fixedDate
        ? [fixed?.staff && scheduleStaffDisplayName(fixed.staff), editingFreelance ? '' : departmentLabel,
            parseScheduleDateInput(fixedDate)?.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' }) || fixedDate
        ].filter(Boolean).join(' · ') : departmentLabel;
    const isCurrent = () => dialog.open && form.onsubmit === submit
        && context === staffScheduleRequestContext() && range === scheduleCommittedRangeKey()
        && scheduleRangeDataReady() && StaffState.canManageSchedule;
    // Two jobs at the same time are saved only after an explicit «Так»; changed hours or profession ask again.
    const askCombination = (combination, conflict, signature, remoteDay) => {
        error.textContent = '';
        question.querySelector('[data-combination-text]').textContent = `Людина вже працює в цей час: ${scheduleDaySegmentsSummary([conflict])}. `
            + `Працює на обох роботах одночасно (${scheduleShortTimeRange(combination.start, combination.end)}) і отримує оплату за обидві?`;
        const breakField = question.querySelector('[data-combination-break]');
        const breakSelect = breakField.querySelector('select');
        const needsBreak = Number(combination.breakMinutes || 0) > 0;
        breakField.hidden = !needsBreak;
        breakSelect.replaceChildren(...(needsBreak ? combination.breakTargets : []).map(target => new Option(target.label, target.key)));
        question.querySelector('[data-combination-yes]').onclick = () => {
            if (saving) return;
            combinationApproval = { signature, breakTarget: needsBreak ? breakSelect.value : '' };
            quickStatus = remoteDay ? 'remote' : '';
            submit({ preventDefault() {} });
        };
        question.querySelector('[data-combination-no]').onclick = () => {
            hideQuestion();
            setTimeFieldsHidden(false);
            startInput.focus();
        };
        question.hidden = false;
        question.focus();
        question.scrollIntoView?.({ block: 'nearest' });
    };
    const submit = async event => {
        event.preventDefault();
        if (saving) return;
        const candidate = selectedCandidate();
        if (!isCurrent() || !candidate) return;
        validateDate();
        if (!dateInput.reportValidity()) return;
        const offStatus = ['dayoff', 'vacation', 'sick'].includes(quickStatus) ? quickStatus : '';
        const dayOff = Boolean(offStatus);
        const remoteDay = quickStatus === 'remote';
        quickStatus = '';
        const approval = combinationApproval;
        hideQuestion();
        const shiftStart = normalizeSchedulePlanTimeInput(startInput);
        const shiftEnd = normalizeSchedulePlanTimeInput(endInput);
        if (!dayOff && !(shiftStart && shiftEnd)) setTimeFieldsHidden(false);
        for (const [input, time] of dayOff ? [] : [[startInput, shiftStart], [endInput, shiftEnd]]) {
            input.setCustomValidity(time ? '' : 'Вкажіть час у 24-годинному форматі, наприклад 18:30.');
            if (!input.reportValidity()) return;
        }
        const date = fixedDate || dateInput.value;
        const { staff, isReserve } = candidate;
        const professionKey = form.elements.profession.value || candidate.professionKey;
        if (!canManageStaffScheduleRecord(staff.id)) {
            reportError('Цей графік більше недоступний для редагування. Відкрийте вибір повторно.');
            submitButton.disabled = true;
            return;
        }
        if (!isReserve && !isScheduleableStaffForUi(staff, date)) {
            reportError('Працівник недоступний на обрану дату.');
            return;
        }
        const entry = currentEntry(candidate);
        if (original && scheduleEntryPlanUpdatedAt(entry) !== openedVersion) {
            reportError('План уже змінився. Закрийте форму та відкрийте актуальний вихід.');
            return;
        }
        if (isReserve && entry && ['vacation', 'sick'].includes(normalizeScheduleStatus(entry.status))) {
            reportError('На цей день у працівника відмічена відсутність.');
            return;
        }
        if (dayOff) {
            const daySegments = scheduleEntrySegmentsForUi(entry, professionKey);
            const offLabel = SCHEDULE_QUICK_OFF_TYPES[offStatus];
            if (isReserve) {
                reportError('Для резерву можна планувати тільки фріланс.');
                return;
            }
            if (daySegments.some(segment => segment.workMode === 'freelance')) {
                reportError('На цей день є фріланс-вихід. Спершу скасуйте його в картці виходу.');
                return;
            }
            if (normalizeScheduleStatus(entry?.status) === offStatus && !daySegments.length) {
                reportError(`На цей день уже стоїть «${offLabel}».`);
                return;
            }
            // A day with an arrival mark or another profession's shift needs a second tap (the dialog is modal,
            // so the confirmation lives inside it).
            const otherProfessions = daySegments.some(segment => segment.professionKey !== professionKey);
            const attendanceFact = scheduleMarkerAttendanceFact(staff.id, date);
            if ((attendanceFact || otherProfessions) && offConfirmArmed !== offStatus) {
                offConfirmArmed = offStatus;
                reportError((attendanceFact ? 'На цей день уже є відмітка приходу.'
                    : 'На цей день є зміни в іншій професії — вони теж приберуться.')
                    + ` Натисніть «${offLabel}» ще раз, щоб підтвердити.`);
                return;
            }
            offConfirmArmed = '';
            saving = true;
            submitButton.disabled = true;
            form.inert = true;
            dialog.oncancel = event => event.preventDefault();
            error.textContent = '';
            try {
                const result = await saveScheduleEntry(staff.id, date, null, null, offStatus, entry?.note || null, null, {
                    segments: [], primaryProfessionKey: null, expectedUpdatedAt: scheduleEntryPlanUpdatedAt(entry)
                });
                if (!isCurrent()) return;
                if (!result.success) {
                    error.textContent = scheduleableStaffErrorMessage(result, `Не вдалося зберегти «${offLabel}».`);
                    return;
                }
                replaceScheduleStateEntry(entry, result.data);
                replaceScheduleRawStateEntry(entry, result.data);
                dialog.close();
                renderSchedule();
                scheduleCellFocusTarget(staff.id, date, button, freelanceDepartment)?.focus();
                showScheduleSavedUndoToast(scheduleSavedToastText(staff, offStatus), staff.id, date, entry, result.data);
            } catch {
                if (isCurrent()) error.textContent = 'Не вдалося підтвердити збереження. Перевірте з’єднання й повторіть спробу.';
            } finally {
                if (form.onsubmit === submit) {
                    saving = false;
                    form.inert = false;
                    dialog.oncancel = null;
                    updateSelection();
                    if (dialog.open && error.textContent) { error.focus(); showNotification(error.textContent, 'error'); }
                }
            }
            return;
        }
        const segments = scheduleEntrySegmentsForUi(entry, professionKey);
        const index = original ? segments.findIndex(item => original.id ? item.id === original.id :
            item.shiftStart === original.shiftStart && item.shiftEnd === original.shiftEnd && item.professionKey === original.professionKey) : -1;
        if (original && index < 0) {
            reportError('Цей вихід уже змінився. Закрийте форму та відкрийте актуальний графік.');
            return;
        }
        const segment = normalizeScheduleSegmentForUi({
            ...segments[index],
            ...(editingFreelance && { note: segmentNote.value.trim() || null }),
            ...(hoursEdited && segments[index]?.startDayOffset != null && {
                endDayOffset: segments[index].startDayOffset + Number(shiftEnd < shiftStart)
            }),
            workMode: mode.value, professionKey, shiftStart, shiftEnd,
            // Г20: a picked template keeps its pay rule; hand-typed or changed hours are plain hourly.
            shiftTemplateId: pickedTemplateId
                || (!hoursEdited && segments[index]?.shiftStart === shiftStart && segments[index]?.shiftEnd === shiftEnd
                    ? segments[index]?.shiftTemplateId ?? null : null)
        }, professionKey, { date });
        const bounds = scheduleSegmentAbsoluteBounds(segment);
        if (!bounds || segment.shiftStart === segment.shiftEnd) {
            reportError('Перевірте початок і завершення виходу.');
            return;
        }
        const conflict = segments.find((item, position) => {
            if (position === index) return false;
            const other = scheduleSegmentAbsoluteBounds(item);
            return other && bounds.start < other.end && other.start < bounds.end;
        });
        if (index >= 0) segments[index] = segment;
        else segments.push(segment);
        let savedSegments = segments;
        if (conflict) {
            if (isReserve || [segment, conflict].some(item => item.workMode === 'freelance')
                || conflict.professionKey === segment.professionKey) {
                reportError('Години перетинаються зі зміною ' + scheduleDaySegmentsSummary([conflict]) + '.');
                return;
            }
            const { candidate: combination, error: refusal } = scheduleCombinationProposal(staff, segments);
            if (refusal) {
                reportError(refusal);
                return;
            }
            // clientKey is regenerated on every read, so it cannot identify what the user confirmed.
            const signature = JSON.stringify([staff.id, date, scheduleEntryPlanUpdatedAt(entry), segments],
                (key, value) => (key === 'clientKey' ? undefined : value));
            if (approval?.signature !== signature) {
                askCombination(combination, conflict, signature, remoteDay);
                return;
            }
            savedSegments = buildScheduleOverlapConversionSegments(segments, combination, approval.breakTarget).segments;
        }
        if (savedSegments.length > STAFF_SCHEDULE_MAX_SEGMENTS) {
            reportError(`На один день можна запланувати не більше ${STAFF_SCHEDULE_MAX_SEGMENTS} змін.`);
            return;
        }
        const refreshSavedHours = async () => {
            const fresh = await fetchSchedule(date, date);
            if (!isCurrent() || !fresh.success) return false;
            const key = staff.id + '_' + date;
            const updated = (isReserve ? fresh.freelanceReserveSchedule : fresh.schedule)[key];
            if (isReserve) {
                if (updated) StaffState.freelanceReserveSchedule[key] = updated;
                else delete StaffState.freelanceReserveSchedule[key];
            } else {
                replaceScheduleStateEntry(entry, updated);
                replaceScheduleRawStateEntry(entry, updated);
            }
            renderSchedule();
            return true;
        };
        const metrics = schedulePlanMetrics(savedSegments);
        const storedPrimary = normalizeProfessionKey(entry?.primary_profession_key || entry?.primaryProfessionKey);
        const primary = savedSegments.some(item => item.professionKey === storedPrimary) ? storedPrimary : savedSegments[0].professionKey;
        saving = true;
        submitButton.disabled = true;
        form.inert = true;
        dialog.oncancel = event => event.preventDefault();
        error.textContent = '';
        try {
            const result = await saveScheduleEntry(staff.id, date, metrics.envelopeStart, metrics.envelopeEnd,
                remoteDay ? 'remote' : (schedulePlanIsWorkingStatus(entry?.status) ? entry.status : 'working'), entry?.note || null, primary, {
                    segments: savedSegments, primaryProfessionKey: primary, reserveFreelance: isReserve,
                    ...(!customFreelanceAmount.disabled && { customFreelanceAmount: customFreelanceAmount.valueAsNumber }),
                    expectedUpdatedAt: scheduleEntryPlanUpdatedAt(entry)
                });
            if (!isCurrent()) return;
            if (!result.success) {
                if (['HR_SHIFT_PLAN_STALE', 'HR_SHIFT_PLAN_VERSION_REQUIRED'].includes(result.code)
                    && await refreshSavedHours()) {
                    error.textContent = 'План уже змінився. Перевірте актуальні години перед збереженням.';
                } else if (isCurrent()) error.textContent = scheduleableStaffErrorMessage(result, 'Не вдалося зберегти зміну.');
                return;
            }
            if (isReserve && (result.data.hr_pool_status ?? 'reserve') === 'reserve') {
                StaffState.freelanceReserveSchedule[staff.id + '_' + date] = result.data;
                revealScheduleFreelanceStaff({ ...result.data, id: staff.id });
            } else {
                replaceScheduleStateEntry(entry, result.data);
                replaceScheduleRawStateEntry(entry, result.data);
            }
            const group = scheduleFreelanceDepartment(staff, segment);
            setScheduleGroupExpanded(group, true);
            if (StaffState.rangeLoadState === 'empty') setScheduleRangeLoadState('ready');
            const dayPicker = document.querySelector('#scheduleDayList select');
            if (dayPicker && [...dayPicker.options].some(option => option.value === date)) dayPicker.value = date;
            dialog.close();
            renderSchedule();
            scheduleCellFocusTarget(staff.id, date, button, group)?.focus();
            const savedText = scheduleSavedToastText(staff, 'working', [segment]);
            if (isReserve) showNotification(savedText);
            else showScheduleSavedUndoToast(savedText, staff.id, date, entry, result.data);
        } catch {
            if (isCurrent()) {
                const refreshed = await refreshSavedHours().catch(() => false);
                if (isCurrent()) error.textContent = refreshed
                    ? 'Зв’язок перервався. Перевірте оновлені години перед повтором.'
                    : 'Не вдалося підтвердити збереження. Перевірте з’єднання й повторіть спробу.';
            }
        } finally {
            if (form.onsubmit === submit) {
                saving = false;
                form.inert = false;
                dialog.oncancel = null;
                updateSelection();
                if (dialog.open && error.textContent) { error.focus(); showNotification(error.textContent, 'error'); }
            }
        }
    };
    form.onsubmit = submit;
    // WebKit does not always focus a button on pointer activation. Let the dialog
    // restore the actual opener when the chooser is dismissed with Escape.
    button.focus({ preventScroll: true });
    dialog.showModal();
    if (pinned) {
        if (original?.professionKey) form.elements.profession.value = original.professionKey;
        syncScheduleRolePills(form);
        // No autofocus on the time field: on a phone it opens the keyboard over the one-tap chips.
        dialog.querySelector('h2').focus({ preventScroll: true });
        if (!pinned.isReserve) {
            // Adding: time fields wait behind «Інше…». Editing a block keeps its hours visible.
            setTimeFieldsHidden(!original && mode.value === 'regular');
            // One-tap templates: «Вихідний», the person's typical shifts, «Інше…» for custom hours.
            const busySegments = scheduleEntrySegmentsForUi(currentEntry(pinned), pinned.professionKey)
                .filter(item => !original || (original.id ? Number(item.id) !== Number(original.id)
                    : item.shiftStart !== original.shiftStart || item.shiftEnd !== original.shiftEnd));
            const quickChoices = (preferences, role) =>
                scheduleFitShiftChoices(scheduleTypicalShiftChoices(preferences, role, fixedDate), busySegments);
            const renderTemplates = (preferences = null) => {
                if (mode.value !== 'regular') return;
                const role = form.elements.profession.value || pinned.professionKey;
                const chip = (label, hint, onClick, className = '', tag = '') => {
                    const chipButton = document.createElement('button');
                    chipButton.type = 'button';
                    chipButton.className = ('schedule-quick-template ' + className).trim();
                    const main = document.createElement('strong');
                    main.textContent = label;
                    if (tag) {
                        const tagLabel = document.createElement('span');
                        tagLabel.className = 'schedule-quick-template-tag';
                        tagLabel.textContent = tag;
                        main.append(' ', tagLabel);
                    }
                    const small = document.createElement('small');
                    small.textContent = hint;
                    chipButton.append(main, small);
                    chipButton.setAttribute('aria-label', [label, tag, hint].filter(Boolean).join(', '));
                    chipButton.onclick = () => {
                        if (!saving) onClick();
                    };
                    return chipButton;
                };
                const quickSubmit = () => submit({ preventDefault() {} });
                const chips = [];
                // One day-off chip with a small type switch: вихідний / відпустка / лікарняний / віддалено.
                let offType = scheduleQuickOffType();
                const offChip = chip(SCHEDULE_QUICK_OFF_TYPES[offType], 'одразу зберегти', () => {
                    quickStatus = offType;
                    quickSubmit();
                }, 'is-dayoff');
                const offTypeSelect = document.createElement('select');
                offTypeSelect.className = 'schedule-quick-off-type';
                offTypeSelect.setAttribute('aria-label', 'Тип дня');
                for (const [value, label] of Object.entries(SCHEDULE_QUICK_OFF_TYPES)) offTypeSelect.append(new Option(label, value));
                offTypeSelect.value = offType;
                offTypeSelect.onchange = () => {
                    offConfirmArmed = '';
                    offType = rememberScheduleQuickOffType(offTypeSelect.value);
                    offChip.querySelector('strong').textContent = SCHEDULE_QUICK_OFF_TYPES[offType];
                    offChip.setAttribute('aria-label', SCHEDULE_QUICK_OFF_TYPES[offType] + ', одразу зберегти');
                };
                const offGroup = document.createElement('span');
                offGroup.className = 'schedule-quick-off';
                offGroup.append(offChip, offTypeSelect);
                const applyHours = (shiftStart, shiftEnd, templateId = null) => {
                    startInput.value = shiftStart;
                    endInput.value = shiftEnd;
                    hoursEdited = true;
                    pickedTemplateId = templateId;
                    updateNightHint();
                    quickSubmit();
                };
                // The person's typical shift comes first: one tap saves it (Г13).
                for (const choice of preferences ? quickChoices(preferences, role) : []) {
                    chips.push(chip(choice.label, choice.hint, () => applyHours(choice.startTime, choice.endTime),
                        choice.typical ? 'is-typical' : '', choice.tag));
                }
                chips.push(offGroup);
                // Г13: the profession's other named shifts. One applies at once; several open a chooser.
                const shiftTemplates = scheduleShiftTemplatesForCell(role, fixedDate)
                    .filter(template => original || scheduleTimesAreFree(template.start, template.end, busySegments));
                if (shiftTemplates.length) {
                    const only = shiftTemplates.length === 1 ? shiftTemplates[0] : null;
                    const pick = template => applyHours(template.start, template.end,
                        template.id ?? (template.isDefault ? 'default' : null));
                    const customChip = chip('Кастомна зміна', only
                        ? `${only.name} · ${scheduleShortTimeRange(only.start, only.end)}${scheduleTemplatePayHint(only)}`
                        : `${shiftTemplates.length} ${scheduleUkPlural(shiftTemplates.length, 'шаблон', 'шаблони', 'шаблонів')}`,
                    () => {
                        if (only) pick(only);
                        else if (customChip.getAttribute('aria-expanded') === 'true') {
                            templates.querySelector('.schedule-template-menu')?.remove();
                            customChip.setAttribute('aria-expanded', 'false');
                        } else openScheduleTemplateMenu(customChip, shiftTemplates, pick);
                    }, 'is-template');
                    if (!only) {
                        customChip.setAttribute('aria-haspopup', 'true');
                        customChip.setAttribute('aria-expanded', 'false');
                    }
                    chips.push(customChip);
                }
                chips.push(chip('Інше…', 'свій час', () => {
                    setTimeFieldsHidden(false);
                    startInput.focus();
                    startInput.select?.();
                }, 'is-custom'));
                templates.replaceChildren(...chips);
                templates.hidden = false;
            };
            renderTemplates();
            form.elements.profession.onchange = () => {
                hideQuestion();
                updateProfessionHint();
                renderTemplates();
            };
            const result = await fetchScheduleShiftPreferences(pinned.staff.id);
            if (!isCurrent() || !result.success) return;
            const applyHours = () => {
                hideQuestion();
                updateProfessionHint();
                renderTemplates(result.data);
                if (original || hoursEdited || saving || mode.value !== 'regular') return;
                const role = form.elements.profession.value || pinned.professionKey;
                const preference = quickChoices(result.data, role)[0] || (busySegments.length ? { startTime: '', endTime: '' }
                    : scheduleShiftPreferenceForProfessionDate(result.data, role, fixedDate));
                form.elements.shiftStart.value = preference.startTime;
                form.elements.shiftEnd.value = preference.endTime;
                updateNightHint();
            };
            form.elements.profession.onchange = applyHours;
            applyHours();
        }
        return;
    }
    if (mode.value !== 'freelance') return;
    try {
        const result = await fetchFreelanceReserve();
        if (!isCurrent()) return;
        if (!result.success) throw new Error(result.error);
        const byProfession = new Map();
        const unassigned = { label: 'Резерв · Без професії', options: [], disabled: true };
        for (const staff of result.staff) {
            if (!canManageStaffScheduleRecord(staff.id)) continue;
            const professionKeys = staffProfessionKeys(staff);
            if (!professionKeys.length) addOption(unassigned, '', staff, '');
            for (const professionKey of professionKeys) {
                const group = byProfession.get(professionKey) || { label: 'Резерв · ' + professionLabel(professionKey), options: [] };
                const key = `reserve:${staff.id}:${professionKey}`;
                addOption(group, key, staff, professionKey);
                byProfession.set(professionKey, group);
            }
        }
        const priority = key => scheduleProfessionDisplayGroupKey(key) === department ? 0 : 1;
        const sorted = [...byProfession].sort(([left, a], [right, b]) =>
            priority(left) - priority(right) || a.label.localeCompare(b.label, 'uk'));
        groups.push(...sorted.map(([, group]) => group), unassigned);
        reserveStatus = byProfession.size ? '' : 'Немає доступних для призначення резервістів із зазначеною професією.';
        renderOptions();
    } catch {
        if (isCurrent()) {
            reserveStatus = 'Не вдалося завантажити резерв. Закрийте й відкрийте вибір повторно.';
            renderOptions();
        }
    }
}

function bindFreelanceScheduleActions(tbody) {
    if (tbody.dataset.freelanceBound) return;
    tbody.dataset.freelanceBound = 'true';
    tbody.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        const { freelanceDate, freelanceStaff, freelanceSegment } = button.dataset;
        if (button.hasAttribute('data-add-freelance') && !freelanceDate) {
            // «+ фріланс» next to the department name: pick the person and the date in the dialog.
            if (scheduleRangeDataReady() && StaffState.canManageSchedule) chooseFreelanceStaff(button);
        } else if (freelanceDate && scheduleRangeDataReady()) {
            if (freelanceStaff && !freelanceSegment) {
                // Empty day of a freelancer's own row: add a shift for this exact person.
                const known = scheduleFreelancerRowStaff.get(scheduleFreelancerRowKey(button.dataset.scheduleDepartment, freelanceStaff));
                if (known && StaffState.canManageSchedule) {
                    chooseFreelanceStaff(button, {
                        staff: known.staff, date: freelanceDate, department: button.dataset.scheduleDepartment,
                        professionKey: known.professionKey, reserve: known.reserve
                    });
                }
            } else if (freelanceStaff) {
                if (openSavedFreelanceCard(button, Number(freelanceStaff), freelanceDate, Number(freelanceSegment),
                    button.dataset.scheduleDepartment)) return;
                const reserveEntry = StaffState.freelanceReserveSchedule[`${freelanceStaff}_${freelanceDate}`];
                openEditModal(Number(freelanceStaff), freelanceDate, {
                    trigger: button, department: button.dataset.scheduleDepartment,
                    professionKey: button.dataset.scheduleProfession,
                    reserveStaff: reserveEntry ? { ...reserveEntry, id: Number(freelanceStaff) } : null,
                    freelanceSegmentId: Number(freelanceSegment)
                });
            } else if (StaffState.canManageSchedule) {
                chooseFreelanceStaff(button);
            }
        }
    });
}

function scheduleUkPlural(count, one, few, many) {
    const n = Math.abs(Number(count)) % 100;
    const last = n % 10;
    if (n > 10 && n < 20) return many;
    if (last === 1) return one;
    if (last >= 2 && last <= 4) return few;
    return many;
}

function scheduleDayListSelectedDate(list, days) {
    const previous = list.dataset.selectedDate || '';
    if (days.includes(previous)) return previous;
    return days.includes(todayStr()) ? todayStr() : days[0];
}

// Days of the period as a strip under the thumb: one tap picks a day; today is marked.
function renderScheduleDayStrip(list, dates, selected) {
    const strip = list.querySelector('[data-day-strip]');
    if (!strip) return;
    const today = todayStr();
    const fragment = document.createDocumentFragment();
    for (const day of dates) {
        const value = formatDateStr(day);
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.day = value;
        button.className = 'staff-schedule-day-chip';
        if (value === today) button.classList.add('is-today');
        if ([0, 6].includes(day.getDay())) button.classList.add('is-weekend');
        button.setAttribute('aria-pressed', value === selected ? 'true' : 'false');
        button.setAttribute('aria-label', day.toLocaleDateString('uk-UA', { weekday: 'long', day: 'numeric', month: 'long' })
            + (value === today ? ', сьогодні' : ''));
        button.tabIndex = value === selected ? 0 : -1;
        button.innerHTML = `<span>${escapeHtml(STAFF_SCHEDULE_DAYS_UK[day.getDay()])}</span><strong>${day.getDate()}</strong>`;
        fragment.append(button);
    }
    strip.replaceChildren(fragment);
    if (strip.dataset.dayStripBound !== 'true') {
        strip.dataset.dayStripBound = 'true';
        strip.addEventListener('click', event => {
            const button = event.target.closest('[data-day]');
            if (!button) return;
            list.dataset.selectedDate = button.dataset.day;
            renderSchedule();
            strip.querySelector(`[data-day="${button.dataset.day}"]`)?.focus({ preventScroll: true });
        });
        strip.addEventListener('keydown', event => {
            const buttons = [...strip.querySelectorAll('[data-day]')];
            const index = buttons.indexOf(event.target.closest?.('[data-day]'));
            const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buttons.length - 1 }[event.key];
            if (index < 0 || next === undefined || !buttons[next]) return;
            event.preventDefault();
            buttons[next].click();
        });
    }
    const active = strip.querySelector('[aria-pressed="true"]');
    if (active && typeof active.scrollIntoView === 'function') {
        const stripBox = strip.getBoundingClientRect();
        const box = active.getBoundingClientRect();
        if (box.left < stripBox.left || box.right > stripBox.right) {
            strip.scrollLeft += box.left - stripBox.left - (stripBox.width - box.width) / 2;
        }
    }
}

function scheduleDayListPersonStatus(staff, date, reserve) {
    const entry = reserve
        ? StaffState.freelanceReserveSchedule?.[`${staff.id}_${date}`] || null
        : StaffState.schedule[`${staff.id}_${date}`] || null;
    const details = scheduleAttendanceDetails(entry, scheduleAttendanceRecord(staff.id, date), date);
    if (!details.status) return null;
    const today = todayStr();
    // Future days have nothing to report yet; today's planned shift is still awaited.
    if (details.status === 'planned' && date > today) return null;
    const label = details.status === 'planned' ? 'Очікуємо' : details.label;
    const arrival = details.actualArrival ? scheduleAttendanceFormatTime(details.actualArrival) : '';
    const leave = details.actualLeave ? scheduleAttendanceFormatTime(details.actualLeave) : '';
    const facts = [];
    if (arrival) facts.push(`прихід ${arrival}`);
    if (details.lateMinutes > SCHEDULE_ATTENDANCE_LATE_GRACE_MINUTES) facts.push(`запізн. ${formatLatenessMinutes(details.lateMinutes, { plus: true })}`);
    if (leave) facts.push(`пішов ${leave}`);
    if (!arrival && details.status === 'absent' && details.plannedStart) facts.push(`не прийшов з ${String(details.plannedStart).slice(0, 5)}`);
    return { ...details, label, facts };
}

function scheduleDayListPeople(records) {
    const people = new Map();
    for (const record of records) {
        const key = `${record.staff.id}_${record.segment.workMode === 'freelance' ? 'freelance' : 'regular'}`;
        if (!people.has(key)) people.set(key, { ...record, segments: [] });
        people.get(key).segments.push(record.segment);
    }
    return [...people.values()];
}

// Phone day list: one «+ Додати» per department; when both a regular shift and a freelance one are possible it opens a two-choice group.
function buildScheduleDayAddControl({ date, department, departmentLabel, allowRegular, allowFreelance }) {
    const wrap = document.createElement('div');
    wrap.className = 'schedule-day-add-group';
    const makeRegular = () => {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'btn-page-secondary schedule-day-add';
        add.textContent = 'Додати зміну';
        add.setAttribute('aria-label', 'Додати зміну · ' + departmentLabel);
        Object.assign(add.dataset, { freelanceDate: date, freelanceDepartment: department });
        add.onclick = () => chooseFreelanceStaff(add);
        return add;
    };
    const makeFreelance = () => {
        const add = document.createElement('button');
        add.type = 'button';
        add.className = 'schedule-freelance-action schedule-day-add-freelance';
        add.textContent = '+ Додати фріланс';
        add.setAttribute('aria-label', '+ Додати фріланс · ' + date + ' · ' + departmentLabel);
        Object.assign(add.dataset, { addFreelance: '', freelanceDate: date, freelanceDepartment: department });
        add.onclick = () => chooseFreelanceStaff(add);
        return add;
    };
    if (!(allowRegular && allowFreelance)) {
        const only = allowRegular ? makeRegular() : makeFreelance();
        only.classList.add('schedule-day-add-main');
        only.textContent = '+ Додати';
        wrap.append(only);
        return wrap;
    }
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'btn-page-secondary schedule-day-add schedule-day-add-main';
    toggle.textContent = '+ Додати';
    toggle.setAttribute('aria-label', 'Додати · ' + departmentLabel);
    toggle.setAttribute('aria-expanded', 'false');
    const choices = document.createElement('div');
    choices.className = 'schedule-day-add-choices';
    choices.hidden = true;
    choices.append(makeRegular(), makeFreelance());
    toggle.onclick = () => {
        const open = choices.hidden;
        choices.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        if (open) choices.querySelector('button')?.focus();
    };
    wrap.append(toggle, choices);
    return wrap;
}

function renderScheduleDayList(dates, groups, freelance, visibleStaff) {
    const list = document.getElementById('scheduleDayList');
    const modes = document.getElementById('scheduleDisplayMode');
    if (!list || !modes) return;
    const dayMode = (modes.dataset.selected || 'week') === 'day';
    list.hidden = !dayMode;
    const mobile = Boolean(list.closest('[data-mobile-schedule]'));
    const scopeLimited = mobile && StaffState.canManageSchedule && !canManageBusinessSchedule();
    const editableGroups = scopeLimited ? groupStaffByScheduleDepartment(
        StaffState.staff.filter(staff => canManageStaffScheduleRecord(staff.id)), { grouping: 'canonical' }
    ) : null;
    list.parentElement.classList.toggle('has-day-list', dayMode);
    // «Список / Таблиця» names the view, not the period length, so its state is right for 7, 15 or 31 days.
    for (const button of modes.querySelectorAll('[data-layout]')) {
        button.setAttribute('aria-pressed', String(dayMode === (button.dataset.layout === 'day')));
    }
    modes.onclick = event => {
        const layout = event.target.closest('[data-layout]')?.dataset.layout;
        if (layout) {
            modes.dataset.selected = layout;
            renderSchedule();
        }
    };
    if (!dayMode || !dates.length) return;
    const park = list.querySelector('[data-day-park]');
    const business = window.CrmBusinessContext;
    const key = business?.current?.();
    const label = business?.activeProfile?.()?.label;
    park.textContent = label && label !== key ? label : business?.contexts?.[key]?.label || '';
    park.hidden = !park.textContent;
    const days = dates.map(formatDateStr);
    const date = scheduleDayListSelectedDate(list, days);
    list.dataset.selectedDate = date;
    renderScheduleDayStrip(list, dates, date);
    bindScheduleDaySwipe(list);
    const sections = list.querySelector('[data-day-departments]');
    const dayGroups = { ...groups };
    const regularByDepartment = new Map();
    // A freelance block of a person who has a row in its department is not in `freelance` (the table shows it
    // in that row), so the day list takes it from the person here (Г16: second-profession departments).
    const hasRowIn = (department, staff) => (groups[department] || []).some(item => Number(item.id) === Number(staff.id));
    for (const staff of visibleStaff) {
        const entry = StaffState.schedule[staff.id + '_' + date];
        for (const segment of scheduleEntrySegmentsForUi(entry, staff.role_type)) {
            const department = scheduleFreelanceDepartment(staff, segment);
            if (segment.workMode === 'regular' ? StaffState.workModeFilter === 'freelance'
                : segment.workMode !== 'freelance' || StaffState.workModeFilter === 'regular' || !hasRowIn(department, staff)) continue;
            if (StaffState.activeDept !== 'all' && StaffState.activeDept !== department) continue;
            dayGroups[department] ||= [];
            if (!regularByDepartment.has(department)) regularByDepartment.set(department, []);
            regularByDepartment.get(department).push({ staff, segment });
        }
    }

    const fragment = document.createDocumentFragment();
    const personalView = Boolean(StaffState.self);
    for (const department of scheduleDepartmentRenderOrder(dayGroups)) {
        const records = [...(freelance.get(department + '_' + date) || []), ...(regularByDepartment.get(department) || [])];
        records.sort((a,b) => (scheduleSegmentAbsoluteBounds(a.segment)?.start ?? Infinity)
            - (scheduleSegmentAbsoluteBounds(b.segment)?.start ?? Infinity) || a.staff.name.localeCompare(b.staff.name, 'uk'));
        const people = scheduleDayListPeople(records);
        const manageGroup = StaffState.canManageSchedule && (!scopeLimited || Boolean(editableGroups[department]?.length));
        // A department without shifts is noise for readers; managers keep one line to add a shift.
        if (!people.length && !manageGroup) continue;
        const statuses = people.map(person => scheduleDayListPersonStatus(person.staff, date, person.reserve));
        const departmentLabel = scheduleDisplayDepartmentLabel(department);
        const section = document.createElement('details');
        section.className = 'schedule-day-department';
        section.dataset.myScheduleDepartment = department;
        // Departments with shifts are open; an empty one is a single line «немає змін».
        section.open = people.length > 0 || (personalView && isScheduleGroupExpandedForRender(department));
        const heading = document.createElement('summary');
        const title = document.createElement('span');
        title.className = 'schedule-day-department-title';
        title.textContent = departmentLabel;
        const meta = document.createElement('span');
        meta.className = 'schedule-day-department-meta';
        const late = statuses.filter(status => status?.status === 'late').length;
        const absent = statuses.filter(status => status?.status === 'absent').length;
        meta.textContent = people.length
            ? [String(people.length), late && `${late} запізн.`,
                absent && `${absent} не ${scheduleUkPlural(absent, 'прийшов', 'прийшли', 'прийшли')}`]
                .filter(Boolean).join(' · ')
            : 'немає змін';
        meta.title = people.length ? `${people.length} ${scheduleUkPlural(people.length, 'зміна', 'зміни', 'змін')}` : '';
        heading.append(title, meta);
        section.append(heading);
        if (personalView) {
            section.ontoggle = () => {
                if (section.isConnected && !scheduleSearchAutoExpandsGroups()
                    && section.open !== isScheduleGroupExpanded(department)) {
                    setScheduleGroupExpanded(department, section.open);
                }
            };
        }
        people.forEach(({ staff, segments, reserve }, index) => {
            const segment = segments[0];
            const status = statuses[index];
            const editable = canManageStaffScheduleRecord(staff.id);
            const readOnly = !editable && mobile;
            const row = document.createElement('div');
            row.className = 'schedule-day-person';
            if (status) row.dataset.attendanceStatus = status.status;
            const main = document.createElement(readOnly ? 'p' : 'button');
            if (readOnly) main.tabIndex = -1;
            else main.type = 'button';
            main.className = 'schedule-day-shift';
            main.dataset.dayStaff = staff.id;
            main.dataset.daySegment = segment.id || '';
            const name = document.createElement('strong');
            name.className = 'schedule-day-person-name';
            name.textContent = [scheduleStaffDisplayName(staff), Number(staff.id) === StaffState.self?.staffId && 'Ви'].filter(Boolean).join(' · ');
            if (segment.workMode === 'freelance') {
                const mark = document.createElement('span');
                mark.className = 'schedule-freelancer-badge' + (reserve ? ' is-reserve' : '');
                mark.textContent = reserve ? 'Резерв' : 'Фріланс';
                name.append(' ', mark);
            }
            const plan = document.createElement('span');
            plan.className = 'schedule-day-person-plan';
            plan.textContent = [professionLabel(segment.professionKey || staff.role_type) || '',
                'план ' + segments.map(scheduleSegmentShortLabel).join(', '),
                readOnly && ['team', 'profession'].includes(StaffState.scheduleScope) && 'Поза зоною редагування'].filter(Boolean).join(' · ');
            main.append(name, plan);
            if (status?.facts.length) {
                const facts = document.createElement('span');
                facts.className = 'schedule-day-person-facts';
                facts.textContent = status.facts.join(' · ');
                main.append(facts);
            }
            if (!readOnly) main.onclick = () => (segment.workMode === 'freelance'
                && openSavedFreelanceCard(main, Number(staff.id), date, Number(segment.id), department)) || (editable
                ? chooseFreelanceStaff(main, { staff, date, department, professionKey: segment.professionKey, reserve, segment })
                : openEditModal(Number(staff.id), date, { trigger: main, department,
                    professionKey: segment.professionKey, selectedSegmentId: segment.id, reserveStaff: reserve ? staff : null }));
            row.append(main);
            if (status) {
                const badge = document.createElement('span');
                badge.className = `schedule-day-status sch-attendance is-${status.status}`;
                badge.title = status.label;
                badge.innerHTML = `<span class="schedule-day-status-dot" aria-hidden="true"></span><span class="schedule-day-status-text">${escapeHtml(status.label)}</span>`;
                row.append(badge);
            }
            section.append(row);
        });
        const canManageGroup = StaffState.canManageSchedule && (!scopeLimited || Boolean(editableGroups[department]?.length));
        const allowRegular = StaffState.workModeFilter !== 'freelance';
        const allowFreelance = StaffState.workModeFilter !== 'regular';
        if (canManageGroup && (allowRegular || allowFreelance)) {
            section.append(buildScheduleDayAddControl({ date, department, departmentLabel, allowRegular, allowFreelance }));
        }
        fragment.append(section);
    }
    sections.replaceChildren(fragment);
    if (personalView && StaffState.initialSelfScrollPending) {
        const targetGroup = myScheduleDayTarget(list)?.closest('details');
        if (targetGroup) {
            StaffState.expandedScheduleGroups = new Set([targetGroup.dataset.myScheduleDepartment]);
            sections.querySelectorAll('details').forEach(group => { group.open = group === targetGroup || group.open; });
        }
    }
    if (!sections.childElementCount) {
        sections.innerHTML = renderScheduleEmptyFilterState(scheduleStaffVisibleWithoutSearch().length);
    }
}

const SCHEDULE_LEGEND_ITEMS = [
    { sample: '<span class="sch-time">11–20</span> <span class="sch-profession">Аніматор</span>', text: 'План зміни: час і професія' },
    { sample: '<span class="sch-segment-gap">пауза 14–16</span>', text: 'Два блоки за день: між ними пауза' },
    { sample: '<span class="sch-time">22–06</span> <span class="sch-next-day">до пн</span>', text: 'Нічна зміна закінчується наступного дня' },
    { sample: '<span class="sch-overnight-carry">нічна до 06:00</span>', text: 'Ранок після нічної зміни: людина ще на зміні' },
    { sample: '<abbr class="sch-freelance-mark" title="Фріланс">ФР</abbr>', text: 'Фріланс-вихід (оплата окремо від окладу)' },
    { sample: '<span class="sch-attendance tone-info">Очікується з 11:00</span>', text: 'Сьогодні: зміна ще не почалась' },
    { sample: '<span class="sch-attendance tone-ok">Прийшов 10:44</span>', text: 'Прихід відмічено вчасно' },
    { sample: '<span class="sch-attendance tone-late">+47 хв · прийшов 11:47</span>', text: 'Запізнення понад 5 хв від плану' },
    { sample: '<span class="sch-attendance tone-bad">Не вийшов · з 11:00</span>', text: 'Зміна почалась, приходу немає' },
    { sample: '<span class="sch-attendance tone-bad">Не закрито · прийшов 10:41</span>', text: 'Минулий день: є прихід, немає виходу' },
    { sample: '<span class="sch-attendance tone-info">На перерві з 13:40</span>', text: 'Відкрита перерва: вихід можна відмітити після неї' },
    { sample: '<span class="sch-attendance tone-ok">Закрито 10:02–19:01</span>', text: 'Зміну завершено: прихід і вихід' },
    { sample: '<span class="sch-attendance tone-off">Поважна причина</span>', text: 'Відсутність з поважної причини (відмітка за день)' },
    { sample: '<span class="sch-label">○ Вихідний</span>', text: 'Вихідний за графіком — це не відсутність' },
    { sample: '<span class="schedule-group-day-count is-partial">3/4</span>', text: 'У заголовку відділу: на зміні / у плані (майбутні дні — лише план)' },
    { sample: '<span class="schedule-legend-today">сьогодні</span>', text: 'Колонка сьогоднішнього дня обведена' },
    { sample: '<span class="schedule-legend-weekend">сб, нд</span>', text: 'Субота і неділя мають теплий фон' }
];

function openScheduleLegend(opener) {
    let dialog = document.getElementById('scheduleLegendDialog');
    if (!dialog) {
        dialog = document.createElement('dialog');
        dialog.id = 'scheduleLegendDialog';
        dialog.className = 'schedule-legend-dialog';
        dialog.setAttribute('aria-labelledby', 'scheduleLegendTitle');
        dialog.innerHTML = `<div class="schedule-legend-head">
                <h2 id="scheduleLegendTitle">Позначення в графіку</h2>
                <button type="button" class="schedule-legend-close" data-schedule-legend-close aria-label="Закрити позначення">×</button>
            </div>
            <dl class="schedule-legend-list">${SCHEDULE_LEGEND_ITEMS.map(item => `<div class="schedule-legend-item">
                <dt class="schedule-legend-sample">${item.sample}</dt><dd>${escapeHtml(item.text)}</dd></div>`).join('')}</dl>
            <p class="schedule-legend-note">Повний текст кожної клітинки — у підказці та для екранного читача.</p>`;
        (document.querySelector('[data-staff-schedule-shell]') || document.body).append(dialog);
        dialog.addEventListener('click', event => {
            if (event.target === dialog || event.target.closest('[data-schedule-legend-close]')) dialog.close();
        });
        dialog.addEventListener('close', () => dialog._opener?.focus?.());
    }
    dialog._opener = opener;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    dialog.querySelector('[data-schedule-legend-close]')?.focus();
}

// Phone marker strip shows icons only; «?» toggles the text names under it (Г19).
function bindScheduleMarkerHint() {
    const hint = document.querySelector('#scheduleMarkerBar [data-marker-hint]');
    if (!hint || hint.dataset.hintBound === 'true') return;
    hint.dataset.hintBound = 'true';
    hint.addEventListener('click', () => {
        const bar = hint.closest('.schedule-marker-bar');
        const open = !bar.classList.contains('is-hint-open');
        bar.classList.toggle('is-hint-open', open);
        hint.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
}

function bindScheduleLegend() {
    bindScheduleMarkerHint();
    const button = document.getElementById('scheduleLegendBtn');
    if (!button || button.dataset.scheduleLegendBound === 'true') return;
    button.dataset.scheduleLegendBound = 'true';
    button.addEventListener('click', event => {
        event.preventDefault();
        openScheduleLegend(button);
    });
}

function setAllScheduleGroupsExpanded(expanded) {
    const keys = [...document.querySelectorAll('#scheduleBody [data-schedule-group-toggle]')]
        .map(button => button.dataset.scheduleGroupToggle)
        .filter(Boolean);
    for (const key of keys) setScheduleGroupExpanded(key, expanded);
    renderSchedule();
    showNotification(expanded ? 'Усі відділи розгорнуто' : 'Усі відділи згорнуто');
}

// One «expand / collapse all departments» button in the table corner (K-9); the header toolbar stays compact.
function ensureScheduleGroupBulkToggles() {
    const button = document.getElementById('scheduleToggleAllGroupsBtn');
    if (!button) return;
    const toggles = [...document.querySelectorAll('#scheduleBody [data-schedule-group-toggle]')];
    if (!toggles.length) {
        button.hidden = true;
        return;
    }
    const expand = toggles.some(toggle => toggle.getAttribute('aria-expanded') !== 'true');
    button.hidden = false;
    const label = expand ? 'Розгорнути всі' : 'Згорнути всі';
    const labelNode = button.querySelector('.schedule-toolbar-label');
    if (labelNode) labelNode.textContent = label;
    else button.textContent = label;
    button.title = expand ? 'Розгорнути всі відділи' : 'Згорнути всі відділи';
    button.setAttribute('aria-label', button.title);
    button.onclick = () => setAllScheduleGroupsExpanded(expand);
}

// Finance → «Фріланс — до розрахунку» opens on the schedule's day: today inside the period, else its nearest edge.
function syncScheduleFreelanceFinanceLink(dates = getScheduleDates()) {
    const link = document.getElementById('staffFreelanceFinanceLink');
    if (!link || !dates.length) return;
    const from = formatDateStr(dates[0]);
    const to = formatDateStr(dates.at(-1));
    const today = todayStr();
    const date = today >= from && today <= to ? today : (to < today ? to : from);
    link.href = `/finance?mode=operations&tab=freelance&freelanceDate=${encodeURIComponent(date)}`;
}

// The table no longer has its own vertical scroll; the date row follows the page scroll instead.
let scheduleStickyHeadFrame = 0;
let scheduleStickyHeadBound = false;

// Where the floating date row must stop: under a sticky page header, or at the top of the element
// that scrolls the page (some layouts scroll a main container instead of the window).
function scheduleStickyHeadTop(wrapper) {
    const header = document.querySelector('header.header');
    const headerPosition = header ? getComputedStyle(header).position : '';
    let top = ['sticky', 'fixed'].includes(headerPosition) ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
    if (document.body.classList.contains('staff-schedule-compact')) {
        const bar = wrapper.closest('#main-content')?.querySelector('.staff-schedule-command-bar');
        if (bar) top = Math.max(top, bar.getBoundingClientRect().bottom);
    }
    for (let node = wrapper.parentElement; node && node !== document.body; node = node.parentElement) {
        const overflowY = getComputedStyle(node).overflowY;
        if (['auto', 'scroll', 'overlay'].includes(overflowY) && node.scrollHeight > node.clientHeight + 1) {
            top = Math.max(top, node.getBoundingClientRect().top);
            break;
        }
    }
    return top;
}

function syncScheduleStickyHead() {
    scheduleStickyHeadFrame = 0;
    const wrapper = document.getElementById('scheduleWrapper');
    const head = document.getElementById('scheduleHead');
    if (!wrapper || !head || !wrapper.getClientRects().length) return;
    const offset = scheduleStickyHeadTop(wrapper);
    const rect = wrapper.getBoundingClientRect();
    const headHeight = head.getBoundingClientRect().height;
    const shift = Math.max(0, Math.min(offset - rect.top, rect.height - headHeight * 2));
    wrapper.style.setProperty('--schedule-head-shift', `${Math.round(shift)}px`);
    wrapper.classList.toggle('is-head-floating', shift > 0);
}

function requestScheduleStickyHeadSync() {
    if (scheduleStickyHeadFrame) return;
    scheduleStickyHeadFrame = requestAnimationFrame(syncScheduleStickyHead);
}

function bindScheduleStickyHead() {
    const wrapper = document.getElementById('scheduleWrapper');
    if (!wrapper) return;
    wrapper.classList.add('has-page-sticky-head');
    if (!scheduleStickyHeadBound) {
        scheduleStickyHeadBound = true;
        window.addEventListener('scroll', requestScheduleStickyHeadSync, { passive: true, capture: true });
        window.addEventListener('resize', requestScheduleStickyHeadSync, { passive: true });
    }
    requestScheduleStickyHeadSync();
}

function renderSchedule() {
    const dates = getScheduleDates();
    const today = todayStr();
    syncScheduleRangeLayout('scheduleWrapper', dates, 'schedule');
    document.getElementById('scheduleWrapper').style.setProperty('--schedule-short-date-width', dates.length <= 3 ? dates.length * 116 + 'px' : '900px');
    bindScheduleStaffSearchControls();

    // Header
    const thead = document.getElementById('scheduleHead');
    let headHtml = `<tr><th scope="col"><span class="schedule-head-label">Співробітник</span></th>`;
    for (const d of dates) {
        const ds = formatDateStr(d);
        const isToday = ds === today;
        const isWeekend = d.getDay() === 0 || d.getDay() === 6;
        headHtml += `<th scope="col" class="${isToday ? 'today' : ''} ${isWeekend ? 'is-weekend' : ''}"${isToday ? ' aria-current="date"' : ''}>
            <span class="th-date">${d.getDate()}</span>
            <span class="th-day">${STAFF_SCHEDULE_DAYS_UK[d.getDay()]}</span>
            ${isToday ? '<span class="staff-schedule-table-caption">сьогодні</span>' : ''}
        </th>`;
    }
    headHtml += '</tr>';
    thead.innerHTML = headHtml;

    // Body — group by department
    const tbody = document.getElementById('scheduleBody');
    const visibleSnapshot = scheduleFinalVisibleStaffSnapshot(StaffState.staff, dates);
    const baseFiltered = visibleSnapshot.base;
    const health = visibleSnapshot.health;
    const filtered = visibleSnapshot.visible;

    // Group staff by department
    // Г16: «Усі» lists a person with professions in two departments in both, like the department chips count them.
    const grouped = groupStaffByScheduleDepartment(filtered, {
        department: StaffState.activeDept,
        grouping: 'membership'
    });
    const freelanceByGroupAndDate = new Map();
    const visibleReserveIds = new Set();
    const search = normalizeScheduleSearchText(StaffState.searchQuery);
    // Empty departments stay visible without a search (to add a shift or a first freelance block);
    // only «Без фрілансу» hides them, since a freelance block cannot be added there.
    if (StaffState.canManageSchedule && !search && StaffState.healthFilter === 'all'
        && StaffState.workModeFilter !== 'regular') {
        const departments = StaffState.activeDept === 'all'
            ? scheduleDepartmentOptions().map(({ value }) => value)
            : [StaffState.activeDept];
        for (const department of departments) grouped[department] ||= [];
    }
    if (StaffState.workModeFilter !== 'regular') {
        const visibleIds = new Set(filtered.map(staff => Number(staff.id)));
        // A freelance block is listed once: in the person's own row when that row is in the group,
        // otherwise (other department, reserve) in the group's «Фріланс» row.
        const rowIdsByGroup = new Map(Object.entries(grouped)
            .map(([group, staffList]) => [group, new Set(staffList.map(item => Number(item.id)))]));
        const collect = (staff, date, entry, reserve = false) => {
            if (!entry?.segments?.some(segment => (segment.workMode ?? segment.work_mode) === 'freelance')) return;
            for (const segment of scheduleEntrySegmentsForUi(entry, staff.role_type)) {
                if (segment.workMode !== 'freelance') continue;
                const group = scheduleFreelanceDepartment(staff, segment);
                if (StaffState.activeDept !== 'all' && StaffState.activeDept !== group) continue;
                if (!reserve && rowIdsByGroup.get(group)?.has(Number(staff.id))) continue;
                grouped[group] ||= [];
                const key = `${group}_${date}`;
                if (!freelanceByGroupAndDate.has(key)) freelanceByGroupAndDate.set(key, []);
                freelanceByGroupAndDate.get(key).push({ staff, segment, reserve });
                if (reserve) visibleReserveIds.add(staff.id);
            }
        };
        const dayKeys = dates.map(formatDateStr);
        for (const staff of uniqueScheduleStaffById(scheduleableStaffForUi(StaffState.staff))) {
            if (StaffState.healthFilter !== 'all' && !visibleIds.has(Number(staff.id))) continue;
            if (search && !scheduleStaffSearchHaystack(staff).includes(search)) continue;
            for (const date of dayKeys) collect(staff, date, StaffState.schedule[`${staff.id}_${date}`]);
        }
        const visibleDates = new Set(dayKeys);
        for (const entry of Object.values(StaffState.freelanceReserveSchedule)) {
            const staff = { ...entry, id: entry.staff_id };
            if (!visibleDates.has(entry.date) || (search && !scheduleStaffSearchHaystack(staff).includes(search))) continue;
            collect(staff, entry.date, entry, true);
        }
    }
    const myDepartment = StaffState.self?.department;
    if (myDepartment && isScheduleGroupExpanded(myDepartment) && StaffState.activeDept === 'all'
        && !scheduleSearchAutoExpandsGroups() && StaffState.workModeFilter === 'all' && StaffState.healthFilter === 'all') {
        grouped[myDepartment] ||= [];
    }
    renderScheduleDayList(dates, grouped, freelanceByGroupAndDate, filtered);
    renderScheduleStaffFilterInfo(baseFiltered, visibleReserveIds.size);
    const addFreelanceButton = document.getElementById('scheduleAddFreelanceBtn');
    if (addFreelanceButton) {
        addFreelanceButton.hidden = !StaffState.canManageSchedule;
    }

    let bodyHtml = '';
    scheduleFreelancerRowStaff.clear();

    if (!Object.keys(grouped).length) {
        bodyHtml = `<tr class="schedule-health-empty-row"><td colspan="${dates.length + 1}">${renderScheduleEmptyFilterState(scheduleStaffVisibleWithoutSearch().length)}</td></tr>`;
    }

    for (const dept of scheduleDepartmentRenderOrder(grouped)) {
        if (!grouped[dept]) continue;
        const deptLabel = scheduleDisplayDepartmentLabel(dept);
        const icon = renderScheduleCrmIcon(DEPT_ICONS[dept], 'dept-icon schedule-crm-icon');
        const deptStaff = grouped[dept];
        const subGroups = scheduleSubGroupsForDepartment(dept);
        const subGroupPartition = partitionScheduleStaffBySubGroup(dept, deptStaff, subGroups, {
            activeDepartment: dept
        });
        const renderableSubGroups = scheduleRenderableSubGroupBuckets(dept, subGroupPartition);
        const groupExpanded = isScheduleGroupExpandedForRender(dept);
        const groupStateClass = groupExpanded ? 'is-expanded' : 'is-collapsed';
        const groupToggleLabel = groupExpanded
            ? `Згорнути групу ${deptLabel}`
            : `Розгорнути групу ${deptLabel}`;

        const freelanceDays = dates.map(day => {
            const date = formatDateStr(day);
            const records = (freelanceByGroupAndDate.get(`${dept}_${date}`) || [])
                .sort((left, right) => (scheduleSegmentAbsoluteBounds(left.segment)?.start ?? Infinity)
                    - (scheduleSegmentAbsoluteBounds(right.segment)?.start ?? Infinity));
            return { date, records };
        });
        const deptKey = escapeHtml(dept);
        const showFreelanceAdd = StaffState.workModeFilter !== 'regular' && StaffState.canManageSchedule;

        // Department header: one line, per-day «на зміні / у плані» in the day columns.
        bodyHtml += `<tr class="dept-row ${groupStateClass}" data-dept="${escapeHtml(dept)}"><td class="schedule-category-sticky-cell schedule-group-sticky-cell">
            <span class="schedule-group-head">
            <button type="button" class="schedule-group-toggle" data-schedule-group-toggle="${escapeHtml(dept)}" aria-expanded="${groupExpanded ? 'true' : 'false'}" aria-label="${escapeHtml(groupToggleLabel)}" title="${escapeHtml(deptLabel)}">
                <span class="schedule-group-caret" aria-hidden="true"></span>
                ${icon}
                <span class="schedule-group-label">${escapeHtml(deptLabel)}</span>
                <span class="dept-count">${deptStaff.length}</span>
            </button>
            ${showFreelanceAdd ? `<button type="button" class="schedule-freelance-action schedule-freelance-add" id="scheduleFreelanceAdd-${deptKey}"
                data-add-freelance data-freelance-department="${deptKey}" title="Додати фрілансера на тиждень"
                aria-label="${escapeHtml('Додати фрілансера на тиждень · ' + deptLabel)}">+</button>` : ''}
            </span>
        </td>${renderScheduleGroupDayCounts(dept, deptStaff, dates, today)}</tr>`;

        if (!groupExpanded) continue;

        const renderedStaffIds = new Set();
        for (const group of renderableSubGroups) {
            const sg = group.subGroup;
            const sgStaff = group.staff.filter(staff => !renderedStaffIds.has(normalizeScheduleStaffId(staff.id)));
            if (sgStaff.length === 0) continue;
            const subGroupIcon = renderScheduleCrmIcon(sg.icon, 'sub-group-icon schedule-crm-icon');
            const subGroupIdentity = scheduleSubGroupIdentity(sg);

            bodyHtml += `<tr class="sub-group-row" data-schedule-subgroup="${escapeHtml(subGroupIdentity)}" data-schedule-subgroup-label="${escapeHtml(sg.label)}"><td class="schedule-category-sticky-cell schedule-sub-group-sticky-cell">
                ${subGroupIcon}<span class="sub-group-label" title="${escapeHtml(sg.label)}">${escapeHtml(sg.label)}</span> <span class="sub-group-count">${sgStaff.length}</span>
            </td>${scheduleDayFillCells(dates, today, 'schedule-category-fill-cell schedule-sub-group-fill-cell')}</tr>`;

            for (const emp of sgStaff) {
                const staffId = normalizeScheduleStaffId(emp.id);
                renderedStaffIds.add(staffId);
                bodyHtml += renderEmpRow(emp, dates, today, health, { subGroup: sg, department: dept });
            }
        }
        // Rows from duplicate-label groups stay under the top-level header without a redundant subgroup header.
        // Rows in the ungrouped department belong directly under its header.
        for (const emp of uniqueScheduleStaffById(deptStaff).filter(staff => !renderedStaffIds.has(normalizeScheduleStaffId(staff.id)))) {
            const staffId = normalizeScheduleStaffId(emp.id);
            bodyHtml += renderEmpRow(emp, dates, today, health, {
                subGroup: subGroupPartition.ownershipByStaffId.get(staffId) || null,
                department: dept
            });
        }
        if (StaffState.workModeFilter !== 'regular') bodyHtml += renderFreelancerRows(dept, freelanceDays);
    }

    tbody.innerHTML = bodyHtml;
    tbody.classList.toggle('show-hours', Boolean(StaffState.showHours));
    renderSummary(filtered, dates);
    renderScheduleAttendanceSummary(dates, filtered);

    // Cell activation handlers
    tbody.querySelectorAll('.sch-cell').forEach(cell => {
        if (!canManageStaffScheduleRecord(cell.dataset.staff)) cell.setAttribute('aria-readonly', 'true');
    });
    bindScheduleCellActivation(tbody);
    bindScheduleGroupToggles(tbody);
    bindFreelanceScheduleActions(tbody);

    bindScheduleLegend();
    ensureScheduleGroupBulkToggles();
    syncScheduleFreelanceFinanceLink(dates);
    bindScheduleStickyHead();

    // Link badge click handlers (v39.1)
    tbody.querySelectorAll('.link-badge.unlinked').forEach(badge => {
        badge.addEventListener('click', (e) => {
            e.stopPropagation();
            openLinkModal(parseInt(badge.dataset.linkStaff));
        });
    });
    tbody.querySelectorAll('.link-badge.linked').forEach(badge => {
        badge.addEventListener('click', (e) => {
            e.stopPropagation();
            const userId = parseInt(badge.dataset.linkedUser, 10);
            if (Number.isFinite(userId)) {
                window.location.href = `/hr?tab=accounts&accountUser=${encodeURIComponent(userId)}`;
            }
        });
    });
    bindScheduleHealthDetailButtons(tbody);

    // Employee profile click handlers: the name/avatar area opens the HR profile,
    // while date cells keep opening shift editing and account badges keep linking accounts.
    tbody.querySelectorAll('[data-hr-profile]').forEach(cell => {
        const open = () => openHrProfile(parseInt(cell.dataset.hrProfile, 10));
        cell.addEventListener('click', (e) => {
            if (e.target.closest('a, button, input, select, textarea, [data-link-staff]')) return;
            open();
        });
        cell.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return;
            e.preventDefault();
            open();
        });
    });

    if (StaffState.focusedStaffId) {
        const applied = focusScheduleStaffRow(StaffState.focusedStaffId, {
            scroll: StaffState.focusScrollPending
        });
        if (applied) StaffState.focusScrollPending = false;
    }
    syncScheduleRangeActionAvailability();
    syncScheduleMarkerMode();
}

// ==========================================
// EDIT MODAL
// ==========================================

let _staffScheduleInitialState = '';
let _staffFillInitialState = '';
let _staffScheduleClosePromise = null;
let _staffFillMutationPending = false;

const STAFF_SCHEDULE_PLAN_SCOPES = Object.freeze({
    schedule: Object.freeze({
        editorId: 'schDayPlanEditor',
        listId: 'schSegmentsList',
        addButtonId: 'schAddSegmentBtn',
        primaryId: 'schPrimaryProfession',
        summaryId: 'schPlanSummary',
        statusId: 'schStatus',
        saveButtonId: 'schSaveBtn',
        legacyProfessionId: 'schProfession',
        legacyStartId: 'schStart',
        legacyEndId: 'schEnd'
    }),
    fill: Object.freeze({
        editorId: 'fillDayPlanEditor',
        listId: 'fillSegmentsList',
        addButtonId: 'fillAddSegmentBtn',
        primaryId: 'fillPrimaryProfession',
        summaryId: 'fillPlanSummary',
        statusId: 'fillStatus',
        saveButtonId: 'fillSaveBtn',
        legacyProfessionId: 'fillProfession',
        legacyStartId: 'fillStart',
        legacyEndId: 'fillEnd'
    })
});

function schedulePlanScopeConfig(scope) {
    return STAFF_SCHEDULE_PLAN_SCOPES[scope] || STAFF_SCHEDULE_PLAN_SCOPES.schedule;
}

function schedulePlanIsWorkingStatus(status) {
    return ['working', 'remote'].includes(normalizeScheduleStatus(status));
}

function schedulePlanStaff(scope) {
    if (scope === 'schedule') {
        const staffId = Number(StaffState.editingCell?.staffId);
        const staff = StaffState.editingCell?.reserveStaff || scheduleStaffById(staffId);
        return staff ? [staff] : [];
    }
    const selected = document.getElementById('fillStaffSelect')?.value || 'all';
    if (selected === 'all') return uniqueScheduleStaffById(scheduleableStaffForUi(scheduleVisibleStaff()));
    const staffId = normalizeScheduleStaffId(selected);
    return StaffState.staff.filter(item => normalizeScheduleStaffId(item.id) === staffId);
}

function schedulePlanProfessionOptions(scope, selectedKeys = []) {
    const staff = schedulePlanStaff(scope);
    let availableKeys = [];
    if (staff.length) {
        const keySets = staff.map(item => new Set(staffProfessionKeys(item)));
        availableKeys = [...keySets[0]].filter(key => keySets.every(keys => keys.has(key)));
    }
    const selected = parseProfessionArray(selectedKeys).map(normalizeProfessionKey).filter(Boolean);
    const keys = [...new Set([...availableKeys, ...selected])];
    return keys.map(key => ({
        value: key,
        label: professionLabel(key),
        available: availableKeys.includes(key)
    }));
}

function schedulePlanDefaultProfession(scope) {
    if (scope === 'schedule') {
        const editing = StaffState.editingCell;
        const staff = schedulePlanStaff(scope)[0];
        return normalizeProfessionKey(editing?.sectionProfessionKey || staff?.role_type || staffProfessionKeys(staff || {})[0]);
    }
    const options = schedulePlanProfessionOptions(scope);
    return options[0]?.value || '';
}

function createSchedulePlanSegment(scope, overrides = {}) {
    const professionKey = normalizeProfessionKey(overrides.professionKey || overrides.profession_key || schedulePlanDefaultProfession(scope));
    const defaultTimes = schedulePlanDefaultSegmentTimes(scope, professionKey, overrides);
    return normalizeScheduleSegmentForUi({
        professionKey,
        ...(scope === 'schedule' && StaffState.editingCell?.reserveStaff ? { workMode: 'freelance' } : {}),
        shiftStart: defaultTimes.shiftStart,
        shiftEnd: defaultTimes.shiftEnd,
        breakMinutes: 0,
        note: '',
        additionalProfessionKeys: [],
        ...overrides
    }, professionKey, { scope, date: overrides.date || overrides.shiftDate || overrides.shift_date || overrides.scheduleDate || overrides.schedule_date });
}

function schedulePlanFieldId(scope, field, index, clientKey) {
    const config = schedulePlanScopeConfig(scope);
    if (index === 0 && field === 'profession') return config.legacyProfessionId;
    if (index === 0 && field === 'start') return config.legacyStartId;
    if (index === 0 && field === 'end') return config.legacyEndId;
    return `${scope}Segment-${clientKey}-${field}`;
}

const STAFF_SCHEDULE_PAYROLL_READ_ROLES = new Set([
    'creator',
    'director',
    'vice_director',
    'senior_manager',
    'hr',
    'accountant'
]);

function scheduleCanViewPayrollAmounts() {
    if (typeof canAccess === 'function') return canAccess('hr.payroll.view') === true;
    const user = typeof AppState !== 'undefined' ? AppState.currentUser : null;
    return STAFF_SCHEDULE_PAYROLL_READ_ROLES.has(String(user?.role || '').trim().toLowerCase());
}

function isScheduleRecoveryReadOnly(scope) {
    return scope === 'schedule' && StaffState.recoveryReadOnly;
}


const STAFF_SCHEDULE_HR_DRAFT_KEY = 'pzp_schedule_hr_draft_v1';
const STAFF_SCHEDULE_HR_DRAFT_TTL = 2 * 60 * 60 * 1000;

function scheduleHrDraftContext() {
    const user = typeof AppState !== 'undefined' ? AppState.currentUser : null;
    if (!user?.id) return '';
    const scope = window.CrmBusinessContext?.scope?.() || {};
    return JSON.stringify([String(user.id), String(user.role || ''), scope.mode || 'single',
        scope.activeContext || window.CrmBusinessContext?.current?.() || '',
        scope.activeBusinessId || '', [...(scope.selectedBusinessIds || scope.selectedContexts || [])].sort()]);
}

function readScheduleHrDraft(token = '') {
    try {
        const draft = JSON.parse(sessionStorage.getItem(STAFF_SCHEDULE_HR_DRAFT_KEY) || 'null');
        if (!draft) return null;
        if (!Number.isFinite(draft.createdAt) || !scheduleHrDraftContext() || draft.owner !== scheduleHrDraftContext()
            || Date.now() - draft.createdAt > STAFF_SCHEDULE_HR_DRAFT_TTL || draft.createdAt > Date.now()) {
            sessionStorage.removeItem(STAFF_SCHEDULE_HR_DRAFT_KEY);
            return null;
        }
        if (token ? draft.token !== token : !draft.pending) return null;
        if (!Number.isSafeInteger(draft.staffId) || !/^\d{4}-\d{2}-\d{2}$/.test(draft.date)
            || !Array.isArray(draft.segments) || draft.segments.length > STAFF_SCHEDULE_MAX_SEGMENTS) return null;
        return draft;
    } catch { return null; }
}

function clearScheduleHrDraft(session) {
    try {
        const draft = readScheduleHrDraft(session?.draftToken || '');
        if (draft && draft.staffId === session?.staffId && draft.date === session?.date) {
            sessionStorage.removeItem(STAFF_SCHEDULE_HR_DRAFT_KEY);
        }
    } catch {}
}

function schedulePayConditionsHref(scope, professionKey) {
    const staff = schedulePlanStaff(scope);
    if (staff.length !== 1 || !StaffState.canViewStaff || isScheduleRecoveryReadOnly(scope)) return '';
    const params = new URLSearchParams({ employee: String(staff[0].id),
        profession: normalizeProfessionKey(professionKey),
        profileTab: scheduleCanViewPayrollAmounts() ? 'payroll' : 'work' });
    const business = window.CrmBusinessContext?.scope?.()?.activeContext || window.CrmBusinessContext?.current?.();
    if (business) params.set('businessContext', business);
    if (scope === 'schedule' && StaffState.editingCell?.date) params.set('payDate', StaffState.editingCell.date);
    return '/hr?' + params.toString() + '#team';
}

function renderSchedulePayConditionsActions(scope, professionKey, rateInfo) {
    if (isScheduleRecoveryReadOnly(scope)) return '';
    const href = schedulePayConditionsHref(scope, professionKey);
    const error = rateInfo && !rateInfo.available ? '<span>' + escapeHtml(rateInfo.reason) + '</span>' : '';
    const restricted = !scheduleCanViewPayrollAmounts() ? '<span>Немає доступу до сум оплати.</span>' : '';
    const details = scope === 'schedule' && !error;
    return (details ? '<details class="sch-pay-source"><summary>Джерело ставки та налаштування HR</summary>' : '')
        + '<div class="sch-paid-rate-error sch-pay-conditions-actions' + (error ? ' is-error' : '') + '">' + error + restricted
        + (href ? '<a data-schedule-pay-conditions href="' + escapeHtml(href) + '"'
            + (scope === 'fill' ? ' target="_blank" rel="noopener"' : '')
            + '>Перевірити умови професії в HR-картці</a>' : '')
        + '<button type="button" data-schedule-rates-retry'
        + (StaffState.professionsLoadState === 'loading' ? ' disabled' : '') + '>'
        + (StaffState.professionsLoadState === 'loading' ? 'Завантаження…' : 'Оновити ставки') + '</button></div>' + (details ? '</details>' : '');
}

function updateScheduleRatePresentation(scope) {
    const config = schedulePlanScopeConfig(scope);
    const segments = readSchedulePlanSegments(scope);
    document.querySelectorAll('#' + config.listId + ' .sch-segment-card').forEach((card, index) => {
        const segment = segments[index];
        if (!segment) return;
        const role = segment.additionalRoles.find(item => item.compensationMode === 'paid_hourly');
        const select = card.querySelector('[data-segment-field="paid-profession"]');
        if (select) select.innerHTML = schedulePaidRoleOptions(scope,
            schedulePlanProfessionOptions(scope, [segment.professionKey, ...segment.additionalProfessionKeys]), segment);
        const preview = card.querySelector('[data-paid-role-preview]');
        if (preview) preview.textContent = schedulePaidRolePreview(scope, role, segment);
        const actions = card.querySelector('[data-paid-role-actions]');
        if (actions) {
            const expanded = actions.querySelector('.sch-pay-source')?.open;
            actions.innerHTML = renderSchedulePayConditionsActions(scope,
                role?.professionKey || segment.professionKey, role ? schedulePaidRoleRate(scope, role.professionKey) : null);
            const source = actions.querySelector('.sch-pay-source');
            if (source && expanded) source.open = true;
        }
    });
    updateSchedulePlanSummary(scope);
}

async function refreshScheduleProfessionRates(scope) {
    if (StaffState.professionsLoadState === 'loading' || isScheduleRecoveryReadOnly(scope)) return;
    const session = StaffState.editingCell;
    const context = scheduleHrDraftContext();
    const request = fetchHrProfessions();
    if (typeof refreshScheduleDayPay === 'function') void refreshScheduleDayPay(scope,true);
    updateScheduleRatePresentation(scope);
    await request;
    if (context !== scheduleHrDraftContext() || (scope === 'schedule' && !scheduleModalSessionIsCurrent(session))) return;
    updateScheduleRatePresentation(scope);
}

function navigateSchedulePayConditions(link) {
    const session = StaffState.editingCell;
    if (!session || session.mutationPending || !StaffState.canManageSchedule || !scheduleHrDraftContext()) return false;
    if (session.dayPay && [...session.dayPay.entries.values()].some(entry => entry.draft?.choice && entry.draft.choice !== 'current')) {
        showNotification('Збережіть або скасуйте введення разової оплати перед переходом у HR. Час і професії залишаться у чернетці.', 'info');
        return false;
    }
    const token = crypto.randomUUID();
    const returnUrl = new URL(window.location.href);
    for (const key of ['employee', 'profession', 'profileTab', 'payDate', 'scheduleDraft']) returnUrl.searchParams.delete(key);
    returnUrl.searchParams.set('scheduleDraft', token);
    if (returnUrl.pathname === '/hr') returnUrl.hash = 'schedule';
    const draft = {
        token, pending: true, owner: scheduleHrDraftContext(), createdAt: Date.now(),
        staffId: session.staffId, date: session.date, reserve: Boolean(session.reserveStaff),
        range: { from: formatDateStr(scheduleCurrentRange().start), to: formatDateStr(scheduleCurrentRange().end) }, rangeMode: StaffState.rangeMode,
        sectionDepartment: session.sectionDepartment, sectionProfessionKey: session.sectionProfessionKey,
        planUpdatedAt: session.planUpdatedAt, initialState: _staffScheduleInitialState,
        cancelFreelanceSegmentIds: Array.from(session.cancelFreelanceSegmentIds || []),
        freelanceCancellationDraft: Array.from(session.freelanceCancellationDraft || []),
        freelanceCancellationUnknown: session.freelanceCancellationUnknown === true,
        statusBeforeFreelanceCancellation: session.statusBeforeFreelanceCancellation,
        status: document.getElementById('schStatus')?.value || 'working',
        note: document.getElementById('schNote')?.value || '',
        primaryProfessionKey: document.getElementById('schPrimaryProfession')?.value || '',
        activeIndex: Number(document.getElementById('schSegmentsList')?.dataset.activeSegmentIndex || 0),
        segments: readSchedulePlanSegments('schedule'),
        fields: Array.from(document.querySelectorAll('#schSegmentsList [data-segment-field]')).map(input => ({
            segmentKey: input.closest('.sch-segment-card').dataset.segmentKey, field: input.dataset.segmentField,
            value: input.value, checked: input.checked === true, type: input.type
        })),
        returnUrl: returnUrl.pathname + returnUrl.search + returnUrl.hash
    };
    try { sessionStorage.setItem(STAFF_SCHEDULE_HR_DRAFT_KEY, JSON.stringify(draft)); }
    catch {
        showNotification('Не вдалося зберегти чернетку. Залишайтесь у графіку, щоб не втратити введені дані.', 'error');
        return false;
    }
    const target = new URL(link.href, window.location.origin);
    target.searchParams.set('scheduleDraft', token);
    window.location.assign(target.pathname + target.search + target.hash);
    return true;
}

async function restoreScheduleHrDraft(draft) {
    if (!draft || !canManageStaffScheduleRecord(draft.staffId) || StaffState.recoveryReadOnly
        || !scheduleRangeDataReady() || StaffState.editingCell) return false;
    const rangeKey = scheduleCommittedRangeKey();
    const context = staffScheduleRequestContext();
    if (draft.owner !== scheduleHrDraftContext() || draft.date < StaffState.scheduleLoadedRange.from
        || draft.date > StaffState.scheduleLoadedRange.to) return false;

    const reserveEntry = StaffState.freelanceReserveSchedule[draft.staffId + '_' + draft.date];
    let reserveStaff = reserveEntry ? { ...reserveEntry, id: draft.staffId } : null;
    if (!reserveStaff && (draft.reserve || !scheduleStaffById(draft.staffId))) {
        try {
            const result = await fetchFreelanceReserve();
            if (result.success) {
                reserveStaff = result.staff.find(staff => Number(staff.id) === draft.staffId) || null;
            }
        } catch {
            // Leave the draft pending when the current roster cannot be confirmed.
        }
        if (context !== staffScheduleRequestContext() || rangeKey !== scheduleCommittedRangeKey()
            || !scheduleRangeDataReady() || StaffState.editingCell
            || !canManageStaffScheduleRecord(draft.staffId) || draft.owner !== scheduleHrDraftContext()) return false;
        if (!reserveStaff) {
            showNotification('Не вдалося відкрити чернетку резервіста. Чернетку збережено. Спробуйте повернутися ще раз.', 'warning');
            return false;
        }
    }

    openEditModal(draft.staffId, draft.date, { department: draft.sectionDepartment,
        professionKey: draft.sectionProfessionKey, reserveStaff, restoreDraft: true });
    const session = StaffState.editingCell;
    if (!session || session.staffId !== draft.staffId || session.date !== draft.date) return false;
    // Keep the version that the draft was based on; the server still rejects concurrent edits.
    session.hrDraftStale = (session.planUpdatedAt || null) !== (draft.planUpdatedAt || null);
    session.planUpdatedAt = draft.planUpdatedAt;
    session.draftToken = draft.token;
    session.cancelFreelanceSegmentIds = new Set(Array.isArray(draft.cancelFreelanceSegmentIds) ? draft.cancelFreelanceSegmentIds : []);
    session.freelanceCancellationDraft = new Map(
        Array.isArray(draft.freelanceCancellationDraft) ? draft.freelanceCancellationDraft : []);
    session.freelanceCancellationUnknown = draft.freelanceCancellationUnknown === true;
    session.statusBeforeFreelanceCancellation = draft.statusBeforeFreelanceCancellation;
    if (!Object.hasOwn(draft, 'statusBeforeFreelanceCancellation') && draft.status === 'dayoff'
        && !draft.segments?.length && session.cancelFreelanceSegmentIds.size) {
        session.statusBeforeFreelanceCancellation = session.entry?.status;
    }
    document.getElementById('schStatus').value = draft.status;
    document.getElementById('schNote').value = draft.note;
    renderSchedulePlanEditor('schedule', draft.segments, { primaryProfessionKey: draft.primaryProfessionKey, activeIndex: draft.activeIndex });
    for (const saved of draft.fields || []) {
        const card = Array.from(document.querySelectorAll('#schSegmentsList .sch-segment-card'))
            .find(item => item.dataset.segmentKey === saved.segmentKey);
        const input = Array.from(card?.querySelectorAll('[data-segment-field]') || []).find(item =>
            item.dataset.segmentField === saved.field && (saved.type !== 'checkbox' || item.value === saved.value));
        if (input) { input.value = saved.value; if (saved.type === 'checkbox') input.checked = saved.checked; }
    }
    toggleTimeFields();
    _staffScheduleInitialState = draft.initialState;
    syncScheduleSaveVisibility();
    try { sessionStorage.setItem(STAFF_SCHEDULE_HR_DRAFT_KEY, JSON.stringify({ ...draft, pending: false })); } catch {}
    const url = new URL(window.location.href);
    url.searchParams.delete('scheduleDraft');
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    showNotification(session.hrDraftStale
        ? 'Чернетку відновлено, але план на сервері вже змінився. Перед збереженням потрібно узгодити зміни.'
        : 'Чернетку зміни відновлено. Перевірте оновлені ставки перед збереженням.', session.hrDraftStale ? 'warning' : 'info');
    return true;
}

// Dated salary data lives only in the active modal, never in the persisted shift draft.
function scheduleDayPayKey(professionKey, purpose) {
    return purpose + ':' + normalizeProfessionKey(professionKey);
}

function scheduleDayPayState() {
    const session = StaffState.editingCell;
    if (!session || !scheduleCanViewPayrollAmounts() || isScheduleRecoveryReadOnly('schedule')) {
        if (session) session.dayPay = null;
        return null;
    }
    const owner = scheduleHrDraftContext() + ':' + session.staffId + ':' + session.date;
    if (!session.dayPay || session.dayPay.owner !== owner) session.dayPay = {owner, entries: new Map()};
    return session.dayPay;
}

function scheduleDayPayEntry(professionKey, purpose = 'additional') {
    return scheduleDayPayState()?.entries.get(scheduleDayPayKey(professionKey, purpose));
}

function scheduleDayPaySource(conditions) {
    if (conditions?.exception) return 'Разова ставка на цю дату';
    if (conditions?.sourceOrder === 'default_profile') return 'Умови професії';
    if (conditions?.sourceOrder === 'temporary_assignment') return 'Тимчасові персональні умови';
    if (conditions?.sourceOrder === 'explicit_assignment') return 'Персональна ставка';
    return 'Наявна персональна ставка';
}

function scheduleDayPayUnit(unit) {
    return {hour:'грн/год',day:'грн/вихід',month:'грн/місяць'}[unit] || 'невідома одиниця';
}

function scheduleDayPayError(body, status) {
    if (status === 403) return ['staff_not_migrated','payroll_not_migrated'].includes(body?.code)
        ? 'Умови оплати недоступні в цьому бізнес-кабінеті до розмежування даних.'
        : 'Немає доступу до умов оплати.';
    if (status === 409) return body?.code === 'HR_SHIFT_PLAN_STALE'
        ? 'План зміни вже змінено. Чернетку збережено; оновіть план перед зміною оплати.'
        : 'Умови вже змінено або зафіксовано в табелі. Оновіть ставки перед повторною дією.';
    // Never echo a server payload that may contain salary values to a restricted user.
    return status >= 500 || !status ? 'Не вдалося завантажити умови оплати. Повторіть спробу.'
        : 'Не вдалося застосувати умови. Перевірте суму, одиницю, професію та причину.';
}

async function refreshScheduleDayPay(scope, force = false) {
    if (scope !== 'schedule') return;
    const session = StaffState.editingCell;
    const state = scheduleDayPayState();
    if (!state) { renderScheduleDayPayPanels(); return; }
    const segments = readSchedulePlanSegments(scope);
    const needs = new Map();
    for (const segment of segments) {
        if (segment.professionKey) needs.set(scheduleDayPayKey(segment.professionKey,'base_replacement'), [segment.professionKey,'base_replacement']);
        for (const option of schedulePlanProfessionOptions(scope,[segment.professionKey,...segment.additionalProfessionKeys])) {
            needs.set(scheduleDayPayKey(option.value,'additional'), [option.value,'additional']);
        }
    }
    const jobs = [];
    for (const [key,[professionKey,purpose]] of needs) {
        const old = state.entries.get(key);
        if (old && (!force || old.state === 'loading')) continue;
        const entry = {state:'loading',professionKey,purpose,draft:old?.draft || null};
        state.entries.set(key,entry);
        jobs.push((async () => {
            try {
                const query = new URLSearchParams({date:session.date,professionKey,purpose});
                const response = await staffApiFetch('/api/hr/staff/' + Number(session.staffId) + '/payroll-conditions?' + query);
                const body = await response.json();
                if (!scheduleModalSessionIsCurrent(session) || scheduleDayPayState() !== state) return;
                if (!response.ok || body.success !== true) {
                    entry.state = response.status === 403 ? 'restricted' : 'error';
                    entry.error = scheduleDayPayError(body,response.status);
                    if (response.status === 403) entry.draft = null;
                } else { entry.state = 'ready'; entry.data = body.data; }
            } catch {
                if (!scheduleModalSessionIsCurrent(session) || scheduleDayPayState() !== state) return;
                entry.state = 'error'; entry.error = scheduleDayPayError(null,0);
            }
            if (!scheduleModalSessionIsCurrent(session) || scheduleDayPayState() !== state) return;
            renderScheduleDayPayPanels();
            updateScheduleRatePresentation('schedule');
        })());
    }
    renderScheduleDayPayPanels();
    await Promise.all(jobs);
}

function scheduleDayPayPreview(professionKey, purpose, terms) {
    if (!terms || !(terms.rate > 0)) return 'Суму за планом ще не визначено.';
    const rate = scheduleFormatMoney(terms.rate) + ' ' + scheduleDayPayUnit(terms.rateUnit);
    if (terms.rateUnit === 'month') return rate + '. Місячний оклад; не множиться на години або зміни. Нарахування — за підтвердженою місячною нормою.';
    const relevant = [];
    const draftChoice = scheduleDayPayEntry(professionKey,purpose)?.draft?.choice;
    const explicitTopUp = terms.exception || (draftChoice && !['current','inherit'].includes(draftChoice));
    for (const segment of readSchedulePlanSegments('schedule')) {
        if (segment.workMode === 'freelance') continue;
        const role = segment.additionalRoles.find(row => row.professionKey === professionKey && row.compensationMode === 'paid_hourly');
        const matches = purpose === 'base_replacement' ? segment.professionKey === professionKey
            : role || (explicitTopUp && segment.professionKey === professionKey);
        if (!matches) continue;
        const interval = role || {intervalStart:segment.shiftStart,intervalEnd:segment.shiftEnd};
        const bounds = schedulePaidIntervalBounds(segment,interval);
        const rest = Number(segment.breakMinutes || 0);
        if (!bounds || bounds.start < bounds.segmentBounds.start || bounds.end > bounds.segmentBounds.end
            || !Number.isFinite(rest) || rest < 0 || rest >= bounds.end - bounds.start) {
            return rate + '. Для суми за планом задайте повний час і коректну перерву.';
        }
        if (rest && (bounds.start !== bounds.segmentBounds.start || bounds.end !== bounds.segmentBounds.end)) {
            return rate + '. Розділіть блок і прив’яжіть перерву до конкретного інтервалу.';
        }
        relevant.push(bounds.end - bounds.start - rest);
    }
    if (!relevant.length) return rate + '. Додайте робочий блок для розрахунку.';
    const minutes = relevant.reduce((total,value)=>total+value,0);
    if (terms.rateUnit === 'day') return `${rate} · План за дату: ≈ ${scheduleFormatMoney(terms.rate)} грн, один раз за професію, незалежно від кількості блоків. Факт — після підтвердженого виходу.`;
    return `${rate} · План за дату: ${minutes} хв після перерв × ${scheduleFormatMoney(terms.rate)} / 60 ≈ ${scheduleFormatMoney(Math.round(minutes * terms.rate / 60))} грн. Факт — за оплачуваними хвилинами табеля.`;
}

function scheduleDayPayDraftTerms(entry) {
    const draft = entry?.draft;
    if (!draft || draft.choice === 'current') return entry?.data?.conditions;
    if (draft.choice === 'inherit') return entry.data.inheritedConditions;
    if (draft.choice === 'custom') return {rate:Number(draft.rate),rateUnit:draft.rateUnit};
    return entry.data.choices.find(row => 'profile:' + row.profileId + ':' + row.profileVersionId === draft.choice);
}

function renderScheduleDayPayPanel(professionKey, purpose, id, topUp = false) {
    const key = scheduleDayPayKey(professionKey,purpose);
    const entry = scheduleDayPayEntry(professionKey,purpose);
    const title = topUp ? 'Разова доплата понад оклад' : purpose === 'additional' ? 'Оплата додаткової професії' : 'Основна оплата';
    const start = `<section class="sch-day-pay-panel" data-day-pay-panel data-pay-profession="${escapeHtml(professionKey)}" data-pay-purpose="${purpose}" data-pay-key="${escapeHtml(key)}"><strong>${title}</strong>`;
    if (!entry || entry.state === 'loading') return start + '<p role="status">Завантажуємо умови на дату…</p></section>';
    if (entry.state !== 'ready') return start + `<p role="status">${escapeHtml(entry.error)}</p><button type="button" class="btn-page-secondary" data-day-pay-retry>Повторити завантаження</button></section>`;
    const data = entry.data, terms = data.conditions;
    const draft = entry.draft || {choice:'current',rate:'',rateUnit:data.inheritedConditions?.rateUnit === 'day' ? 'day' : 'hour',reason:''};
    const previewTerms = scheduleDayPayDraftTerms(entry);
    const current = terms?.rate > 0 ? `${terms.profileTitle || 'Персональні умови'} · ${scheduleFormatMoney(terms.rate)} ${scheduleDayPayUnit(terms.rateUnit)}` : 'Ставку ще не задано';
    const source = terms?.rate > 0 ? scheduleDayPaySource(terms) : '';
    const period = terms?.effectiveFrom ? `${terms.effectiveFrom} — ${terms.effectiveTo || 'без кінцевої дати'}` : `Чинні умови на ${data.workDate}`;
    const monthlyBase = purpose === 'base_replacement' && data.inheritedConditions?.rateUnit === 'month';
    const monthlyExtra = purpose === 'additional' && data.inheritedConditions?.rateUnit === 'month';
    const hardBlock = data.blocker && !['rate_missing','profile_inactive'].includes(data.blocker.code);
    const editable = StaffState.canManageSchedule && typeof canAccess === 'function' && canAccess('manage_payroll_rules') === true
        && !data.frozen && !hardBlock && !monthlyBase && !monthlyExtra;
    const selected = value => draft.choice === value ? ' selected' : '';
    const choices = data.choices.map(row => {
        const value = 'profile:' + row.profileId + ':' + row.profileVersionId;
        const compatible = ['hour','day'].includes(row.rateUnit) && (purpose === 'additional' || row.rateUnit === data.inheritedConditions?.rateUnit);
        return `<option value="${value}"${selected(value)}${compatible ? '' : ' disabled'}>${escapeHtml(row.title)} · ${escapeHtml(scheduleFormatMoney(row.rate))} ${scheduleDayPayUnit(row.rateUnit)}${compatible ? '' : ' · змінюється в HR'}</option>`;
    }).join('');
    const custom = draft.choice === 'custom';
    const changed = draft.choice !== 'current';
    let html = start + `<div class="sch-day-pay-current">${escapeHtml(current)}</div><small>${escapeHtml(source)} · ${escapeHtml(period)}</small>
        ${terms?.exception?.reason ? `<p>Причина: ${escapeHtml(terms.exception.reason)}</p>` : ''}
        ${data.blocker && !(topUp && data.blocker.code === 'rate_missing') ? `<p class="sch-day-pay-error" role="status">${escapeHtml(data.blocker.message)}</p>` : ''}
        <p data-day-pay-preview>${changed ? 'Незбережена зміна · ' : ''}${escapeHtml(scheduleDayPayPreview(professionKey,purpose,previewTerms))}</p>
        ${data.frozen ? '<p>Умови вже зафіксовано в табелі. Зміна довідника їх не замінює.</p>' : ''}`;
    if (editable) html += `<div class="form-group"><label for="${id}-choice">Умови оплати на ${data.workDate}</label>
        <select id="${id}-choice" data-day-pay-field="choice"><option value="current"${selected('current')}>Чинні умови · ${escapeHtml(current)}</option>${choices}
        <option value="custom"${selected('custom')}>Інша ставка лише на цю дату</option>
        ${terms?.exception ? `<option value="inherit"${selected('inherit')}>Скасувати разову ставку й успадкувати умови</option>` : ''}</select></div>
        ${custom ? `<div class="sch-day-pay-fields"><div class="form-group"><label for="${id}-unit">Тип оплати</label><select id="${id}-unit" data-day-pay-field="rateUnit"${purpose === 'base_replacement' ? ' disabled' : ''}><option value="hour"${draft.rateUnit === 'hour' ? ' selected' : ''}>Погодинна</option><option value="day"${draft.rateUnit === 'day' ? ' selected' : ''}>За вихід</option></select></div><div class="form-group"><label for="${id}-rate">Сума, грн</label><input id="${id}-rate" data-day-pay-field="rate" type="number" min="0.01" step="0.01" inputmode="decimal" value="${escapeHtml(draft.rate)}"></div></div>` : ''}
        ${changed ? `<div class="form-group"><label for="${id}-reason">Причина разової зміни</label><input id="${id}-reason" data-day-pay-field="reason" maxlength="1000" value="${escapeHtml(draft.reason)}"></div><p>Зміна застосовується до цієї професії в усіх блоках цієї дати. Постійні умови — у HR. План зміни зберігається окремо.</p><button type="button" class="btn-page-primary" data-day-pay-save${StaffState.editingCell?.mutationPending ? ' disabled' : ''}>Зберегти оплату лише на ${data.workDate}</button><button type="button" class="btn-page-secondary" data-day-pay-cancel>Скасувати введення</button>` : ''}`;
    if (entry.message) html += `<p class="sch-day-pay-error" role="status">${escapeHtml(entry.message)}</p><button type="button" class="btn-page-secondary" data-day-pay-retry>Оновити умови</button>`;
    if (monthlyExtra) html += '<p>Постійний додатковий оклад змінюється в HR; одноденна заміна не підтримується.</p>';
    html += '</section>';
    if (monthlyBase && !data.frozen && !hardBlock) html += renderScheduleDayPayPanel(professionKey,'additional',id+'-topup',true);
    return html;
}

function renderScheduleDayPayPanels() {
    const state = scheduleDayPayState();
    const focused = document.activeElement;
    const focusId = focused?.matches?.('[data-day-pay-field]') ? focused.id : null;
    const selection = focusId && focused.tagName === 'INPUT' && focused.type === 'text'
        ? [focused.selectionStart,focused.selectionEnd] : null;
    document.querySelectorAll('#schSegmentsList [data-day-pay-slot]').forEach(slot => {
        slot.innerHTML = state ? renderScheduleDayPayPanel(slot.dataset.payProfession,slot.dataset.payPurpose,slot.dataset.payId)
            : '<p>Немає доступу до сум оплати.</p>';
    });
    if (StaffState.editingCell?.mutationPending) document.querySelectorAll('#schSegmentsList [data-day-pay-panel] input, #schSegmentsList [data-day-pay-panel] select, #schSegmentsList [data-day-pay-panel] button')
        .forEach(control => { control.disabled = true; });
    const restored = focusId && document.getElementById(focusId);
    if (restored) {
        restored.focus({preventScroll:true});
        if (selection) restored.setSelectionRange(...selection);
    }
}

function updateScheduleDayPayPreviews() {
    if (!scheduleCanViewPayrollAmounts()) { renderScheduleDayPayPanels(); return; }
    document.querySelectorAll('#schSegmentsList [data-day-pay-panel]').forEach(panel => {
        const entry = scheduleDayPayEntry(panel.dataset.payProfession,panel.dataset.payPurpose);
        const preview = panel.querySelector('[data-day-pay-preview]');
        if (entry?.state === 'ready' && preview) preview.textContent = (entry.draft?.choice && entry.draft.choice !== 'current' ? 'Незбережена зміна · ' : '')
            + scheduleDayPayPreview(panel.dataset.payProfession,panel.dataset.payPurpose,scheduleDayPayDraftTerms(entry));
    });
}

function changeScheduleDayPayField(target) {
    const panel = target.closest('[data-day-pay-panel]');
    const entry = panel && scheduleDayPayEntry(panel.dataset.payProfession,panel.dataset.payPurpose);
    if (!entry?.data || !scheduleCanViewPayrollAmounts()) return;
    if (!entry.draft) entry.draft = {choice:'current',rate:'',rateUnit:entry.data.inheritedConditions?.rateUnit === 'day' ? 'day' : 'hour',reason:''};
    entry.draft[target.dataset.dayPayField] = target.value;
    entry.message = '';
    if (target.dataset.dayPayField === 'choice') renderScheduleDayPayPanels();
    updateScheduleDayPayPreviews();
}

async function saveScheduleDayPay(panel) {
    const session = StaffState.editingCell, state = scheduleDayPayState();
    const entry = state?.entries.get(panel.dataset.payKey);
    if (!entry?.draft || entry.draft.choice === 'current' || !StaffState.canManageSchedule
        || typeof canAccess !== 'function' || !canAccess('manage_payroll_rules')) return;
    if (session.hrDraftStale || session.staleConflict) { entry.message = 'Оновіть застарілий план перед зміною оплати.'; renderScheduleDayPayPanels(); return; }
    const terms = scheduleDayPayDraftTerms(entry), draft = entry.draft;
    if (!draft.reason.trim() || (draft.choice !== 'inherit' && (!terms || !(terms.rate > 0) || !['hour','day'].includes(terms.rateUnit)))) {
        entry.message = 'Вкажіть додатну суму, погодинну або денну оплату та причину.'; renderScheduleDayPayPanels(); return;
    }
    const payload = {professionKey:entry.professionKey,workDate:session.date,purpose:entry.purpose,
        expectedVersion:entry.data.exceptionVersion,expectedPlanUpdatedAt:session.planUpdatedAt || null,
        reason:draft.reason.trim(),state:draft.choice === 'inherit' ? 'voided' : 'active',rate:terms?.rate,rateUnit:terms?.rateUnit};
    if (draft.choice.startsWith('profile:')) { payload.selectedProfileId=terms.profileId; payload.selectedProfileVersionId=terms.profileVersionId; }
    const signature = JSON.stringify(payload);
    if (entry.requestSignature !== signature) { entry.requestSignature = signature; entry.idempotencyKey = crypto.randomUUID(); }
    payload.idempotencyKey = entry.idempotencyKey;
    if (!beginScheduleModalMutation(session)) return;
    renderScheduleDayPayPanels();
    try {
        const response = await staffApiFetch('/api/hr/staff/' + Number(session.staffId) + '/payroll-day-exception',{
            method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
        const body = await response.json();
        if (!scheduleModalSessionIsCurrent(session) || scheduleDayPayState() !== state) return;
        if (response.ok && body.success === true) {
            entry.draft = null;
            await refreshScheduleDayPay('schedule',true);
            showNotification('Оплату на цю дату збережено. Час і професії збережіть кнопкою «Зберегти зміну».');
        } else {
            entry.message = response.status >= 500 || !response.status
                ? 'Результат збереження невідомий. Повторіть ту саму дію: подвійного винятку не буде.'
                : scheduleDayPayError(body,response.status);
            if (response.status === 403) { entry.data = null; entry.draft = null; entry.state = 'restricted'; entry.error = entry.message; }
            if (body.code === 'HR_SHIFT_PLAN_STALE') session.staleConflict = {};
            renderScheduleDayPayPanels();
        }
    } catch {
        if (scheduleModalSessionIsCurrent(session) && scheduleDayPayState() === state) {
            entry.message = 'Результат збереження невідомий. Повторіть ту саму дію: подвійного винятку не буде.';
            renderScheduleDayPayPanels();
        }
    } finally {
        finishScheduleModalMutation(session);
        if (scheduleModalSessionIsCurrent(session) && scheduleDayPayState() === state) renderScheduleDayPayPanels();
    }
}

function scheduleExplicitProfessionRate(staff, professionKey) {
    const normalizedKey = normalizeProfessionKey(professionKey);
    const profession = StaffState.professions.find(item => normalizeProfessionKey(item.key) === normalizedKey);
    const assignment = (Array.isArray(profession?.people) ? profession.people : [])
        .find(person => Number(person.id) === Number(staff?.id));
    const explicitRate = Number(assignment?.explicitRate);
    const visibleRateAvailable = assignment?.rateUnit === 'hour'
        && assignment?.rateSource === 'staff_profession_rates.hourly_rate'
        && Number.isFinite(explicitRate) && explicitRate > 0;
    let eligibility = assignment?.paidRoleEligibility;
    if (!staff) eligibility = { available: false, code: 'HR_SHIFT_PAID_ROLE_NOT_ALLOWED', reason: 'Оберіть одного працівника.' };
    else if (StaffState.professionsLoadState === 'restricted') eligibility = { available: false,
        code: 'HR_SHIFT_PAID_ROLE_CATALOG_UNAVAILABLE', reason: 'Немає доступу до умов професій.' };
    else if (['loading', 'error'].includes(StaffState.professionsLoadState)) eligibility = {
        available: false, code: 'HR_SHIFT_PAID_ROLE_CATALOG_UNAVAILABLE',
        reason: StaffState.professionsLoadState === 'loading'
            ? 'Умови професій ще завантажуються.' : 'Не вдалося завантажити умови професій. Оновіть дані графіка.'
    };
    if (!eligibility) {
        if (!assignment) eligibility = { available: false, code: 'HR_SHIFT_PAID_ROLE_NOT_ALLOWED', reason: 'Професію не призначено працівнику.' };
        else if (assignment.isActive === false || assignment.assignmentStatus !== 'active') eligibility = { available: false, code: 'HR_SHIFT_PAID_ROLE_NOT_ALLOWED', reason: 'Призначення цієї професії неактивне.' };
        else if (assignment.admissionStatus !== 'approved') eligibility = { available: false, code: 'HR_SHIFT_PAID_ROLE_NOT_ALLOWED', reason: 'Допуск до цієї професії ще не погоджено.' };
        else if (assignment.rateUnit && assignment.rateUnit !== 'hour') eligibility = { available: false, code: 'HR_SHIFT_PAID_ROLE_RATE_UNIT_UNSUPPORTED', reason: 'Потрібна окрема погодинна ставка; денна або місячна оплата тут не підтримується.' };
        else eligibility = visibleRateAvailable || assignment.hasExplicitHourlyRate === true
            ? { available: true, code: null, reason: '' }
            : { available: false, code: 'HR_SHIFT_PAID_ROLE_RATE_REQUIRED', reason: 'Для цієї професії немає окремої погодинної ставки.' };
    }
    return {
        ...eligibility,
        rate: eligibility.available && visibleRateAvailable ? explicitRate : null,
        assignment
    };
}

function schedulePaidRoleRate(scope, professionKey) {
    const staff = schedulePlanStaff(scope);
    if (staff.length !== 1) {
        return {
            available: false,
            rate: null,
            reason: 'Оплачувану додаткову професію можна налаштувати лише для одного працівника.'
        };
    }
    if (scope === 'schedule' && scheduleCanViewPayrollAmounts()) {
        if (['loading', 'error', 'restricted'].includes(StaffState.professionsLoadState)) {
            return scheduleExplicitProfessionRate(staff[0], professionKey);
        }
        const entry = scheduleDayPayEntry(professionKey);
        if (!entry || entry.state === 'loading') return {available:false,rate:null,reason:'Умови оплати ще завантажуються.'};
        if (entry.state !== 'ready') return {available:false,rate:null,reason:entry.error};
        return {available:entry.data.available,rate:entry.data.conditions?.rate,rateUnit:entry.data.conditions?.rateUnit,
            conditions:entry.data.conditions,reason:entry.data.blocker?.message || '',code:entry.data.blocker?.code};
    }
    const legacy = scheduleExplicitProfessionRate(staff[0], professionKey);
    if (['HR_SHIFT_PAID_ROLE_RATE_CHECK_PENDING', 'HR_SHIFT_PAID_ROLE_RATE_REQUIRED',
        'HR_SHIFT_PAID_ROLE_RATE_UNIT_UNSUPPORTED'].includes(legacy.code)) {
        // An undated catalog cannot validate pay for this work date or bulk range.
        // The write API resolves every date without disclosing restricted amounts.
        return {...legacy,available:true,rate:null,pendingServerValidation:true,reason:''};
    }
    return legacy;
}

function scheduleFormatMoney(amount) {
    return new Intl.NumberFormat('uk-UA', {
        minimumFractionDigits: Number(amount) % 1 === 0 ? 0 : 2,
        maximumFractionDigits: 2
    }).format(Number(amount || 0));
}

function schedulePaidRolePreview(scope, role, segment) {
    if (isScheduleRecoveryReadOnly(scope)) return 'Дані оплати недоступні в режимі перегляду';
    if (!role?.professionKey) {
        if (scope === 'schedule') return '';
        return 'Необов’язково. Фізичний час працівника при цьому не подвоюється.';
    }
    const rateInfo = schedulePaidRoleRate(scope, role.professionKey);
    if (!rateInfo.available) {
        return scope === 'schedule' ? '' : rateInfo.reason;
    }
    if (rateInfo.pendingServerValidation) return 'Чинні умови професії перевіряються для кожної дати під час збереження плану.';
    if (rateInfo.rateUnit && rateInfo.rateUnit !== 'hour') {
        return `${scheduleDayPaySource(rateInfo.conditions)} · ${scheduleDayPayPreview(role.professionKey,'additional',rateInfo.conditions)}`;
    }
    const canShowRate = scheduleCanViewPayrollAmounts() && Number.isFinite(rateInfo.rate) && rateInfo.rate > 0;
    const rateLabel = canShowRate
        ? `Доплата · ${rateInfo.conditions ? scheduleDayPaySource(rateInfo.conditions) : 'Персональна ставка'} · ${scheduleFormatMoney(rateInfo.rate)} грн/год`
        : 'Ставка налаштована';
    const bounds = schedulePaidIntervalBounds(segment, role);
    if (!bounds || bounds.start < bounds.segmentBounds.start || bounds.end > bounds.segmentBounds.end) {
        return scope === 'schedule' ? rateLabel : `${rateLabel}. Для розрахунку задайте оплачуваний інтервал у межах фізичного блоку.`;
    }
    const totalBreak = Number(segment.breakMinutes || 0);
    const periods = schedulePaidBreakPeriods(bounds);
    const split = periods.before > 0 || periods.after > 0;
    if (split && totalBreak > 0 && !(Object.hasOwn(periods, role.breakPeriod) && periods[role.breakPeriod] > totalBreak)) {
        return `${rateLabel}. Оберіть, до якої частини зміни віднести перерву.`;
    }
    const breakMinutes = !split || role.breakPeriod === 'during' ? totalBreak : 0;
    if (breakMinutes >= periods.during) return `${rateLabel}. Перерва має бути коротшою за оплачуваний час.`;
    const minutes = periods.during - breakMinutes;
    const multiplier = Number(role.payMultiplier || 1);
    const base = `План: ${minutes} хв після перерви ${breakMinutes} хв · ${multiplier * 100}% ставки`;
    const actualHint = 'Нарахування — за фактичними оплачуваними хвилинами табеля.';
    if (!canShowRate) return `Ставка налаштована · ${base}. ${actualHint}`;
    const amount = Math.round((minutes / 60) * rateInfo.rate * multiplier);
    return `${rateLabel} · ${base} · ≈ ${scheduleFormatMoney(amount)} грн. ${actualHint}`;
}

function schedulePaidRoleOptions(scope, professionOptions, segment) {
    const paidRole = (segment.additionalRoles || [])
        .find(role => role.compensationMode === 'paid_hourly') || null;
    return [
        '<option value="">Без оплачуваної додаткової професії</option>',
        ...professionOptions.map(option => {
            const isPrimary = option.value === segment.professionKey;
            const selected = option.value === paidRole?.professionKey;
            const rateInfo = schedulePaidRoleRate(scope, option.value);
            const basis = rateInfo.available && !rateInfo.pendingServerValidation && scheduleCanViewPayrollAmounts()
                && ['hour', 'day', 'month'].includes(rateInfo.rateUnit) && Number(rateInfo.rate) > 0
                ? ` · ${scheduleFormatMoney(rateInfo.rate)} ${scheduleDayPayUnit(rateInfo.rateUnit)} · ${scheduleDayPaySource(rateInfo.conditions)}`
                : '';
            const suffix = rateInfo.available || isScheduleRecoveryReadOnly(scope) ? '' : ` · ${rateInfo.reason}`;
            return `<option value="${escapeHtml(option.value)}" ${selected ? 'selected' : ''} ${isPrimary ? 'disabled' : ''}>${escapeHtml(option.label)}${selected && scope === 'schedule' ? '' : escapeHtml(basis)}${escapeHtml(suffix)}</option>`;
        })
    ].join('');
}

function schedulePlanAddPeriodLabel(scope) {
    return scope === 'schedule' ? 'Додати зміну' : 'Додати часовий блок';
}

function schedulePeriodDates(segment, date) {
    const nextEnd = segment.endDayOffset ?? Number(Boolean(segment.shiftStart && segment.shiftEnd && segment.shiftEnd < segment.shiftStart));
    if (!date || (!segment.startDayOffset && !nextEnd)) return { start: '', end: '' };
    const format = offset => {
        const day = parseScheduleDateInput(date);
        if (!day) return '';
        day.setDate(day.getDate() + offset);
        return day.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
    };
    return { start: format(segment.startDayOffset || 0), end: format(nextEnd) };
}

function schedulePeriodTitle(segment, dates) {
    const range = `${segment.shiftStart || '…'}–${segment.shiftEnd || '…'}`;
    if (!dates.start) return range;
    if (dates.start === dates.end) return `${range} · ${dates.start}`;
    return `${segment.shiftStart || '…'} (${dates.start}) → ${segment.shiftEnd || '…'} (${dates.end})`;
}

function scheduleShiftDateTimeLabel(segment, date) {
    const dates = schedulePeriodDates(segment, date);
    const day = parseScheduleDateInput(date)?.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' }) || date;
    const range = schedulePeriodTitle(segment, dates);
    return dates.start ? range : day + ' · ' + range;
}

function updateSchedulePeriodLabels(segments) {
    const list = document.getElementById('schSegmentsList');
    for (const [index, segment] of segments.entries()) {
        const card = list?.querySelector(`[data-segment-index="${index}"]`);
        const title = card?.querySelector('[data-period-title]');
        if (!title) continue;
        const dates = schedulePeriodDates(segment, StaffState.editingCell?.date);
        const range = schedulePeriodTitle(segment, dates);
        title.textContent = !segment.id && (!segment.shiftStart || !segment.shiftEnd) ? 'Нова зміна · ' + range : range;
        card.querySelector('[data-period-description]').textContent = [
            segment.professionKey ? professionLabel(segment.professionKey) : 'Оберіть професію',
            segment.workMode === 'freelance' ? 'Фріланс' : 'За графіком',
            segment.breakMinutes > 0 && `Перерва ${segment.breakMinutes} хв`,
            segment.note && 'Є примітка',
            ...segment.additionalRoles.map(role => professionLabel(role.professionKey)
                + (role.compensationMode === 'paid_hourly' ? ' · з доплатою' : ' · без доплати'))
        ].filter(Boolean).join(' · ');
        const timeHint = card.querySelector('[data-new-shift-time-hint]');
        if (timeHint) timeHint.hidden = Boolean(segment.shiftEnd);
        card.querySelector('[data-start-date]').textContent = dates.start;
        card.querySelector('[data-end-date]').textContent = dates.end;
        card.querySelector('[data-paid-range]').textContent = `Робоча зміна · ${range}`;
    }
}

function renderSchedulePlanSegmentCard(scope, segment, index, segmentCount) {
    const selectedKeys = [segment.professionKey, ...(segment.additionalProfessionKeys || [])];
    const professionOptions = schedulePlanProfessionOptions(scope, selectedKeys);
    const professionId = schedulePlanFieldId(scope, 'profession', index, segment.clientKey);
    const startId = schedulePlanFieldId(scope, 'start', index, segment.clientKey);
    const endId = schedulePlanFieldId(scope, 'end', index, segment.clientKey);
    const breakId = schedulePlanFieldId(scope, 'break', index, segment.clientKey);
    const noteId = schedulePlanFieldId(scope, 'note', index, segment.clientKey);
    const paidProfessionId = schedulePlanFieldId(scope, 'paid-profession', index, segment.clientKey);
    const timeInput = scope === 'schedule'
        ? 'type="text" inputmode="numeric" placeholder="гг:хх" autocomplete="off" spellcheck="false" data-plan-time'
        : 'type="time"';
    const paidStartId = schedulePlanFieldId(scope, 'paid-start', index, segment.clientKey);
    const paidEndId = schedulePlanFieldId(scope, 'paid-end', index, segment.clientKey);
    const paidTimeHintId = schedulePlanFieldId(scope, 'paid-time-hint', index, segment.clientKey);
    const addPeriodLabel = schedulePlanAddPeriodLabel(scope);
    const paidMultiplierId = schedulePlanFieldId(scope, 'paid-multiplier', index, segment.clientKey);
    const paidBreakId = schedulePlanFieldId(scope, 'paid-break-period', index, segment.clientKey);
    const paidRole = (segment.additionalRoles || [])
        .find(role => role.compensationMode === 'paid_hourly') || null;
    const optionHtml = professionOptions.length
        ? professionOptions.map(option => `<option value="${escapeHtml(option.value)}" ${option.value === segment.professionKey ? 'selected' : ''}>${escapeHtml(option.label)}${option.available ? '' : ' · поза карткою'}</option>`).join('')
        : '<option value="">Професія не задана</option>';
    const unpaidHtml = professionOptions.length
        ? professionOptions.map(option => {
            const role = (segment.additionalRoles || [])
                .find(item => item.professionKey === option.value && item.compensationMode !== 'paid_hourly');
            const checked = Boolean(role)
                || (segment.additionalProfessionKeys.includes(option.value) && option.value !== paidRole?.professionKey);
            const isPrimary = option.value === segment.professionKey;
            return `<label class="sch-additional-role ${isPrimary ? 'is-primary-role' : ''}">
                <input type="checkbox" data-segment-field="additional-unpaid" value="${escapeHtml(option.value)}" data-compensation-mode="${escapeHtml(role?.compensationMode || 'unpaid')}" data-pay-multiplier="${escapeHtml(role?.payMultiplier ?? '')}" data-policy-version="${escapeHtml(role?.policyVersion || '')}" ${checked ? 'checked' : ''} ${isPrimary ? 'disabled' : ''}>
                <span>${escapeHtml(option.label)}</span>
                <span class="sch-role-pay-status ${isPrimary ? 'is-primary' : 'is-unpaid'}">
                    ${isPrimary ? 'основна роль' : 'без окремої оплати'}
                </span>
            </label>`;
        }).join('')
        : '<span class="sch-segment-empty-roles">У HR-картці немає доступних професій.</span>';

    const paidStart = paidRole?.intervalStart || segment.shiftStart;
    const paidEnd = paidRole?.intervalEnd || segment.shiftEnd;
    const paidMultiplier = Number(paidRole?.payMultiplier || 1);
    const paidRate = paidRole ? schedulePaidRoleRate(scope, paidRole.professionKey) : null;
    const paidRateError = renderSchedulePayConditionsActions(scope, paidRole?.professionKey || segment.professionKey, paidRate);
    const isSavedFreelance = scope === 'schedule' && segment.id && StaffState.editingCell?.entry?.segments?.some(item =>
        String(item.id) === String(segment.id) && (item.workMode ?? item.work_mode) === 'freelance');
    // «План дня» keeps rare per-block fields under «Більше»; open it when they hold data so nothing is hidden.
    const segmentMoreOpen = Boolean(segment.note || segment.startDayOffset !== undefined || segment.additionalProfessionKeys.length);
    const dayNoteHtml = `
                <div class="form-group sch-segment-note-field">
                    <label for="${escapeHtml(startId)}-day">${scope === 'schedule' ? 'День зміни' : 'День часового блоку'}</label>
                    <select id="${escapeHtml(startId)}-day" data-segment-field="day">
                        <option value="" ${segment.startDayOffset === undefined ? 'selected' : ''}>Автоматично</option>
                        <option value="00" ${segment.startDayOffset === 0 && segment.endDayOffset === 0 ? 'selected' : ''}>У день зміни</option>
                        <option value="01" ${segment.startDayOffset === 0 && segment.endDayOffset === 1 ? 'selected' : ''}>Завершується наступного дня</option>
                        <option value="11" ${segment.startDayOffset === 1 ? 'selected' : ''}>Починається наступного дня</option>
                    </select>
                </div>
                <div class="form-group sch-segment-note-field">
                    <label for="${escapeHtml(noteId)}">${scope === 'schedule' ? 'Примітка зміни' : 'Примітка блоку'}</label>
                    <input type="text" id="${escapeHtml(noteId)}" data-segment-field="note" value="${escapeHtml(segment.note || '')}" placeholder="Необов'язково">
                </div>
`;
    return `
        <${scope === 'schedule' ? 'details name="schedule-day-period"' : 'article'} class="sch-segment-card" data-segment-index="${index}" data-segment-key="${escapeHtml(segment.clientKey)}" data-segment-id="${segment.id ?? ''}" data-paid-period-choice="${escapeHtml(paidRole?.periodChoice || '')}">
            ${scope === 'schedule' ? '<summary class="sch-period-title"><strong data-period-title></strong><span data-period-description></span><span class="sch-period-edit" aria-hidden="true">Змінити</span></summary>' : ''}
            ${scope === 'schedule' ? `<div class="sch-segment-card-head sch-segment-row-actions">
                ${isSavedFreelance
                    ? '<button type="button" data-segment-action="cancel-freelance" class="btn-page-secondary sch-cancel-freelance">Скасувати фріланс-зміну</button>'
                    : '<button type="button" data-segment-action="remove" class="btn-page-secondary sch-segment-remove">Прибрати зміну</button>'}
            </div>` : `<div class="sch-segment-card-head">
                <strong>Блок ${index + 1}</strong>
                <div class="sch-segment-card-actions" aria-label="Порядок і видалення блоку ${index + 1}">
                    <button type="button" data-segment-action="up" aria-label="Перемістити вище" ${index === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" data-segment-action="down" aria-label="Перемістити нижче" ${index === segmentCount - 1 ? 'disabled' : ''}>↓</button>
                    <button type="button" data-segment-action="remove" class="sch-segment-remove">Видалити</button>
                </div>
            </div>`}
            <div class="sch-segment-grid">
                <div class="form-group sch-segment-work-mode-field">
                    <span>${segment.workMode === 'freelance' ? 'Фріланс' : 'За графіком'}</span>
                    <input type="hidden" data-segment-field="work-mode" value="${segment.workMode}">
                    ${scope === 'schedule' && segment.workMode === 'freelance' && scheduleCanViewPayrollAmounts()
                        ? `<div data-freelance-estimate="${Number(segment.id) || 0}" aria-live="polite"></div>` : ''}
                </div>
                <div class="form-group sch-segment-profession-field">
                    <label for="${escapeHtml(professionId)}">Професія</label>
                    <select id="${escapeHtml(professionId)}" data-segment-field="profession">${optionHtml}</select>
                    <div class="sch-field-error" data-field-error="profession"></div>
                </div>
                <div class="form-group">
                    <label for="${escapeHtml(startId)}">Початок <span data-start-date></span></label>
                    <input ${timeInput} id="${escapeHtml(startId)}" data-segment-field="start" value="${escapeHtml(segment.shiftStart)}">
                    <div class="sch-field-error" data-field-error="start"></div>
                </div>
                <div class="form-group">
                    <label for="${escapeHtml(endId)}">Завершення <span data-end-date></span></label>
                    <input ${timeInput} id="${escapeHtml(endId)}" data-segment-field="end" value="${escapeHtml(segment.shiftEnd)}">
                    <div class="sch-field-error" data-field-error="end"></div>
                    ${scope === 'schedule' && !segment.id ? '<small data-new-shift-time-hint hidden>Вкажіть час завершення зміни.</small>' : ''}
                </div>
                <div class="form-group">
                    <label for="${escapeHtml(breakId)}">Перерва, хв</label>
                    <input type="number" id="${escapeHtml(breakId)}" data-segment-field="break" min="0" step="1" inputmode="numeric" value="${Number(segment.breakMinutes || 0)}">
                    <div class="sch-field-error" data-field-error="break"></div>
                </div>
                ${scope === 'schedule' ? '' : dayNoteHtml}
            </div>
            ${scope === 'schedule' ? `<details class="sch-segment-more sch-plan-disclosure" data-segment-more ${segmentMoreOpen ? 'open' : ''}>
                <summary>Більше: нічна зміна, примітка, ролі, оплата</summary>
                <div class="sch-segment-grid sch-segment-more-grid">${dayNoteHtml}</div>` : ''}
            ${scope === 'schedule' && segment.workMode !== 'freelance' ? `<div data-day-pay-slot data-pay-purpose="base_replacement" data-pay-profession="${escapeHtml(segment.professionKey)}" data-pay-id="${escapeHtml(segment.clientKey)}-base"></div>` : ''}
            ${paidRole ? '' : `<div data-paid-role-actions>${paidRateError}</div>`}
            <details class="sch-additional-roles sch-unpaid-roles sch-plan-disclosure" ${segment.additionalProfessionKeys.some(key => key !== paidRole?.professionKey) ? 'open' : ''}>
                <summary>Додаткова роль без доплати</summary>
                <div class="sch-additional-role-options">${unpaidHtml}</div>
            </details>
            <details class="sch-additional-roles sch-paid-role-editor sch-plan-disclosure" ${paidRole ? 'open' : (scope === 'schedule' ? 'hidden' : '')}>
                <summary>${paidRole ? 'Оплачуване суміщення' : 'Додати оплачуване суміщення'}</summary>
                ${paidRole ? `<div class="sch-paid-period-options" role="group" aria-label="Час суміщення">
                    <button type="button" class="btn-page-secondary" data-paid-period="full">Уся зміна</button>
                    <button type="button" class="btn-page-secondary" data-paid-period="first">Перша половина</button>
                    <button type="button" class="btn-page-secondary" data-paid-period="second">Друга половина</button>
                </div>` : ''}
                <p id="${escapeHtml(paidTimeHintId)}" class="sch-paid-role-preview">
                    ${scope === 'schedule' ? '<span data-paid-range></span>' : `Для роботи поза цим блоком скористайтеся кнопкою «${addPeriodLabel}».`}
                </p>
                <div class="sch-paid-role-grid">
                    <div class="form-group sch-paid-profession-field">
                        <label for="${escapeHtml(paidProfessionId)}">Оплачувана професія</label>
                        <select id="${escapeHtml(paidProfessionId)}" data-segment-field="paid-profession">${schedulePaidRoleOptions(scope, professionOptions, segment)}</select>
                        <div class="sch-field-error" data-field-error="paid-profession"></div>
                    </div>
                    <div class="form-group">
                        <label for="${escapeHtml(paidStartId)}">Початок оплати</label>
                        <input ${timeInput} id="${escapeHtml(paidStartId)}" data-segment-field="paid-start" value="${escapeHtml(paidStart)}" aria-describedby="${escapeHtml(paidTimeHintId)}" ${paidRole ? '' : 'disabled'}>
                        <div class="sch-field-error" data-field-error="paid-start"></div>
                    </div>
                    <div class="form-group">
                        <label for="${escapeHtml(paidEndId)}">Завершення оплати</label>
                        <input ${timeInput} id="${escapeHtml(paidEndId)}" data-segment-field="paid-end" value="${escapeHtml(paidEnd)}" aria-describedby="${escapeHtml(paidTimeHintId)}" ${paidRole ? '' : 'disabled'}>
                        <div class="sch-field-error" data-field-error="paid-end"></div>
                        ${scope === 'schedule' ? '<button type="button" class="btn-page-secondary sch-paid-limit" data-paid-end-limit hidden></button>' : ''}
                    </div>
                    <div class="form-group" ${isScheduleRecoveryReadOnly(scope) ? 'hidden style="display:none"' : ''}>
                        <label for="${escapeHtml(paidMultiplierId)}">Частка ставки</label>
                        <select id="${escapeHtml(paidMultiplierId)}" data-segment-field="paid-multiplier" ${paidRole ? '' : 'disabled'}>
                            <option value="1" ${paidMultiplier === 1 ? 'selected' : ''}>100%</option>
                            <option value="0.5" ${paidMultiplier === 0.5 ? 'selected' : ''}>50% погодинної ставки</option>
                        </select>
                        <div class="sch-field-error" data-field-error="paid-multiplier"></div>
                    </div>
                </div>
                <div class="form-group" data-paid-break-group hidden>
                    <label for="${escapeHtml(paidBreakId)}">До якої частини зміни віднести перерву?</label>
                    <select id="${escapeHtml(paidBreakId)}" data-segment-field="paid-break-period">
                        <option value="">Оберіть частину зміни</option>
                        ${[['before', 'Перед додатковою роботою'], ['during', 'Під час додаткової роботи'], ['after', 'Після додаткової роботи']]
                            .map(([value, label]) => `<option value="${value}" ${paidRole?.breakPeriod === value ? 'selected' : ''}>${label}</option>`).join('')}
                    </select>
                    <div class="sch-field-error" data-field-error="paid-break-period"></div>
                </div>
                <div ${scope === 'schedule' ? 'hidden' : ''} class="sch-paid-role-status ${paidRole ? 'is-paid' : 'is-empty'}">
                    ${paidRole
                        ? `${escapeHtml(professionLabel(paidRole.professionKey))} · оплачувана`
                        : 'Оберіть професію, щоб увімкнути окрему оплату'}
                </div>
                <div class="sch-paid-role-preview" data-paid-role-preview>${escapeHtml(schedulePaidRolePreview(scope, paidRole, segment))}</div>
                ${paidRole && scope !== 'schedule' ? '<p class="sch-paid-role-preview">Окрема доплата недоступна для змішаної, відсоткової та ручної схем оплати.</p>' : ''}
                ${scope === 'schedule' && paidRole ? `<div data-day-pay-slot data-pay-purpose="additional" data-pay-profession="${escapeHtml(paidRole.professionKey)}" data-pay-id="${escapeHtml(segment.clientKey)}-extra"></div>` : ''}
                ${paidRole ? `<div data-paid-role-actions>${paidRateError}</div>` : ''}
            </details>
            ${scope === 'schedule' ? '</details>' : ''}
        </${scope === 'schedule' ? 'details' : 'article'}>`;
}

function readSchedulePlanSegments(scope) {
    const config = schedulePlanScopeConfig(scope);
    const cards = Array.from(document.querySelectorAll(`#${config.listId} .sch-segment-card`));
    if (!cards.length) {
        const profession = document.getElementById(config.legacyProfessionId);
        const start = document.getElementById(config.legacyStartId);
        const end = document.getElementById(config.legacyEndId);
        if (profession && start && end) {
            return [{
                id: null,
                clientKey: `${scope}-legacy-segment`,
                professionKey: normalizeProfessionKey(profession.value),
                shiftStart: normalizeSchedulePlanTime(start.value),
                shiftEnd: normalizeSchedulePlanTime(end.value),
                breakMinutes: 0,
                note: '',
                additionalRoles: [],
                additionalProfessionKeys: []
            }];
        }
    }
    return cards.map(card => {
        const day = card.querySelector('[data-segment-field="day"]')?.value;
        const checkedRoles = Array.from(card.querySelectorAll('[data-segment-field="additional-unpaid"]:checked'));
        const paidProfessionKey = normalizeProfessionKey(card.querySelector('[data-segment-field="paid-profession"]')?.value);
        const paidRole = paidProfessionKey
            ? {
                professionKey: paidProfessionKey,
                compensationMode: 'paid_hourly',
                payMultiplier: Number(card.querySelector('[data-segment-field="paid-multiplier"]')?.value || 1),
                policyVersion: null,
                intervalStart: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="paid-start"]')),
                intervalEnd: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="paid-end"]')),
                breakPeriod: card.querySelector('[data-segment-field="paid-break-period"]')?.value || '',
                periodChoice: card.dataset.paidPeriodChoice || ''
            }
            : null;
        return {
            id: card.dataset.segmentId ? Number(card.dataset.segmentId) : null,
            clientKey: card.dataset.segmentKey || scheduleSegmentClientKey(),
            workMode: card.querySelector('[data-segment-field="work-mode"]')?.value || 'regular',
            professionKey: normalizeProfessionKey(card.querySelector('[data-segment-field="profession"]')?.value),
            shiftStart: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="start"]')),
            shiftEnd: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="end"]')),
            ...(day ? { startDayOffset: Number(day[0]), endDayOffset: Number(day[1]) } : {}),
            breakMinutes: Number.parseInt(card.querySelector('[data-segment-field="break"]')?.value, 10) || 0,
            note: String(card.querySelector('[data-segment-field="note"]')?.value || '').trim(),
            additionalRoles: checkedRoles.map(input => ({
                professionKey: normalizeProfessionKey(input.value),
                compensationMode: input.dataset.compensationMode || 'unpaid',
                payMultiplier: input.dataset.payMultiplier === '' ? null : Number(input.dataset.payMultiplier),
                policyVersion: input.dataset.policyVersion || null
            })).filter(role => role.professionKey && role.professionKey !== paidProfessionKey)
                .concat(paidRole ? [paidRole] : []),
            additionalProfessionKeys: [
                ...checkedRoles.map(input => normalizeProfessionKey(input.value))
                    .filter(key => key && key !== paidProfessionKey),
                ...(paidRole ? [paidRole.professionKey] : [])
            ]
        };
    });
}

function scheduleSegmentAbsoluteBounds(segment) {
    const rawStart = scheduleTimeToMinutes(segment.shiftStart);
    const rawEnd = scheduleTimeToMinutes(segment.shiftEnd);
    if (rawStart === null || rawEnd === null || rawStart === rawEnd) return null;
    const start = rawStart + (segment.startDayOffset ?? 0) * 1440;
    const end = rawEnd + (segment.endDayOffset ?? Number(rawEnd < rawStart)) * 1440;
    return end > start && end - start < 1440 ? { start, end } : null;
}

function scheduleSegmentTimeLabel(segment) {
    const nextDay = ' (+1 день)';
    return `${segment.shiftStart}${segment.startDayOffset === 1 ? nextDay : ''}–${segment.shiftEnd}${segment.endDayOffset === 1 ? nextDay : ''}`;
}

function schedulePaidIntervalBounds(segment, role) {
    const segmentBounds = scheduleSegmentAbsoluteBounds(segment);
    const rawStart = scheduleTimeToMinutes(role?.intervalStart || segment.shiftStart);
    const rawEnd = scheduleTimeToMinutes(role?.intervalEnd || segment.shiftEnd);
    if (!segmentBounds || rawStart === null || rawEnd === null || rawStart === rawEnd) return null;
    const dayStart = Math.floor(segmentBounds.start / 1440) * 1440;
    const relativeStart = segmentBounds.start - dayStart;
    const start = dayStart + rawStart + (rawStart < relativeStart ? 1440 : 0);
    let end = dayStart + rawEnd + (rawEnd < relativeStart ? 1440 : 0);
    const endOnSegmentDay = end;
    if (end <= start) end += 24 * 60;
    return { start, end, endOnSegmentDay, segmentBounds };
}

function scheduleMinutesToTime(minutes) {
    const normalized = ((Number(minutes) % (24 * 60)) + (24 * 60)) % (24 * 60);
    return `${String(Math.floor(normalized / 60)).padStart(2, '0')}:${String(normalized % 60).padStart(2, '0')}`;
}

function schedulePaidBreakPeriods(bounds) {
    return {
        before: bounds.start - bounds.segmentBounds.start,
        during: bounds.end - bounds.start,
        after: bounds.segmentBounds.end - bounds.end
    };
}

function applySchedulePaidPeriod(card, choice, breakPeriod = '') {
    const start = card.querySelector('[data-segment-field="paid-start"]');
    const end = card.querySelector('[data-segment-field="paid-end"]');
    if (start.disabled || end.disabled) return false;
    const bounds = scheduleSegmentAbsoluteBounds({
        shiftStart: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="start"]')),
        shiftEnd: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="end"]'))
    });
    if (!bounds) return false;
    const split = choice === 'first' || choice === 'second';
    const breakMinutes = split && breakPeriod ? Number(card.querySelector('[data-segment-field="break"]').value) : 0;
    const breakInFirstHalf = choice === 'first' ? breakPeriod === 'during' : breakPeriod === 'before';
    const workingMinutes = bounds.end - bounds.start - breakMinutes;
    if (split && workingMinutes < 2) return false;
    const midpoint = bounds.start + Math.floor(workingMinutes / 2) + (breakInFirstHalf ? breakMinutes : 0);
    start.value = scheduleMinutesToTime(choice === 'second' ? midpoint : bounds.start);
    end.value = scheduleMinutesToTime(choice === 'first' ? midpoint : bounds.end);
    card.dataset.paidPeriodChoice = choice;
    return true;
}

function normalizeSchedulePaidRoleSegments(segments = [], date = '') {
    const normalized = [];
    const errors = [];
    (Array.isArray(segments) ? segments : []).forEach((segment, index) => {
        const paidRoles = (segment.additionalRoles || [])
            .filter(role => role.compensationMode === 'paid_hourly');
        const unpaidRoles = (segment.additionalRoles || [])
            .filter(role => role.compensationMode !== 'paid_hourly')
            .map(role => ({ ...role, compensationMode: 'unpaid', payMultiplier: null }));
        if (paidRoles.length !== 1) {
            normalized.push({
                ...segment,
                additionalRoles: [...unpaidRoles, ...paidRoles],
                additionalProfessionKeys: [...new Set([...unpaidRoles, ...paidRoles].map(role => role.professionKey))]
            });
            return;
        }
        const paidRole = paidRoles[0];
        const bounds = schedulePaidIntervalBounds(segment, paidRole);
        if (!bounds
            || bounds.start < bounds.segmentBounds.start
            || bounds.end > bounds.segmentBounds.end) {
            const startOutside = bounds && bounds.start >= bounds.segmentBounds.end;
            const endOutside = bounds && bounds.endOnSegmentDay > bounds.segmentBounds.end;
            const dates = schedulePeriodDates(segment, date);
            if (startOutside) {
                const start = segment.shiftStart + (dates.start ? ' (' + dates.start + ')' : '');
                const message = !dates.end && paidRole.intervalStart < segment.shiftStart
                    ? `Зміна починається о ${start}. Вкажіть цей час або пізніше.`
                    : `Вкажіть початок оплати в межах зміни ${schedulePeriodTitle(segment, dates)}.`;
                errors.push({ index, field: 'paid-start', message });
            }
            if (endOutside) {
                const end = segment.shiftEnd + (dates.end ? ' (' + dates.end + ')' : '');
                errors.push({ index, field: 'paid-end', suggestedTime: segment.shiftEnd, message: `Зміна закінчується о ${end}. Вкажіть цей час або раніше.` });
            }
            if (!startOutside && !endOutside) {
                const message = 'Вкажіть оплачуваний інтервал у межах блоку, де завершення пізніше за початок.';
                errors.push({ index, field: 'paid-start', message }, { index, field: 'paid-end', message });
            }
            normalized.push(segment);
            return;
        }
        const needsSplit = bounds.start !== bounds.segmentBounds.start || bounds.end !== bounds.segmentBounds.end;
        const breakMinutes = Number(segment.breakMinutes || 0);
        const breakPeriods = schedulePaidBreakPeriods(bounds);
        if (needsSplit && breakMinutes > 0
            && !(Object.hasOwn(breakPeriods, paidRole.breakPeriod) && breakPeriods[paidRole.breakPeriod] > breakMinutes)) {
            errors.push({
                index,
                field: 'paid-break-period',
                message: 'Задайте оплачуваний час, довший за перерву.'
            });
            normalized.push(segment);
            return;
        }
        const boundaries = [...new Set([
            bounds.segmentBounds.start,
            bounds.start,
            bounds.end,
            bounds.segmentBounds.end
        ])].sort((left, right) => left - right);
        boundaries.slice(0, -1).forEach((sliceStart, sliceIndex) => {
            const sliceEnd = boundaries[sliceIndex + 1];
            if (sliceEnd <= sliceStart) return;
            const paidActive = sliceStart >= bounds.start && sliceEnd <= bounds.end;
            const breakPeriod = paidActive ? 'during' : (sliceEnd <= bounds.start ? 'before' : 'after');
            const roles = paidActive
                ? [...unpaidRoles, {
                    professionKey: paidRole.professionKey,
                    compensationMode: 'paid_hourly',
                    payMultiplier: Number(paidRole.payMultiplier || 1),
                    policyVersion: paidRole.policyVersion || null
                }]
                : unpaidRoles.map(role => ({ ...role }));
            normalized.push({
                ...segment,
                id: sliceIndex === 0 ? segment.id : null,
                clientKey: sliceIndex === 0 ? segment.clientKey : scheduleSegmentClientKey(),
                shiftStart: scheduleMinutesToTime(sliceStart),
                shiftEnd: scheduleMinutesToTime(sliceEnd),
                ...(segment.startDayOffset !== undefined ? {
                    startDayOffset: Math.floor(sliceStart / 1440),
                    endDayOffset: Math.floor(sliceEnd / 1440)
                } : {}),
                breakMinutes: !needsSplit || paidRole.breakPeriod === breakPeriod ? breakMinutes : 0,
                additionalRoles: roles,
                additionalProfessionKeys: [...new Set(roles.map(role => role.professionKey))]
            });
        });
    });
    return { segments: normalized, errors };
}

function buildScheduleOverlapConversionSegments(segments = [], candidate = null, breakTargetKey = '') {
    if (!candidate) return { segments: [], breakTargets: [] };
    const source = (Array.isArray(segments) ? segments : []).map(segment => ({
        ...segment,
        additionalRoles: (segment.additionalRoles || []).map(role => ({ ...role })),
        additionalProfessionKeys: [...(segment.additionalProfessionKeys || [])]
    }));
    const pairIndexes = new Set([candidate.baseIndex, candidate.paidIndex]);
    const pair = [...pairIndexes].map(index => ({
        index,
        segment: source[index],
        bounds: scheduleSegmentAbsoluteBounds(source[index])
    }));
    if (pair.some(item => !item.segment || !item.bounds)) return { segments: [], breakTargets: [] };

    const boundaries = [...new Set(pair.flatMap(item => [item.bounds.start, item.bounds.end]))]
        .sort((left, right) => left - right);
    const reusedIds = new Set();
    const convertedPair = [];
    boundaries.slice(0, -1).forEach((sliceStart, sliceIndex) => {
        const sliceEnd = boundaries[sliceIndex + 1];
        if (sliceEnd <= sliceStart) return;
        const active = pair.filter(item =>
            sliceStart >= item.bounds.start && sliceEnd <= item.bounds.end);
        if (!active.length) return;
        const bothActive = active.length === 2;
        const mainItem = bothActive
            ? pair.find(item => item.index === candidate.baseIndex)
            : active[0];
        const mainSource = mainItem.segment;
        const roles = (mainSource.additionalRoles || [])
            .filter(role => role.compensationMode !== 'paid_hourly'
                && role.professionKey !== candidate.professionKey)
            .map(role => ({ ...role, compensationMode: 'unpaid', payMultiplier: null }));
        if (bothActive) {
            roles.push({
                professionKey: candidate.professionKey,
                compensationMode: 'paid_hourly',
                payMultiplier: 1,
                policyVersion: null
            });
        }
        const canReuseId = mainSource.id && !reusedIds.has(mainItem.index);
        if (canReuseId) reusedIds.add(mainItem.index);
        const conversionBreakKey = `${sliceStart}:${sliceEnd}:${mainItem.index}`;
        convertedPair.push({
            ...mainSource,
            id: canReuseId ? mainSource.id : null,
            clientKey: canReuseId ? mainSource.clientKey : scheduleSegmentClientKey(),
            shiftStart: scheduleMinutesToTime(sliceStart),
            shiftEnd: scheduleMinutesToTime(sliceEnd),
            breakMinutes: conversionBreakKey === breakTargetKey
                ? Number(candidate.breakMinutes || 0)
                : 0,
            additionalRoles: roles,
            additionalProfessionKeys: [...new Set(roles.map(role => role.professionKey))],
            conversionBreakKey
        });
    });

    const breakTargets = convertedPair
        .filter(segment => (
            scheduleSegmentDurationMinutes(segment.shiftStart, segment.shiftEnd)
            > Number(candidate.breakMinutes || 0)
        ))
        .map(segment => ({
            key: segment.conversionBreakKey,
            label: `${segment.shiftStart}–${segment.shiftEnd} · ${professionLabel(segment.professionKey)}`
        }));
    const unaffected = source.filter((segment, index) => !pairIndexes.has(index));
    const normalized = [...unaffected, ...convertedPair]
        .sort((left, right) => {
            const leftBounds = scheduleSegmentAbsoluteBounds(left);
            const rightBounds = scheduleSegmentAbsoluteBounds(right);
            return (leftBounds?.start ?? 0) - (rightBounds?.start ?? 0)
                || (leftBounds?.end ?? 0) - (rightBounds?.end ?? 0);
        })
        .map(segment => {
            const { conversionBreakKey, ...publicSegment } = segment;
            return publicSegment;
        });
    return { segments: normalized, breakTargets };
}

function scheduleOverlapConversionAnalysis(segments = []) {
    const timeline = (Array.isArray(segments) ? segments : []).map((segment, index) => ({
        segment,
        index,
        bounds: scheduleSegmentAbsoluteBounds(segment)
    })).filter(item => item.bounds);
    const pairs = [];
    for (let leftIndex = 0; leftIndex < timeline.length; leftIndex += 1) {
        for (let rightIndex = leftIndex + 1; rightIndex < timeline.length; rightIndex += 1) {
            const left = timeline[leftIndex];
            const right = timeline[rightIndex];
            const overlaps = left.bounds.start < right.bounds.end && right.bounds.start < left.bounds.end;
            if (overlaps) pairs.push({ left, right });
        }
    }
    if (!pairs.length) return { candidate: null, blocker: '' };
    if (pairs.length !== 1) {
        return {
            candidate: null,
            blocker: 'Автоматична конвертація недоступна: одночасно перетинаються понад два блоки. Нормалізуйте ланцюжок по одній парі без спільних перетинів.'
        };
    }
    const { left, right } = pairs[0];
    if (left.bounds.end > 24 * 60 || right.bounds.end > 24 * 60) {
        return {
            candidate: null,
            blocker: 'Для нічних блоків виправте перетин вручну або задайте період оплачуваного суміщення в одному блоці.'
        };
    }
    if (left.segment.professionKey === right.segment.professionKey) {
        return {
            candidate: null,
            blocker: 'Автоматична конвертація недоступна: блоки мають однакову основну професію, тому другий блок не можна перетворити на окрему оплачувану роль.'
        };
    }
    const leftContains = left.bounds.start <= right.bounds.start
        && left.bounds.end >= right.bounds.end;
    const rightContains = right.bounds.start <= left.bounds.start
        && right.bounds.end >= left.bounds.end;
    const contained = leftContains || rightContains;
    const base = contained
        ? (leftContains ? left : right)
        : (left.bounds.start < right.bounds.start ? left : right);
    const paid = base === left ? right : left;
    if ((base.segment.additionalRoles || [])
        .some(role => role.compensationMode === 'paid_hourly')) {
        return {
            candidate: null,
            blocker: 'Автоматична конвертація недоступна: фізичний блок уже має оплачувану додаткову професію. Ліміт v1 — максимум одна paid additional role на блок.'
        };
    }
    if ((paid.segment.additionalRoles || []).length > 0) {
        return {
            candidate: null,
            blocker: 'Автоматична конвертація недоступна: блок, який має стати оплачуваною роллю, уже містить додаткові ролі. Спочатку приберіть або окремо нормалізуйте їх.'
        };
    }
    const candidate = {
        kind: contained ? 'contained' : 'partial',
        baseIndex: base.index,
        paidIndex: paid.index,
        professionKey: paid.segment.professionKey,
        start: scheduleMinutesToTime(Math.max(left.bounds.start, right.bounds.start)),
        end: scheduleMinutesToTime(Math.min(left.bounds.end, right.bounds.end)),
        breakMinutes: Math.max(
            Number(left.segment.breakMinutes || 0),
            Number(right.segment.breakMinutes || 0)
        )
    };
    const preview = buildScheduleOverlapConversionSegments(segments, candidate);
    candidate.breakTargets = preview.breakTargets;
    if (candidate.breakMinutes > 0 && !candidate.breakTargets.length) {
        return {
            candidate: null,
            blocker: `Автоматична конвертація недоступна: перерву ${candidate.breakMinutes} хв неможливо помістити в жоден нормалізований сегмент.`
        };
    }
    return { candidate, blocker: '' };
}

function convertScheduleOverlap(scope, candidate, breakTargetKey = '') {
    const source = readSchedulePlanSegments(scope);
    if (!candidate) return null;
    const rateInfo = schedulePaidRoleRate(scope, candidate.professionKey);
    if (!rateInfo.available) return null;
    const converted = buildScheduleOverlapConversionSegments(source, candidate, breakTargetKey);
    if (Number(candidate.breakMinutes || 0) > 0
        && !converted.breakTargets.some(option => option.key === breakTargetKey)) return null;
    return converted.segments.length ? converted.segments : null;
}

function schedulePlanMetrics(segments = []) {
    const timeline = segments.map((segment, index) => {
        const bounds = scheduleSegmentAbsoluteBounds(segment);
        const startMinutes = bounds?.start ?? null;
        const endMinutes = bounds?.end ?? null;
        const durationMinutes = startMinutes === null || endMinutes === null
            ? 0
            : Math.max(0, endMinutes - startMinutes);
        const breakMinutes = Math.min(
            durationMinutes,
            Math.max(0, Number(segment.breakMinutes || 0))
        );
        return { segment, index, startMinutes, endMinutes, breakMinutes };
    }).filter(item => item.startMinutes !== null && item.endMinutes !== null)
        .sort((left, right) => left.startMinutes - right.startMinutes || left.endMinutes - right.endMinutes);
    const plannedMinutes = segments.reduce((total, segment) => {
        const bounds = scheduleSegmentAbsoluteBounds(segment);
        const duration = bounds ? bounds.end - bounds.start : null;
        return total + (duration && duration > 0 ? Math.max(0, duration - Number(segment.breakMinutes || 0)) : 0);
    }, 0);
    const mergedTimeline = [];
    timeline.forEach(item => {
        const last = mergedTimeline[mergedTimeline.length - 1];
        if (!last || item.startMinutes >= last.endMinutes) {
            mergedTimeline.push({
                startMinutes: item.startMinutes,
                endMinutes: item.endMinutes,
                maxBreakMinutes: item.breakMinutes
            });
            return;
        }
        last.endMinutes = Math.max(last.endMinutes, item.endMinutes);
        // Overlapping source blocks describe the same physical presence. Break offsets
        // are not stored, so the summary must not subtract the same break per role/block.
        last.maxBreakMinutes = Math.max(last.maxBreakMinutes, item.breakMinutes);
    });
    const physicalMinutes = mergedTimeline.reduce(
        (total, item) => {
            const durationMinutes = Math.max(0, item.endMinutes - item.startMinutes);
            return total + Math.max(0, durationMinutes - Math.min(durationMinutes, item.maxBreakMinutes));
        },
        0
    );
    const additionalPaidMinutes = segments.reduce((total, segment) => {
        const duration = scheduleSegmentDurationMinutes(segment.shiftStart, segment.shiftEnd);
        if (!duration || duration <= 0) return total;
        const effectiveMinutes = Math.max(0, duration - Number(segment.breakMinutes || 0));
        const paidRoleCount = (segment.additionalRoles || [])
            .filter(role => role.compensationMode === 'paid_hourly')
            .length;
        return total + (effectiveMinutes * paidRoleCount);
    }, 0);
    const startMinutes = timeline[0]?.startMinutes ?? null;
    const endMinutes = timeline.length ? Math.max(...timeline.map(item => item.endMinutes)) : null;
    const occupiedMinutes = timeline.reduce((total, item) => total + Math.max(0, item.endMinutes - item.startMinutes), 0);
    const gapMinutes = startMinutes === null || endMinutes === null ? 0 : Math.max(0, (endMinutes - startMinutes) - occupiedMinutes);
    const roleKeys = [...new Set(segments.flatMap(segment => [segment.professionKey, ...(segment.additionalProfessionKeys || [])]).filter(Boolean))];
    const toTime = minutes => minutes === null ? '' : `${String(Math.floor((minutes % 1440) / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    return {
        timeline,
        plannedMinutes,
        physicalMinutes,
        paidRoleMinutes: plannedMinutes + additionalPaidMinutes,
        gapMinutes,
        roleCount: roleKeys.length,
        envelopeStart: toTime(startMinutes),
        envelopeEnd: toTime(endMinutes)
    };
}

function scheduleOverlappingSegmentIndexes(timeline = []) {
    const indexes = new Set();
    for (let leftIndex = 0; leftIndex < timeline.length; leftIndex += 1) {
        for (let rightIndex = leftIndex + 1; rightIndex < timeline.length; rightIndex += 1) {
            const left = timeline[leftIndex];
            const right = timeline[rightIndex];
            if (left.startMinutes < right.endMinutes && right.startMinutes < left.endMinutes) {
                indexes.add(left.index);
                indexes.add(right.index);
            }
        }
    }
    return [...indexes].sort((left, right) => left - right);
}

const STAFF_SCHEDULE_PLAN_ERROR_MESSAGES = Object.freeze({
    HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION: 'Перерва має бути коротшою за тривалість сегмента',
    HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT: 'Для нічного плану з кількома блоками явно оберіть день кожного блоку'
});

function validateSchedulePlan(scope, options = {}) {
    const config = schedulePlanScopeConfig(scope);
    const status = document.getElementById(config.statusId)?.value || 'working';
    const working = schedulePlanIsWorkingStatus(status);
    const sourceSegments = working ? readSchedulePlanSegments(scope) : [];
    const paidNormalization = normalizeSchedulePaidRoleSegments(sourceSegments, scope === 'schedule' ? StaffState.editingCell?.date : '');
    const segments = paidNormalization.segments;
    const primaryProfessionKey = working
        ? normalizeProfessionKey(document.getElementById(config.primaryId)?.value || sourceSegments[0]?.professionKey)
        : null;
    const errors = [];
    const errorCodes = [];
    const fieldErrors = [];
    const addCodedError = (code, message) => {
        errorCodes.push(code);
        errors.push(message);
    };
    const addFieldError = (index, field, message, suggestedTime) => {
        fieldErrors.push({ index, field, message, suggestedTime });
        errors.push(`${scheduleSegmentTimeLabel(sourceSegments[index])}: ${message}`);
    };
    const reserveSession = scope === 'schedule' && StaffState.editingCell?.reserveStaff
        ? StaffState.editingCell : null;
    if (reserveSession && (sourceSegments.some(segment => segment.workMode !== 'freelance')
        || reserveSession.entry?.segments?.some(segment => (segment.workMode ?? segment.work_mode) !== 'freelance')
        || (!working && (status !== 'dayoff' || !reserveSession.entry)))) {
        errors.push('Для резерву доступні лише фріланс-блоки. Щоб скасувати збережений блок, скористайтеся кнопкою «Скасувати фріланс-зміну» в картці зміни.');
    }
    if (working && !sourceSegments.length) errors.push('Додайте хоча б один часовий блок.');
    if (sourceSegments.length > STAFF_SCHEDULE_MAX_SEGMENTS) errors.push(`Максимум ${STAFF_SCHEDULE_MAX_SEGMENTS} блоків на день.`);
    if (segments.length > STAFF_SCHEDULE_MAX_SEGMENTS) {
        errors.push(`Після поділу оплачуваного інтервалу утворюється понад ${STAFF_SCHEDULE_MAX_SEGMENTS} фізичних блоків.`);
    }
    const qualifiedStaff = options.staff || schedulePlanStaff(scope);
    const exactSegments = new Set();
    sourceSegments.forEach((segment, index) => {
        const label = scope === 'schedule' ? scheduleSegmentTimeLabel(segment) : `Блок ${index + 1}`;
        if (!segment.professionKey) addFieldError(index, 'profession', 'Оберіть професію.');
        if (!segment.shiftStart && (options.submit || scope !== 'schedule' || segment.id)) addFieldError(index, 'start', 'Вкажіть початок у 24-годинному форматі, наприклад 09:00.');
        if (!segment.shiftEnd && (options.submit || scope !== 'schedule' || segment.id)) addFieldError(index, 'end', 'Вкажіть завершення у 24-годинному форматі, наприклад 18:00.');
        const duration = scheduleSegmentDurationMinutes(segment.shiftStart, segment.shiftEnd);
        if (segment.shiftStart && segment.shiftStart === segment.shiftEnd) {
            addFieldError(index, 'end', 'Початок і завершення не можуть збігатися.');
        } else if (segment.shiftStart && segment.shiftEnd && !scheduleSegmentAbsoluteBounds(segment)) {
            addFieldError(index, 'end', 'Завершення має бути після початку, а блок має тривати менше доби.');
        }
        if (duration !== null && Number(segment.breakMinutes || 0) >= duration) {
            fieldErrors.push({
                index,
                field: 'break',
                message: `${STAFF_SCHEDULE_PLAN_ERROR_MESSAGES.HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION}.`
            });
            addCodedError(
                'HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION',
                `${label}: ${STAFF_SCHEDULE_PLAN_ERROR_MESSAGES.HR_SHIFT_SEGMENT_BREAK_EXCEEDS_DURATION}.`
            );
        }
        if (Number(segment.breakMinutes || 0) < 0) addFieldError(index, 'break', 'Перерва не може бути від’ємною.');
        const additional = segment.additionalProfessionKeys || [];
        if (segment.workMode === 'freelance'
            && segment.additionalRoles?.some(role => role.compensationMode === 'paid_hourly')) {
            addFieldError(index, 'paid-profession', 'Фріланс-блок не підтримує додаткові оплачувані ролі.');
        }
        if (additional.includes(segment.professionKey)) {
            addFieldError(index, 'paid-profession', 'Основну професію не можна дублювати як додаткову.');
        }
        const roles = [segment.professionKey, ...additional].filter(Boolean);
        const invalidRole = roles.find(role => qualifiedStaff.some(staff => !staffHasProfession(staff, role)));
        if (invalidRole) {
            addFieldError(index, 'paid-profession', `Професія «${professionLabel(invalidRole)}» відсутня в HR-картці одного з вибраних працівників.`);
        }
        const paidRoles = (segment.additionalRoles || [])
            .filter(role => role.compensationMode === 'paid_hourly');
        if (paidRoles.length > 1) {
            addCodedError('HR_SHIFT_PAID_ROLE_LIMIT_EXCEEDED', `${label}: дозволена максимум одна оплачувана додаткова професія.`);
            fieldErrors.push({ index, field: 'paid-profession', message: 'Дозволена максимум одна оплачувана додаткова професія.' });
        }
        const paidRole = paidRoles[0];
        if (paidRole) {
            const rateInfo = schedulePaidRoleRate(scope, paidRole.professionKey);
            const share = Number(paidRole.payMultiplier);
            if (share !== 1 && (share !== 0.5 || (rateInfo.rateUnit && rateInfo.rateUnit !== 'hour'))) {
                const message = 'Частка 50% доступна лише для погодинної ставки.';
                addCodedError('HR_SHIFT_PAID_ROLE_POLICY_INVALID', `${label}: ${message}`);
                fieldErrors.push({ index, field: 'paid-multiplier', message });
            }
            if (!rateInfo.available && !isScheduleRecoveryReadOnly(scope)) {
                addCodedError(
                    rateInfo.code || 'HR_SHIFT_PAID_ROLE_RATE_REQUIRED',
                    `${label}: ${professionLabel(paidRole.professionKey)} — ${rateInfo.reason}`
                );
                fieldErrors.push({
                    index,
                    field: 'paid-profession',
                    message: `${professionLabel(paidRole.professionKey)} — ${rateInfo.reason}`
                });
            }
            if (!paidRole.intervalStart) addFieldError(index, 'paid-start', 'Вкажіть початок оплати у 24-годинному форматі, наприклад 09:00.');
            if (!paidRole.intervalEnd) addFieldError(index, 'paid-end', 'Вкажіть завершення оплати у 24-годинному форматі, наприклад 18:00.');
        }
        const exactKey = [segment.professionKey, segment.shiftStart, segment.shiftEnd,
            segment.startDayOffset, segment.endDayOffset].join('|');
        if (segment.shiftStart && segment.shiftEnd && exactSegments.has(exactKey)) errors.push(`${label}: точний дубль іншого блоку.`);
        exactSegments.add(exactKey);
    });
    paidNormalization.errors.forEach(error => addFieldError(error.index, error.field, error.message, error.suggestedTime));
    const completeSegments = segments.filter(segment => segment.shiftStart && segment.shiftEnd);
    const overnight = completeSegments.some(segment => (scheduleSegmentAbsoluteBounds(segment)?.end ?? 0) > 1440);
    if (completeSegments.length > 1 && overnight
        && completeSegments.some(segment => segment.startDayOffset === undefined)) {
        addCodedError(
            'HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT',
            `${STAFF_SCHEDULE_PLAN_ERROR_MESSAGES.HR_SHIFT_PLAN_AMBIGUOUS_POST_MIDNIGHT_SEGMENT}.`
        );
    }
    const metrics = schedulePlanMetrics(segments);
    if (segments.some(segment => segment.startDayOffset !== undefined) && metrics.timeline.length) {
        const first = metrics.timeline[0].startMinutes;
        const last = Math.max(...metrics.timeline.map(segment => segment.endMinutes));
        if (first >= 1440 || last - first >= 1440) {
            addCodedError('HR_SHIFT_PLAN_INVALID_DAY_OFFSETS', 'План має починатися в день зміни й охоплювати менше доби.');
        }
    }
    const sourceMetrics = schedulePlanMetrics(sourceSegments);
    const overlapIndexes = scheduleOverlappingSegmentIndexes(sourceMetrics.timeline);
    let overlapCandidate = null;
    let overlapConversionBlocker = '';
    if (overlapIndexes.length) {
        if (scope === 'schedule') {
            for (const index of overlapIndexes) {
                const current = sourceMetrics.timeline.find(item => item.index === index);
                const other = sourceMetrics.timeline.find(item => item !== current
                    && item.startMinutes < current.endMinutes && item.endMinutes > current.startMinutes);
                if (other) {
                    const date = StaffState.editingCell?.date;
                    addFieldError(index, 'start', `Перетинається зі зміною ${schedulePeriodTitle(other.segment, schedulePeriodDates(other.segment, date))}.`);
                }
            }
        } else {
            errors.push('Для одночасної роботи використайте оплачувану додаткову роль, а не другий блок');
        }
        const overlapConversion = scheduleOverlapConversionAnalysis(sourceSegments);
        overlapCandidate = overlapConversion.candidate;
        overlapConversionBlocker = overlapConversion.blocker;
        if (overlapConversionBlocker) errors.push(overlapConversionBlocker);
    }
    if (working && (!primaryProfessionKey || !segments.some(segment => segment.professionKey === primaryProfessionKey))) {
        errors.push('Основна роль дня має бути основною професією одного з блоків.');
    }
    return {
        valid: errors.length === 0 && sourceSegments.every(segment => segment.shiftStart && segment.shiftEnd),
        errors: [...new Set(errors)],
        errorCodes: [...new Set(errorCodes)],
        fieldErrors,
        overlapIndexes,
        overlapCandidate,
        overlapConversionBlocker,
        sourceSegments,
        segments,
        primaryProfessionKey,
        metrics,
        status
    };
}

function updateSchedulePlanPrimaryOptions(scope, preferredValue = '') {
    const config = schedulePlanScopeConfig(scope);
    const select = document.getElementById(config.primaryId);
    if (!select) return;
    const current = normalizeProfessionKey(preferredValue || select.value);
    const professionKeys = [...new Set(readSchedulePlanSegments(scope).map(segment => segment.professionKey).filter(Boolean))];
    select.innerHTML = professionKeys.length
        ? professionKeys.map(key => `<option value="${escapeHtml(key)}" ${key === current ? 'selected' : ''}>${escapeHtml(professionLabel(key))}</option>`).join('')
        : '<option value="">Немає ролей у блоках</option>';
    if (professionKeys.length && !professionKeys.includes(select.value)) select.value = professionKeys[0];
}

function updateSchedulePaidRolePreviews(scope) {
    const config = schedulePlanScopeConfig(scope);
    document.querySelectorAll(`#${config.listId} .sch-segment-card`).forEach(card => {
        const preview = card.querySelector('[data-paid-role-preview]');
        if (!preview) return;
        const segment = {
            shiftStart: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="start"]')),
            shiftEnd: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="end"]')),
            breakMinutes: Number(card.querySelector('[data-segment-field="break"]')?.value || 0)
        };
        const professionKey = normalizeProfessionKey(card.querySelector('[data-segment-field="paid-profession"]')?.value);
        const role = professionKey ? {
            professionKey,
            intervalStart: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="paid-start"]')),
            intervalEnd: normalizeSchedulePlanTimeInput(card.querySelector('[data-segment-field="paid-end"]')),
            payMultiplier: Number(card.querySelector('[data-segment-field="paid-multiplier"]')?.value || 1),
            breakPeriod: card.querySelector('[data-segment-field="paid-break-period"]')?.value || ''
        } : null;
        const breakGroup = card.querySelector('[data-paid-break-group]');
        const bounds = role && schedulePaidIntervalBounds(segment, role);
        if (breakGroup) {
            const periods = bounds && schedulePaidBreakPeriods(bounds);
            breakGroup.hidden = !(segment.breakMinutes > 0 && periods && periods.before >= 0 && periods.after >= 0
                && (periods.before > 0 || periods.after > 0));
            if (!breakGroup.hidden) {
                breakGroup.querySelectorAll('option[value]:not([value=""])').forEach(option => {
                    option.disabled = periods[option.value] <= segment.breakMinutes;
                });
            }
        }
        const halfRateOption = card.querySelector('[data-segment-field="paid-multiplier"] option[value="0.5"]');
        if (halfRateOption && role) {
            const unit = schedulePaidRoleRate(scope, professionKey).rateUnit;
            halfRateOption.disabled = Boolean(unit && unit !== 'hour');
        }
        preview.textContent = schedulePaidRolePreview(scope, role, segment);
    });
}

function applySchedulePlanFieldErrors(scope, fieldErrors = []) {
    const config = schedulePlanScopeConfig(scope);
    const list = document.getElementById(config.listId);
    if (!list) return;
    list.querySelectorAll('.sch-field-error').forEach(node => {
        node.textContent = '';
        node.hidden = true;
        const control = node.closest('.form-group')?.querySelector('[data-segment-field]');
        const description = control?.getAttribute('aria-describedby');
        if (!description || !node.id) return;
        const ids = description.split(/\s+/).filter(id => id !== node.id);
        if (ids.length) control.setAttribute('aria-describedby', ids.join(' '));
        else control.removeAttribute('aria-describedby');
    });
    list.querySelectorAll('[data-segment-field]').forEach(control => {
        control.removeAttribute('aria-invalid');
        control.closest('.form-group')?.classList.remove('has-error');
    });
    list.querySelectorAll('[data-paid-end-limit]').forEach(button => { button.hidden = true; });
    fieldErrors.forEach(error => {
        const card = list.querySelector(`[data-segment-index="${Number(error.index)}"]`);
        const control = card?.querySelector(`[data-segment-field="${error.field}"]`);
        const message = card?.querySelector(`[data-field-error="${error.field}"]`);
        if (!control || !message) return;
        message.hidden = false;
        message.textContent = error.message;
        if (!message.id) message.id = `${control.id || `${scope}-field`}-error`;
        control.setAttribute('aria-invalid', 'true');
        const descriptions = new Set((control.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean));
        descriptions.add(message.id);
        control.setAttribute('aria-describedby', [...descriptions].join(' '));
        control.closest('.form-group')?.classList.add('has-error');
        const limit = error.suggestedTime && card.querySelector('[data-paid-end-limit]');
        if (limit) {
            limit.dataset.paidEndLimit = error.suggestedTime;
            limit.textContent = `Вказати ${error.suggestedTime}`;
            limit.hidden = false;
        }
    });
}

function applySchedulePlanOverlapState(scope, overlapIndexes = [], descriptionId = '') {
    const config = schedulePlanScopeConfig(scope);
    const list = document.getElementById(config.listId);
    if (!list) return;
    list.querySelectorAll('.sch-segment-card').forEach(card => {
        card.classList.remove('has-overlap');
        card.removeAttribute('aria-invalid');
        card.removeAttribute('aria-describedby');
    });
    overlapIndexes.forEach(index => {
        const card = list.querySelector(`[data-segment-index="${Number(index)}"]`);
        if (!card) return;
        card.classList.add('has-overlap');
        card.setAttribute('aria-invalid', 'true');
        if (descriptionId) card.setAttribute('aria-describedby', descriptionId);
    });
}

function updateScheduleSaveValidation(scope, validation) {
    const config = schedulePlanScopeConfig(scope);
    const saveButton = document.getElementById(config.saveButtonId);
    const actions = typeof saveButton?.closest === 'function'
        ? saveButton.closest('.modal-actions')
        : null;
    if (!saveButton || !actions) return;
    let message = actions.querySelector('[data-schedule-save-validation]');
    if (!message) {
        message = document.createElement('div');
        message.className = 'sch-save-validation';
        message.dataset.scheduleSaveValidation = '';
        message.setAttribute('role', 'status');
        message.setAttribute('aria-live', 'polite');
        actions.prepend(message);
    }
    if (!message.id) message.id = `${scope}-save-validation`;
    const overlapError = validation.overlapIndexes?.length
        ? (scope === 'schedule' ? 'Робочі зміни перетинаються. Уточніть час.'
            : 'Для одночасної роботи використайте оплачувану додаткову роль, а не другий блок')
        : '';
    const requestError = scope === 'schedule' ? StaffState.editingCell?.saveError : '';
    const firstError = requestError || overlapError || validation.errors.find(error =>
        !validation.fieldErrors?.some(field => error.endsWith(field.message))) || '';
    message.hidden = !firstError;
    if (message.textContent !== firstError) message.textContent = firstError;
    actions.classList.toggle('has-validation-message', Boolean(firstError));
    return message.id;
}

function bindScheduleOverlapConversionControls(scope, summary) {
    const config = schedulePlanScopeConfig(scope);
    const breakTarget = summary?.querySelector('[data-schedule-overlap-break-target]');
    const convertButton = summary?.querySelector('[data-schedule-overlap-convert]');
    if (!convertButton) return;
    breakTarget?.addEventListener('change', () => {
        const conversion = breakTarget.closest('.sch-overlap-conversion');
        convertButton.disabled = conversion?.dataset.rateAvailable !== 'true' || !breakTarget.value;
    });
    convertButton.addEventListener('click', () => {
        const validation = validateSchedulePlan(scope);
        const breakTargetKey = breakTarget?.value || '';
        const converted = convertScheduleOverlap(scope, validation.overlapCandidate, breakTargetKey);
        if (!converted) {
            updateSchedulePlanSummary(scope);
            return;
        }
        const candidate = validation.overlapCandidate;
        const primaryProfessionKey = validation.primaryProfessionKey || converted[0]?.professionKey || '';
        renderSchedulePlanEditor(scope, converted, {
            primaryProfessionKey,
            activeIndex: Math.max(0, Math.min(candidate?.baseIndex || 0, converted.length - 1))
        });
        const list = document.getElementById(config.listId);
        const paidCard = Array.from(list?.querySelectorAll('.sch-segment-card') || [])
            .find(item => item.querySelector('[data-segment-field="paid-profession"]')?.value);
        if (scope === 'schedule' && paidCard) paidCard.open = true;
        paidCard?.querySelector('[data-segment-field="paid-profession"]')?.focus();
    });
}

function updateSchedulePlanSummary(scope, options) {
    if (scope === 'schedule' && StaffState.editingCell?.dayPay) updateScheduleDayPayPreviews();
    const config = schedulePlanScopeConfig(scope);
    const summary = document.getElementById(config.summaryId);
    const validation = validateSchedulePlan(scope, options);
    if (summary) {
        const metrics = validation.metrics;
        const summaryErrors = validation.errors.filter(error => !validation.fieldErrors.some(field => error.endsWith(field.message)));
        const envelope = metrics.envelopeStart && metrics.envelopeEnd
            ? `${metrics.envelopeStart}–${metrics.envelopeEnd}`
            : '—';
        const hasOverlap = validation.overlapIndexes.length > 0;
        const recoveryReadOnly = isScheduleRecoveryReadOnly(scope);
        const paidRoleHours = hasOverlap || recoveryReadOnly
            ? '—'
            : formatScheduleMinutes(metrics.paidRoleMinutes);
        summary.classList.toggle('has-error', !validation.valid);
        // Г10: the day numbers sit under «Детальніше»; warnings and actions below stay visible.
        // The «Детальніше» element is kept across updates: re-creating it while a field loses focus
        // would swallow the click that was meant to open it.
        const metricsHtml = `
                <span><b>${escapeHtml(envelope)}</b> Період дня</span>
                <span><b>${escapeHtml(formatScheduleMinutes(metrics.physicalMinutes))}</b> Фізичний час</span>
                <span class="${hasOverlap || recoveryReadOnly ? 'is-unavailable' : ''}">
                    <b>${escapeHtml(paidRoleHours)}</b>
                    Оплачувані роль-години
                    ${recoveryReadOnly ? '<small>Дані оплати недоступні в режимі перегляду</small>' : (hasOverlap ? '<small>після нормалізації</small>' : '')}
                </span>
                <span><b>${metrics.roleCount}</b> Ролей</span>
`;
        const restHtml = `
            ${summaryErrors.length ? `<ul>${summaryErrors.map(error => `<li>${escapeHtml(error)}</li>`).join('')}</ul>` : ''}
            ${!recoveryReadOnly && validation.overlapCandidate ? (() => {
                const candidate = validation.overlapCandidate;
                const rateInfo = schedulePaidRoleRate(scope, candidate.professionKey);
                const needsBreakChoice = Number(candidate.breakMinutes || 0) > 0;
                const disabled = !rateInfo.available || needsBreakChoice;
                const reason = !rateInfo.available ? rateInfo.reason : '';
                const breakChoiceId = `${scope}-overlap-break-target`;
                const breakChoice = needsBreakChoice
                    ? `<label for="${escapeHtml(breakChoiceId)}">Куди перенести перерву ${Number(candidate.breakMinutes)} хв</label>
                        <select id="${escapeHtml(breakChoiceId)}" data-schedule-overlap-break-target>
                            <option value="">Оберіть нормалізований сегмент</option>
                            ${(candidate.breakTargets || []).map(option =>
                                `<option value="${escapeHtml(option.key)}">${escapeHtml(option.label)}</option>`).join('')}
                        </select>
                        <span>Перерва не буде розподілена автоматично: вибір застосовується лише після натискання кнопки конвертації.</span>`
                    : '';
                return `<div class="sch-overlap-conversion" data-rate-available="${rateInfo.available ? 'true' : 'false'}">
                    ${breakChoice}
                    <button type="button" class="btn-page-secondary" data-schedule-overlap-convert ${disabled ? 'disabled' : ''}>
                        Перетворити на одночасні ролі
                    </button>
                    ${reason
                        ? `<span>${escapeHtml(reason)}</span>`
                        : `<span>${candidate.kind === 'partial' ? 'Частковий перетин' : 'Вкладений інтервал'} · ${escapeHtml(professionLabel(candidate.professionKey))}: ${escapeHtml(candidate.start)}–${escapeHtml(candidate.end)} · ліміт v1: одна paid additional role.</span>`}
                </div>`;
            })() : (validation.overlapConversionBlocker
                ? `<div class="sch-overlap-conversion is-blocked" data-schedule-overlap-blocker role="note">
                    <strong>Автоматична конвертація недоступна</strong>
                    <span>${escapeHtml(validation.overlapConversionBlocker)}</span>
                </div>`
                : '')}`;
        let numbers = summary.querySelector(':scope > [data-plan-numbers]');
        let rest = summary.querySelector(':scope > [data-plan-rest]');
        if (!numbers || !rest) {
            summary.innerHTML = `<details class="sch-plan-summary-numbers" data-plan-numbers><summary></summary><div class="sch-plan-summary-metrics"></div></details><div class="sch-plan-summary-rest" data-plan-rest></div>`;
            numbers = summary.querySelector(':scope > [data-plan-numbers]');
            rest = summary.querySelector(':scope > [data-plan-rest]');
        }
        numbers.querySelector(':scope > summary').textContent = `Детальніше · ${formatScheduleMinutes(metrics.physicalMinutes)}`;
        numbers.querySelector(':scope > .sch-plan-summary-metrics').innerHTML = metricsHtml;
        rest.innerHTML = restHtml;
        bindScheduleOverlapConversionControls(scope, summary);
    }
    applySchedulePlanFieldErrors(scope, validation.fieldErrors);
    if (scope === 'schedule') {
        updateSchedulePeriodLabels(validation.sourceSegments);
        const primaryError = validation.errors.some(error => error.includes('Основна роль дня'));
        const settings = document.getElementById('schDaySettings');
        // One role on the day: the separate «Основна професія дня» list is redundant.
        const roleCount = new Set(validation.sourceSegments.map(segment => segment.professionKey).filter(Boolean)).size;
        if (settings) settings.hidden = !schedulePlanIsWorkingStatus(document.getElementById('schStatus')?.value)
            || (roleCount < 2 && !primaryError);
        const more = document.getElementById('schPlanMore');
        if (more && primaryError) more.open = true;
        updateScheduleModalContext();
        const list = document.getElementById('schSegmentsList');
        const expanded = list?.querySelector('.sch-segment-card[open]');
        const invalid = (expanded || list)?.querySelector('[data-segment-field][aria-invalid="true"]');
        if (invalid) {
            const card = invalid.closest('.sch-segment-card');
            if (card) card.open = true;
            const group = invalid.closest('.sch-paid-role-editor');
            if (group) group.open = true;
        }
    }
    updateSchedulePaidRolePreviews(scope);
    const saveButton = document.getElementById(config.saveButtonId);
    if (saveButton) {
        if (scope === 'schedule') syncScheduleSaveVisibility();
        const pending = scope === 'schedule'
            ? Boolean(StaffState.editingCell?.mutationPending || StaffState.editingCell?.shiftPreferencesLoading)
            : _staffFillMutationPending;
        const readOnly = scope === 'schedule' && !canManageStaffScheduleRecord();
        saveButton.disabled = pending || readOnly || !validation.valid;
    }
    const validationMessageId = updateScheduleSaveValidation(scope, validation);
    applySchedulePlanOverlapState(scope, validation.overlapIndexes, validationMessageId);
    return validation;
}

function renderSchedulePlanEditor(scope, rawSegments = [], options = {}) {
    const config = schedulePlanScopeConfig(scope);
    const list = document.getElementById(config.listId);
    if (!list) return;
    const status = document.getElementById(config.statusId)?.value || 'working';
    let segments = (Array.isArray(rawSegments) ? rawSegments : [])
        .map(segment => normalizeScheduleSegmentForUi(segment, '', { scope, date: options.date, keepEmptyTimes: scope === 'schedule' }));
    if (schedulePlanIsWorkingStatus(status) && !segments.length) {
        segments = [createSchedulePlanSegment(scope, { date: options.date })];
    }
    const activeIndex = Math.min(Math.max(0, Number(options.activeIndex ?? list.dataset.activeSegmentIndex ?? 0)), Math.max(0, segments.length - 1));
    const expandedKey = list.querySelector('.sch-segment-card[open]')?.dataset.segmentKey;
    // A re-render must not collapse «Більше» that the user opened in a block.
    const moreOpenKeys = new Set([...list.querySelectorAll('.sch-segment-card')]
        .filter(card => card.querySelector('[data-segment-more]')?.open).map(card => card.dataset.segmentKey));
    list.dataset.activeSegmentIndex = String(activeIndex);
    list.innerHTML = segments.map((segment, index) => renderSchedulePlanSegmentCard(scope, segment, index, segments.length)).join('');
    list.querySelectorAll('.sch-segment-card').forEach(card => {
        const more = card.querySelector('[data-segment-more]');
        if (more && moreOpenKeys.has(card.dataset.segmentKey)) more.open = true;
    });
    const activeCard = list.querySelector(`[data-segment-index="${activeIndex}"]`);
    activeCard?.classList.add('is-active');
    if (scope === 'schedule') {
        const expand = options.expand ?? (options.activeIndex !== undefined || segments[activeIndex]?.clientKey === expandedKey);
        if (activeCard) activeCard.open = expand;
        renderSchedulePendingCancellations(list);
    }
    updateSchedulePlanPrimaryOptions(scope, options.primaryProfessionKey);
    updateSchedulePlanSummary(scope);
    if (scope === 'schedule') {
        void refreshScheduleDayPay(scope);
        void refreshScheduleFreelanceEstimates(list);
    }
}

async function refreshScheduleFreelanceEstimates(list) {
    const nodes = [...list.querySelectorAll('[data-freelance-estimate]')];
    if (!nodes.length || !StaffState.editingCell || !scheduleCanViewPayrollAmounts()) return;
    const { staffId, date } = StaffState.editingCell;
    const day = new URLSearchParams({ staffId, date, businessContext: 'event_genix' });
    const update = message => nodes.forEach(node => {
        if (node.isConnected) node.textContent = message;
    });
    update('Завантаження умов…');
    try {
        const res = await apiFetchWithAuthRetry(`/api/payroll/freelance/day?${day}`, { headers: getAuthHeaders(false) });
        if (!res?.ok) {
            update('Умови оплати недоступні.');
            return;
        }
        const data = await res.json();
        const segments = data.data?.[0]?.segments || [];
        nodes.forEach(node => {
            if (!node.isConnected) return;
            const block = segments.find(item => Number(item.id) === Number(node.dataset.freelanceEstimate));
            if (!block?.rate) {
                node.textContent = Number(node.dataset.freelanceEstimate)
                    ? 'Не погоджено оплату' : 'Умови застосуються після збереження.';
                return;
            }
            const unit = block.rateUnit === 'hour' ? 'за годину' : 'за вихід';
            node.textContent = `${block.rate} грн ${unit}`
                + (Number.isInteger(block.estimatedAmount) ? ` · орієнтовно ${block.estimatedAmount} грн` : '');
        });
    } catch {
        update('Не вдалося завантажити умови.');
    }
}

function getActiveScheduleSegmentCard() {
    const list = document.getElementById('schSegmentsList');
    const activeIndex = Number(list?.dataset.activeSegmentIndex || 0);
    const card = list?.querySelector(`[data-segment-index="${activeIndex}"]`) || list?.querySelector('.sch-segment-card');
    if (card) return card;
    return {
        querySelector(selector) {
            if (selector.includes('profession')) return document.getElementById('schProfession');
            if (selector.includes('start')) return document.getElementById('schStart');
            if (selector.includes('end')) return document.getElementById('schEnd');
            return null;
        }
    };
}

function handleSchedulePlanProfessionChange() {
    const editing = StaffState.editingCell;
    if (!editing) return;
    const cachedPreferences = StaffState.shiftPreferences[Number(editing.staffId)];
    const preferences = Array.isArray(cachedPreferences) ? cachedPreferences : [];
    renderScheduleShiftPreferencePanel(preferences, { autoApply: 'force' });
    if (!Array.isArray(cachedPreferences)) {
        loadScheduleShiftPreferences(editing.staffId, { force: true, autoApply: 'force' });
    }
}

function createSchedulePlanAppendedShift(segments, options) {
    const segment = createSchedulePlanSegment('schedule', options);
    if (segments.length) {
        const last = segments.reduce((latest, item) => {
            const end = scheduleSegmentAbsoluteBounds(item)?.end || 0;
            return end > latest.end ? { end, time: item.shiftEnd } : latest;
        }, { end: 0, time: '' });
        segment.shiftStart = last.end < 1440 ? last.time : '';
        segment.shiftEnd = '';
    }
    return segment;
}

function addScheduleDayPeriod() {
    const session = StaffState.editingCell;
    if (!scheduleModalSessionIsCurrent(session) || session.reserveStaff
        || !canManageStaffScheduleRecord(session.staffId) || session.mutationPending) return;
    const status = document.getElementById('schStatus');
    const segments = schedulePlanIsWorkingStatus(status.value) ? readSchedulePlanSegments('schedule') : [];
    if (segments.length >= STAFF_SCHEDULE_MAX_SEGMENTS) {
        showNotification(`Максимум ${STAFF_SCHEDULE_MAX_SEGMENTS} блоків на день`, 'error');
        return;
    }
    const professionKey = session.sectionProfessionKey || document.getElementById('schPrimaryProfession').value;
    const segment = createSchedulePlanAppendedShift(segments, { professionKey, date: session.date });
    segments.push(segment);
    if (!schedulePlanIsWorkingStatus(status.value)) status.value = 'working';
    renderSchedulePlanEditor('schedule', segments, { activeIndex: segments.length - 1 });
    toggleTimeFields();
    const field = segment.shiftStart && !segment.shiftEnd ? 'end' : 'start';
    document.querySelector(`#schSegmentsList .is-active [data-segment-field="${field}"]`)?.focus();
}

async function cancelScheduleFreelanceSegment(segment, primaryProfessionKey) {
    const session = StaffState.editingCell;
    if (!session || !canManageStaffScheduleRecord(session.staffId) || session.mutationPending || session.freelanceCancellationUnknown) return;
    const initialState = getStaffScheduleState();
    const saveImmediately = initialState === _staffScheduleInitialState
        && !session.cancelFreelanceSegmentIds.size && !hasScheduleDayPayDraft(session);
    const person = session.reserveStaff || scheduleStaffById(session.staffId);
    const saveHint = saveImmediately ? '' : '\nСкасування набуде чинності після «Зберегти план».';
    const confirmed = await confirmModal(
        `Скасувати фріланс-зміну?\n${scheduleStaffDisplayName(person || {})}\n${scheduleShiftDateTimeLabel(segment, session.date)}${saveHint}`,
        {
            type: 'danger',
            okText: saveImmediately ? 'Скасувати зміну' : 'Позначити для скасування',
            cancelText: 'Залишити зміну',
            initialFocus: '.confirm-cancel'
        }
    );
    if (!confirmed || !scheduleModalSessionIsCurrent(session) || session.mutationPending
        || session.freelanceCancellationUnknown || !canManageStaffScheduleRecord(session.staffId)) return;
    const submit = saveImmediately && getStaffScheduleState() === initialState
        && !session.cancelFreelanceSegmentIds.size && !hasScheduleDayPayDraft(session);
    const segments = readSchedulePlanSegments('schedule');
    const index = segments.findIndex(item => String(item.id) === String(segment.id));
    if (index < 0) return;
    const id = String(segment.id);
    const status = document.getElementById('schStatus');
    session.cancelFreelanceSegmentIds.add(id);
    session.freelanceCancellationDraft.set(id, {
        segment: segments[index], index, before: segments[index + 1]?.clientKey
    });
    segments.splice(index, 1);
    if (!segments.length) {
        session.statusBeforeFreelanceCancellation = status.value;
        status.value = 'dayoff';
    }
    renderSchedulePlanEditor('schedule', segments, { primaryProfessionKey, activeIndex: index, expand: false });
    toggleTimeFields();
    document.querySelector(`[data-restore-freelance="${id}"]`)?.focus();
    if (submit) await handleSave();
}

function renderSchedulePendingCancellations(list) {
    const session = StaffState.editingCell;
    if (!session?.freelanceCancellationDraft.size) return;
    const rows = [...list.children];
    for (const [id, draft] of [...session.freelanceCancellationDraft].reverse()) {
        const range = schedulePeriodTitle(draft.segment, schedulePeriodDates(draft.segment, session.date));
        const row = document.createElement('div');
        row.className = 'sch-pending-cancellation';
        row.dataset.segmentKey = draft.segment.clientKey;
        row.innerHTML = `<strong>${escapeHtml(range)}</strong>
            <div>${escapeHtml(professionLabel(draft.segment.professionKey))} · Фріланс</div>
            <p>Щоб скасувати цю зміну, натисніть «Зберегти план».</p>
            <button type="button" class="btn-page-secondary" data-restore-freelance="${escapeHtml(id)}">Повернути зміну</button>`;
        const next = rows.findIndex(item => item.dataset.segmentKey === draft.before);
        rows.splice(next < 0 ? draft.index : next, 0, row);
    }
    rows.forEach(row => list.append(row));
}

function restoreStagedFreelanceBlocks(session, onlyId) {
    const status = document.getElementById('schStatus');
    const statusToRestore = status.value === 'dayoff' ? session.statusBeforeFreelanceCancellation : null;
    const segments = statusToRestore ? [] : readSchedulePlanSegments('schedule');
    const primaryProfessionKey = document.getElementById('schPrimaryProfession')?.value;
    const original = scheduleEntrySegmentsForUi(session.entry);
    const restoredIds = [];
    for (const id of [...session.cancelFreelanceSegmentIds].reverse()) {
        if (onlyId && id !== onlyId) continue;
        const originalIndex = original.findIndex(segment => String(segment.id) === id);
        const saved = session.freelanceCancellationDraft.get(id)
            || (originalIndex < 0 ? null : { segment: original[originalIndex], index: originalIndex });
        if (!saved) continue;
        const next = saved.before ? segments.findIndex(segment => segment.clientKey === saved.before) : -1;
        segments.splice(next < 0 ? saved.index : next, 0, saved.segment);
        restoredIds.unshift(id);
        session.freelanceCancellationDraft.delete(id);
        session.cancelFreelanceSegmentIds.delete(id);
    }
    if (statusToRestore) status.value = statusToRestore;
    session.statusBeforeFreelanceCancellation = null;
    renderSchedulePlanEditor('schedule', segments, { primaryProfessionKey });
    toggleTimeFields();
    const summaries = restoredIds.map(id => document.querySelector(`#schSegmentsList [data-segment-id="${id}"] > summary`)).filter(Boolean);
    if (onlyId) summaries[0]?.focus();
    return summaries;
}

function bindSchedulePlanEditor(scope) {
    const config = schedulePlanScopeConfig(scope);
    const editor = document.getElementById(config.editorId);
    if (!editor || editor.dataset.segmentEditorBound === 'true') return;
    const list = document.getElementById(config.listId);
    if (scope === 'schedule') document.getElementById(config.addButtonId).addEventListener('click', addScheduleDayPeriod);
    if (scope === 'schedule' && !('name' in document.createElement('details'))) {
        list.addEventListener('toggle', event => {
            if (event.target.parentElement !== list || !event.target.open) return;
            for (const card of list.querySelectorAll(':scope > details[open]')) {
                if (card !== event.target) card.open = false;
            }
        }, true);
    }
    const rerender = (segments, options = {}) => renderSchedulePlanEditor(scope, segments, options);
    editor.addEventListener('focusin', event => {
        const card = event.target.closest?.('.sch-segment-card');
        if (!card || !list?.contains(card)) return;
        list.dataset.activeSegmentIndex = card.dataset.segmentIndex || '0';
        list.querySelectorAll('.sch-segment-card').forEach(item => item.classList.toggle('is-active', item === card));
        if (scope === 'schedule' && event.target.matches('[data-segment-field="profession"]')) {
            const preferences = StaffState.shiftPreferences[Number(StaffState.editingCell?.staffId)] || [];
            renderScheduleShiftPreferencePanel(preferences);
        }
    });
    editor.addEventListener('input', event => {
        if (event.target.matches('[data-day-pay-field]')) { if (event.target.dataset.dayPayField !== 'choice') changeScheduleDayPayField(event.target); return; }
        if (!event.target.matches('[data-segment-field]')) return;
        updateSchedulePlanPrimaryOptions(scope);
        updateSchedulePlanSummary(scope);
    });
    editor.addEventListener('change', event => {
        if (event.target.matches('[data-day-pay-field]')) { changeScheduleDayPayField(event.target); return; }
        if (!event.target.matches('[data-segment-field]')) return;
        if (event.target.hasAttribute('data-plan-time')) {
            const time = normalizeSchedulePlanTimeInput(event.target);
            if (time) event.target.value = time;
        }
        const card = event.target.closest('.sch-segment-card');
        if (card && list) list.dataset.activeSegmentIndex = card.dataset.segmentIndex || '0';
        if (card && event.target.matches('[data-segment-field="paid-start"], [data-segment-field="paid-end"]')) {
            card.dataset.paidPeriodChoice = '';
        }
        if (card && event.target.matches('[data-segment-field="start"], [data-segment-field="end"], [data-segment-field="paid-break-period"], [data-segment-field="break"]')) {
            const choice = card.dataset.paidPeriodChoice;
            if (choice) {
                applySchedulePaidPeriod(card, choice, card.querySelector('[data-segment-field="paid-break-period"]').value);
            }
        }
        if (event.target.matches('[data-segment-field="paid-profession"]')) {
            const paidStart = card?.querySelector('[data-segment-field="paid-start"]');
            if (event.target.value && paidStart?.disabled) {
                paidStart.value = card.querySelector('[data-segment-field="start"]').value;
                card.querySelector('[data-segment-field="paid-end"]').value = card.querySelector('[data-segment-field="end"]').value;
                card.dataset.paidPeriodChoice = 'full';
            }
            const primaryValue = document.getElementById(config.primaryId)?.value || '';
            const activeIndex = Number(card?.dataset.segmentIndex || 0);
            const segments = readSchedulePlanSegments(scope);
            rerender(segments, { primaryProfessionKey: primaryValue, activeIndex });
            const nextCard = list?.querySelector(`[data-segment-index="${activeIndex}"]`);
            const disclosure = nextCard?.querySelector('details.sch-paid-role-editor');
            if (disclosure) disclosure.open = true;
            const paidProfession = nextCard?.querySelector('[data-segment-field="paid-profession"]')?.value;
            const focusTarget = paidProfession
                ? nextCard?.querySelector('[data-segment-field="paid-start"]')
                : nextCard?.querySelector('[data-segment-field="paid-profession"]');
            // In the schedule an empty paid role has no editor: a new combination starts in the small window.
            (disclosure?.hidden ? nextCard.querySelector('[data-segment-more] > summary') : focusTarget)?.focus();
            return;
        }
        if (event.target.matches('[data-segment-field="profession"]')) {
            const primaryValue = document.getElementById(config.primaryId)?.value || '';
            const segments = readSchedulePlanSegments(scope).map(segment => ({
                ...segment,
                additionalRoles: (segment.additionalRoles || [])
                    .filter(role => role.professionKey !== segment.professionKey),
                additionalProfessionKeys: segment.additionalProfessionKeys.filter(key => key !== segment.professionKey)
            }));
            rerender(segments, { primaryProfessionKey: primaryValue, activeIndex: Number(card?.dataset.segmentIndex || 0) });
            if (scope === 'schedule') handleSchedulePlanProfessionChange();
            return;
        }
        updateSchedulePlanPrimaryOptions(scope);
        updateSchedulePlanSummary(scope);
    });
    editor.addEventListener('click', event => {
        const restore = event.target.closest('[data-restore-freelance]');
        if (restore) {
            const session = StaffState.editingCell;
            if (session && !session.mutationPending && !session.freelanceCancellationUnknown
                && canManageStaffScheduleRecord(session.staffId)) {
                restoreStagedFreelanceBlocks(session, restore.dataset.restoreFreelance);
            }
            return;
        }
        const limit = event.target.closest('[data-paid-end-limit]');
        if (limit && !limit.hidden && !isScheduleRecoveryReadOnly(scope)) {
            const end = limit.closest('.sch-segment-card').querySelector('[data-segment-field="paid-end"]');
            end.value = limit.dataset.paidEndLimit;
            end.dispatchEvent(new Event('change', { bubbles: true }));
            end.focus();
            return;
        }
        const preset = event.target.closest('[data-paid-period]');
        if (preset && !isScheduleRecoveryReadOnly(scope)) {
            const card = preset.closest('.sch-segment-card');
            if (applySchedulePaidPeriod(card, preset.dataset.paidPeriod)) {
                card.querySelector('[data-segment-field="paid-break-period"]').value = '';
                updateSchedulePlanSummary(scope);
            }
            return;
        }
        const panel = event.target.closest('[data-day-pay-panel]');
        if (panel && event.target.closest('[data-day-pay-save]')) { void saveScheduleDayPay(panel); return; }
        if (panel && event.target.closest('[data-day-pay-retry]')) { void refreshScheduleDayPay('schedule',true); return; }
        if (panel && event.target.closest('[data-day-pay-cancel]')) {
            const entry = scheduleDayPayEntry(panel.dataset.payProfession,panel.dataset.payPurpose);
            if (entry) { entry.draft = null; entry.message = ''; } renderScheduleDayPayPanels(); return;
        }
        const conditions = event.target.closest('[data-schedule-pay-conditions]');
        if (conditions && scope === 'schedule' && StaffState.canManageSchedule) {
            event.preventDefault();
            navigateSchedulePayConditions(conditions);
            return;
        }
        if (event.target.closest('[data-schedule-rates-retry]')) {
            event.preventDefault();
            void refreshScheduleProfessionRates(scope);
            return;
        }
        const addButton = event.target.closest(`#${config.addButtonId}`);
        if (addButton) {
            const segments = readSchedulePlanSegments(scope);
            if (segments.length >= STAFF_SCHEDULE_MAX_SEGMENTS) {
                showNotification(`Максимум ${STAFF_SCHEDULE_MAX_SEGMENTS} блоків на день`, 'error');
                return;
            }
            segments.push(createSchedulePlanSegment(scope));
            rerender(segments, { activeIndex: segments.length - 1 });
            document.getElementById(schedulePlanFieldId(scope, 'profession', segments.length - 1, segments[segments.length - 1].clientKey))?.focus();
            return;
        }
        const actionButton = event.target.closest('[data-segment-action]');
        if (!actionButton) return;
        if (actionButton.dataset.segmentAction === 'transfer') { void handleReplaceSchedule(event); return; }
        const card = actionButton.closest('.sch-segment-card');
        const index = Number(card?.dataset.segmentIndex);
        const segments = readSchedulePlanSegments(scope);
        if (!Number.isInteger(index) || !segments[index]) return;
        const primaryProfessionKey = document.getElementById(config.primaryId)?.value || '';
        if (actionButton.dataset.segmentAction === 'cancel-freelance') {
            void cancelScheduleFreelanceSegment(segments[index], primaryProfessionKey);
            return;
        }
        if (actionButton.dataset.segmentAction === 'remove') segments.splice(index, 1);
        if (actionButton.dataset.segmentAction === 'up' && index > 0) [segments[index - 1], segments[index]] = [segments[index], segments[index - 1]];
        if (actionButton.dataset.segmentAction === 'down' && index < segments.length - 1) [segments[index + 1], segments[index]] = [segments[index], segments[index + 1]];
        const nextIndex = actionButton.dataset.segmentAction === 'up' ? index - 1
            : actionButton.dataset.segmentAction === 'down' ? index + 1
                : Math.min(index, Math.max(0, segments.length - 1));
        rerender(segments, { primaryProfessionKey, activeIndex: nextIndex });
        if (scope === 'schedule') list.querySelector(`[data-segment-index="${nextIndex}"] > summary`)?.focus();
    });
    document.getElementById(config.primaryId)?.addEventListener('change', () => updateSchedulePlanSummary(scope));
    editor.dataset.segmentEditorBound = 'true';
}

function scheduleEditingCellMatches(staffId, date, rangeKey = '') {
    const editing = StaffState.editingCell;
    const overlay = document.getElementById('schModalOverlay');
    return Boolean(
        editing
        && overlay?.classList.contains('visible')
        && Number(editing.staffId) === Number(staffId)
        && String(editing.date || '') === String(date || '')
        && (!rangeKey || editing.rangeKey === rangeKey)
    );
}

function scheduleModalSessionIsCurrent(session) {
    return Boolean(session && StaffState.editingCell === session);
}

function setScheduleModalMutationControlsDisabled(disabled) {
    ['schSaveBtn', 'schReplaceBtn', 'schClearReplacementBtn', 'schPartialReplacement', 'schShiftSubstitutionList'].forEach(id => {
        const button = document.getElementById(id);
        if (button) button.disabled = disabled;
    });
}

function beginScheduleModalMutation(session) {
    if (!scheduleModalSessionIsCurrent(session) || session.mutationPending) return false;
    session.mutationPending = true;
    const overlay = document.getElementById('schModalOverlay');
    overlay?.setAttribute?.('aria-busy', 'true');
    setScheduleModalMutationControlsDisabled(true);
    return true;
}

function finishScheduleModalMutation(session) {
    if (!session) return;
    session.mutationPending = false;
    if (!scheduleModalSessionIsCurrent(session) && StaffState.editingCell) return;
    const overlay = document.getElementById('schModalOverlay');
    overlay?.setAttribute?.('aria-busy', 'false');
    setScheduleModalMutationControlsDisabled(false);
    if (document.getElementById('schPlanSummary')) updateSchedulePlanSummary('schedule');
}

function scheduleCellFocusTarget(staffId, date, fallback = null, departmentKey = '') {
    const normalizedDepartment = normalizeScheduleDisplayGroupKey(
        departmentKey || fallback?.dataset?.scheduleDepartment || ''
    );
    const departmentSelector = normalizedDepartment
        ? `[data-schedule-department="${normalizedDepartment}"]`
        : '';
    const selector = `.sch-cell[data-staff="${Number(staffId)}"][data-date="${String(date || '')}"]${departmentSelector}`;
    const dayList = document.getElementById('scheduleDayList');
    if (dayList && !dayList.hidden) {
        const row = [...dayList.querySelectorAll('[data-day-staff]')].find(node => Number(node.dataset.dayStaff) === Number(staffId)
            && (!fallback?.dataset.daySegment || node.dataset.daySegment === fallback.dataset.daySegment));
        if (row) return row;
        if (fallback?.isConnected) return fallback;
        return dayList.querySelector('select');
    }
    return document.querySelector(selector)
        || document.querySelector(`[data-freelance-staff="${Number(staffId)}"][data-freelance-date="${String(date || '')}"]`)
        || (fallback?.isConnected ? fallback : null)
        || document.getElementById('scheduleStaffSearch')
        || document.getElementById('scheduleWrapper');
}

const SCHEDULE_SHIFT_PREFERENCE_DAY_LABELS = {
    weekday: 'ПН-ПТ',
    weekend: 'СБ-НД'
};
const SCHEDULE_SHIFT_PREFERENCE_DAY_TYPES = ['weekday', 'weekend'];
const SCHEDULE_SHIFT_PREFERENCE_DEFAULTS = Object.freeze({
    default: Object.freeze({
        weekday: Object.freeze({ startTime: '11:00', endTime: '20:00' }),
        weekend: Object.freeze({ startTime: '09:00', endTime: '20:00' })
    }),
    animator: Object.freeze({
        weekday: Object.freeze({ startTime: '12:00', endTime: '20:00' }),
        weekend: Object.freeze({ startTime: '10:00', endTime: '20:00' })
    }),
    instructor: Object.freeze({
        weekday: Object.freeze({ startTime: '11:00', endTime: '20:00' }),
        weekend: Object.freeze({ startTime: '09:00', endTime: '20:00' })
    }),
    trampoline_instructor: Object.freeze({
        weekday: Object.freeze({ startTime: '11:00', endTime: '20:00' }),
        weekend: Object.freeze({ startTime: '09:00', endTime: '20:00' })
    }),
    senior_instructor: Object.freeze({
        weekday: Object.freeze({ startTime: '11:00', endTime: '20:00' }),
        weekend: Object.freeze({ startTime: '09:00', endTime: '20:00' })
    })
});

// Г24: an unfilled cell from today on shows the person's typical plan pale. It is the same source attendance
// reads for a day without a shift (the primary profession's shift preference); nothing is saved until a tap confirms.
function scheduleTypicalPlanForCell(staffId, date, professionKey = '') {
    const plan = StaffState.typicalPlans?.[staffId] || StaffState.typicalPlans?.[String(staffId)];
    if (!plan || !date || date < todayStr()) return null;
    if (professionKey && plan.professionKey && plan.professionKey !== professionKey) return null;
    const range = plan[scheduleShiftPreferenceDayType(date)];
    return range?.startTime && range?.endTime ? range : null;
}

function scheduleShiftPreferenceDayType(date) {
    const parsed = new Date(`${date}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) return 'weekday';
    const day = parsed.getDay();
    return day === 0 || day === 6 ? 'weekend' : 'weekday';
}

function normalizeScheduleShiftPreferenceTime(value) {
    const raw = String(value || '').trim();
    const match = raw.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!match) return '';
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        return '';
    }
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function normalizeScheduleShiftPreference(row = {}) {
    const professionKey = normalizeProfessionKey(row.profession_key || row.professionKey);
    const dayType = String(row.day_type || row.dayType || '').trim().toLowerCase();
    const startTime = normalizeScheduleShiftPreferenceTime(row.start_time || row.startTime);
    const endTime = normalizeScheduleShiftPreferenceTime(row.end_time || row.endTime);
    if (!professionKey || !SCHEDULE_SHIFT_PREFERENCE_DAY_LABELS[dayType] || !startTime || !endTime) return null;
    if (row.is_active === false || row.isActive === false) return null;
    return {
        professionKey,
        dayType,
        startTime,
        endTime,
        source: row.source === 'fallback' ? 'fallback' : 'saved'
    };
}

function fallbackScheduleShiftPreference(professionKey, dayType) {
    const normalizedProfession = normalizeProfessionKey(professionKey);
    const normalizedDayType = SCHEDULE_SHIFT_PREFERENCE_DAY_LABELS[dayType] ? dayType : 'weekday';
    const professionDefaults = SCHEDULE_SHIFT_PREFERENCE_DEFAULTS[normalizedProfession]
        || SCHEDULE_SHIFT_PREFERENCE_DEFAULTS.default;
    const times = professionDefaults[normalizedDayType]
        || SCHEDULE_SHIFT_PREFERENCE_DEFAULTS.default[normalizedDayType]
        || SCHEDULE_SHIFT_PREFERENCE_DEFAULTS.default.weekday;
    return {
        professionKey: normalizedProfession,
        dayType: normalizedDayType,
        startTime: times.startTime,
        endTime: times.endTime,
        source: 'fallback'
    };
}

function scheduleShiftPreferencesForCurrentProfession(preferences = []) {
    const professionKey = normalizeProfessionKey(getActiveScheduleSegmentCard()?.querySelector('[data-segment-field="profession"]')?.value);
    if (!professionKey) return [];
    return scheduleShiftPreferencesForProfession(preferences, professionKey);
}

async function fetchScheduleShiftPreferences(staffId, options = {}) {
    const numericStaffId = Number(staffId);
    if (!numericStaffId) return { success: false, data: [] };
    if (!options.force && Array.isArray(StaffState.shiftPreferences[numericStaffId])) {
        return { success: true, data: StaffState.shiftPreferences[numericStaffId] };
    }
    try {
        const res = await staffApiFetch(`/api/staff/${encodeURIComponent(numericStaffId)}/shift-preferences`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success) {
            return { success: false, data: [], error: data?.error || `HTTP ${res.status}` };
        }
        return { success: true, data: Array.isArray(data.data) ? data.data : [] };
    } catch (err) {
        console.error('fetchScheduleShiftPreferences error:', err);
        return { success: false, data: [] };
    }
}

async function ensureScheduleShiftPreferencesForStaff(staffList = [], options = {}) {
    const failures = [];
    await Promise.all((Array.isArray(staffList) ? staffList : []).map(async staff => {
        const staffId = normalizeScheduleStaffId(staff?.id);
        if (!staffId) return;
        const result = await fetchScheduleShiftPreferences(staffId, { force: options.force });
        if (result?.success) {
            StaffState.shiftPreferences[staffId] = Array.isArray(result.data) ? result.data : [];
            return;
        }
        failures.push(scheduleStaffDisplayName(staff) || `ID ${staffId}`);
    }));
    return {
        success: failures.length === 0,
        failures
    };
}

function scheduleSegmentWithShiftPreference(segment = {}, preferences = [], date = '') {
    const preference = scheduleShiftPreferenceForProfessionDate(preferences, segment.professionKey, date);
    return {
        ...segment,
        shiftStart: preference.startTime || segment.shiftStart,
        shiftEnd: preference.endTime || segment.shiftEnd,
        additionalRoles: (segment.additionalRoles || []).map(role => ({ ...role })),
        additionalProfessionKeys: [...(segment.additionalProfessionKeys || [])]
    };
}

function scheduleSegmentsWithShiftPreferences(segments = [], preferences = [], date = '') {
    return (Array.isArray(segments) ? segments : [])
        .map(segment => scheduleSegmentWithShiftPreference(segment, preferences, date));
}

function applyScheduleShiftPreference(preference = {}) {
    const normalized = normalizeScheduleShiftPreference(preference);
    if (!normalized) return false;
    const status = document.getElementById('schStatus');
    if (status && !['working', 'remote'].includes(status.value)) {
        status.value = 'working';
        toggleTimeFields();
    }
    const activeCard = getActiveScheduleSegmentCard();
    const start = activeCard?.querySelector('[data-segment-field="start"]');
    const end = activeCard?.querySelector('[data-segment-field="end"]');
    if (start) start.value = normalized.startTime;
    if (end) end.value = normalized.endTime;
    setScheduleShiftPreferenceActiveDay(normalized.dayType);
    updateSchedulePlanSummary('schedule');
    return true;
}

function setScheduleShiftPreferenceActiveDay(dayType = '') {
    const activeDayType = String(dayType || '').trim().toLowerCase();
    document.querySelectorAll('#schShiftPreferencePanel .sch-shift-preference-option').forEach(button => {
        const isActive = button.dataset.shiftPrefDay === activeDayType;
        button.classList.toggle('is-recommended', isActive);
        button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
}

function applyRecommendedScheduleShiftPreference(preferences = [], mode = false, options = {}) {
    if (!mode || !StaffState.canManageSchedule) return;
    const editing = StaffState.editingCell;
    if (!editing) return;
    if (options.onlyIfState && getStaffScheduleState() !== options.onlyIfState) return;
    const current = scheduleShiftPreferencesForCurrentProfession(preferences);
    if (!current.length) return;
    if (mode === 'missing-only') {
        const entry = editing.entry || StaffState.schedule[`${editing.staffId}_${editing.date}`];
        if (entry?.shift_start || entry?.shift_end) return;
    }
    const dayType = scheduleShiftPreferenceDayType(editing.date);
    const recommended = current.find(row => row.dayType === dayType);
    if (recommended && applyScheduleShiftPreference(recommended) && options.resetInitialState) {
        _staffScheduleInitialState = getStaffScheduleState();
        syncScheduleSaveVisibility();
    }
}

function renderScheduleShiftPreferencePanel(preferences = [], options = {}) {
    const panel = document.getElementById('schShiftPreferencePanel');
    if (!panel) return;
    const status = document.getElementById('schStatus')?.value || 'working';
    if (!['working', 'remote'].includes(status)) {
        panel.hidden = true;
        panel.innerHTML = '';
        return;
    }
    const editing = StaffState.editingCell;
    const professionKey = normalizeProfessionKey(getActiveScheduleSegmentCard()?.querySelector('[data-segment-field="profession"]')?.value);
    if (!editing || !professionKey) {
        panel.hidden = true;
        panel.innerHTML = '';
        return;
    }
    const current = scheduleShiftPreferencesForCurrentProfession(preferences);
    const activeDayType = scheduleShiftPreferenceDayType(editing.date);
    const usesFallback = current.some(row => row.source === 'fallback');
    panel.hidden = false;
    if (!current.length) {
        panel.innerHTML = `
            <div class="sch-shift-preferences-head">
                <strong>Типові зміни з картки</strong>
                <span>${escapeHtml(professionLabel(professionKey))}</span>
            </div>
            <div class="sch-shift-preferences-empty">Для цієї професії немає збережених типових змін у картці співробітника.</div>
        `;
        return;
    }
    panel.innerHTML = `
        <div class="sch-shift-preferences-head">
            <strong>Типові зміни з картки</strong>
            <span>${escapeHtml(professionLabel(professionKey))} · ${usesFallback ? 'типові години професії' : 'збережено'}</span>
        </div>
        <div class="sch-shift-preference-options">
            ${current.map(row => `
                <button type="button" class="sch-shift-preference-option ${row.dayType === activeDayType ? 'is-recommended' : ''}" data-shift-pref-day="${escapeHtml(row.dayType)}" data-shift-pref-start="${escapeHtml(row.startTime)}" data-shift-pref-end="${escapeHtml(row.endTime)}" data-shift-pref-source="${escapeHtml(row.source)}" aria-pressed="${row.dayType === activeDayType ? 'true' : 'false'}" ${StaffState.canManageSchedule ? '' : 'disabled'}>
                    <strong>${escapeHtml(SCHEDULE_SHIFT_PREFERENCE_DAY_LABELS[row.dayType] || row.dayType)}</strong>
                    <span>${escapeHtml(row.startTime)}-${escapeHtml(row.endTime)}</span>
                    <small>${row.source === 'fallback' ? 'Типова' : 'Збережено'}</small>
                </button>
            `).join('')}
        </div>
    `;
    applyRecommendedScheduleShiftPreference(preferences, options.autoApply, options);
}

function renderScheduleShiftPreferenceLoading() {
    const panel = document.getElementById('schShiftPreferencePanel');
    if (!panel) return;
    panel.hidden = false;
    panel.innerHTML = `
        <div class="sch-shift-preferences-head">
            <strong>Типові зміни з картки</strong>
            <span>Завантажуються...</span>
        </div>
    `;
}

async function loadScheduleShiftPreferences(staffId, options = {}) {
    const numericStaffId = Number(staffId);
    const requestedEditing = StaffState.editingCell;
    const requestedDate = String(requestedEditing?.date || '');
    const requestedRangeKey = requestedEditing?.rangeKey || '';
    const seq = ++StaffState.shiftPreferencesLoadSeq;
    if (requestedEditing) {
        requestedEditing.shiftPreferencesLoading = true;
        requestedEditing.shiftPreferencesLoadFailed = false;
        updateSchedulePlanSummary('schedule');
    }
    renderScheduleShiftPreferenceLoading();
    const result = await fetchScheduleShiftPreferences(numericStaffId, { force: options.force });
    if (seq !== StaffState.shiftPreferencesLoadSeq
        || !scheduleEditingCellMatches(numericStaffId, requestedDate, requestedRangeKey)) return result;
    if (!result?.success) {
        if (requestedEditing) {
            requestedEditing.shiftPreferencesLoading = false;
            requestedEditing.shiftPreferencesLoadFailed = true;
            updateSchedulePlanSummary('schedule');
        }
        renderScheduleShiftPreferencePanel([], {
            autoApply: options.autoApply,
            onlyIfState: options.onlyIfState,
            resetInitialState: options.resetInitialState
        });
        return result;
    }
    StaffState.shiftPreferences[numericStaffId] = result.data;
    if (requestedEditing) {
        requestedEditing.shiftPreferencesLoading = false;
        requestedEditing.shiftPreferencesLoadFailed = false;
    }
    renderScheduleShiftPreferencePanel(result.data || [], {
        autoApply: options.autoApply,
        onlyIfState: options.onlyIfState,
        resetInitialState: options.resetInitialState
    });
    updateSchedulePlanSummary('schedule');
    return result;
}

function hasScheduleDayPayDraft(session) {
    return [...(session?.dayPay?.entries.values() || [])]
        .some(entry => entry.draft?.choice && entry.draft.choice !== 'current');
}

function getStaffScheduleState() {
    const fields = ['schStatus', 'schPrimaryProfession', 'schNote'].map(id => {
        const el = document.getElementById(id);
        return el ? String(el.value || '') : '';
    }).join('|');
    return `${fields}|segments:${JSON.stringify(readSchedulePlanSegments('schedule'))}`;
}

function syncScheduleSaveVisibility() {
    const session = StaffState.editingCell;
    const save = document.getElementById('schSaveBtn');
    if (!session || !save) return;
    const clean = getStaffScheduleState() === _staffScheduleInitialState;
    save.hidden = !canManageStaffScheduleRecord(session.staffId)
        || (Boolean(session.entry) && clean && !session.cancelFreelanceSegmentIds.size && !session.freelanceCancellationUnknown);
}

function getStaffFillState() {
    const dayState = Array.from(document.querySelectorAll('#fillDaysRow input[type=checkbox]')).map(cb => cb.checked ? '1' : '0').join('');
    const fields = ['fillStaffSelect', 'fillStatus', 'fillPrimaryProfession', 'fillNote'].map(id => {
        const el = document.getElementById(id);
        return el ? String(el.value || '') : '';
    }).join('|');
    return `${fields}|segments:${JSON.stringify(readSchedulePlanSegments('fill'))}|days:${dayState}`;
}

function scheduleEntryPlanUpdatedAt(entry = null) {
    return entry?.planUpdatedAt
        || entry?.plan_updated_at
        || entry?.hrShiftUpdatedAt
        || entry?.hr_shift_updated_at
        || null;
}

function openEditModal(staffId, date, options = {}) {
    if (_staffScheduleClosePromise || StaffState.editingCell?.mutationPending) return;
    if (!scheduleRangeDataReady()) return;
    const reserveStaff = options.reserveStaff || null;
    const emp = reserveStaff || scheduleStaffById(staffId);
    if (!emp) return;
    if (StaffState.canManageSchedule && !reserveStaff && !isScheduleableStaffForUi(emp, date)) {
        showNotification(scheduleableStaffErrorMessage({ code: 'STAFF_NOT_SCHEDULEABLE' }), 'error');
        return;
    }

    const entry = (reserveStaff ? StaffState.freelanceReserveSchedule : StaffState.schedule)[`${staffId}_${date}`];
    const sectionDepartment = normalizeScheduleDisplayGroupKey(options.department || '');
    const sectionProfessionKey = normalizeProfessionKey(options.professionKey);
    StaffState.editingCell = {
        staffId,
        date,
        entry,
        reserveStaff,
        sectionDepartment,
        sectionProfessionKey,
        rangeKey: scheduleCommittedRangeKey(),
        sessionId: ++StaffState.scheduleModalSessionSeq,
        mutationPending: false,
        shiftPreferencesLoading: StaffState.canManageSchedule
            && !Array.isArray(StaffState.shiftPreferences[staffId])
            && !entry?.shift_start
            && !entry?.shift_end,
        shiftPreferencesLoadFailed: false,
        planUpdatedAt: scheduleEntryPlanUpdatedAt(entry),
        cancelFreelanceSegmentIds: new Set(),
        freelanceCancellationDraft: new Map(),
        statusBeforeFreelanceCancellation: null,
        staleConflict: null
    };

    const canEdit = scheduleDayPlanCanEdit(staffId, date);
    document.getElementById('schModalTitle').textContent = `${canEdit ? 'План дня' : 'Перегляд плану'} · ${emp.name}`;

    document.getElementById('schStatus').value = entry?.status || 'working';
    document.getElementById('schNote').value = entry?.note || '';
    const more = document.getElementById('schPlanMore');
    if (more) more.open = false;
    const selectedProfessionKey = normalizeProfessionKey(
        entry?.primary_profession_key || entry?.primaryProfessionKey || entry?.profession_key || sectionProfessionKey || emp.role_type
    );
    const segments = scheduleEntrySegmentsForUi(entry, selectedProfessionKey);
    const selectedId = options.selectedSegmentId ?? options.freelanceSegmentId;
    const activeIndex = segments.findIndex(segment => selectedId > 0 && Number(segment.id) === Number(selectedId));
    if (activeIndex >= 0) {
        const segment = segments[activeIndex];
        const attendance = scheduleAttendanceDetails(entry, scheduleAttendanceRecord(staffId, date), date);
        document.getElementById('schModalTitle').textContent =
            `${segment.workMode === 'freelance' ? 'Фріланс' : 'Зміна'} · ${emp.name} · ${scheduleSegmentTimeLabel(segment)} · ${attendance.label || 'Заплановано'}`;
    }
    renderSchedulePlanEditor('schedule', segments, {
        primaryProfessionKey: selectedProfessionKey,
        activeIndex: Math.max(0, activeIndex),
        expand: activeIndex >= 0 || !segments.length
    });

    const isReplacement = isReplacementEntry(entry);
    const canReplace = !reserveStaff && canManageStaffScheduleRecord(staffId)
        && entry?.id
        && ['working', 'remote'].includes(entry.status)
        && entry.shift_start
        && entry.shift_end;
    const partialReplacement = document.getElementById('schPartialReplacement');
    if (partialReplacement) {
        partialReplacement.hidden = !canReplace || !window.StaffSubstitution?.canPlanShift?.()
            || !scheduleEntrySegmentsForUi(entry).some(segment => segment.workMode !== 'freelance');
        partialReplacement.onclick = () => window.StaffSubstitution.open({
            sourceType: 'hr_shift', slotKey: 'partial', originalStaffId: staffId, workDate: date,
            professionKey: selectedProfessionKey
        });
    }
    const shiftJournal = document.getElementById('schShiftSubstitutionList');
    if (shiftJournal) {
        shiftJournal.hidden = !entry?.id || !window.StaffSubstitution?.available?.();
        shiftJournal.onclick = () => window.StaffSubstitution.workspace(date);
    }
    const replacementDetails = document.getElementById('schReplacementDetails');
    if (replacementDetails) {
        if (isReplacement) {
            replacementDetails.hidden = false;
            replacementDetails.innerHTML = `
                <strong>Активна підміна</strong>
                <span>Замість: ${escapeHtml(entry.original_staff_name || 'працівника')}</span>
                ${entry.replacement_reason ? `<span>Причина: ${escapeHtml(entry.replacement_reason)}</span>` : ''}
            `;
        } else {
            replacementDetails.hidden = true;
            replacementDetails.innerHTML = '';
        }
    }
    const replaceBtn = document.getElementById('schReplaceBtn');
    if (replaceBtn) {
        replaceBtn.hidden = !canReplace || !scheduleEntrySegmentsForUi(entry).some(segment => segment.workMode !== 'freelance');
        replaceBtn.textContent = isReplacement ? 'Змінити заміну' : 'Замінити працівника';
    }
    const clearReplacementBtn = document.getElementById('schClearReplacementBtn');
    if (clearReplacementBtn) {
        clearReplacementBtn.hidden = !(canReplace && isReplacement);
    }

    toggleTimeFields();
    setScheduleModalReadOnly(!canEdit);
    const stateBeforePreferences = getStaffScheduleState();
    const overlay = document.getElementById('schModalOverlay');
    overlay?.setAttribute?.('aria-busy', 'false');
    _staffScheduleInitialState = stateBeforePreferences;
    syncScheduleSaveVisibility();
    const trigger = options.trigger || document.activeElement;
    if (overlay && typeof openModal === 'function') {
        openModal(overlay, trigger, {
            show: modal => {
                modal.classList.remove('hidden');
                modal.classList.add('visible');
            },
            hide: modal => {
                modal.classList.remove('visible');
                modal.classList.add('hidden');
            },
            initialFocus: () => canManageStaffScheduleRecord(staffId)
                ? document.querySelector(`#schSegmentsList [data-segment-index="${activeIndex}"] [data-segment-field="start"]`)
                    || document.querySelector('input[name="schStatusChoice"]:checked')
                : document.getElementById('schCancelBtn'),
            onRequestClose: () => closeEditModal(false),
            restoreFocus: () => {
                if (trigger?.isConnected && trigger.dataset.freelanceDate) return trigger;
                if (trigger?.dataset.freelanceDate && sectionDepartment) {
                    const rows = Array.from(document.querySelectorAll('tr.schedule-freelancer-row'))
                        .filter(row => row.dataset.scheduleDepartment === sectionDepartment);
                    const block = options.freelanceSegmentId && rows.map(row => row.querySelector(`[data-freelance-segment="${options.freelanceSegmentId}"]`)).find(Boolean);
                    const cell = rows.map(row => row.querySelector(`[data-freelance-staff="${staffId}"][data-freelance-date="${date}"]`)).find(Boolean);
                    const target = block || cell || document.getElementById('scheduleFreelanceAdd-' + sectionDepartment);
                    if (target) return target;
                }
                return scheduleCellFocusTarget(staffId, date, trigger, sectionDepartment);
            }
        });
    } else {
        overlay?.classList.remove('hidden');
        overlay?.classList.add('visible');
    }
    if (window.ModalLayer) window.ModalLayer.ensureTopLayer(overlay);
    if (window.UnsafeDismissGuard && overlay) window.UnsafeDismissGuard.remember(overlay);
    loadScheduleCellHistory(staffId, date);
    if (!StaffState.recoveryReadOnly) {
        loadScheduleShiftPreferences(staffId, {
            autoApply: !options.restoreDraft && (!entry?.shift_start && !entry?.shift_end) ? 'missing-only' : false,
            onlyIfState: stateBeforePreferences,
            resetInitialState: !options.restoreDraft
        });
    }
}

async function refreshStaleScheduleModalPlan(session) {
    if (!scheduleModalSessionIsCurrent(session)) return false;
    const result = await fetchSchedule(session.date, session.date);
    if (!result.success) {
        showNotification(result.error || 'Не вдалося оновити план дня', 'error');
        return false;
    }
    if (!scheduleModalSessionIsCurrent(session)) return false;

    const previousEntry = session.entry || StaffState.schedule[`${session.staffId}_${session.date}`] || null;
    const key = `${session.staffId}_${session.date}`;
    const freshEntry = (session.reserveStaff ? result.freelanceReserveSchedule : result.schedule)[key] || null;
    if (session.reserveStaff) {
        if (freshEntry) StaffState.freelanceReserveSchedule[key] = freshEntry;
        else delete StaffState.freelanceReserveSchedule[key];
    } else {
        replaceScheduleStateEntry(previousEntry, freshEntry);
        replaceScheduleRawStateEntry(previousEntry, freshEntry);
    }
    session.entry = freshEntry;
    session.cancelFreelanceSegmentIds.clear();
    session.freelanceCancellationDraft.clear();
    session.statusBeforeFreelanceCancellation = null;
    session.freelanceCancellationUnknown = false;
    session.planUpdatedAt = scheduleEntryPlanUpdatedAt(freshEntry);
    session.staleConflict = null;
    session.hrDraftStale = false;
    session.saveError = '';

    const employee = session.reserveStaff || scheduleStaffById(session.staffId);
    const primaryProfessionKey = normalizeProfessionKey(
        freshEntry?.primary_profession_key
        || freshEntry?.primaryProfessionKey
        || freshEntry?.profession_key
        || session.sectionProfessionKey
        || employee?.role_type
    );
    document.getElementById('schStatus').value = freshEntry?.status || 'working';
    document.getElementById('schNote').value = freshEntry?.note || '';
    renderSchedulePlanEditor('schedule', scheduleEntrySegmentsForUi(freshEntry, primaryProfessionKey), {
        primaryProfessionKey
    });
    toggleTimeFields();
    _staffScheduleInitialState = getStaffScheduleState();
    renderSchedule();
    syncScheduleSaveVisibility();
    loadScheduleCellHistory(session.staffId, session.date);
    showNotification('План дня оновлено. Перевірте зміни перед збереженням.', 'info');
    return true;
}

async function closeEditModal(force = false, expectedSession = null) {
    const closingSession = expectedSession || StaffState.editingCell;
    if (expectedSession && !scheduleModalSessionIsCurrent(expectedSession)) return false;
    if (!force && closingSession?.mutationPending) {
        showNotification('Зачекайте завершення операції зі зміною.', 'info');
        return false;
    }
    if (_staffScheduleClosePromise) return _staffScheduleClosePromise;
    const overlay = document.getElementById('schModalOverlay');
    const closeNow = () => {
        if (closingSession && !scheduleModalSessionIsCurrent(closingSession)) return false;
        StaffState.scheduleHistoryLoadSeq += 1;
        StaffState.shiftPreferencesLoadSeq += 1;
        if (scheduleCellHistoryAbortController) {
            scheduleCellHistoryAbortController.abort();
            scheduleCellHistoryAbortController = null;
        }
        if (overlay && typeof closeModal === 'function') closeModal(overlay, { force: true });
        else {
            overlay?.classList.remove('visible');
            overlay?.classList.add('hidden');
        }
        clearScheduleHrDraft(closingSession);
        if (closingSession) closingSession.dayPay = null;
        document.querySelectorAll('#schSegmentsList [data-day-pay-slot], #schSegmentsList [data-paid-role-preview]').forEach(slot => { slot.innerHTML = ''; });
        StaffState.editingCell = null;
        overlay?.setAttribute?.('aria-busy', 'false');
        const shiftPreferencePanel = document.getElementById('schShiftPreferencePanel');
        if (shiftPreferencePanel) {
            shiftPreferencePanel.hidden = true;
            shiftPreferencePanel.innerHTML = '';
        }
        const historyPanel = document.getElementById('schHistoryList');
        if (historyPanel) {
            historyPanel.setAttribute('aria-busy', 'false');
            historyPanel.innerHTML = '';
        }
        _staffScheduleInitialState = getStaffScheduleState();
        return true;
    };
    const closeRequest = (async () => {
        if (window.UnsafeDismissGuard && overlay) {
            return window.UnsafeDismissGuard.attemptCloseEditableSurface(overlay, closeNow, {
                force,
                isDirty: () => getStaffScheduleState() !== _staffScheduleInitialState
                    || hasScheduleDayPayDraft(closingSession),
                message: 'Відкинути незбережені зміни в плані дня?',
                okText: 'Відкинути зміни',
                cancelText: 'Продовжити редагування',
                safeDefault: true
            });
        }
        closeNow();
        return true;
    })();
    _staffScheduleClosePromise = closeRequest;
    try {
        return await closeRequest;
    } finally {
        if (_staffScheduleClosePromise === closeRequest) _staffScheduleClosePromise = null;
    }
}

function toggleTimeFields() {
    const selector = document.getElementById('schStatus');
    const status = selector?.value;
    const statusField = selector?.closest('.form-group');
    if (statusField) statusField.hidden = Boolean(StaffState.editingCell?.statusBeforeFreelanceCancellation);
    const visible = status === 'working' || status === 'remote';
    const editor = document.getElementById('schDayPlanEditor');
    if (editor) editor.hidden = !visible && !StaffState.editingCell?.cancelFreelanceSegmentIds.size;
    const addPeriod = document.getElementById('schAddSegmentBtn');
    if (addPeriod) addPeriod.hidden = !visible || Boolean(StaffState.editingCell?.reserveStaff) || !canManageStaffScheduleRecord();
    const settings = document.getElementById('schDaySettings');
    if (settings) settings.hidden = !visible;
    syncScheduleStatusSwitch();
    const warning = document.getElementById('schNonWorkingWarning');
    if (warning) {
        // Warn only when saving would really drop working shifts, and name them.
        const savedSegments = schedulePlanIsWorkingStatus(StaffState.editingCell?.entry?.status)
            ? scheduleEntrySegmentsForUi(StaffState.editingCell.entry) : [];
        warning.textContent = savedSegments.length
            ? `Якщо зберегти цей статус, зміни дня ${savedSegments.map(scheduleSegmentTimeLabel).join(', ')} буде видалено.`
            : '';
        warning.hidden = visible || !savedSegments.length || Boolean(StaffState.editingCell?.statusBeforeFreelanceCancellation);
    }
    if (visible && !readSchedulePlanSegments('schedule').length) renderSchedulePlanEditor('schedule', []);
    const shiftPreferencePanel = document.getElementById('schShiftPreferencePanel');
    if (!visible) {
        if (shiftPreferencePanel) {
            shiftPreferencePanel.hidden = true;
            shiftPreferencePanel.innerHTML = '';
        }
    } else {
        const editing = StaffState.editingCell;
        const preferences = editing ? StaffState.shiftPreferences[Number(editing.staffId)] : null;
        if (Array.isArray(preferences)) renderScheduleShiftPreferencePanel(preferences);
    }
    const entry = getEditingScheduleEntry();
    const isReplacement = isReplacementEntry(entry);
    const canReplace = visible && StaffState.canManageSchedule && entry?.id && entry.shift_start && entry.shift_end;
    const replaceBtn = document.getElementById('schReplaceBtn');
    const clearReplacementBtn = document.getElementById('schClearReplacementBtn');
    if (replaceBtn) replaceBtn.hidden = !canReplace
        || !scheduleEntrySegmentsForUi(entry).some(segment => segment.workMode !== 'freelance');
    if (clearReplacementBtn) clearReplacementBtn.hidden = !(canReplace && isReplacement);
    const substitution = document.getElementById('schPlanExtra');
    if (substitution) {
        substitution.hidden = ![...substitution.querySelectorAll('#schReplacementDetails, .sch-replacement-actions > button')]
            .some(element => !element.hidden);
    }
    updateSchedulePlanSummary('schedule');
}

function syncScheduleStatusSwitch() {
    const select = document.getElementById('schStatus');
    if (!select) return;
    document.querySelectorAll('input[name="schStatusChoice"]').forEach(radio => {
        radio.checked = radio.value === select.value;
        radio.disabled = select.disabled;
    });
}

function bindScheduleStatusSwitch() {
    const select = document.getElementById('schStatus');
    const group = document.querySelector('[data-status-switch]');
    if (!select || !group || group.dataset.bound === 'true') return;
    group.dataset.bound = 'true';
    group.addEventListener('change', event => {
        const radio = event.target.closest('input[name="schStatusChoice"]');
        if (!radio || select.value === radio.value) return;
        select.value = radio.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
}

// «План дня» header: date in words and the day total instead of an ISO date.
function updateScheduleModalContext() {
    const session = StaffState.editingCell;
    const context = document.getElementById('schModalContext');
    if (!session || !context) return;
    const emp = session.reserveStaff || scheduleStaffById(session.staffId);
    const department = session.sectionDepartment ? scheduleDisplayDepartmentLabel(session.sectionDepartment) : '';
    const status = document.getElementById('schStatus')?.value;
    let total = '';
    if (schedulePlanIsWorkingStatus(status)) {
        const minutes = schedulePlanMetrics(readSchedulePlanSegments('schedule')).physicalMinutes;
        if (minutes > 0) total = 'разом ' + formatScheduleMinutes(minutes);
    }
    context.textContent = [emp && scheduleStaffDisplayName(emp), department, scheduleDayLabel(session.date), total]
        .filter(Boolean).join(' · ');
}

function scheduleAuditDetails(row = {}) {
    const details = row.details;
    if (!details) return {};
    if (typeof details === 'string') {
        try { return JSON.parse(details); } catch { return {}; }
    }
    return details;
}

function scheduleAuditActionLabel(action) {
    const labels = {
        staff_schedule_update: 'Змінено клітинку',
        staff_schedule_freelance_cancelled: 'Скасовано фріланс',
        staff_schedule_cleared: 'Очищено',
        staff_schedule_bulk_update: 'Масове заповнення',
        staff_schedule_copy_week: 'Копія тижня',
        staff_schedule_hermes_apply: 'Імпортовано з фото графіка',
        staff_schedule_replacement_removed: 'Зміну знято через підміну',
        staff_schedule_replacement_set: 'Виставлено підміну',
        staff_schedule_replacement_clear_removed: 'Підміну знято',
        staff_schedule_replacement_restored: 'Повернено оригінальну зміну',
        staff_schedule_stale_rejected: 'Відхилено застаріле збереження'
    };
    return labels[action] || 'Зміна графіка';
}

// Audit rows keep technical actor names; people see who acted, or that the CRM did it by itself.
function scheduleAuditActorLabel(value) {
    const actor = String(value || '').trim();
    return !actor || actor === 'system' || actor === 'hermes_bot' ? 'Автоматично' : actor;
}

function scheduleAuditValueLabel(field, value) {
    if (value === null || value === undefined || value === '') return 'порожньо';
    if (field === 'status') return STAFF_SCHEDULE_STATUS_LABELS[normalizeScheduleStatus(value)] || value;
    if (field === 'professionKey' || field === 'primaryProfessionKey') return professionLabel(value);
    if (Array.isArray(value)) {
        return value.length ? value.map(item => scheduleAuditValueLabel(field, item)).join(', ') : 'порожньо';
    }
    if (typeof value === 'object') {
        const start = value.shiftStart || value.shift_start;
        const end = value.shiftEnd || value.shift_end;
        const profession = value.professionKey || value.profession_key;
        return [start && end && `${start}–${end}`, profession && professionLabel(profession)]
            .filter(Boolean).join(' · ') || 'деталі змінено';
    }
    return String(value);
}

function scheduleAuditChangesText(details = {}) {
    if (details.outcome === 'rejected' && details.code === 'HR_SHIFT_PLAN_STALE') {
        return 'План не змінено: у менеджера була застаріла версія';
    }
    const fieldLabels = {
        status: 'статус',
        shiftStart: 'початок зміни',
        shiftEnd: 'завершення зміни',
        note: 'нотатка',
        professionKey: 'професія',
        primaryProfessionKey: 'основна професія',
        segmentTimes: 'час робочих періодів',
        segmentProfessions: 'професії за періодами',
        segmentAdditionalRoles: 'додаткові професії',
        segmentBreaks: 'перерви, хв',
        originalStaffId: 'оригінальний працівник',
        replacementReason: 'причина підміни'
    };
    const changes = details.changes || {};
    const parts = Object.entries(changes).filter(([field]) => Object.hasOwn(fieldLabels, field)).map(([field, change]) => {
        const label = fieldLabels[field];
        return `${label}: ${scheduleAuditValueLabel(field, change?.from)} → ${scheduleAuditValueLabel(field, change?.to)}`;
    });
    return parts.length ? parts.join('; ') : 'Технічний запис без зміни полів';
}

function formatScheduleAuditTime(value) {
    if (!value) return '';
    try {
        return new Date(value).toLocaleString('uk-UA', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    } catch {
        return String(value);
    }
}

function renderScheduleHistoryList(staffId, date, state = 'ready') {
    const container = document.getElementById('schHistoryList');
    if (!container) return;
    container.setAttribute('aria-busy', state === 'loading' ? 'true' : 'false');
    if (state === 'loading') {
        container.innerHTML = '<div class="sch-history-empty">Завантажую історію...</div>';
        return;
    }
    if (state === 'error') {
        container.innerHTML = '<div class="sch-history-empty sch-history-error">Не вдалося завантажити історію</div>';
        return;
    }
    const entries = StaffState.scheduleHistory[`${staffId}_${date}`] || [];
    if (!entries.length) {
        container.innerHTML = '<div class="sch-history-empty">Історії для цієї клітинки ще немає</div>';
        return;
    }
    container.innerHTML = entries.map(row => {
        const details = scheduleAuditDetails(row);
        return `<div class="sch-history-item">
            <div class="sch-history-top">
                <strong>${escapeHtml(scheduleAuditActionLabel(row.action))}</strong>
                <span>${escapeHtml(formatScheduleAuditTime(row.created_at))}</span>
            </div>
            <div class="sch-history-meta">${escapeHtml(scheduleAuditActorLabel(row.performed_by))}</div>
            <div class="sch-history-change">${escapeHtml(scheduleAuditChangesText(details))}</div>
        </div>`;
    }).join('');
}

async function loadScheduleCellHistory(staffId, date) {
    const numericStaffId = Number(staffId);
    const normalizedDate = String(date || '');
    const requestedRangeKey = StaffState.editingCell?.rangeKey || '';
    const seq = ++StaffState.scheduleHistoryLoadSeq;
    if (scheduleCellHistoryAbortController) scheduleCellHistoryAbortController.abort();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    scheduleCellHistoryAbortController = controller;

    if (!scheduleEditingCellMatches(numericStaffId, normalizedDate, requestedRangeKey)) {
        if (scheduleCellHistoryAbortController === controller) scheduleCellHistoryAbortController = null;
        return { success: false, data: [], stale: true };
    }
    renderScheduleHistoryList(numericStaffId, normalizedDate, 'loading');
    try {
        const result = await fetchScheduleHistory(numericStaffId, normalizedDate, { signal: controller?.signal });
        if (seq !== StaffState.scheduleHistoryLoadSeq
            || !scheduleEditingCellMatches(numericStaffId, normalizedDate, requestedRangeKey)) {
            return { ...result, stale: true };
        }
        if (result.success) {
            StaffState.scheduleHistory[`${numericStaffId}_${normalizedDate}`] = result.data;
        }
        if (!result.aborted) {
            renderScheduleHistoryList(numericStaffId, normalizedDate, result.success ? 'ready' : 'error');
        }
        return result;
    } finally {
        if (scheduleCellHistoryAbortController === controller) scheduleCellHistoryAbortController = null;
    }
}

function setScheduleModalReadOnly(readOnly) {
    ['schStatus', 'schNote', 'schPrimaryProfession'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = readOnly;
    });
    document.querySelectorAll('#schDayPlanEditor input, #schDayPlanEditor select, #schDayPlanEditor button').forEach(element => {
        if (readOnly) element.disabled = true;
    });
    const saveBtn = document.getElementById('schSaveBtn');
    if (saveBtn) {
        saveBtn.hidden = readOnly;
        if (StaffState.recoveryReadOnly) saveBtn.style.display = 'none';
    }
    const readOnlyHint = document.getElementById('schReadOnlyHint');
    if (readOnlyHint) {
        readOnlyHint.hidden = !readOnly;
        if (StaffState.recoveryReadOnly) {
            readOnlyHint.textContent = 'Режим перегляду графіка Парку: редагування та дані оплати недоступні.';
        } else if (['team', 'profession'].includes(StaffState.scheduleScope)) {
            readOnlyHint.textContent = 'Цей працівник поза вашою зоною редагування графіка.';
        } else {
            readOnlyHint.textContent = 'Ви можете переглянути план дня та його історію.';
        }
    }
    syncScheduleStatusSwitch();
    const preferencePanel = document.getElementById('schShiftPreferencePanel');
    if (preferencePanel && StaffState.recoveryReadOnly) preferencePanel.hidden = true;
    const overlay = document.getElementById('schModalOverlay');
    if (overlay) {
        if (readOnly) overlay.setAttribute('aria-describedby', 'schReadOnlyHint');
        else overlay.removeAttribute('aria-describedby');
    }
    document.querySelectorAll('#schShiftPreferencePanel .sch-shift-preference-option').forEach(button => {
        button.disabled = readOnly;
    });
    updateSchedulePlanSummary('schedule');
}

async function offerStaleSchedulePlanRefresh(session) {
    const shouldRefresh = typeof confirmModal === 'function'
        ? await confirmModal(
            'На сервері вже є новіша версія плану дня. Оновити форму з сервера?\n\nВаші поточні незбережені поля буде замінено лише після підтвердження.',
            { type: 'warning', okText: 'Оновити з сервера', cancelText: 'Залишити мої дані' }
        ) : false;
    if (shouldRefresh && scheduleModalSessionIsCurrent(session)) await refreshStaleScheduleModalPlan(session);
}

async function reconcileFreelanceCancellation(session) {
    const { staffId, date } = session;
    const result = await fetchSchedule(date, date);
    if (!scheduleModalSessionIsCurrent(session)) return;
    if (!result.success) {
        showNotification('Не вдалося звірити графік. Натисніть «Зберегти», щоб повторити перевірку.', 'error');
        return;
    }
    const key = `${staffId}_${date}`;
    const entry = result.freelanceReserveSchedule[key] || result.schedule[key];
    session.freelanceCancellationUnknown = false;
    if (scheduleEntryPlanUpdatedAt(entry) === session.planUpdatedAt) {
        showNotification('Перевірено: план дня без змін. Можна повторити збереження.', 'info');
        return;
    }
    const active = new Set(scheduleEntrySegmentsForUi(entry).map(segment => String(segment.id)));
    const removed = [...session.cancelFreelanceSegmentIds].every(id => !active.has(id));
    session.hrDraftStale = true;
    showNotification(removed ? 'У поточному графіку цих фріланс-блоків уже немає.'
        : 'План змінився. Перевірте актуальну версію перед збереженням.', 'info');
    await offerStaleSchedulePlanRefresh(session);
}

async function handleSave() {
    if (!StaffState.editingCell || !scheduleRangeDataReady()
        || StaffState.editingCell.rangeKey !== scheduleCommittedRangeKey()) {
        showNotification('Період графіка змінився. Відкрийте клітинку повторно.', 'error');
        return;
    }
    const editingSession = StaffState.editingCell;
    if (editingSession.freelanceCancellationUnknown) {
        if (!beginScheduleModalMutation(editingSession)) return;
        try {
            await reconcileFreelanceCancellation(editingSession);
        } finally {
            finishScheduleModalMutation(editingSession);
        }
        return;
    }
    if (editingSession.hrDraftStale) {
        showNotification('План змінився під час переходу в HR. Вашу чернетку не перезаписано.', 'error');
        await offerStaleSchedulePlanRefresh(editingSession);
        return;
    }
    const { staffId, date } = editingSession;
    if (!canManageStaffScheduleRecord(staffId)) {
        showNotification('Цей план доступний лише для перегляду.', 'info');
        return;
    }
    const editingRangeKey = editingSession.rangeKey;
    const previousEntry = editingSession.entry || StaffState.schedule[`${staffId}_${date}`] || null;
    const emp = StaffState.staff.find(staff => Number(staff.id) === Number(staffId));
    if (!editingSession.reserveStaff && emp && !isScheduleableStaffForUi(emp, date)) {
        showNotification(scheduleableStaffErrorMessage({ code: 'STAFF_NOT_SCHEDULEABLE' }), 'error');
        return;
    }
    if (hasScheduleDayPayDraft(editingSession)) {
        showNotification('Спочатку збережіть або скасуйте введення разової оплати.', 'info'); return;
    }
    const validation = updateSchedulePlanSummary('schedule', { submit: true });
    if (!validation.valid) {
        showNotification(validation.errors[0] || 'Перевірте план дня', 'error');
        return;
    }
    const status = validation.status;
    const showTime = schedulePlanIsWorkingStatus(status);
    const needsProfileRead = showTime && !previousEntry?.shift_start && !previousEntry?.shift_end;
    if (needsProfileRead && editingSession.shiftPreferencesLoading) {
        showNotification('Зачекайте: завантажуються типові зміни з HR-картки працівника.', 'info');
        return;
    }
    if (needsProfileRead && editingSession.shiftPreferencesLoadFailed) {
        showNotification('Не вдалося прочитати типові зміни з HR-картки. Не зберігаю fallback-час.', 'error');
        return;
    }
    const shiftStart = showTime ? validation.metrics.envelopeStart : null;
    const shiftEnd = showTime ? validation.metrics.envelopeEnd : null;
    const professionKey = showTime ? validation.primaryProfessionKey : null;
    const note = document.getElementById('schNote')?.value.trim() || null;

    if (!beginScheduleModalMutation(editingSession)) return;
    editingSession.saveError = '';
    updateScheduleSaveValidation('schedule', validation);
    try {
        const result = await saveScheduleEntry(staffId, date, shiftStart, shiftEnd, status, note, professionKey, {
            primaryProfessionKey: professionKey,
            reserveFreelance: Boolean(editingSession.reserveStaff),
            expectedUpdatedAt: editingSession.planUpdatedAt,
            cancelFreelanceSegmentIds: Array.from(editingSession.cancelFreelanceSegmentIds),
            clearEmptyFreelanceDay: Boolean(editingSession.statusBeforeFreelanceCancellation),
            segments: validation.segments.map(segment => ({
                id: segment.id,
                professionKey: segment.professionKey,
                workMode: segment.workMode,
                shiftStart: segment.shiftStart,
                shiftEnd: segment.shiftEnd,
                startDayOffset: segment.startDayOffset,
                endDayOffset: segment.endDayOffset,
                breakMinutes: segment.breakMinutes,
                note: segment.note || null,
                additionalRoles: (segment.additionalRoles || []).map(role => ({ ...role })),
                additionalProfessionKeys: segment.additionalProfessionKeys
            }))
        }).catch(() => ({
            success: false,
            httpStatus: 0,
            error: 'Не вдалося підтвердити збереження. Перевірте з’єднання й повторіть спробу.'
        }));
        if (result.success) {
            const addedFreelance = validation.segments.filter(segment => segment.workMode === 'freelance' && !segment.id);
            const worker = editingSession.reserveStaff || scheduleStaffById(staffId);
            const addedGroups = [...new Set(addedFreelance.map(segment => scheduleFreelanceDepartment(worker, segment)))];
            let message = editingSession.cancelFreelanceSegmentIds.size ? 'Фріланс скасовано'
                : scheduleSavedToastText(worker, status, showTime ? validation.segments : []);
            if (scheduleRangeDataReady() && editingRangeKey === scheduleCommittedRangeKey()) {
                if (editingSession.reserveStaff) {
                    const key = `${staffId}_${date}`;
                    delete StaffState.freelanceReserveSchedule[key];
                    if (showTime && result.data?.hr_pool_status === 'reserve') {
                        StaffState.freelanceReserveSchedule[key] = result.data;
                        revealScheduleFreelanceStaff({ ...result.data, id: staffId });
                        if (StaffState.activeDept !== 'all' && addedGroups.length === 1 && StaffState.activeDept !== addedGroups[0]) {
                            StaffState.activeDept = addedGroups[0];
                            renderDeptFilter();
                        }
                    } else if (result.data && (result.data.hr_pool_status === 'core' || !result.data.hr_pool_status)) {
                        replaceScheduleStateEntry(previousEntry, result.data);
                    }
                } else {
                    replaceScheduleStateEntry(previousEntry, result.data);
                }
                if (!editingSession.reserveStaff) replaceScheduleRawStateEntry(previousEntry, result.data);
                if (showTime && StaffState.rangeLoadState === 'empty') setScheduleRangeLoadState('ready');
                for (const group of addedGroups) {
                    setScheduleGroupExpanded(group, true);
                }
                if (addedGroups.length) {
                    const departments = addedGroups.map(scheduleDisplayDepartmentLabel).join(', ');
                    const hidden = StaffState.workModeFilter === 'regular' || StaffState.searchQuery || StaffState.healthFilter !== 'all'
                        || (StaffState.activeDept !== 'all' && addedGroups.some(group => group !== StaffState.activeDept));
                    if (hidden) message = `Фріланс збережено. Щоб знайти вихід, скиньте фільтри й знайдіть рядок фрілансера у відділі «${departments}».`;
                }
                renderSchedule();
            }
            const undoable = !editingSession.reserveStaff && !editingSession.cancelFreelanceSegmentIds.size
                && !addedGroups.length && editingRangeKey === scheduleCommittedRangeKey();
            if (scheduleModalSessionIsCurrent(editingSession)) {
                await closeEditModal(true, editingSession);
            }
            if (undoable) showScheduleSavedUndoToast(message, staffId, date, previousEntry, result.data);
            else showNotification(message);
        } else if (['HR_SHIFT_PLAN_STALE', 'HR_SHIFT_PLAN_VERSION_REQUIRED', 'FREELANCE_CANCELLATION_STALE'].includes(result.code)) {
            editingSession.staleConflict = result.details || {};
            showNotification('Цей план уже змінив інший менеджер. Ваші поля не перезаписані.', 'error');
            await offerStaleSchedulePlanRefresh(editingSession);
        } else if (editingSession.cancelFreelanceSegmentIds.size && scheduleModalSessionIsCurrent(editingSession)) {
            if (!result.httpStatus || result.httpStatus >= 500 || [408, 429].includes(result.httpStatus)) {
                editingSession.freelanceCancellationUnknown = true;
                await reconcileFreelanceCancellation(editingSession);
            } else if (result.code === 'FREELANCE_CANCELLATION_ATTENDANCE_BUSY') {
                const undo = await confirmModal(scheduleableStaffErrorMessage(result), {
                    okText: 'Прибрати скасування', cancelText: 'Залишити для повтору'
                });
                if (undo && scheduleModalSessionIsCurrent(editingSession)) restoreStagedFreelanceBlocks(editingSession);
            } else {
                const restored = [...editingSession.freelanceCancellationDraft.values()]
                    .map(({ segment }) => schedulePeriodTitle(segment, schedulePeriodDates(segment, date)));
                const restoredSummaries = restoreStagedFreelanceBlocks(editingSession);
                const reason = scheduleableStaffErrorMessage(result, 'Помилка збереження');
                editingSession.saveError = restoredSummaries.length ? ''
                    : `Скасування відхилено. У план повернуто ${restored.join(', ')}. ${reason}`;
                const note = document.getElementById('schNote');
                const noteDisclosure = note?.closest('details');
                if (note?.value && noteDisclosure) noteDisclosure.open = true;
                for (const summary of restoredSummaries) {
                    const feedback = document.createElement('span');
                    feedback.className = 'sch-restored-shift-feedback';
                    feedback.textContent = `Скасування відхилено. Зміну повернуто. ${reason}`;
                    summary.append(feedback);
                }
                restoredSummaries[0]?.focus();
            }
        } else {
            editingSession.saveError = scheduleableStaffErrorMessage(result, 'Помилка збереження');
            if (!showTime && result.code === 'FREELANCE_EXPLICIT_CANCELLATION_REQUIRED') {
                const statusField = document.getElementById('schStatus');
                const previousStatus = previousEntry?.status;
                statusField.value = previousStatus && schedulePlanIsWorkingStatus(previousStatus) ? previousStatus : 'working';
                toggleTimeFields();
                // The visible control is the status switch; the select is a hidden mirror.
                (document.querySelector('input[name="schStatusChoice"]:checked') || statusField).focus();
            }
        }
    } finally {
        finishScheduleModalMutation(editingSession);
    }
}

function getEditingScheduleEntry() {
    const editing = StaffState.editingCell;
    if (!editing) return null;
    return StaffState.schedule[`${editing.staffId}_${editing.date}`] || editing.entry || null;
}

async function openSegmentTransfer(session, entry, segments, initialId) {
    const dialog = document.getElementById('scheduleTransferDialog');
    if (dialog.open || !beginScheduleModalMutation(session)) return;
    const form = dialog.querySelector('form');
    const {segment, partial, start, end, breakStart, worker} = form.elements;
    const status = form.querySelector('[data-transfer-status]');
    const preview = form.querySelector('[data-transfer-preview]');
    const retry = form.querySelector('[data-transfer-retry]');
    const save = form.querySelector('[type="submit"]');
    const current = () => dialog.open && scheduleModalSessionIsCurrent(session);
    let response, requestSeq = 0, saving = false;
    form.reset();
    form.querySelector('[data-transfer-note]').open = false;
    const owner = scheduleStaffDisplayName(scheduleStaffById(session.staffId) || {});
    form.querySelector('[data-transfer-context]').textContent = owner + ' · ' + staffUiDate(session.date);
    segments = segments.map(item => ({...item, id:item.id || 0}));
    segment.replaceChildren(...segments.map(item => new Option(scheduleSegmentTimeLabel(item), item.id)));
    if (initialId && segments.some(item => Number(item.id) === Number(initialId))) segment.value = String(initialId);
    const chosen = () => segments.find(item => String(item.id) === segment.value);
    const selectBounds = () => {
        start.value = chosen().shiftStart;
        end.value = chosen().shiftEnd;
        breakStart.value = '';
    };
    const selection = () => ({segmentId: segment.value, ...(partial.checked && {
        start: normalizeSchedulePlanTimeInput(start), end: normalizeSchedulePlanTimeInput(end),
        ...(chosen().breakMinutes && {breakStart: normalizeSchedulePlanTimeInput(breakStart)})
    })});
    const updatePreview = () => {
        preview.replaceChildren();
        save.disabled = !response || !worker.value || saving;
        if (save.disabled) return;
        const name = scheduleStaffDisplayName(scheduleStaffById(Number(worker.value)) || {});
        const rows = [...response.remaining.map(item => ({item, name:owner})), {item:response.transferred, name}];
        rows.sort((a,b) => scheduleSegmentAbsoluteBounds(a.item).start - scheduleSegmentAbsoluteBounds(b.item).start);
        for (const row of rows) {
            const li = document.createElement('li');
            li.textContent = scheduleSegmentTimeLabel(row.item) + ' · ' + row.name;
            preview.append(li);
        }
    };
    const load = async () => {
        const seq = ++requestSeq;
        const previous = worker.value;
        response = null;
        worker.replaceChildren(new Option('Оберіть працівника', ''));
        retry.hidden = true;
        updatePreview();
        const block = chosen();
        form.querySelector('[data-transfer-times]').hidden = !partial.checked;
        start.disabled = end.disabled = !partial.checked;
        form.querySelector('[data-break-field]').hidden = breakStart.disabled = !partial.checked || !block.breakMinutes;
        breakStart.required = !breakStart.disabled;
        if (partial.checked && [start, end, breakStart].some(input => input.required && !normalizeSchedulePlanTimeInput(input))) {
            status.textContent = 'Уточніть години передачі та перерви.';
            return;
        }
        const candidates = scheduleReplacementCandidates(session.staffId);
        if (!candidates.length) { status.textContent = 'У вашій команді немає інших працівників із цією професією.'; return; }
        status.textContent = 'Перевіряємо графік…';
        try {
            let result;
            const requested = selection();
            const matchesSource = part => part.version === session.planUpdatedAt || (!session.planUpdatedAt
                && String(part.version).startsWith('legacy:') && part.source?.shiftStart === block.shiftStart
                && part.source?.shiftEnd === block.shiftEnd);
            for (let index = 0; index < candidates.length; index += 500) {
                const batch = candidates.slice(index, index + 500);
                const res = await staffApiFetch('/api/staff/schedule/' + entry.id + '/replace', {
                    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({
                        preview:true, replacement_staff_id:batch[0].id, staff:batch.map(person => person.id), selection:requested
                    })
                });
                const part = await res.json();
                if (seq !== requestSeq || !current()) return;
                if (!res.ok || !part.success) throw new Error(part.error || 'Не вдалося перевірити графік.');
                if (result && result.version !== part.version) throw new Error('План змінився. Оновіть доступність.');
                if (!result) result = part;
                else result.candidates.push(...part.candidates);
                if (!matchesSource(part)) break;
            }
            if (!matchesSource(result)) {
                status.textContent = 'План змінив інший адміністратор. Перегляньте актуальні години перед передачею.';
                retry.hidden = false;
                retry.textContent = 'Завантажити актуальний план';
                retry.onclick = async () => {
                    retry.disabled = true;
                    try {
                        if (await refreshStaleScheduleModalPlan(session) && current()) dialog.close();
                    } finally { retry.disabled = false; }
                };
                return;
            }
            response = result;
            const byId = new Map(result.candidates.map(row => [Number(row.staffId), row]));
            for (const person of candidates) {
                const row = byId.get(Number(person.id));
                if (!row) continue;
                const option = new Option(scheduleStaffDisplayName(person) + ' · ' + (row.conflict?.message || 'Вільний час'), person.id);
                option.disabled = Boolean(row.conflict);
                worker.add(option);
                if (!option.disabled && option.value === previous) worker.value = previous;
            }
            status.textContent = result.candidates.length ? 'Доступність за графіком. Згоду працівника уточніть окремо.'
                : 'У вашій команді немає інших доступних працівників із цією професією.';
            updatePreview();
        } catch (error) {
            if (seq !== requestSeq || !current()) return;
            status.textContent = error.message || 'Не вдалося перевірити графік.';
            retry.hidden = false;
        }
    };
    const transferTimeFields = [start, end, breakStart];
    form.oninput = event => {
        if (transferTimeFields.includes(event.target)) void load();
    };
    form.onchange = event => {
        if (event.target === form.elements.reason || transferTimeFields.includes(event.target)) return;
        if (event.target === worker) return updatePreview();
        if (event.target === segment) selectBounds();
        void load();
    };
    form.querySelector('[data-transfer-close]').onclick = () => dialog.close();
    retry.textContent = 'Оновити доступність';
    retry.disabled = false;
    retry.onclick = load;
    dialog.oncancel = event => { if (saving) event.preventDefault(); };
    dialog.onclose = () => { ++requestSeq; finishScheduleModalMutation(session); };
    form.onsubmit = async event => {
        event.preventDefault();
        if (!current() || !response || !worker.value || saving) return;
        saving = true;
        form.inert = true;
        const version = response.version;
        try {
            const destinationVersion = response.candidates.find(row => Number(row.staffId) === Number(worker.value)).version;
            const result = await replaceScheduleEntry(entry.id, Number(worker.value), form.elements.reason.value.trim() || null,
                {...selection(), version, destinationVersion});
            if (!current()) return;
            if (!result.success) throw new Error(result.error || 'Не вдалося зберегти заміну.');
            replaceScheduleStateEntry(entry, result.original || null);
            replaceScheduleRawStateEntry(entry, result.original || null);
            const previous = StaffState.schedule[scheduleEntryKey(result.data)];
            replaceScheduleStateEntry(previous, result.data);
            replaceScheduleRawStateEntry(previous, result.data);
            dialog.close();
            await closeEditModal(true, session);
            renderSchedule();
            scheduleCellFocusTarget(result.data.staff_id, session.date, null, session.sectionDepartment)?.focus();
            showNotification('Заміну збережено');
        } catch (error) {
            if (current()) {
                response = null;
                updatePreview();
                status.textContent = error.message;
                retry.hidden = false;
            }
        } finally {
            form.inert = false;
            saving = false;
        }
    };
    selectBounds();
    dialog.showModal();
    await load();
}

async function handleReplaceSchedule(event) {
    if (!StaffState.editingCell || !scheduleRangeDataReady()
        || StaffState.editingCell.rangeKey !== scheduleCommittedRangeKey()) {
        showNotification('Період графіка змінився. Відкрийте клітинку повторно.', 'error');
        return;
    }
    const editingSession = StaffState.editingCell;
    const entry = getEditingScheduleEntry();
    if (!entry?.id) {
        showNotification('Спочатку збережіть робочий слот графіка', 'error');
        return;
    }
    if (getStaffScheduleState() !== _staffScheduleInitialState) {
        showNotification('Збережіть або скасуйте зміни у відкритому плані перед передачею.', 'info');
        return;
    }
    const savedSegments = scheduleEntrySegmentsForUi(entry).filter(segment => segment.workMode !== 'freelance');
    const selected = event?.target?.closest('.sch-segment-card') || document.querySelector('#schSegmentsList details.sch-segment-card[open]');
    if (savedSegments.length) return openSegmentTransfer(editingSession, entry, savedSegments, selected?.dataset.segmentId);
}

async function handleClearReplacement() {
    if (!StaffState.editingCell || !scheduleRangeDataReady()
        || StaffState.editingCell.rangeKey !== scheduleCommittedRangeKey()) {
        showNotification('Період графіка змінився. Відкрийте клітинку повторно.', 'error');
        return;
    }
    const editingSession = StaffState.editingCell;
    const editingRangeKey = editingSession.rangeKey;
    const entry = getEditingScheduleEntry();
    if (!entry?.id || !isReplacementEntry(entry)) {
        showNotification('У цьому слоті немає активної підміни', 'error');
        return;
    }
    if (!beginScheduleModalMutation(editingSession)) return;
    try {
        const person = scheduleStaffDisplayName(scheduleStaffById(editingSession.staffId) || {});
        const times = scheduleEntrySegmentsForUi(entry)
            .map(segment => scheduleShiftDateTimeLabel(segment, editingSession.date)).join(', ');
        if (!await confirmModal(['Скасувати підміну і повернути зміну оригінальному працівнику?', person, times].join('\n'), {
            type: 'warning',
            okText: 'Повернути',
            cancelText: 'Не чіпати'
        }) || !scheduleModalSessionIsCurrent(editingSession)) {
            return;
        }

        const result = await clearScheduleReplacement(entry.id);
        if (result.success) {
            if (scheduleRangeDataReady() && editingRangeKey === scheduleCommittedRangeKey()) {
                replaceScheduleStateEntry(entry, result.data);
                renderSchedule();
            }
            if (scheduleModalSessionIsCurrent(editingSession)) {
                await closeEditModal(true, editingSession);
            }
            showNotification('Підміну скасовано');
        } else {
            showNotification(result.error || 'Помилка скасування підміни', 'error');
        }
    } catch (err) {
        console.error('Clear replacement error:', err);
        showNotification('Немає відповіді від сервера. Оновіть графік і перевірте, чи скасовано підміну.', 'error');
    } finally {
        finishScheduleModalMutation(editingSession);
    }
}

// ==========================================
// WEEK NAVIGATION
// ==========================================

async function goToScheduleRange(startValue, endValue, mode = 'custom', options = {}) {
    const { restoreDraft = true } = options;
    const validation = validateScheduleRange(startValue, endValue);
    if (!validation.ok) {
        showNotification(validation.error, 'error');
        syncScheduleRangeControls();
        return false;
    }

    const target = scheduleRangeCandidate(validation.start, validation.end, mode);
    const requestSeq = ++staffScheduleRangeLoadSeq;
    const requestContext = staffScheduleRequestContext();
    if (staffScheduleRangeAbortController) staffScheduleRangeAbortController.abort();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    staffScheduleRangeAbortController = controller;
    StaffState.rangePending = target;
    StaffState.rangeRetry = null;
    setScheduleRangeLoadState('loading', { range: target });
    syncScheduleRangeControls();

    const requestOptions = controller ? { signal: controller.signal } : {};
    const includeHours = Boolean(StaffState.showHours);
    try {
        const [scheduleResult, attendanceResult, hoursResult] = await Promise.all([
            fetchSchedule(target.from, target.to, requestOptions),
            fetchScheduleAttendance(target.from, target.to, requestOptions),
            includeHours
                ? fetchScheduleHours(target.from, target.to, requestOptions)
                : Promise.resolve({ success: true, data: null })
        ]);

        if (requestSeq !== staffScheduleRangeLoadSeq || controller?.signal.aborted || requestContext !== staffScheduleRequestContext()) return false;

        const failedResult = [scheduleResult, attendanceResult, hoursResult].find(result => !result?.success);
        if (failedResult) {
            if (failedResult.aborted) return false;
            if ([401, 403].includes(failedResult.status)) {
                clearStaffScheduleAccessState();
                return false;
            }
            StaffState.rangePending = null;
            StaffState.rangeRetry = { ...target, options };
            restoreScheduleCommittedRangeUi();
            setScheduleRangeLoadState('error', {
                range: target,
                error: failedResult.error || 'Спробуйте повторити завантаження.'
            });
            return false;
        }

        // Atomic latest-only commit: no individual read mutates committed schedule state.
        StaffState.schedule = scheduleResult.schedule;
        StaffState.freelanceReserveSchedule = scheduleResult.freelanceReserveSchedule;
        StaffState.scheduleRawEntries = scheduleResult.scheduleRawEntries;
        StaffState.shiftSubstitutionLabels = scheduleResult.shiftSubstitutionLabels;
        StaffState.typicalPlans = scheduleResult.typicalPlans || {};
        StaffState.shiftTemplates = scheduleResult.shiftTemplates || {};
        StaffState.displayGroups = scheduleResult.displayGroups;
        StaffState.scheduleCategoryContract = scheduleResult.scheduleCategoryContract;
        StaffState.attendance = attendanceResult.attendance;
        StaffState.attendanceSummary = attendanceResult.attendanceSummary;
        StaffState.attendanceUnavailable = Boolean(attendanceResult.unavailable);
        StaffState.hoursData = includeHours ? hoursResult.data : null;
        setScheduleRangeState(target.start, target.end, target.mode);
        StaffState.scheduleLoadedRange = { from: target.from, to: target.to };
        StaffState.rangePending = null;
        StaffState.rangeRetry = null;

        renderWeekLabel();
        renderSchedule();
        if (StaffState.showLoadView) renderLoadView();
        syncScheduleViewSwitch();
        setScheduleRangeLoadState(
            StaffState.scheduleRawEntries.length || Object.keys(StaffState.freelanceReserveSchedule).length ? 'ready' : 'empty',
            { range: target }
        );
        if (StaffState.initialSelfScrollPending) {
            StaffState.initialSelfScrollPending = false;
            if (StaffState.self) scrollToMyScheduleRow();
        }
        if (staffScheduleInitialized && restoreDraft) {
            const draft = readScheduleHrDraft();
            if (draft && draft.date >= target.from && draft.date <= target.to) await restoreScheduleHrDraft(draft);
        }
        return true;
    } catch (err) {
        if (requestSeq !== staffScheduleRangeLoadSeq || controller?.signal.aborted || requestContext !== staffScheduleRequestContext() || isScheduleAbortError(err)) return false;
        console.error('goToScheduleRange error:', err);
        StaffState.rangePending = null;
        StaffState.rangeRetry = { ...target, options };
        restoreScheduleCommittedRangeUi();
        setScheduleRangeLoadState('error', {
            range: target,
            error: 'Непередбачена помилка завантаження. Спробуйте ще раз.'
        });
        return false;
    } finally {
        if (requestSeq === staffScheduleRangeLoadSeq && staffScheduleRangeAbortController === controller) {
            staffScheduleRangeAbortController = null;
        }
    }
}

async function goToWeek(monday) {
    const range = getScheduleWindowRange(monday);
    return goToScheduleRange(range.start, range.end, 'rolling');
}

function revealScheduleFreelanceStaff(staff) {
    const search = normalizeScheduleSearchText(StaffState.searchQuery);
    if (search && !scheduleStaffSearchHaystack(staff).includes(search)) StaffState.searchQuery = '';
    if (StaffState.workModeFilter === 'regular') StaffState.workModeFilter = 'freelance';
}

async function focusScheduleFreelance(staffId, date, { rangeLoaded = false } = {}) {
    const id = normalizeScheduleFocusStaffId(staffId);
    const targetDate = parseScheduleDateInput(date);
    if (!id || !targetDate || !staffScheduleInitialized) return false;
    const wrapper = document.getElementById('scheduleWrapper');
    const context = staffScheduleRequestContext();
    const dateKey = formatDateStr(targetDate);
    const loaded = StaffState.canViewSchedule && (rangeLoaded
        ? scheduleRangeDataReady() && StaffState.scheduleLoadedRange?.from <= dateKey && StaffState.scheduleLoadedRange?.to >= dateKey
        : await goToScheduleRange(targetDate, targetDate, 'custom', {
            restoreDraft: false, freelanceFocus: { staffId: id, date: dateKey }
        }));
    if (wrapper.closest('.hr-tab-content:not(.active)') || context !== staffScheduleRequestContext()) return false;

    const entry = loaded ? StaffState.freelanceReserveSchedule[`${id}_${dateKey}`] : null;
    const segment = entry && scheduleEntrySegmentsForUi(entry, entry.role_type)
        .find(item => item.workMode === 'freelance');
    if (!segment) {
        const retryFocus = StaffState.rangeRetry?.options?.freelanceFocus;
        if (!loaded && retryFocus?.staffId === id && retryFocus.date === dateKey) return false;
        showNotification(loaded
            ? 'Фріланс-вихід на цю дату більше недоступний або його видалено.'
            : 'Не вдалося відкрити фріланс-вихід. Перевірте доступ до графіка та спробуйте ще раз.', 'warning');
        return false;
    }

    const staff = { ...entry, id };
    const department = scheduleProfessionDisplayGroupKey(segment.professionKey) || scheduleDisplayDepartmentKey(staff);
    if (StaffState.activeDept !== 'all' && StaffState.activeDept !== department) {
        StaffState.activeDept = department;
        renderDeptFilter();
    }
    revealScheduleFreelanceStaff(staff);
    StaffState.focusedStaffId = null;
    StaffState.focusScrollPending = false;
    setScheduleGroupExpanded(department, true);
    if (StaffState.showLoadView) resetSchedulePrimaryViewMode();
    document.getElementById('scheduleDisplayMode').dataset.selected = 'week';
    renderSchedule();

    const target = wrapper.querySelector(`[data-freelance-staff="${id}"][data-freelance-date="${dateKey}"][data-freelance-segment="${Number(segment.id)}"]`);
    if (!target) {
        showNotification('Фріланс-вихід на цю дату більше недоступний або його видалено.', 'warning');
        return false;
    }
    target.scrollIntoView({ block: 'center', inline: 'center' });
    target.focus({ preventScroll: true });
    return true;
}

async function openScheduleDayPlan(staffId, date) {
    if (!staffScheduleInitialized && staffScheduleInitPromise) await staffScheduleInitPromise;
    if (!staffScheduleInitialized) return false;
    const normalizedStaffId = normalizeScheduleFocusStaffId(staffId);
    const targetDate = parseScheduleDateInput(date);
    if (!normalizedStaffId || !targetDate) return false;

    const currentRange = scheduleCurrentRange();
    const targetIsLoaded = scheduleRangeDataReady()
        && targetDate >= currentRange.start
        && targetDate <= currentRange.end;
    if (!targetIsLoaded) {
        const loaded = await goToWeek(getScheduleFocusStart(targetDate));
        if (!loaded) return false;
    }

    focusScheduleStaff(normalizedStaffId);
    const dateKey = formatDateStr(targetDate);
    openEditModal(normalizedStaffId, dateKey);
    return Boolean(StaffState.editingCell
        && Number(StaffState.editingCell.staffId) === normalizedStaffId
        && StaffState.editingCell.date === dateKey);
}

function prevWeek() {
    const presetRange = shiftSchedulePresetRange(-1);
    if (presetRange) {
        goToScheduleRange(presetRange.start, presetRange.end, scheduleNavigationMode());
        return;
    }
    const range = scheduleNavigationRange();
    const step = scheduleNavigationStepDays();
    goToScheduleRange(
        shiftScheduleDate(range.start, -step),
        shiftScheduleDate(range.end, -step),
        scheduleNavigationMode()
    );
}

function nextWeek() {
    const presetRange = shiftSchedulePresetRange(1);
    if (presetRange) {
        goToScheduleRange(presetRange.start, presetRange.end, scheduleNavigationMode());
        return;
    }
    const range = scheduleNavigationRange();
    const step = scheduleNavigationStepDays();
    goToScheduleRange(
        shiftScheduleDate(range.start, step),
        shiftScheduleDate(range.end, step),
        scheduleNavigationMode()
    );
}

function goToday() {
    // The day list remembers the last picked day, so «До сьогодні» must move it as well as the period.
    const dayList = document.getElementById('scheduleDayList');
    if (dayList) dayList.dataset.selectedDate = todayStr();
    goToWeek(getScheduleFocusStart(new Date()));
}

// ==========================================
// FILL WEEK MODAL
// ==========================================

// ==========================================
// MARKER MODE (owner request A-46, variant M1)
// Pick a marker, tap a cell: it saves at once through POST /api/staff/schedule/bulk.
// «Скасувати» restores the previous plan; protected cells refuse.
// ==========================================

const SCHEDULE_MARKERS = Object.freeze({
    dayoff: { label: 'Вихідний', status: 'dayoff' },
    typical: { label: 'Типова зміна', status: 'working' },
    custom: { label: 'Свій час', status: 'working' },
    vacation: { label: 'Відпустка', status: 'vacation' },
    sick: { label: 'Лікарняний', status: 'sick' }
});

const ScheduleMarkerState = {
    marker: '',
    undo: [],
    changed: 0,
    queue: Promise.resolve(),
    message: '',
    locked: false
};

// The version an undo step expects; an emptied cell has no entry, so it gets a fixed token.
const SCHEDULE_MARKER_EMPTY_VERSION = 'empty';

// Г23 brush markers next to the frozen desktop list: «template:<id>» (a profession shift template),
// «off» (the day-off chip with D's remembered type) and «erase» (the guarded clear).
function scheduleBrushTemplateById(id) {
    for (const [professionKey, list] of Object.entries(StaffState.shiftTemplates || {})) {
        const template = (Array.isArray(list) ? list : []).find(item => String(item?.id) === String(id));
        if (template) return { ...template, professionKey: normalizeProfessionKey(template.professionKey || professionKey) };
    }
    return null;
}

function scheduleMarkerConfig(marker = '') {
    if (SCHEDULE_MARKERS[marker]) return SCHEDULE_MARKERS[marker];
    if (marker === 'erase') return { label: 'Гумка', status: '', erase: true };
    if (marker === 'off') {
        const type = scheduleQuickOffType();
        return { label: SCHEDULE_QUICK_OFF_TYPES[type], status: type };
    }
    if (String(marker).startsWith('template:')) {
        const template = scheduleBrushTemplateById(String(marker).slice('template:'.length));
        return template ? { label: template.name, status: 'working', template } : null;
    }
    return null;
}

function scheduleMarkerAvailable() {
    return Boolean(StaffState.canManageSchedule && !StaffState.recoveryReadOnly && !staffScheduleAccessBlocked
        && !StaffState.showLoadView && !StaffState.showLinkView);
}

function scheduleMarkerAttendanceFact(staffId, date) {
    const record = scheduleAttendanceRecord(staffId, date);
    return Boolean(record && (record.clock_in || record.checkin_at || record.clock_out || record.checkout_at));
}

// Returns a short reason when a cell must not be changed by a marker, or '' when it may.
function scheduleMarkerProtection(staffId, date, entry = StaffState.schedule[`${staffId}_${date}`]) {
    const staff = scheduleStaffById(staffId);
    if (!staff || !canManageStaffScheduleRecord(staffId)) return 'немає права змінювати цей рядок';
    if (!isScheduleableStaffForUi(staff, date)) return 'працівник недоступний на цю дату';
    if (scheduleDayLockedForClient(date)) return '🔒 минулий день закрито';
    if (scheduleMarkerAttendanceFact(staffId, date)) return 'вже є відмітка приходу';
    if (isReplacementEntry(entry)) return 'на день є підміна';
    const segments = scheduleEntrySegmentsForUi(entry);
    if (segments.some(segment => segment.workMode === 'freelance')) return 'фріланс-зміна';
    if (segments.some(segment => segment.additionalRoles.some(role => role.compensationMode === 'paid_hourly'))) {
        return 'оплачуване суміщення';
    }
    if (segments.length > 1) return 'кілька блоків — змініть у «Плані дня»';
    return '';
}

function scheduleMarkerSegmentPayload(segment) {
    return {
        professionKey: segment.professionKey,
        workMode: segment.workMode || 'regular',
        shiftStart: segment.shiftStart,
        shiftEnd: segment.shiftEnd,
        startDayOffset: segment.startDayOffset,
        endDayOffset: segment.endDayOffset,
        breakMinutes: segment.breakMinutes || 0,
        note: segment.note || null,
        additionalRoles: (segment.additionalRoles || []).map(role => ({ ...role })),
        additionalProfessionKeys: [...(segment.additionalProfessionKeys || [])]
    };
}

function scheduleMarkerBulkEntry(staffId, date, status, segments = [], note = null) {
    const working = schedulePlanIsWorkingStatus(status) && segments.length > 0;
    const metrics = working ? schedulePlanMetrics(segments) : null;
    const primary = working ? segments[0].professionKey : null;
    return {
        staffId: Number(staffId),
        date,
        status,
        note: note || null,
        shiftStart: working ? metrics.envelopeStart : null,
        shiftEnd: working ? metrics.envelopeEnd : null,
        professionKey: primary,
        primaryProfessionKey: primary,
        segments: working ? segments.map(scheduleMarkerSegmentPayload) : []
    };
}

// The bulk entry that puts the cell back the way it was; null when the cell was empty
// (the API cannot clear a day, so an empty cell cannot be restored).
// Version of a cell for marker undo: the day plan token, or status + note for a day without a plan row.
function scheduleMarkerVersion(entry) {
    if (!entry) return null;
    return scheduleEntryPlanUpdatedAt(entry)
        || `${normalizeScheduleStatus(entry.status) || ''}|${entry.note || ''}`;
}

// What the guarded server «clear» checks before it empties the cell again.
function scheduleMarkerClearGuard(entry) {
    const token = scheduleEntryPlanUpdatedAt(entry);
    return token ? { expectedUpdatedAt: token }
        : { expectedStatus: normalizeScheduleStatus(entry?.status) || null, expectedNote: entry?.note || null };
}

function scheduleMarkerRestoreEntry(staffId, date, entry) {
    if (!entry) return null;
    const status = normalizeScheduleStatus(entry.status) || 'working';
    const primary = normalizeProfessionKey(entry.primary_profession_key || entry.primaryProfessionKey || entry.profession_key);
    const segments = schedulePlanIsWorkingStatus(status) ? scheduleEntrySegmentsForUi(entry, primary) : [];
    const restore = scheduleMarkerBulkEntry(staffId, date, status, segments, entry.note || null);
    if (primary && segments.some(segment => segment.professionKey === primary)) {
        restore.professionKey = restore.primaryProfessionKey = primary;
    }
    return restore;
}

function scheduleMarkerCustomTimes() {
    const bar = document.getElementById('scheduleMarkerBar');
    const start = normalizeSchedulePlanTimeInput(bar?.querySelector('[data-marker-start]'));
    const end = normalizeSchedulePlanTimeInput(bar?.querySelector('[data-marker-end]'));
    return start && end && start !== end ? { start, end } : null;
}

// Г16: the marker asks a person with several professions which one to paint, once per row while the marker is on.
const scheduleMarkerProfessionChoices = new Map();

function chooseScheduleMarkerProfession(staff, professions, preferred) {
    return new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.className = 'schedule-profession-picker';
        dialog.setAttribute('aria-labelledby', 'scheduleProfessionPickerTitle');
        const title = document.createElement('h2');
        title.id = 'scheduleProfessionPickerTitle';
        title.textContent = 'За якою професією ставити?';
        const who = document.createElement('p');
        who.textContent = scheduleStaffDisplayName(staff);
        const options = document.createElement('div');
        options.className = 'schedule-profession-picker-options';
        let picked = null;
        for (const professionKey of professions) {
            const option = document.createElement('button');
            option.type = 'button';
            option.className = 'schedule-template-option';
            option.textContent = professionLabel(professionKey);
            option.onclick = () => { picked = professionKey; dialog.close(); };
            options.append(option);
        }
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'btn btn-secondary schedule-template-menu-cancel';
        cancel.textContent = 'Скасувати';
        cancel.onclick = () => dialog.close();
        dialog.append(title, who, options, cancel);
        dialog.onclose = () => { dialog.remove(); resolve(picked); };
        document.body.append(dialog);
        dialog.showModal();
        const preferredIndex = Math.max(0, professions.indexOf(preferred));
        options.children[preferredIndex]?.focus();
    });
}

// Г16: blocks of the person's other professions that day stay; only this profession's block is replaced.
function scheduleMarkerOtherSegments(entry, professionKey) {
    if (!schedulePlanIsWorkingStatus(entry?.status)) return [];
    return scheduleEntrySegmentsForUi(entry).filter(current => current.professionKey !== professionKey);
}

async function scheduleMarkerTargetEntry(marker, staffId, date, cell, entry) {
    const config = scheduleMarkerConfig(marker);
    if (!config) return { error: 'Оберіть маркер.' };
    if (config.erase) {
        if (!entry) return { error: 'тут порожньо.' };
        // The eraser never clears work shown in another row. Days with several blocks, freelance
        // or a paid combination are refused earlier by scheduleMarkerProtection.
        const department = cell?.dataset.scheduleDepartment || '';
        const person = scheduleStaffById(staffId);
        if (department && person && schedulePlanIsWorkingStatus(entry.status) && staffScheduleDepartmentKeys(person).length > 1) {
            const belongsHere = scheduleRowProfessionMatcher(person, department);
            const segments = scheduleEntrySegmentsForUi(entry, person.role_type);
            if (segments.length && !segments.some(segment => belongsHere(segment.professionKey))) return { error: 'у цьому рядку порожньо.' };
        }
        return { entry: { staffId: Number(staffId), date, clear: true, ...scheduleMarkerClearGuard(entry) } };
    }
    if (!schedulePlanIsWorkingStatus(config.status)) {
        return { entry: scheduleMarkerBulkEntry(staffId, date, config.status, [], entry?.note || null) };
    }
    const staff = scheduleStaffById(staffId);
    let professionKey;
    let times;
    if (config.template) {
        // A template paints only its own profession, never mapped onto another one.
        const templateKey = config.template.professionKey;
        const row = normalizeProfessionKey(cell?.dataset.scheduleProfession);
        professionKey = staffProfessionKeys(staff).find(key => key === templateKey && (!row || row === key)) || '';
        if (!professionKey) return { error: 'шаблон іншої професії.' };
        if (!scheduleShiftTemplatesForCell(professionKey, date).some(item => String(item.id) === String(config.template.id))) {
            return { error: 'шаблон не для цього дня тижня.' };
        }
        times = { start: config.template.start, end: config.template.end };
        const segment = normalizeScheduleSegmentForUi({ professionKey, workMode: 'regular', shiftStart: times.start, shiftEnd: times.end,
            breakMinutes: 0, note: '', additionalRoles: [], additionalProfessionKeys: [] }, professionKey, { date });
        return { entry: scheduleMarkerBulkEntry(staffId, date, 'working', [...scheduleMarkerOtherSegments(entry, professionKey), segment],
            entry?.note || null) };
    }
    const rowProfession = normalizeProfessionKey(cell?.dataset.scheduleProfession
        || scheduleProfessionKeyForDepartment(staff, cell?.dataset.scheduleDepartment || '') || staff?.role_type);
    const professions = staff ? [...new Set([rowProfession, ...staffProfessionKeys(staff)])].filter(Boolean) : [rowProfession];
    professionKey = rowProfession;
    if (professions.length > 1) {
        const choiceKey = `${staffId}:${cell?.dataset.scheduleDepartment || ''}`;
        professionKey = scheduleMarkerProfessionChoices.get(choiceKey)
            || await chooseScheduleMarkerProfession(staff, professions, rowProfession);
        if (!professionKey) return { error: 'професію не вибрано, клітинку не змінено.' };
        scheduleMarkerProfessionChoices.set(choiceKey, professionKey);
    }
    if (!professionKey) return { error: 'У картці працівника немає професії.' };
    if (marker === 'custom') {
        times = scheduleMarkerCustomTimes();
        if (!times) return { error: 'Вкажіть початок і завершення у форматі гг:хх.' };
    } else {
        if (!Array.isArray(StaffState.shiftPreferences[staffId])) {
            const result = await fetchScheduleShiftPreferences(staffId);
            if (!result.success) return { error: 'Не вдалося прочитати типові зміни з HR-картки.' };
            StaffState.shiftPreferences[staffId] = result.data;
        }
        const preference = scheduleShiftPreferenceForProfessionDate(StaffState.shiftPreferences[staffId], professionKey, date);
        times = { start: preference.startTime, end: preference.endTime };
    }
    const segment = normalizeScheduleSegmentForUi({ professionKey, workMode: 'regular', shiftStart: times.start, shiftEnd: times.end,
        breakMinutes: 0, note: '', additionalRoles: [], additionalProfessionKeys: [] }, professionKey, { date });
    return { entry: scheduleMarkerBulkEntry(staffId, date, config.status, [...scheduleMarkerOtherSegments(entry, professionKey), segment],
        entry?.note || null) };
}

function scheduleMarkerSameAsCurrent(target, entry) {
    if (!entry || target.clear) return false;
    const status = normalizeScheduleStatus(entry.status);
    if (status !== target.status) return false;
    if (!schedulePlanIsWorkingStatus(status)) return true;
    const segments = scheduleEntrySegmentsForUi(entry);
    return segments.length === 1 && segments[0].shiftStart === target.segments[0]?.shiftStart
        && segments[0].shiftEnd === target.segments[0]?.shiftEnd
        && segments[0].professionKey === target.segments[0]?.professionKey;
}

function scheduleMarkerCellLabel(staffId, date) {
    const staff = scheduleStaffById(staffId);
    return `${staff ? scheduleStaffDisplayName(staff) : 'Працівник'}, ${scheduleDayLabel(date)}`;
}

function setScheduleMarkerMessage(message, options = {}) {
    ScheduleMarkerState.message = message || '';
    ScheduleMarkerState.locked = Boolean(options.locked);
    renderScheduleMarkerStatus();
}

function scheduleBrushOpen() {
    return document.body?.classList.contains('staff-schedule-brush') || false;
}

function renderScheduleMarkerStatus() {
    const status = document.querySelector('[data-marker-status]');
    if (!status) return;
    const config = scheduleMarkerConfig(ScheduleMarkerState.marker);
    const undo = status.querySelector('[data-marker-undo]');
    const text = status.querySelector('[data-marker-message]');
    const unlock = status.querySelector('[data-marker-unlock]');
    const brush = scheduleBrushOpen();
    const parts = [];
    // The phone strip shows the chosen chip itself; the status line keeps only results and refusals.
    if (config && !brush) parts.push(`Маркер «${config.label}»: торкніться клітинки — збережеться одразу. Esc — вихід.`);
    if (ScheduleMarkerState.changed) parts.push(`Змінено: ${ScheduleMarkerState.changed}.`);
    if (ScheduleMarkerState.message) parts.push(ScheduleMarkerState.message);
    else if (brush && !config) parts.push('Оберіть зміну внизу й торкайтеся клітинок.');
    text.textContent = parts.join(' ');
    undo.hidden = !ScheduleMarkerState.undo.length;
    if (unlock) unlock.hidden = !ScheduleMarkerState.locked;
    status.hidden = !parts.length;
}

async function refreshScheduleMarkerCell(staffId, date) {
    const result = await fetchSchedule(date, date);
    if (!result.success) return null;
    const key = `${staffId}_${date}`;
    const previous = StaffState.schedule[key] || null;
    const fresh = result.schedule[key] || null;
    replaceScheduleStateEntry(previous, fresh);
    replaceScheduleRawStateEntry(previous, fresh);
    return fresh;
}

async function applyScheduleMarkerToCell(cell) {
    const marker = ScheduleMarkerState.marker;
    const staffId = Number(cell?.dataset.staff);
    const date = cell?.dataset.date;
    if (!marker || !Number.isFinite(staffId) || !date) return;
    const label = scheduleMarkerCellLabel(staffId, date);
    if (!scheduleRangeDataReady() || !scheduleMarkerAvailable()) {
        setScheduleMarkerMessage('Маркери доступні після завантаження періоду.');
        return;
    }
    const rangeKey = scheduleCommittedRangeKey();
    const entry = StaffState.schedule[`${staffId}_${date}`] || null;
    const protection = scheduleMarkerProtection(staffId, date, entry);
    if (protection) {
        setScheduleMarkerMessage(`${label}: не змінено — ${protection}.`, { locked: scheduleDayLockedForClient(date) });
        return;
    }
    const target = await scheduleMarkerTargetEntry(marker, staffId, date, cell, entry);
    if (target.error) {
        setScheduleMarkerMessage(`${label}: ${target.error}`);
        return;
    }
    if (scheduleMarkerSameAsCurrent(target.entry, entry)) {
        setScheduleMarkerMessage(`${label}: вже так.`);
        return;
    }
    const overwrite = document.querySelector('#scheduleMarkerBar [data-marker-overwrite]')?.checked;
    // Painting a profession replaces only that profession's shift, so work in other rows needs no «Перезаписувати».
    const painted = schedulePlanIsWorkingStatus(target.entry.status) ? target.entry.segments?.at(-1)?.professionKey : '';
    const currentSegments = (schedulePlanIsWorkingStatus(entry?.status) ? scheduleEntrySegmentsForUi(entry) : [])
        .filter(segment => !painted || segment.professionKey === painted);
    if (!target.entry.clear && currentSegments.length && !overwrite) {
        setScheduleMarkerMessage(scheduleBrushOpen()
            ? `${label}: тут уже ${currentSegments.map(scheduleSegmentTimeLabel).join(', ')} — увімкніть ⟳ «Перезаписувати зміни».`
            : `${label}: тут уже є зміна. Увімкніть «Перезаписувати зміни».`);
        return;
    }
    const restore = scheduleMarkerRestoreEntry(staffId, date, entry);
    cell.classList.add('is-marker-pending');
    cell.setAttribute('aria-busy', 'true');
    let result;
    try {
        result = await bulkSaveSchedule([target.entry]);
    } catch {
        result = { success: false, error: 'Немає з’єднання. Перевірте клітинку перед повтором.' };
    }
    if (rangeKey !== scheduleCommittedRangeKey()) return;
    if (!result?.success) {
        cell.classList.remove('is-marker-pending');
        cell.removeAttribute('aria-busy');
        // The server day lock (SCHEDULE_DAY_LOCKED / SCHEDULE_PERIOD_LOCKED) is only shown, never re-checked here.
        setScheduleMarkerMessage(`${label}: ${scheduleableStaffErrorMessage(result || {}, 'не вдалося зберегти')}`,
            { locked: /LOCKED/.test(String(result?.code || '')) });
        return;
    }
    const fresh = await refreshScheduleMarkerCell(staffId, date);
    ScheduleMarkerState.undo.push({ staffId, date, restore, marker,
        after: target.entry.clear && !fresh ? SCHEDULE_MARKER_EMPTY_VERSION : scheduleMarkerVersion(fresh),
        clearGuard: scheduleMarkerClearGuard(fresh), label });
    ScheduleMarkerState.changed += 1;
    ScheduleMarkerState.locked = false;
    const segments = target.entry.segments || [];
    ScheduleMarkerState.message = `${label} → ${scheduleMarkerConfig(marker)?.label || 'змінено'}`
        + (segments.length ? ` ${segments.map(scheduleSegmentTimeLabel).join(', ')}` : '') + '.';
    renderSchedule();
    document.querySelector(`#scheduleBody .sch-cell[data-staff="${staffId}"][data-date="${date}"]`)?.focus({ preventScroll: true });
}

async function undoScheduleMarker() {
    const step = ScheduleMarkerState.undo.pop();
    if (!step) return;
    const current = StaffState.schedule[`${step.staffId}_${step.date}`] || null;
    if (!step.after || (scheduleMarkerVersion(current) || SCHEDULE_MARKER_EMPTY_VERSION) !== step.after) {
        setScheduleMarkerMessage(`${step.label}: клітинку вже змінили — скасування пропущено.`);
        return;
    }
    // A cell that was empty goes back to empty through the guarded server «clear».
    const request = step.restore || { staffId: step.staffId, date: step.date, clear: true, ...step.clearGuard };
    let result;
    try {
        result = await bulkSaveSchedule([request]);
    } catch {
        result = { success: false, retry: true };
    }
    if (!result?.success) {
        if (result?.retry) ScheduleMarkerState.undo.push(step);
        setScheduleMarkerMessage(`${step.label}: ${scheduleableStaffErrorMessage(result || {}, 'не вдалося скасувати')}`);
        return;
    }
    await refreshScheduleMarkerCell(step.staffId, step.date);
    ScheduleMarkerState.changed = Math.max(0, ScheduleMarkerState.changed - 1);
    ScheduleMarkerState.message = `${step.label}: повернуто.`;
    renderSchedule();
}

function queueScheduleMarkerTask(task) {
    ScheduleMarkerState.queue = ScheduleMarkerState.queue.then(task, task).catch(() => {
        setScheduleMarkerMessage('Не вдалося зберегти. Оновіть графік і повторіть.');
    });
    return ScheduleMarkerState.queue;
}

function setScheduleMarker(marker) {
    ScheduleMarkerState.marker = scheduleMarkerConfig(marker) ? marker : '';
    ScheduleMarkerState.message = '';
    ScheduleMarkerState.locked = false;
    if (!ScheduleMarkerState.marker) scheduleMarkerProfessionChoices.clear();
    const bar = document.getElementById('scheduleMarkerBar');
    if (bar) {
        bar.querySelectorAll('input[name="scheduleMarker"]').forEach(radio => {
            radio.checked = radio.value === ScheduleMarkerState.marker;
        });
        const custom = bar.querySelector('[data-marker-custom]');
        if (custom) custom.hidden = ScheduleMarkerState.marker !== 'custom';
    }
    syncScheduleMarkerMode();
}

// Leaves marker mode: no marker, no undo stack, no remembered row professions; the phone brush closes.
function exitScheduleMarkerMode() {
    document.body.classList.remove('staff-schedule-marker-open');
    ScheduleMarkerState.undo = [];
    ScheduleMarkerState.changed = 0;
    setScheduleMarker('');
    // «Готово» disappears with the strip: hand focus back to the pencil on the phone.
    if (!document.body.classList.contains('staff-schedule-compact')) return;
    requestAnimationFrame(() => {
        const pencil = document.getElementById('scheduleBrushBtn');
        if (pencil && !pencil.hidden) pencil.focus({ preventScroll: true });
    });
}

// Г23: the pencil and «Ще → Маркер змін» open and close the same phone brush.
function toggleScheduleBrush(force) {
    const open = typeof force === 'boolean' ? force : !document.body.classList.contains('staff-schedule-marker-open');
    if (!open) {
        exitScheduleMarkerMode();
        return;
    }
    document.body.classList.add('staff-schedule-marker-open');
    ScheduleMarkerState.message = '';
    ScheduleMarkerState.locked = false;
    syncScheduleMarkerMode();
}

// A second tap with the same chip on the cell the brush just filled takes that change back.
function scheduleBrushSecondTap(cell) {
    const step = ScheduleMarkerState.undo[ScheduleMarkerState.undo.length - 1];
    if (!scheduleBrushOpen() || !step || step.marker !== ScheduleMarkerState.marker) return false;
    if (step.staffId !== Number(cell?.dataset.staff) || step.date !== cell?.dataset.date) return false;
    const current = StaffState.schedule[`${step.staffId}_${step.date}`] || null;
    return (scheduleMarkerVersion(current) || SCHEDULE_MARKER_EMPTY_VERSION) === step.after;
}

function bindScheduleMarkerBar() {
    const bar = document.getElementById('scheduleMarkerBar');
    const wrapper = document.getElementById('scheduleWrapper');
    if (!bar || !wrapper || bar.dataset.bound === 'true') return;
    bar.dataset.bound = 'true';
    bar.addEventListener('change', event => {
        const radio = event.target.closest('input[name="scheduleMarker"]');
        if (radio) setScheduleMarker(radio.value);
        if (event.target.matches('[data-marker-start], [data-marker-end]')) {
            const time = normalizeSchedulePlanTimeInput(event.target);
            if (time) event.target.value = time;
        }
    });
    const status = document.querySelector('[data-marker-status]');
    status?.querySelector('[data-marker-undo]')?.addEventListener('click', () => queueScheduleMarkerTask(undoScheduleMarker));
    status?.querySelector('[data-marker-exit]')?.addEventListener('click', exitScheduleMarkerMode);
    document.getElementById('scheduleBrushBtn')?.addEventListener('click', () => toggleScheduleBrush());
    bindScheduleBrushStrip(document.querySelector('[data-brush-strip]'));
    // Capture phase: in marker mode a cell tap saves instead of opening the shift dialog.
    const intercept = event => {
        if (!ScheduleMarkerState.marker) return;
        if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
        const tbody = document.getElementById('scheduleBody');
        const cell = scheduleCellFromEvent(event, tbody);
        if (!cell) return;
        event.preventDefault();
        event.stopPropagation();
        if (cell.classList.contains('is-marker-pending')) return;
        queueScheduleMarkerTask(() => (scheduleBrushSecondTap(cell) ? undoScheduleMarker() : applyScheduleMarkerToCell(cell)));
    };
    wrapper.addEventListener('click', intercept, true);
    wrapper.addEventListener('keydown', intercept, true);
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && scheduleBrushOpen()
            && !document.querySelector('dialog[open], .sch-modal-overlay.visible, .schedule-more-menu:not([hidden])')) {
            exitScheduleMarkerMode();
            return;
        }
        if (event.key !== 'Escape' || !ScheduleMarkerState.marker) return;
        if (document.querySelector('dialog[open], .sch-modal-overlay.visible')) return;
        setScheduleMarker('');
    });
}

// ---------- Г23 phone brush strip ----------

// Professions of the people now in the table that have shift templates.
function scheduleBrushProfessionKeys() {
    const ids = new Set([...document.querySelectorAll('#scheduleBody .sch-cell[data-staff]')].map(cell => Number(cell.dataset.staff)));
    const keys = new Set();
    ids.forEach(id => staffProfessionKeys(scheduleStaffById(id) || {}).forEach(key => keys.add(key)));
    return [...keys].filter(key => Array.isArray(StaffState.shiftTemplates?.[key]) && StaffState.shiftTemplates[key].length);
}

function scheduleBrushChip(marker, title, detail = '', extraClass = '') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `schedule-brush-chip ${extraClass}`.trim();
    button.dataset.brushMarker = marker;
    button.setAttribute('aria-pressed', 'false');
    const strong = document.createElement('strong');
    strong.textContent = title;
    button.append(strong);
    if (detail) {
        const small = document.createElement('small');
        small.textContent = detail;
        button.append(small);
    }
    return button;
}

function renderScheduleBrushStrip(strip) {
    const professions = scheduleBrushProfessionKeys();
    const offType = scheduleQuickOffType();
    const signature = JSON.stringify([offType, professions.map(key => [key, StaffState.shiftTemplates[key]
        .map(item => [item?.id, item?.name, item?.start, item?.end])])]);
    if (strip.dataset.signature !== signature) {
        strip.dataset.signature = signature;
        const chips = document.createElement('div');
        chips.className = 'schedule-brush-chips';
        chips.append(scheduleBrushChip('typical', 'Типова', 'з HR-картки', 'is-typical'));
        for (const key of professions) {
            const group = document.createElement('span');
            group.className = 'schedule-brush-group';
            group.setAttribute('role', 'group');
            group.setAttribute('aria-label', professionLabel(key));
            const label = document.createElement('span');
            label.className = 'schedule-brush-group-label';
            label.setAttribute('aria-hidden', 'true');
            label.textContent = professionLabel(key);
            group.append(label);
            for (const template of StaffState.shiftTemplates[key]) {
                if (!template?.start || !template?.end) continue;
                group.append(scheduleBrushChip(`template:${template.id}`, template.name,
                    scheduleShortTimeRange(template.start, template.end), 'is-template'));
            }
            chips.append(group);
        }
        const off = document.createElement('span');
        off.className = 'schedule-brush-off';
        const type = document.createElement('select');
        type.className = 'schedule-brush-off-type';
        type.dataset.brushOffType = '';
        type.setAttribute('aria-label', 'Тип дня');
        for (const [value, text] of Object.entries(SCHEDULE_QUICK_OFF_TYPES)) type.append(new Option(text, value));
        type.value = offType;
        off.append(scheduleBrushChip('off', SCHEDULE_QUICK_OFF_TYPES[offType], '', 'is-off'), type);
        chips.append(off, scheduleBrushChip('erase', 'Гумка', 'очистити', 'is-erase'));
        const overwrite = document.createElement('button');
        overwrite.type = 'button';
        overwrite.className = 'schedule-brush-chip schedule-brush-overwrite';
        overwrite.dataset.brushOverwrite = '';
        overwrite.title = 'Перезаписувати зміни';
        overwrite.setAttribute('aria-label', 'Перезаписувати зміни');
        overwrite.setAttribute('aria-pressed', 'false');
        overwrite.textContent = '⟳';
        chips.append(overwrite);
        const done = document.createElement('button');
        done.type = 'button';
        done.className = 'btn-page-primary schedule-brush-done';
        done.dataset.brushExit = '';
        done.textContent = 'Готово';
        strip.replaceChildren(chips, done);
    }
    strip.querySelectorAll('[data-brush-marker]').forEach(chip => {
        chip.setAttribute('aria-pressed', String(chip.dataset.brushMarker === ScheduleMarkerState.marker));
    });
    const checkbox = document.querySelector('#scheduleMarkerBar [data-marker-overwrite]');
    strip.querySelector('[data-brush-overwrite]')?.setAttribute('aria-pressed', String(Boolean(checkbox?.checked)));
}

function bindScheduleBrushStrip(strip) {
    if (!strip) return;
    strip.addEventListener('click', event => {
        const chip = event.target.closest('[data-brush-marker]');
        if (chip) {
            // A second tap on the chosen chip puts the brush down again.
            setScheduleMarker(chip.dataset.brushMarker === ScheduleMarkerState.marker ? '' : chip.dataset.brushMarker);
            return;
        }
        if (event.target.closest('[data-brush-overwrite]')) {
            const checkbox = document.querySelector('#scheduleMarkerBar [data-marker-overwrite]');
            if (checkbox) checkbox.checked = !checkbox.checked;
            renderScheduleBrushStrip(strip);
            return;
        }
        if (event.target.closest('[data-brush-exit]')) exitScheduleMarkerMode();
    });
    strip.addEventListener('change', event => {
        if (!event.target.matches('[data-brush-off-type]')) return;
        rememberScheduleQuickOffType(event.target.value);
        setScheduleMarker('off');
    });
}

// The fixed strip must never cover the last row: the table gets its height as bottom room.
let scheduleBrushObserver = null;
function trackScheduleBrushHeight(open) {
    const slot = document.getElementById('scheduleMarkerSlot');
    if (!open || !slot || typeof ResizeObserver !== 'function') {
        scheduleBrushObserver?.disconnect();
        scheduleBrushObserver = null;
        document.body.style.removeProperty('--schedule-brush-h');
        return;
    }
    if (scheduleBrushObserver) return;
    scheduleBrushObserver = new ResizeObserver(() => {
        document.body.style.setProperty('--schedule-brush-h', `${Math.ceil(slot.getBoundingClientRect().height)}px`);
    });
    scheduleBrushObserver.observe(slot);
}

// Called after every table render: shows the bar, marks protected cells for the active marker.
function syncScheduleMarkerMode() {
    bindScheduleMarkerBar();
    const bar = document.getElementById('scheduleMarkerBar');
    const wrapper = document.getElementById('scheduleWrapper');
    if (!bar || !wrapper) return;
    const dayList = document.getElementById('scheduleDayList');
    const available = scheduleMarkerAvailable() && (!dayList || dayList.hidden) && !wrapper.classList.contains('has-day-list');
    bar.hidden = !available;
    const body = document.body;
    if (!available && body.classList.contains('staff-schedule-marker-open')) {
        body.classList.remove('staff-schedule-marker-open');
        ScheduleMarkerState.undo = [];
        ScheduleMarkerState.changed = 0;
    }
    const compact = body.classList.contains('staff-schedule-compact');
    const brushOpen = available && compact && body.classList.contains('staff-schedule-marker-open');
    // Template, day-off-type and eraser chips live only in the phone strip.
    if (!available || (!brushOpen && !SCHEDULE_MARKERS[ScheduleMarkerState.marker])) ScheduleMarkerState.marker = '';
    body.classList.toggle('staff-schedule-brush', brushOpen);
    const brushBtn = document.getElementById('scheduleBrushBtn');
    if (brushBtn) {
        brushBtn.hidden = !available;
        brushBtn.setAttribute('aria-pressed', String(brushOpen));
    }
    const strip = document.querySelector('[data-brush-strip]');
    if (strip) {
        strip.hidden = !brushOpen;
        if (brushOpen) renderScheduleBrushStrip(strip);
    }
    trackScheduleBrushHeight(brushOpen);
    const active = Boolean(ScheduleMarkerState.marker);
    wrapper.classList.toggle('is-marker-mode', active);
    if (active) wrapper.dataset.marker = ScheduleMarkerState.marker;
    else delete wrapper.dataset.marker;
    document.querySelectorAll('#scheduleBody .sch-cell').forEach(cell => {
        const reason = active ? scheduleMarkerProtection(Number(cell.dataset.staff), cell.dataset.date) : '';
        if (reason) {
            cell.dataset.markerProtected = reason;
            cell.setAttribute('aria-description', 'Маркер не змінить: ' + reason);
        } else if (cell.dataset.markerProtected) {
            delete cell.dataset.markerProtected;
            cell.removeAttribute('aria-description');
        }
    });
    renderScheduleMarkerStatus();
}

function openFillWeekModal() {
    if (!scheduleRangeDataReady()) {
        showNotification('Заповнення доступне після успішного завантаження періоду', 'error');
        return;
    }
    const select = document.getElementById('fillStaffSelect');
    const filtered = scheduleVisibleStaff();

    select.innerHTML = '<option value="all">Всі видимі працівники</option>';
    for (const emp of filtered) {
        select.innerHTML += `<option value="${normalizeScheduleStaffId(emp.id)}">${escapeHtml(scheduleStaffDisplayName(emp))} — ${escapeHtml(emp.position)}</option>`;
    }

    document.getElementById('fillStatus').value = 'working';
    document.getElementById('fillNote').value = '';
    renderSchedulePlanEditor('fill', [createSchedulePlanSegment('fill')]);
    toggleFillTimeFields();
    updateFillWeekModalCopy();
    const overlay = document.getElementById('fillWeekOverlay');
    _staffFillInitialState = getStaffFillState();
    overlay?.classList.add('visible');
    if (window.ModalLayer) window.ModalLayer.ensureTopLayer(overlay);
    if (window.UnsafeDismissGuard && overlay) window.UnsafeDismissGuard.remember(overlay);
}

async function closeFillWeekModal(force = false) {
    const overlay = document.getElementById('fillWeekOverlay');
    if (!overlay || !overlay.classList.contains('visible')) return true;

    const closeNow = () => {
        overlay?.classList.remove('visible');
        _staffFillInitialState = getStaffFillState();
    };
    if (window.UnsafeDismissGuard && overlay) {
        return window.UnsafeDismissGuard.attemptCloseEditableSurface(overlay, closeNow, {
            force,
            isDirty: () => getStaffFillState() !== _staffFillInitialState,
            message: 'Є незбережені зміни заповнення тижня. Закрити без збереження?',
            okText: 'Закрити без збереження',
            cancelText: 'Повернутись'
        });
    }
    closeNow();
    return true;
}

function toggleFillTimeFields() {
    const status = document.getElementById('fillStatus')?.value;
    const visible = schedulePlanIsWorkingStatus(status);
    const editor = document.getElementById('fillDayPlanEditor');
    if (editor) editor.hidden = !visible;
    const warning = document.getElementById('fillNonWorkingWarning');
    if (warning) warning.hidden = visible;
    if (visible && !readSchedulePlanSegments('fill').length) renderSchedulePlanEditor('fill', []);
    updateSchedulePlanSummary('fill');
}

async function handleFillWeekSave() {
    if (_staffFillMutationPending) return;
    if (!scheduleRangeDataReady()) {
        showNotification('Період графіка змінився. Відкрийте заповнення повторно.', 'error');
        return;
    }
    const staffValue = document.getElementById('fillStaffSelect')?.value;
    const status = document.getElementById('fillStatus')?.value;
    const showTime = schedulePlanIsWorkingStatus(status);
    const note = document.getElementById('fillNote')?.value.trim() || null;

    // Get selected days (checkboxes)
    const checkedDays = [];
    document.querySelectorAll('#fillDaysRow input[type=checkbox]:checked').forEach(cb => {
        checkedDays.push(parseInt(cb.value));
    });
    if (checkedDays.length === 0) {
        showNotification('Оберіть хоча б один день', 'error');
        return;
    }

    // Determine which staff to fill
    let targetStaff;
    if (staffValue === 'all') {
        targetStaff = scheduleVisibleStaff();
    } else {
        const selectedStaffId = normalizeScheduleStaffId(staffValue);
        targetStaff = StaffState.staff.filter(s => normalizeScheduleStaffId(s.id) === selectedStaffId);
    }
    targetStaff = uniqueScheduleStaffById(scheduleableStaffForUi(targetStaff));

    const validation = validateSchedulePlan('fill', { staff: targetStaff });
    if (!validation.valid) {
        updateSchedulePlanSummary('fill');
        showNotification(validation.errors[0] || 'Перевірте шаблон часових блоків', 'error');
        return;
    }
    const professionKey = showTime ? validation.primaryProfessionKey : null;
    const segmentTemplate = showTime ? validation.segments.map(segment => ({
        professionKey: segment.professionKey,
        workMode: segment.workMode,
        shiftStart: segment.shiftStart,
        shiftEnd: segment.shiftEnd,
        startDayOffset: segment.startDayOffset,
        endDayOffset: segment.endDayOffset,
        breakMinutes: segment.breakMinutes,
        note: segment.note || null,
        additionalRoles: (segment.additionalRoles || []).map(role => ({ ...role })),
        additionalProfessionKeys: [...segment.additionalProfessionKeys]
    })) : [];

    if (showTime) {
        _staffFillMutationPending = true;
        updateSchedulePlanSummary('fill');
        const profileResult = await ensureScheduleShiftPreferencesForStaff(targetStaff);
        _staffFillMutationPending = false;
        updateSchedulePlanSummary('fill');
        if (!profileResult.success) {
            showNotification(`Не вдалося прочитати типові зміни з HR-картки: ${profileResult.failures.slice(0, 3).join(', ')}`, 'error');
            return;
        }
    }

    // Build entries for the visible period; selected weekdays stay as a filter inside that period.
    const dates = getScheduleDates();
    const entries = [];
    for (const emp of targetStaff) {
        const staffId = normalizeScheduleStaffId(emp.id);
        const preferences = StaffState.shiftPreferences[staffId] || [];
        for (const d of dates) {
            const date = formatDateStr(d);
            if (!checkedDays.includes(d.getDay())) continue;
            if (!isScheduleableStaffForUi(emp, date)) continue;
            const segments = showTime ? scheduleSegmentsWithShiftPreferences(segmentTemplate, preferences, date) : [];
            const metrics = showTime ? schedulePlanMetrics(segments) : { envelopeStart: null, envelopeEnd: null };
            entries.push({
                staffId,
                date,
                shiftStart: showTime ? metrics.envelopeStart : null,
                shiftEnd: showTime ? metrics.envelopeEnd : null,
                status,
                note,
                professionKey,
                primaryProfessionKey: professionKey,
                segments: segments.map(segment => ({
                    ...segment,
                    additionalRoles: (segment.additionalRoles || []).map(role => ({ ...role })),
                    additionalProfessionKeys: [...(segment.additionalProfessionKeys || [])]
                }))
            });
        }
    }

    if (entries.length === 0) {
        showNotification('Нічого заповнювати', 'error');
        return;
    }

    const currentRange = scheduleCurrentRange();
    const currentMode = StaffState.rangeMode || 'custom';
    const rangeLabel = formatScheduleRangeLabel(dates[0], getScheduleRangeEnd(dates));
    const needsConfirmation = dates.length > STAFF_SCHEDULE_WINDOW_DAYS
        || entries.length >= STAFF_SCHEDULE_BULK_CONFIRM_ENTRY_THRESHOLD;
    _staffFillMutationPending = true;
    updateSchedulePlanSummary('fill');
    try {
        if (needsConfirmation) {
            const confirmLines = [
                `Заповнити ${entries.length} записів за період ${rangeLabel}?`,
                '',
                `Працівників: ${targetStaff.length}`,
                `Днів у періоді: ${dates.length}`,
                `Блоків у шаблоні: ${segmentTemplate.length}`,
                `Вибрані дні тижня: ${selectedWeekdayLabels(checkedDays) || '-'}`,
                'Час: з HR-карток staff_shift_preferences; fallback лише якщо в профілі немає типового часу.',
                '',
                'Існуючі записи для цих дат і працівників можуть бути оновлені.'
            ];
            if (!await confirmModal(confirmLines.join('\n'), { type: 'warning', okText: 'Заповнити' })) return;
        }

        const result = await bulkSaveSchedule(entries);
        if (result.success) {
            closeFillWeekModal(true);
            showNotification(`Заповнено ${result.count} записів`);
            await goToScheduleRange(currentRange.start, currentRange.end, currentMode);
        } else {
            showNotification(scheduleableStaffErrorMessage(result, 'Помилка збереження'), 'error');
        }
    } finally {
        _staffFillMutationPending = false;
        updateSchedulePlanSummary('fill');
    }
}

// ==========================================
// COPY WEEK
// ==========================================

let staffCopyWeekPending = false;
let staffCopyWeekPreviewSeq = 0;

function scheduleCopyWeekScope() {
    const department = StaffState.activeDept || 'all';
    const teamOnly = !canManageBusinessSchedule();
    const visibleStaffIds = scheduleCopyWeekVisibleStaffIds();
    const scope = {
        department,
        mode: teamOnly ? 'explicit_staff_ids' : scheduleCopyWeekModeForDepartment(department),
        staffIds: teamOnly ? visibleStaffIds.filter(canManageStaffScheduleRecord) : visibleStaffIds
    };
    const label = teamOnly
        ? (department === 'all' ? 'видимих працівників вашого підрозділу'
            : 'видимих працівників вашого підрозділу в категорії «' + scheduleDisplayDepartmentLabel(department) + '»')
        : (department === 'all' ? 'всіх відділів' : 'відділу «' + scheduleDisplayDepartmentLabel(department) + '»');
    return { scope, label, teamOnly };
}

function fillScheduleCopyWeekTargets(select, sourceMonday) {
    const previous = select.value;
    const options = [1, 2, 3, 4].map(weeks => {
        const monday = shiftScheduleDate(parseScheduleDateInput(sourceMonday), weeks * 7);
        const label = formatScheduleWeekLabel(monday, { long: true });
        return new Option(weeks === 1 ? `${label} (наступний)` : label, formatDateStr(monday));
    });
    select.replaceChildren(...options);
    select.value = options.some(option => option.value === previous) ? previous : options[0].value;
}

async function previewScheduleCopyWeek(dialog, scope) {
    const source = dialog.querySelector('[data-copy-week-source]').value;
    const target = dialog.querySelector('[data-copy-week-target]').value;
    const summary = dialog.querySelector('[data-copy-week-summary]');
    const confirm = dialog.querySelector('[data-copy-week-confirm]');
    const pair = formatScheduleWeekPair(source, target, { long: true });
    const seq = ++staffCopyWeekPreviewSeq;
    confirm.disabled = true;
    dialog.dataset.copyWeekReady = 'false';
    summary.textContent = `${pair}: перевіряємо…`;
    let preview;
    try {
        preview = await copyWeekSchedule(source, target, { dryRun: true, scope });
    } catch {
        preview = { success: false, error: 'Не вдалося перевірити тиждень. Перевірте з’єднання.' };
    }
    if (seq !== staffCopyWeekPreviewSeq || !dialog.open) return;
    if (!preview.success) {
        summary.textContent = scheduleableStaffErrorMessage(preview, 'Не вдалося підготувати копіювання тижня');
        return;
    }
    const targetLabel = formatScheduleWeekLabel(target, { long: true });
    if (preview.conflicts > 0) {
        summary.textContent = `${pair}. У тижні ${targetLabel} вже є записів: ${preview.conflicts}. Їх не змінюємо — оберіть інший тиждень.`;
        return;
    }
    if (!preview.count) {
        summary.textContent = `${pair}. У тижні ${formatScheduleWeekLabel(source, { long: true })} немає записів для копіювання.`;
        return;
    }
    summary.textContent = `${pair}. Працівників: ${preview.staffCount || 0}, записів: ${preview.count}. У цільовому тижні записів немає.`;
    dialog.dataset.copyWeekReady = 'true';
    confirm.disabled = false;
}

function openScheduleCopyWeekDialog(scope, label) {
    const dialog = document.getElementById('scheduleCopyWeekDialog');
    if (!dialog) return Promise.resolve(null);
    const sourceSelect = dialog.querySelector('[data-copy-week-source]');
    const targetSelect = dialog.querySelector('[data-copy-week-target]');
    const weeks = scheduleCopyWeekSourceOptions();
    const defaultSource = scheduleCopyWeekDefaultSource(weeks);
    sourceSelect.replaceChildren(...weeks.map(monday => new Option(formatScheduleWeekLabel(monday, { long: true }), formatDateStr(monday))));
    sourceSelect.value = formatDateStr(defaultSource);
    fillScheduleCopyWeekTargets(targetSelect, defaultSource);
    targetSelect.value = formatDateStr(shiftScheduleDate(defaultSource, 7));
    dialog.querySelector('[data-copy-week-scope]').textContent = `Графік ${label}: 7 днів з понеділка по неділю.`;
    return new Promise(resolve => {
        const preview = () => previewScheduleCopyWeek(dialog, scope);
        const onSource = () => {
            fillScheduleCopyWeekTargets(targetSelect, sourceSelect.value);
            preview();
        };
        const confirm = dialog.querySelector('[data-copy-week-confirm]');
        const cancel = dialog.querySelector('[data-copy-week-cancel]');
        let result = null;
        const onConfirm = () => {
            if (dialog.dataset.copyWeekReady !== 'true') return;
            result = { fromMonday: sourceSelect.value, toMonday: targetSelect.value };
            dialog.close();
        };
        const onCancel = () => dialog.close();
        const onClose = () => {
            staffCopyWeekPreviewSeq++;
            sourceSelect.removeEventListener('change', onSource);
            targetSelect.removeEventListener('change', preview);
            confirm.removeEventListener('click', onConfirm);
            cancel.removeEventListener('click', onCancel);
            document.getElementById('scheduleMoreBtn')?.focus({ preventScroll: true });
            resolve(result);
        };
        sourceSelect.addEventListener('change', onSource);
        targetSelect.addEventListener('change', preview);
        confirm.addEventListener('click', onConfirm);
        cancel.addEventListener('click', onCancel);
        dialog.addEventListener('close', onClose, { once: true });
        dialog.showModal();
        sourceSelect.focus();
        preview();
    });
}

async function handleCopyWeek() {
    if (staffCopyWeekPending) return;
    if (!scheduleRangeDataReady()) {
        showNotification('Копіювання доступне після успішного завантаження періоду', 'error');
        return;
    }
    if (!canCopyWeekInCurrentRange()) {
        showNotification(`Копіювання тижня недоступне для періоду ${scheduleCurrentRangeLabel()}`, 'error');
        return;
    }
    const { scope, label, teamOnly } = scheduleCopyWeekScope();
    if (teamOnly && !scope.staffIds.length) {
        showNotification('У вибраній категорії немає видимих працівників, графік яких ви можете копіювати.', 'warning');
        return;
    }

    staffCopyWeekPending = true;
    const copyBtn = document.getElementById('copyWeekBtn');
    if (copyBtn) {
        copyBtn.disabled = true;
        copyBtn.setAttribute('aria-disabled', 'true');
    }
    try {
        const choice = await openScheduleCopyWeekDialog(scope, label);
        if (!choice) return;
        const result = await copyWeekSchedule(choice.fromMonday, choice.toMonday, { scope, rejectConflicts: true });
        const pair = formatScheduleWeekPair(choice.fromMonday, choice.toMonday);
        if (result.success) {
            showNotification(`Скопійовано ${result.count} записів: ${pair}`);
            await goToWeek(parseScheduleDateInput(choice.toMonday));
        } else if (result.code === 'SCHEDULE_COPY_WEEK_TARGET_CONFLICT') {
            showNotification('Цільовий тиждень змінився після перевірки. Копіювання зупинено; оновіть графік і повторіть дію.', 'error');
        } else {
            showNotification(scheduleableStaffErrorMessage(result, 'Помилка копіювання'), 'error');
        }
    } catch (error) {
        showNotification('Не вдалося скопіювати тиждень. Перевірте з’єднання та повторіть спробу.', 'error');
    } finally {
        staffCopyWeekPending = false;
        if (copyBtn) {
            copyBtn.disabled = !scheduleRangeDataReady() || !StaffState.canManageSchedule;
            copyBtn.setAttribute('aria-disabled', copyBtn.disabled ? 'true' : 'false');
        }
    }
}

// ==========================================
// LOAD VIEW (Excel-like daily workload)
// ==========================================

function renderLoadView() {
    const dates = getScheduleDates();
    const today = todayStr();
    syncScheduleRangeLayout('loadViewWrapper', dates, 'load');
    const filtered = scheduleVisibleStaff();
    renderScheduleStaffFilterInfo(filtered);

    // Header
    const thead = document.getElementById('loadViewHead');
    let headHtml = '<tr><th scope="col">Показник</th>';
    for (const d of dates) {
        const ds = formatDateStr(d);
        const isToday = ds === today;
        headHtml += `<th scope="col" class="${isToday ? 'today' : ''}">
            <span class="th-date">${d.getDate()}</span>
            <span class="th-day">${STAFF_SCHEDULE_DAYS_UK[d.getDay()]}</span>
        </th>`;
    }
    headHtml += '<th scope="col">Разом</th></tr>';
    thead.innerHTML = headHtml;

    // Calculate stats per day
    const statuses = ['working', 'remote', 'dayoff', 'vacation', 'sick', 'unset'];
    const statusNames = { working: 'На роботі', remote: 'Віддалено', dayoff: 'Вихідні', vacation: 'Відпустка', sick: 'Лікарняний', unset: 'Не заповнено' };
    const statusCss = { working: 'working', remote: 'remote', dayoff: 'dayoff', vacation: 'vacation', sick: 'sick', unset: 'unset' };

    const dayStats = dates.map(d => {
        const ds = formatDateStr(d);
        const counts = { working: 0, remote: 0, dayoff: 0, vacation: 0, sick: 0, unset: 0, total: filtered.length };
        for (const emp of filtered) {
            const entry = StaffState.schedule[`${emp.id}_${ds}`];
            const status = entry ? entry.status : 'unset';
            if (counts[status] !== undefined) counts[status]++;
            else counts.unset++;
        }
        return counts;
    });

    // Render rows per status
    const tbody = document.getElementById('loadViewBody');
    let bodyHtml = '';

    for (const status of statuses) {
        const weekTotal = dayStats.reduce((sum, d) => sum + d[status], 0);
        bodyHtml += `<tr class="load-row-status">`;
        bodyHtml += `<td>${statusNames[status]}</td>`;
        for (const day of dayStats) {
            const val = day[status];
            bodyHtml += `<td class="${val > 0 ? 'load-cell-' + statusCss[status] : ''}">${val || '-'}</td>`;
        }
        bodyHtml += `<td class="load-cell-total">${weekTotal}</td>`;
        bodyHtml += `</tr>`;
    }

    // Total active row
    bodyHtml += `<tr class="load-total"><td>Всього працює</td>`;
    for (const day of dayStats) {
        const active = day.working + day.remote;
        bodyHtml += `<td class="load-cell-working">${active}</td>`;
    }
    const totalActive = dayStats.reduce((sum, d) => sum + d.working + d.remote, 0);
    bodyHtml += `<td class="load-cell-total">${totalActive}</td></tr>`;

    // Department breakdown (if showing all departments)
    if (StaffState.activeDept === 'all') {
        const grouped = groupStaffByScheduleDepartment(filtered, { grouping: 'membership' });
        bodyHtml += `<tr><td colspan="${dates.length + 2}" style="padding:8px 16px;font-weight:800;font-size:12px;color:var(--gray-500);background:var(--gray-50);border-top:2px solid var(--gray-200)">По відділах (на роботі + віддалено)</td></tr>`;

        for (const dept of scheduleDepartmentRenderOrder(grouped)) {
            const deptStaff = grouped[dept] || [];
            if (deptStaff.length === 0) continue;
            const icon = renderScheduleCrmIcon(DEPT_ICONS[dept], 'load-dept-icon schedule-crm-icon');
            const label = scheduleDisplayDepartmentLabel(dept);
            bodyHtml += `<tr class="load-row-status"><td><span class="load-dept-label">${icon}<span>${escapeHtml(label)}</span></span></td>`;
            for (const d of dates) {
                const ds = formatDateStr(d);
                let active = 0;
                for (const emp of deptStaff) {
                    const entry = StaffState.schedule[`${emp.id}_${ds}`];
                    const status = entry ? entry.status : 'unset';
                    if (status === 'working' || status === 'remote') active++;
                }
                const ratio = active / deptStaff.length;
                const cls = ratio >= 0.7 ? 'load-cell-working' : ratio >= 0.4 ? 'load-cell-remote' : 'load-cell-sick';
                bodyHtml += `<td class="${cls}">${active}/${deptStaff.length}</td>`;
            }
            const weekActive = dates.reduce((sum, d) => {
                const ds = formatDateStr(d);
                let cnt = 0;
                for (const emp of deptStaff) {
                    const entry = StaffState.schedule[`${emp.id}_${ds}`];
                    const status = entry ? normalizeScheduleStatus(entry.status) : 'unset';
                    if (status === 'working' || status === 'remote') cnt++;
                }
                return sum + cnt;
            }, 0);
            bodyHtml += `<td class="load-cell-total">${weekActive}</td></tr>`;
        }
    }

    tbody.innerHTML = bodyHtml;
}

// ==========================================
// SCHEDULE PHOTO REVIEW
// ==========================================

const scheduleOcrState = { preview: null, busy: false, blocked: false };
const OCR_ACTIONS = { create: 'Нова зміна', update: 'Оновлення', no_change: 'Без змін',
    conflict: 'Конфлікт — перевірте заміну', invalid: 'Потрібне ручне виправлення',
    staff_not_found: 'Працівника не знайдено', ambiguous_staff: 'Кілька збігів працівника' };
const OCR_STATUSES = { working: 'Робочий день', remote: 'Віддалено', dayoff: 'Вихідний', vacation: 'Відпустка', sick: 'Лікарняний' };

function scheduleOcrMessage(text) {
    document.getElementById('scheduleOcrStatus').textContent = text;
}

function updateScheduleOcrButtons() {
    const panel = document.getElementById('scheduleOcrPanel');
    if (!panel) return;
    panel.setAttribute('aria-busy', String(scheduleOcrState.busy));
    document.querySelectorAll('#scheduleOcrForm input').forEach(input => { input.disabled = scheduleOcrState.busy; });
    const previewButton = document.getElementById('scheduleOcrPreviewBtn');
    previewButton.disabled = scheduleOcrState.busy || scheduleOcrState.blocked || !!scheduleOcrState.preview;
    previewButton.textContent = scheduleOcrState.busy ? 'Зачекайте…' : 'Розпізнати й перевірити';
    const selected = [...panel.querySelectorAll('[data-ocr-row]:checked')];
    const conflictsConfirmed = selected.every(input => input.dataset.conflict !== 'true'
        || panel.querySelector(`[data-ocr-conflict="${input.dataset.ocrRow}"]`)?.checked);
    document.getElementById('scheduleOcrApplyBtn').disabled = scheduleOcrState.busy || scheduleOcrState.blocked
        || !scheduleOcrState.preview || !selected.length || !conflictsConfirmed
        || !document.getElementById('scheduleOcrApplyConfirm').checked;
    panel.querySelectorAll('#scheduleOcrReview input').forEach(input => {
        input.disabled = scheduleOcrState.busy || scheduleOcrState.blocked || input.dataset.blocked === 'true';
    });
}

function scheduleOcrPlanText(plan) {
    if (!plan) return 'Немає зміни';
    return [OCR_STATUSES[plan.status] || plan.status, plan.startTime && plan.endTime
        ? `${plan.startTime}–${plan.endTime}` : ''].filter(Boolean).join(' · ');
}

function renderScheduleOcrPreview(preview) {
    document.getElementById('scheduleOcrReview').hidden = false;
    document.getElementById('scheduleOcrReviewSummary').textContent = `${preview.rows.length} рядків. Виберіть перевірені зміни. Нерозпізнані рядки виправте у звичайному редакторі графіка.`;
    document.getElementById('scheduleOcrRows').innerHTML = preview.rows.map((row, index) => {
        const allowed = ['create', 'update', 'no_change', 'conflict'].includes(row.action);
        const issues = [...(row.issues || []), ...(row.sourceIssues || [])]
            .map(issue => typeof issue === 'string' ? issue : issue.message || '').filter(Boolean).join('; ');
        return `<article class="schedule-ocr-row" data-action="${escapeHtml(row.action)}">
            <label class="schedule-ocr-check"><input type="checkbox" data-ocr-row="${index}" data-conflict="${row.action === 'conflict'}" data-blocked="${!allowed}" ${allowed ? '' : 'disabled'}>
                <strong>${escapeHtml(row.employeeName)} · ${escapeHtml(row.date)}</strong></label>
            <p>${escapeHtml(OCR_ACTIONS[row.action] || 'Потрібна перевірка')}</p>
            <p>Зараз: ${escapeHtml(allowed ? scheduleOcrPlanText(row.expectedCurrentState) : 'Не перевірено')}</p>
            <p>Пропонується: ${escapeHtml(row.proposedState ? scheduleOcrPlanText(row.proposedState) : 'Потрібне уточнення')}</p>
            ${row.matchedStaff ? `<p>Працівник: ${escapeHtml(row.matchedStaff.displayName || row.matchedStaff.name)}</p>` : ''}
            ${issues ? `<p class="schedule-ocr-issues">${escapeHtml(issues)}</p>` : ''}
            ${row.action === 'conflict' ? `<label class="schedule-ocr-check"><input type="checkbox" data-ocr-conflict="${index}"> Я перевірив поточну зміну та погоджую її заміну.</label>` : ''}
        </article>`;
    }).join('');
    updateScheduleOcrButtons();
}

async function scheduleOcrRequest(path, body) {
    const multipart = body instanceof FormData;
    const headers = typeof getAuthHeaders === 'function' ? getAuthHeaders(!multipart) : {};
    if (!multipart) headers['Content-Type'] = 'application/json';
    const response = await staffApiFetch(`/api/staff/schedule/${path}`, {
        method: 'POST', headers, body: multipart ? body : JSON.stringify(body)
    });
    if (!response) throw new Error('Session could not be verified');
    const result = await response.json();
    if (!response.ok || result.success === false) {
        const error = new Error('Schedule request failed');
        error.code = result.code;
        throw error;
    }
    return result;
}

async function previewScheduleOcr(event) {
    event.preventDefault();
    if (!StaffState.canManageSchedule || scheduleOcrState.busy || scheduleOcrState.blocked || scheduleOcrState.preview) return;
    const form = document.getElementById('scheduleOcrForm');
    if (!form.reportValidity()) return;
    const file = document.getElementById('scheduleOcrFile').files[0];
    if (!file || !['image/png', 'image/jpeg'].includes(file.type) || !file.size || file.size > 4 * 1024 * 1024) {
        scheduleOcrMessage('Виберіть PNG або JPEG розміром до 4 МБ.');
        return;
    }
    const body = new FormData();
    body.append('file', file);
    body.append('documentDate', document.getElementById('scheduleOcrDate').value);
    body.append('confirmed', 'true');
    body.append('businessContext', 'event_genix');
    scheduleOcrState.busy = true;
    updateScheduleOcrButtons();
    scheduleOcrMessage('Розпізнаємо фото. Графік ще не змінюється.');
    try {
        const preview = await scheduleOcrRequest('ocr-preview', body);
        if (!preview.importId || !Array.isArray(preview.rows)) throw new Error('Invalid preview');
        scheduleOcrState.preview = preview;
        renderScheduleOcrPreview(preview);
        scheduleOcrMessage(preview.rows.length ? 'Розпізнавання завершено. Перевірте рядки перед застосуванням.' : 'На фото не знайдено рядків графіка.');
    } catch (error) {
        if (error.code === 'CRM_EXECUTION_DISABLED' || error.code === 'CRM_OCR_PROVIDER_NOT_CONFIGURED') {
            scheduleOcrMessage('Розпізнавання фото в CRM ще не активоване. Можна скористатися звичайним редактором графіка.');
        } else if (error.code === 'CRM_PROVIDER_BUSY') {
            scheduleOcrMessage('Інша генерація виконується. Дочекайтеся її завершення перед наступним запуском.');
        } else if (error.code === 'CRM_OCR_DOCUMENT_TYPE_INVALID') {
            scheduleOcrState.blocked = true;
            scheduleOcrMessage('Це лист відвідуваності або невизначений документ. Його не можна застосувати як плановий графік. Повторне розпізнавання цього фото заблоковано.');
        } else if (/^(?:LIMIT_|CRM_OCR_IMAGE_|HERMES_SCHEDULE_IMPORT_DATE_)/.test(error.code || '')) {
            scheduleOcrMessage('Перевірте формат фото, його розмір і дату документа.');
        } else {
            scheduleOcrState.blocked = true;
            scheduleOcrMessage('Результат розпізнавання потребує перевірки. Повторний запуск для цього фото заблоковано на цій сторінці; перевірте стан перед новою спробою.');
        }
    } finally {
        scheduleOcrState.busy = false;
        updateScheduleOcrButtons();
    }
}

async function applyScheduleOcr() {
    const button = document.getElementById('scheduleOcrApplyBtn');
    if (button.disabled || !StaffState.canManageSchedule || scheduleOcrState.busy) return;
    const preview = scheduleOcrState.preview;
    const selected = [...document.querySelectorAll('#scheduleOcrRows [data-ocr-row]:checked')];
    const selectedRowIds = selected.map(input => preview.rows[Number(input.dataset.ocrRow)].rowId);
    const conflictConfirmed = selected.filter(input => input.dataset.conflict === 'true')
        .map(input => preview.rows[Number(input.dataset.ocrRow)].rowId);
    scheduleOcrState.busy = true;
    updateScheduleOcrButtons();
    scheduleOcrMessage('Застосовуємо вибрані зміни планового графіка…');
    try {
        await scheduleOcrRequest('ocr-apply', { previewId: preview.importId, selectedRowIds, conflictConfirmed, confirmed: true });
        scheduleOcrState.blocked = true;
        scheduleOcrMessage(`Вибрані зміни застосовано (${selectedRowIds.length}). Фактична відвідуваність не змінювалась.`);
        try {
            const range = scheduleCurrentRange();
            const reloaded = await goToScheduleRange(range.start, range.end, StaffState.rangeMode || 'custom');
            if (!reloaded) scheduleOcrMessage('Зміни застосовано. Оновіть графік, щоб побачити актуальні дані.');
        } catch { scheduleOcrMessage('Зміни застосовано. Оновіть графік, щоб побачити актуальні дані.'); }
    } catch (error) {
        scheduleOcrState.blocked = true;
        scheduleOcrMessage(/STALE|STATE_CHANGED|EXPIRED|ALREADY_APPLIED/.test(error.code || '')
            ? 'Перегляд застарів або вже застосований. Оновіть графік і перевірте потрібні зміни у звичайному редакторі.'
            : 'Результат застосування потребує перевірки. Оновіть графік перед подальшими змінами; автоматичного повтору немає.');
    } finally {
        scheduleOcrState.busy = false;
        updateScheduleOcrButtons();
    }
}

function initScheduleOcrUi() {
    const panel = document.getElementById('scheduleOcrPanel');
    if (!panel) return;
    const scope = window.CrmBusinessContext?.scope?.() || {};
    const context = scope.activeContext || window.CrmBusinessContext?.current?.() || 'event_genix';
    panel.hidden = !StaffState.canManageSchedule || !canManageBusinessSchedule() || context !== 'event_genix'
        || window.CrmBusinessContext?.isReadOnly?.(scope) === true;
    if (panel.dataset.ocrReady === 'true') return;
    panel.dataset.ocrReady = 'true';
    const now = new Date();
    document.getElementById('scheduleOcrDate').value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    document.getElementById('scheduleOcrForm').addEventListener('submit', previewScheduleOcr);
    panel.addEventListener('change', event => {
        if (['scheduleOcrFile', 'scheduleOcrDate'].includes(event.target.id) && !scheduleOcrState.busy) {
            scheduleOcrState.preview = null;
            scheduleOcrState.blocked = false;
            document.getElementById('scheduleOcrReview').hidden = true;
            document.getElementById('scheduleOcrRows').replaceChildren();
            document.getElementById('scheduleOcrApplyConfirm').checked = false;
            scheduleOcrMessage('');
        }
        updateScheduleOcrButtons();
    });
    document.getElementById('scheduleOcrApplyBtn').addEventListener('click', applyScheduleOcr);
    updateScheduleOcrButtons();
}

// ==========================================
// ACCOUNT LINKING (v39.1)
// ==========================================

async function staffApiFetch(path, options = {}) {
    const request = {
        ...options,
        headers: { ...(options.headers || {}) }
    };
    if (typeof apiFetchWithAuthRetry === 'function') {
        return apiFetchWithAuthRetry(path, request);
    }
    const token = localStorage.getItem('pzp_token') || localStorage.getItem('pzp_access_token');
    if (token && !request.headers.Authorization) {
        request.headers.Authorization = `Bearer ${token}`;
    }
    return fetch(path, request);
}

async function fetchLinkStatus() {
    const context = staffScheduleRequestContext();
    try {
        const res = await staffApiFetch('/api/staff/link-status');
        const data = await res.json();
        if (context !== staffScheduleRequestContext()) return { success: false, stale: true };
        if (data.success) {
            StaffState.linkData = data.data;
            StaffState.linkStats = data.stats;
        }
        return data;
    } catch (err) {
        console.error('fetchLinkStatus error:', err);
        return { success: false };
    }
}

async function fetchAllUsers() {
    const context = staffScheduleRequestContext();
    try {
        const res = await staffApiFetch('/api/users');
        const data = await res.json();
        if (context !== staffScheduleRequestContext()) return [];
        StaffState.allUsers = Array.isArray(data) ? data : (data.data || []);
        return StaffState.allUsers;
    } catch (err) {
        console.error('fetchAllUsers error:', err);
        return [];
    }
}

async function loadStaffAccountCreationAccess({ passwordQa = false } = {}) {
    try {
        const response = await staffApiFetch('/api/users/creation-access');
        const access = await response.json();
        if (response.ok && access.success) return access;
        if (passwordQa) return null;
        showNotification(access.error || 'Не вдалося перевірити можливість надати CRM-доступ', 'error');
    } catch {
        if (!passwordQa) showNotification('Не вдалося перевірити можливість надати CRM-доступ', 'error');
    }
    return null;
}

async function submitStaffAccountCreation(path, body, idempotencyKey = crypto.randomUUID()) {
    const options = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(body)
    };
    for (let attempt = 0; attempt < 2; attempt++) {
        const response = await staffApiFetch(path, options).catch(() => null);
        if (response && response.status < 500) return response.json();
    }
    return { success: false, error: 'Не вдалося підтвердити результат створення. Оновіть список акаунтів.' };
}

function suggestUsernameFromStaffInfo(info = {}) {
    const key = String(info.unique_person_key || '').replace(/\.\w+$/, '');
    const raw = key || info.name || `staff.${info.id || ''}`;
    const normalized = raw
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '.')
        .replace(/\.+/g, '.')
        .replace(/^\.+|\.+$/g, '');
    return normalized || `staff.${info.id || Date.now()}`;
}

const SCHEDULE_ACCOUNT_ROLES = {
    animator: 'Аніматор',
    manager: 'Менеджер',
    hr: 'HR',
    admin: 'Адмін',
    cook: 'Кухар',
    barista: 'Бариста',
    waiter: 'Офіціант',
    maintenance: 'Технічний директор',
    cleaning: 'Прибиральник'
};

function getStaffAccountRole(info = {}) {
    const role = String(info.role_type || '').trim();
    const aliases = {
        trampoline_instructor: 'animator',
        senior_instructor: 'manager',
        cleaner: 'cleaning',
        technician: 'maintenance',
        head_cook: 'head_chef',
        bartender: 'barista',
        hr_manager: 'hr',
        pizzaiolo: 'cook',
        host: 'animator',
        intern: 'animator'
    };
    const mapped = aliases[role] || role;
    return Object.hasOwn(SCHEDULE_ACCOUNT_ROLES, mapped) ? mapped : 'animator';
}

function getLinkInfo(staffId) {
    return StaffState.linkData.find(r => r.id === staffId);
}

function renderLinkStatsBar() {
    let bar = document.getElementById('linkStatsBar');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'linkStatsBar';
        bar.className = 'link-stats-bar';
        const summary = document.getElementById('scheduleSummary');
        summary.parentNode.insertBefore(bar, summary);
    }

    const s = StaffState.linkStats || { total: 0, linked: 0, unlinked: 0, freelance: 0 };
    bar.innerHTML = `
        <div class="link-stat">🔗 Акаунти CRM:</div>
        <div class="link-stat"><span class="link-stat-value" style="color:#22c55e">${s.linked}</span> з акаунтом</div>
        <div class="link-stat"><span class="link-stat-value" style="color:#f59e0b">${s.unlinked}</span> без акаунту</div>
        <div class="link-stat"><span class="link-stat-value" style="color:var(--gray-400)">${s.freelance}</span> фріланс</div>
    `;
}

function renderLinkBadge(emp) {
    if (!StaffState.showLinkView) return '';
    const info = getLinkInfo(emp.id);
    if (!info) return '';

    if (info.is_freelance) {
        return '<span class="link-badge freelance-badge" title="Фріланс-слот">~</span>';
    }
    if (info.user_id) {
        return `<span class="link-badge linked" title="Акаунт: ${escapeHtml(info.username)} (${escapeHtml(info.user_role)}) — натисніть для керування" data-linked-user="${Number(info.user_id)}">✅ ${escapeHtml(info.username)}</span>`;
    }
    return `<span class="link-badge unlinked" title="Немає акаунту — натисніть для зв'язки" data-link-staff="${emp.id}">⚠️ Зв'язати</span>`;
}

function renderHrCrosslink(emp) {
    const staffId = Number(emp?.id);
    if (!Number.isFinite(staffId)) return '';
    return `<a href="/hr?employee=${encodeURIComponent(staffId)}" class="hr-crosslink" title="HR профіль" aria-label="Відкрити HR профіль">👤</a>`;
}

function openHrProfile(staffId) {
    if (!Number.isFinite(staffId)) return;
    window.location.href = `/hr?employee=${encodeURIComponent(staffId)}`;
}

// Open link modal for a specific staff member
async function openLinkModal(staffId) {
    const info = getLinkInfo(staffId);
    if (!info) return;

    StaffState.linkingStaffId = staffId;
    StaffState.selectedUserId = null;

    document.getElementById('linkModalTitle').textContent = `🔗 Зв'язати: ${info.name}`;
    document.getElementById('linkModalSubtitle').textContent = `${info.department} — ${info.position}`;
    document.getElementById('linkConfirmBtn').disabled = true;
    document.getElementById('linkSearchInput').value = '';

    // Fetch users if not loaded
    if (StaffState.allUsers.length === 0) await fetchAllUsers();

    renderLinkUsersList('');
    document.getElementById('linkModalOverlay')?.classList.add('visible');
    document.getElementById('linkSearchInput')?.focus();
}

function closeLinkModal() {
    document.getElementById('linkModalOverlay')?.classList.remove('visible');
    StaffState.linkingStaffId = null;
    StaffState.selectedUserId = null;
}

function renderLinkUsersList(searchTerm) {
    const container = document.getElementById('linkUsersList');
    const term = searchTerm.toLowerCase().trim();

    // Filter users — exclude system accounts
    const systemUsers = ['openclaw', 'guardian', 'system'];
    let users = StaffState.allUsers.filter(u =>
        !systemUsers.includes(u.username) && u.role !== 'bot' && u.role !== 'viewer'
    );

    if (term) {
        users = users.filter(u =>
            (u.name || '').toLowerCase().includes(term) ||
            (u.username || '').toLowerCase().includes(term)
        );
    }

    // Mark which users are already linked
    const linkedUserIds = new Set(StaffState.linkData.filter(r => r.user_id).map(r => r.user_id));

    let html = '';
    for (const u of users) {
        const isLinked = linkedUserIds.has(u.id);
        const linkedTo = isLinked ? StaffState.linkData.find(r => r.user_id === u.id) : null;
        const linkedLabel = isLinked ? ` (→ ${linkedTo?.name || '?'})` : '';
        const selected = StaffState.selectedUserId === u.id;

        html += `<div class="link-user-item ${selected ? 'selected' : ''} ${isLinked ? 'opacity-50' : ''}" data-user-id="${u.id}">
            <input type="radio" name="linkUser" class="user-radio" ${selected ? 'checked' : ''} value="${u.id}">
            <div class="link-user-info">
                <span class="link-user-name">${escapeHtml(u.name)} ${isLinked ? '🔗' : ''}</span>
                <span class="link-user-role">@${escapeHtml(u.username)} · ${escapeHtml(u.role)}${linkedLabel}</span>
            </div>
        </div>`;
    }

    if (users.length === 0) {
        html = '<div style="padding:16px;text-align:center;color:var(--gray-400);font-size:13px">Нічого не знайдено</div>';
    }

    container.innerHTML = html;

    // Click handlers
    container.querySelectorAll('.link-user-item').forEach(item => {
        item.addEventListener('click', () => {
            StaffState.selectedUserId = parseInt(item.dataset.userId);
            document.getElementById('linkConfirmBtn').disabled = false;
            renderLinkUsersList(document.getElementById('linkSearchInput')?.value || '');
        });
    });
}

async function confirmLinkAccount() {
    if (!StaffState.linkingStaffId || !StaffState.selectedUserId) return;

    try {
        const res = await staffApiFetch(`/api/staff/${StaffState.linkingStaffId}/link`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: StaffState.selectedUserId })
        });
        const data = await res.json();

        if (data.success) {
            showNotification('Акаунт зв\'язано');
            closeLinkModal();
            await fetchLinkStatus();
            renderLinkStatsBar();
            renderSchedule();
        } else {
            showNotification(data.error || 'Помилка зв\'язування', 'error');
        }
    } catch (err) {
        showNotification('Помилка мережі', 'error');
    }
}

let scheduleAccountFormState = null;

function createAccountForLinkingStaff(event) {
    const info = getLinkInfo(StaffState.linkingStaffId);
    if (info) return openScheduleAccountForm(event.currentTarget, info);
}

async function addPasswordQaAccountLauncher(user, host) {
    if (user?.id !== 48 || location.pathname !== '/staff'
        || new URLSearchParams(location.search).get('qa') !== 'password-account') return;
    const context = staffScheduleRequestContext();
    const access = await loadStaffAccountCreationAccess({ passwordQa: true });
    if (!access?.passwordQaFixture || context !== staffScheduleRequestContext()) return;
    const launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'btn-page-secondary';
    launcher.textContent = 'Створити тестовий акаунт';
    launcher.setAttribute('aria-haspopup', 'dialog');
    launcher.addEventListener('click', () => openScheduleAccountForm(launcher, null));
    host.querySelector('.staff-schedule-command-bar')?.append(launcher);
}

async function openScheduleAccountForm(trigger, info) {
    if (scheduleAccountFormState) return;
    const state = {
        info,
        context: staffScheduleRequestContext(),
        returnFocus: trigger
    };
    scheduleAccountFormState = state;
    const access = await loadStaffAccountCreationAccess();
    if (scheduleAccountFormState !== state) return;
    if (!access || (info ? access.passwordQaFixture || StaffState.linkingStaffId !== info.id : !access.passwordQaFixture)
        || state.context !== staffScheduleRequestContext()) {
        scheduleAccountFormState = null;
        return;
    }
    state.access = access;
    const overlay = mountStaffAccountForm();
    if (overlay.dataset.bound !== 'true') {
        bindStaffAccountForm({
            getState: () => scheduleAccountFormState,
            submit: submitScheduleAccountForm,
            close: requestCloseScheduleAccountForm
        });
        staffAccountField('Receipt').addEventListener('click', event => {
            const current = scheduleAccountFormState;
            if (!current?.receipt) return;
            if (event.target.closest('[data-account-onboarding-copy]') && current.credential) {
                void copyStaffAccountFormCredential(current.credential, current.access.businessLabel, current.receipt.user.name);
            }
            if (event.target.closest('[data-account-onboarding-finish]')) closeScheduleAccountForm();
        });
    }
    staffAccountField('ExistingStaffFields').hidden = true;
    staffAccountField('StaffId').disabled = true;
    staffAccountField('Name').readOnly = !info;
    staffAccountField('Intro').textContent = info ? 'Співробітник: ' + info.name : 'Тестовий акаунт у Парку';
    staffAccountField('ManualRoleFields').hidden = false;
    const role = staffAccountField('ManualRole');
    role.disabled = !info;
    role.replaceChildren(...Object.entries(SCHEDULE_ACCOUNT_ROLES).map(([value, label]) => new Option(label, value)));
    role.value = info ? getStaffAccountRole(info) : 'animator';
    const fixture = access.passwordQaFixture;
    fillStaffAccountFields(info, fixture?.username || suggestUsernameFromStaffInfo(info));
    staffAccountField('Username').readOnly = Boolean(fixture);
    if (fixture) staffAccountField('Name').value = fixture.username;
    staffAccountField('AccessSummary').textContent = access.pendingMembership
        ? `${access.businessLabel}: акаунт очікуватиме призначення доступу.`
        : `Бізнес: ${access.businessLabel}`;
    staffAccountField('Submit').textContent = access.activateMembership
        ? 'Створити акаунт і надати доступ' : 'Створити CRM-акаунт';
    document.getElementById('linkModalOverlay')?.classList.remove('visible');
    overlay.classList.remove('hidden');
    overlay.removeAttribute('aria-hidden');
    setStaffAccountBackgroundInert(true);
    overlay.querySelector('.hr-account-onboarding').focus({ preventScroll: true });
}

async function submitScheduleAccountForm() {
    const state = scheduleAccountFormState;
    if (!state?.access || state.submitting || state.receipt || state.context !== staffScheduleRequestContext()) return;
    const name = staffAccountField('Name');
    if (!name.value.trim()) {
        focusInvalidStaffAccountField('Вкажіть імʼя в CRM.', name);
        return;
    }
    if (!validateStaffAccountFields()) return;
    const body = {
        username: staffAccountField('Username').value.trim(),
        name: name.value.trim(),
        role: staffAccountField('ManualRole').value,
        ...(state.info && {
            staffId: state.info.id,
            activateMembership: state.access.activateMembership,
            defaultBusinessContext: state.access.businessContext
        })
    };
    const fingerprint = JSON.stringify(body);
    if (state.operation?.fingerprint !== fingerprint) {
        state.operation = { fingerprint, key: crypto.randomUUID() };
    }
    const password = getExactPasswordFieldValue(staffAccountField('Password'));
    const isCurrent = () => state === scheduleAccountFormState && state.context === staffScheduleRequestContext();
    await submitStaffAccountForm(state, isCurrent, async () => ({
        result: await submitStaffAccountCreation('/api/users', { ...body, password }, state.operation.key)
    }), ({ result }) => {
        state.receipt = result;
        renderScheduleAccountReceipt(state, password);
    });
}

function renderScheduleAccountReceipt(state, password) {
    const { receipt, access, info } = state;
    const { user, accessState, businessAccessReady, replayed, loginReady } = receipt;
    const active = accessState === 'active' && businessAccessReady;
    const pending = accessState === 'pending_membership';
    state.credential = !replayed && active && loginReady ? { username: user.username, password } : null;
    renderStaffAccountFormReceipt({
        title: active ? 'CRM-доступ активний' : pending ? 'Очікує призначення доступу' : 'CRM-акаунт створено',
        accessMessage: active ? 'Доступ до вибраного бізнесу активний.'
            : pending ? 'Доступ до вибраного бізнесу очікує членства.'
                : 'Стан доступу до вибраного бізнесу не вдалося підтвердити; перевірте членство окремо.',
        loginMessage: loginReady === true ? 'Пароль готовий до входу.' : 'Готовність пароля до входу не підтверджено.',
        rows: [
            ['Імʼя та прізвище', user.name],
            ['Логін для входу', user.username],
            ...(info ? [['Картка співробітника', `#${info.id} · ${info.name}`]] : []),
            ['Роль у CRM', SCHEDULE_ACCOUNT_ROLES[user.role] || user.role],
            ['Вибраний бізнес', access.businessLabel]
        ],
        credential: state.credential,
        nextSteps: replayed
            ? '<p>Знайдено збережений акаунт. За потреби видайте початковий пароль повторно в керуванні акаунтом.</p>'
            : ''
    });
}

async function requestCloseScheduleAccountForm() {
    const state = scheduleAccountFormState;
    if (await confirmStaffAccountFormClose(state) && state === scheduleAccountFormState) closeScheduleAccountForm();
}

function closeScheduleAccountForm({ force = false } = {}) {
    const state = scheduleAccountFormState;
    if (!state) return;
    scheduleAccountFormState = null;
    hideStaffAccountForm();
    if (force) return;
    if (!state.info) {
        if (state.receipt) {
            state.returnFocus.remove();
            document.getElementById('weekLabel')?.focus({ preventScroll: true });
        } else {
            state.returnFocus.focus({ preventScroll: true });
        }
        return;
    }
    if (state.receipt) {
        closeLinkModal();
        const rowSelector = `[data-hr-profile="${state.info.id}"]`;
        document.querySelector(rowSelector)?.focus({ preventScroll: true });
        void refreshScheduleAccountLinks(state.context, rowSelector);
    } else {
        document.getElementById('linkModalOverlay')?.classList.add('visible');
        state.returnFocus?.focus({ preventScroll: true });
    }
}

async function refreshScheduleAccountLinks(context, rowSelector) {
    await Promise.allSettled([fetchAllUsers(), fetchLinkStatus()]);
    if (context !== staffScheduleRequestContext()) return;
    const restoreFocus = rowSelector && document.activeElement.matches(rowSelector);
    renderLinkStatsBar();
    renderSchedule();
    if (restoreFocus) document.querySelector(rowSelector)?.focus({ preventScroll: true });
}

// ==========================================
// EXCEL EXPORT
// ==========================================

function scheduleExportVisibleStaff() {
    return scheduleFinalVisibleStaffSnapshot(StaffState.staff, getScheduleDates()).visible;
}

function scheduleExportCell(entry, substitutionLabels = [], context = {}) {
    const status = entry ? normalizeScheduleStatus(entry.status) : 'unset';
    const label = STAFF_SCHEDULE_STATUS_LABELS[status] || status || '';
    const note = String(entry?.note || '').trim();
    const lines = [];
    const { staffId = null, date = '' } = context;
    const overnightCarry = staffId && date ? scheduleOvernightCarry(staffId, date) : null;
    if (overnightCarry) lines.push(overnightCarry.label);
    const segments = scheduleEntrySegmentsForUi(entry, entry?.profession_key);
    if (segments.length && ['working', 'remote'].includes(status)) {
        segments.forEach(segment => {
            const additionalRoles = segment.additionalProfessionKeys.length
                ? ` + ${segment.additionalProfessionKeys.map(professionLabel).join(', ')}`
                : '';
            const breakLabel = segment.breakMinutes > 0 ? ` · перерва ${segment.breakMinutes} хв` : '';
            const nextDay = scheduleSegmentEndsNextDay(segment) && date ? ` (до ${scheduleShiftDateLabel(date, 1)})` : '';
            const freelance = segment.workMode === 'freelance' ? ' · ФР' : '';
            lines.push(`${segment.shiftStart}-${segment.shiftEnd}${nextDay} · ${professionLabel(segment.professionKey)}${additionalRoles}${breakLabel}${freelance}`);
            if (segment.note) lines.push(`↳ ${segment.note}`);
        });
        lines.push(`Разом: ${formatScheduleMinutes(schedulePlanMetrics(segments).plannedMinutes)}`);
    }
    if (status && status !== 'working' && status !== 'unset') lines.push(label);
    if (!segments.length && status === 'working') lines.push(label);
    if (note) lines.push(note);
    lines.push(...substitutionLabels);
    // Export and print carry the attendance fact like the table (A-15, A-41); future plans have none.
    let attendanceTone = '';
    if (staffId && date && date <= todayStr()) {
        const details = scheduleAttendanceDetails(entry, scheduleAttendanceRecord(staffId, date), date);
        if (details.status && details.status !== 'planned' && details.text) {
            lines.push(`Факт: ${details.text}`);
            attendanceTone = details.tone;
        }
    }
    return {
        status: String(status || 'unset').replace(/[^a-z0-9_-]/gi, ''),
        attendanceTone,
        text: lines.join('\n'),
        html: lines.map(escapeHtml).join('<br>')
    };
}

function scheduleWorkbookSafeWorksheetName(label = '', usedNames = new Set()) {
    const cleaned = String(label || '')
        .replace(/[\\/?*\[\]:]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const base = (cleaned || 'Графік').slice(0, 31) || 'Графік';
    let name = base;
    let counter = 2;
    while (usedNames.has(name.toLowerCase())) {
        const suffix = ` ${counter++}`;
        name = `${base.slice(0, Math.max(1, 31 - suffix.length))}${suffix}`;
    }
    usedNames.add(name.toLowerCase());
    return name;
}

function buildScheduleWorkbookModel() {
    const dates = getScheduleDates();
    const exportStaff = uniqueScheduleStaffById(scheduleExportVisibleStaff());
    // Г16: the workbook and print follow the table, a row per department of a person's professions.
    const grouped = groupStaffByScheduleDepartment(exportStaff, {
        department: StaffState.activeDept,
        grouping: 'membership'
    });
    const from = dates[0];
    const to = getScheduleRangeEnd(dates);
    const periodLabel = formatScheduleRangeLabel(from, to);
    const generatedAt = new Date().toLocaleString('uk-UA');
    const usedSheetNames = new Set();
    const sheets = [];

    for (const dept of scheduleDepartmentRenderOrder(grouped)) {
        const deptStaff = grouped[dept] || [];
        if (deptStaff.length === 0) continue;
        const deptLabel = scheduleDisplayDepartmentLabel(dept);
        const sheetName = scheduleWorkbookSafeWorksheetName(deptLabel, usedSheetNames);
        const rows = [];
        const subGroups = scheduleSubGroupsForDepartment(dept);
        const subGroupPartition = partitionScheduleStaffBySubGroup(dept, deptStaff, subGroups, {
            activeDepartment: dept
        });
        const renderableSubGroups = scheduleRenderableSubGroupBuckets(dept, subGroupPartition);

        const renderStaffRow = (emp, subGroup = null) => {
            const staffId = normalizeScheduleStaffId(emp.id);
            const subGroupIdentity = scheduleSubGroupIdentity(subGroup || {});
            const subGroupLabel = subGroup?.label || '';
            const cells = [];
            const splitDepartment = staffScheduleDepartmentKeys(emp).length > 1 ? dept : '';
            for (const d of dates) {
                const ds = formatDateStr(d);
                const dayEntry = StaffState.schedule[`${emp.id}_${ds}`];
                const entry = scheduleEntryForDepartmentRow(dayEntry, emp, splitDepartment);
                const labels = dayEntry && !entry ? [] : StaffState.shiftSubstitutionLabels?.[`${emp.id}_${ds}`];
                cells.push(scheduleExportCell(entry, labels, { staffId: emp.id, date: ds }));
            }
            rows.push({
                staffId,
                department: dept,
                departmentLabel: deptLabel,
                subGroupIdentity,
                subGroupLabel,
                employee: scheduleStaffDisplayName(emp),
                role: staffCardRoleSummary(emp) || emp.position || '',
                cells
            });
        };

        const renderedStaffIds = new Set();
        for (const group of renderableSubGroups) {
            for (const emp of group.staff.filter(staff => !renderedStaffIds.has(normalizeScheduleStaffId(staff.id)))) {
                const staffId = normalizeScheduleStaffId(emp.id);
                renderedStaffIds.add(staffId);
                renderStaffRow(emp, group.subGroup);
            }
        }
        for (const emp of uniqueScheduleStaffById(deptStaff).filter(staff => !renderedStaffIds.has(normalizeScheduleStaffId(staff.id)))) {
            const staffId = normalizeScheduleStaffId(emp.id);
            renderStaffRow(emp, subGroupPartition.ownershipByStaffId.get(staffId) || null);
        }

        sheets.push({ dept, deptLabel, sheetName, rows });
    }

    if (!sheets.length) {
        const sheetName = scheduleWorkbookSafeWorksheetName('Графік', usedSheetNames);
        sheets.push({
            dept: '',
            deptLabel: 'Графік роботи',
            sheetName,
            rows: []
        });
    }

    return {
        period: {
            from: formatDateStr(from),
            to: formatDateStr(to),
            label: periodLabel,
            generatedAt
        },
        dates: dates.map(date => ({
            date: formatDateStr(date),
            day: String(date.getDate()),
            weekday: STAFF_SCHEDULE_DAYS_UK[date.getDay()] || ''
        })),
        sheets
    };
}

function buildScheduleWorkbookExportPayload() {
    const model = buildScheduleWorkbookModel();
    return {
        period: model.period,
        dates: model.dates,
        sheets: model.sheets.map(sheet => ({
            name: sheet.sheetName,
            label: sheet.deptLabel,
            rows: sheet.rows.map(row => ({
                staffId: row.staffId,
                department: row.department,
                departmentLabel: row.departmentLabel,
                subGroupLabel: row.subGroupLabel,
                employee: row.employee,
                role: row.role,
                cells: row.cells.map(cell => ({ status: cell.status, text: cell.text }))
            }))
        }))
    };
}

function buildScheduleWorkbookHtml(options = {}) {
    const model = buildScheduleWorkbookModel();
    const columnCount = model.dates.length + 4;
    const headerCells = model.dates.map(date => `
            <th scope="col" class="date-col">
                <div>${escapeHtml(date.day)}</div>
                <small>${escapeHtml(date.weekday)}</small>
            </th>`).join('');
    const renderBodyRows = sheet => {
        if (!sheet.rows.length) {
            return `<tr><td colspan="${columnCount}" class="empty-cell">Немає співробітників у поточному фільтрі</td></tr>`;
        }
        const departmentRow = `<tr class="dept-row"><td colspan="${columnCount}">${escapeHtml(sheet.deptLabel)} · ${sheet.rows.length}</td></tr>`;
        const staffRows = sheet.rows.map(row => {
            const subGroupAttributes = row.subGroupIdentity
                ? ` data-schedule-subgroup="${escapeHtml(row.subGroupIdentity)}" data-schedule-subgroup-label="${escapeHtml(row.subGroupLabel)}"`
                : '';
            const cells = row.cells
                .map(cell => `<td class="shift-cell status-${escapeHtml(cell.status)}${cell.attendanceTone ? ` att-${escapeHtml(cell.attendanceTone)}` : ''}">${cell.html || '&nbsp;'}</td>`)
                .join('');
            return `<tr data-schedule-export-staff-id="${row.staffId}" data-schedule-export-department="${escapeHtml(row.department)}"${subGroupAttributes}>
            <td class="dept-cell">${escapeHtml(row.departmentLabel)}</td>
            <td class="subgroup-cell">${escapeHtml(row.subGroupLabel)}</td>
            <td class="employee-cell">${escapeHtml(row.employee)}</td>
            <td class="role-cell">${escapeHtml(row.role)}</td>
            ${cells}
        </tr>`;
        }).join('\n        ');
        return `${departmentRow}\n        ${staffRows}`;
    };

    const printCss = options.print ? `
        @page { size: landscape; margin: 10mm; }
        body { background: #fff; }
        .sheet { box-shadow: none; padding: 0; }
        .sheet:not(:last-child) { page-break-after: always; break-after: page; }
    ` : '';

    return `<!doctype html>
<html lang="uk">
<head>
    <meta charset="utf-8">
    <title>Графік роботи ${escapeHtml(model.period.label)}</title>
    <style>
        body { margin: 0; padding: 18px; background: #eef2f7; color: #111827; font-family: Calibri, Arial, sans-serif; }
        .sheet { background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; padding: 18px; box-shadow: 0 12px 28px rgba(15, 23, 42, 0.12); }
        .sheet + .sheet { margin-top: 18px; }
        h1 { margin: 0 0 4px; font-size: 22px; color: #0f172a; }
        .meta { margin: 0 0 14px; color: #475569; font-size: 13px; }
        table.schedule-export-table { border-collapse: collapse; width: 100%; table-layout: fixed; font-size: 12px; }
        .schedule-export-table th, .schedule-export-table td { border: 1px solid #cbd5e1; padding: 7px 8px; vertical-align: middle; mso-number-format: "\\@"; }
        .schedule-export-table thead th { background: #0f766e; color: #fff; font-weight: 700; text-align: center; }
        .schedule-export-table thead th small { display: block; color: #ccfbf1; font-size: 10px; margin-top: 2px; }
        .dept-cell, .subgroup-cell, .role-cell { color: #475569; }
        .employee-cell { color: #0f172a; font-weight: 700; min-width: 180px; }
        .role-cell { min-width: 150px; }
        .date-col { width: 86px; }
        .dept-row td { background: #e0f2fe; color: #075985; font-weight: 800; text-transform: uppercase; letter-spacing: .02em; }
        .shift-cell { text-align: center; white-space: normal; line-height: 1.25; }
        .status-working { background: #dcfce7; color: #14532d; font-weight: 700; }
        .status-remote { background: #e0e7ff; color: #3730a3; font-weight: 700; }
        .status-dayoff, .status-day_off { background: #f1f5f9; color: #475569; }
        .status-vacation { background: #dbeafe; color: #1d4ed8; font-weight: 700; }
        .status-sick { background: #fee2e2; color: #991b1b; font-weight: 700; }
        .status-unset { background: #fff; color: #94a3b8; }
        .att-late { box-shadow: inset 0 -3px 0 #b45309; }
        .att-bad { box-shadow: inset 0 -3px 0 #b91c1c; }
        .legend { margin: 10px 0 0; color: #475569; font-size: 11px; }
        .empty-cell { padding: 22px; text-align: center; color: #64748b; }
        ${printCss}
    </style>
</head>
<body>
    ${model.sheets.map(sheet => `<div class="sheet" data-schedule-workbook-sheet="${escapeHtml(sheet.sheetName)}" data-schedule-workbook-department="${escapeHtml(sheet.dept)}">
        <h1>Графік роботи · ${escapeHtml(sheet.deptLabel)}</h1>
        <p class="meta">Період: ${escapeHtml(model.period.label)} · Відділ: ${escapeHtml(sheet.deptLabel)} · Згенеровано: ${escapeHtml(model.period.generatedAt)}</p>
        <table class="schedule-export-table">
            <thead>
                <tr>
                    <th scope="col">Відділ</th>
                    <th scope="col">Підгрупа</th>
                    <th scope="col">Співробітник</th>
                    <th scope="col">Посада</th>
                    ${headerCells}
                </tr>
            </thead>
            <tbody>${renderBodyRows(sheet)}
            </tbody>
        </table>
        <p class="legend">Позначення: ФР — фріланс-вихід; «Факт» — відмітка приходу й виходу; +N хв — запізнення; «Не закрито» — немає виходу; «з нічної» — нічна зміна з попереднього дня.</p>
    </div>`).join('\n    ')}
</body>
</html>`;
}

async function handleExcelExport() {
    if (!StaffState.canExportSchedule) {
        showNotification('Немає доступу до експорту графіка', 'error');
        return false;
    }
    if (!scheduleRangeDataReady()) {
        showNotification('Експорт доступний лише для підтвердженого періоду', 'error');
        return false;
    }
    const touchWindow = typeof openTouchDownloadWindow === 'function'
        ? openTouchDownloadWindow('Графік Excel')
        : null;
    try {
        const payload = buildScheduleWorkbookExportPayload();
        const response = await staffApiFetch('/api/staff/schedule/export-xlsx', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!response.ok) {
            const errorPayload = await response.json().catch(() => ({}));
            throw new Error(errorPayload.error || 'Не вдалося сформувати Excel-файл');
        }
        const blob = await response.blob();
        const filename = `grafik_${payload.period.from}_${payload.period.to}.xlsx`;
        if (typeof finishBlobDownload === 'function') {
            finishBlobDownload(blob, filename, { touchWindow, successMessage: 'Графік експортовано в Excel' });
        } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            a.click();
            URL.revokeObjectURL(url);
            showNotification('Графік експортовано в Excel');
        }
        return true;
    } catch (err) {
        if (touchWindow && !touchWindow.closed && typeof touchWindow.close === 'function') touchWindow.close();
        console.error('Staff schedule Excel export error:', err);
        showNotification(err.message || 'Не вдалося експортувати графік', 'error');
        return false;
    }
}

// ==========================================
// PRINT
// ==========================================

function handlePrint() {
    if (!scheduleRangeDataReady()) {
        showNotification('Друк доступний лише для підтвердженого періоду', 'error');
        return false;
    }
    const printWindow = window.open('', 'staffSchedulePrint', 'width=1280,height=900');
    if (!printWindow || !printWindow.document) {
        showNotification('Не вдалося відкрити вікно друку. Дозвольте pop-up або скористайтесь експортом.', 'error');
        return false;
    }
    printWindow.document.open();
    printWindow.document.write(buildScheduleWorkbookHtml({ print: true }));
    printWindow.document.close();
    const runPrint = () => {
        if (typeof printWindow.focus === 'function') printWindow.focus();
        if (typeof printWindow.print === 'function') printWindow.print();
    };
    if (typeof printWindow.setTimeout === 'function') {
        printWindow.setTimeout(runPrint, 120);
    } else {
        window.setTimeout(runPrint, 120);
    }
    return true;
}

// Dark mode: handled by shared initDarkMode() from config.js

// ==========================================
// INIT
// ==========================================

function staffScheduleCapabilityFingerprint() {
    return JSON.stringify(['hr.schedule.view', 'hr.schedule.manage', 'hr.staff.view', 'hr.staff.manage', 'hr.schedule.export']
        .map(action => typeof canAccess === 'function' && canAccess(action)));
}

function staffScheduleRequestContext() {
    const sessionGeneration = typeof ensureApiAuthSessionGeneration === 'function'
        ? ensureApiAuthSessionGeneration() : localStorage.getItem('pzp_auth_session_generation') || '';
    return JSON.stringify([scheduleHrDraftContext(), staffScheduleAccessGeneration,
        sessionGeneration, staffScheduleCapabilityFingerprint()]);
}

function syncStaffScheduleCapabilities() {
    const canUseStaffCapability = action => typeof canAccess === 'function' && canAccess(action);
    const writable = !staffScheduleAccessBlocked && !StaffState.recoveryReadOnly;
    const staffWrites = window.getLegacyBusinessSurfaceAvailability?.('staff')?.available === true;
    StaffState.canViewSchedule = canUseStaffCapability('hr.schedule.view');
    // The server's scheduleAccess decides; a capability lost in this tab can only narrow it until the next read.
    StaffState.canManageSchedule = StaffState.canViewSchedule && writable && scheduleAccessAllowsEditing()
        && canUseStaffCapability('hr.schedule.manage');
    StaffState.canViewStaff = canUseStaffCapability('hr.staff.view');
    StaffState.canExportSchedule = StaffState.canViewSchedule && writable && StaffState.scheduleAccess?.canExport === true
        && canUseStaffCapability('hr.schedule.export');
    StaffState.canManageStaff = canUseStaffCapability('hr.staff.manage') && staffWrites && writable;
    const freelanceFinanceLink = document.getElementById('staffFreelanceFinanceLink');
    const scope = window.getCrmBusinessScope?.();
    if (freelanceFinanceLink) {
        freelanceFinanceLink.hidden = staffScheduleAccessBlocked || !StaffState.canViewSchedule
            || scope?.mode !== 'single' || scope.activeContext !== 'event_genix'
            || !canUseStaffCapability('view_payroll') || typeof canAccessPage !== 'function' || !canAccessPage('/finance');
    }
    const controls = {
        copyWeekBtn: StaffState.canManageSchedule,
        fillWeekBtn: StaffState.canManageSchedule,
        exportExcelBtn: StaffState.canExportSchedule
    };
    for (const [id, available] of Object.entries(controls)) {
        const control = document.getElementById(id);
        if (!control) continue;
        control.hidden = !available;
        control.disabled = !available;
        control.style.display = available ? '' : 'none';
        control.setAttribute('aria-disabled', available ? 'false' : 'true');
    }
    syncScheduleRangeActionAvailability();
    initScheduleOcrUi();
    syncScheduleMoreMenuItems();
}

function personalShiftCard(title, shift, empty) {
    const start = shift?.start_time;
    const end = shift?.end_time;
    const hours = start && end ? scheduleShortTimeRange(String(start).slice(0, 5), String(end).slice(0, 5)) : STAFF_SCHEDULE_STATUS_LABELS[shift?.status] || 'Час не вказано';
    const date = shift?.date ? new Intl.DateTimeFormat('uk-UA', {
        weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC'
    }).format(new Date(`${shift.date}T12:00:00Z`)) : '';
    return `
        <li class="staff-personal-shift">
            <h3>${title}</h3>
            ${shift ? `
                <p class="staff-personal-shift-date"><time datetime="${escapeHtml(shift.date)}">${escapeHtml(date)}</time></p>
                <p class="staff-personal-shift-hours">${escapeHtml(hours)}</p>
                ${shift.profession_title ? `<p>${escapeHtml(shift.profession_title)}</p>` : ''}
                ${shift.note ? `<p class="staff-personal-shift-note">${escapeHtml(shift.note)}</p>` : ''}
            ` : `<p>${empty}</p>`}
        </li>`;
}

async function loadStaffPersonalSchedule() {
    const section = document.getElementById('staffPersonalSchedule');
    const content = document.getElementById('staffPersonalScheduleContent');
    if (!section || !content) return;
    staffPersonalScheduleAbortController?.abort();
    const scope = window.getCrmBusinessScope?.();
    if (isScheduleScreenPhone() || !StaffState.canViewSchedule || scope?.mode !== 'single' || scope.activeContext !== 'event_genix') {
        section.hidden = true;
        content.replaceChildren();
        return;
    }

    const controller = new AbortController();
    staffPersonalScheduleAbortController = controller;
    const context = staffScheduleRequestContext();
    section.hidden = false;
    content.textContent = 'Завантажуємо ваші зміни…';
    content.setAttribute('aria-busy', 'true');
    const isCurrent = () => !controller.signal.aborted && content.isConnected && context === staffScheduleRequestContext();
    try {
        const response = await apiFetchWithAuthRetry('/api/dashboard/widgets/my_schedule?view=personal-summary',
            { cache: 'no-store', signal: controller.signal });
        const payload = response?.ok ? await response.json() : null;
        if (!isCurrent()) return;
        const { today, shifts } = payload?.data || {};
        if (!today || !Array.isArray(shifts)) throw new Error('Schedule unavailable');
        const todaysShift = shifts.find(shift => shift.date === today);
        const nextShift = shifts.find(shift => shift.date > today);
        content.innerHTML = `<ul class="staff-personal-shifts">
            ${personalShiftCard('Сьогодні', todaysShift, 'Зміни в графіку немає.')}
            ${personalShiftCard('Наступна зміна', nextShift, 'Наступну зміну ще не заплановано.')}
        </ul>`;
    } catch {
        if (!isCurrent()) return;
        content.innerHTML = '<p>Не вдалося завантажити ваші зміни.</p><button type="button" class="btn-page-secondary">Повторити</button>';
        content.querySelector('button').addEventListener('click', loadStaffPersonalSchedule);
    } finally {
        if (isCurrent()) content.setAttribute('aria-busy', 'false');
    }
}

function clearStaffScheduleAccessState() {
    staffScheduleAccessBlocked = true;
    staffPersonalScheduleAbortController?.abort();
    document.getElementById('staffPersonalScheduleContent')?.replaceChildren();
    const personalSchedule = document.getElementById('staffPersonalSchedule');
    if (personalSchedule) personalSchedule.hidden = true;
    const transferDialog = document.getElementById('scheduleTransferDialog');
    if (transferDialog?.open) transferDialog.close();
    for (const id of ['scheduleFreelanceStaffDialog', 'scheduleFreelanceCard']) {
        const dialog = document.getElementById(id);
        if (dialog?.open) dialog.close();
    }
    const freelanceFinanceLink = document.getElementById('staffFreelanceFinanceLink');
    if (freelanceFinanceLink) freelanceFinanceLink.hidden = true;
    staffScheduleRangeLoadSeq++;
    staffProfessionCatalogRequestSeq++;
    staffRosterRequestSeq++;
    staffScheduleRangeAbortController?.abort();
    staffScheduleRangeAbortController = null;
    // Invalidate the old editor before closing; its old context cannot authorize a close callback.
    if (StaffState.editingCell) StaffState.editingCell.dayPay = null;
    StaffState.editingCell = null;
    StaffState.scheduleModalSessionSeq++;
    const editor = document.getElementById('schModalOverlay');
    editor?.classList.remove('visible');
    editor?.classList.add('hidden');
    void closeEditModal(true);
    void closeFillWeekModal(true);
    closeScheduleAccountForm({ force: true });
    closeLinkModal();
    Object.assign(StaffState, {
        staff: [], professions: [], departments: {}, displayGroups: [], scheduleCategoryContract: null,
        schedule: {}, freelanceReserveSchedule: {}, scheduleRawEntries: [], shiftSubstitutionLabels: {}, typicalPlans: {}, shiftTemplates: {}, scheduleLoadedRange: null, attendance: {}, attendanceSummary: null,
        attendanceUnavailable: true, hoursData: null, scheduleHistory: {}, shiftPreferences: {},
        linkData: [], linkStats: null, allUsers: [],
        staffingForecast: null, staffingForecastBookings: {}, staffingForecastAvailable: false,
        managerAccountability: null, rangePending: null, rangeRetry: null, self: null, initialSelfScrollPending: false
    });
    syncStaffScheduleCapabilities();
    renderDeptFilter();
    renderSchedule();
    if (StaffState.showLoadView) renderLoadView();
    setScheduleRangeLoadState('error', { error: 'Доступ або бізнес змінився. Оновіть дані графіка.' });
}

function handleStaffScheduleAccessChanged(event) {
    if (!staffScheduleInitialized) return;
    const fingerprint = staffScheduleRequestContext();
    if (staffScheduleAccessFingerprint === fingerprint && event?.type !== 'permissions:lifecycle') return;
    staffScheduleAccessGeneration++;
    staffScheduleAccessFingerprint = staffScheduleRequestContext();
    clearStaffScheduleAccessState();
    if (StaffState.canViewSchedule) {
        return refreshStaffSchedulePage({ reloadRange: true }).catch(error => console.warn('Schedule access refresh:', error));
    }
}

function captureStaffScheduleRefreshState() {
    return {
        weekStart: StaffState.weekStart ? cloneScheduleDate(StaffState.weekStart) : null,
        rangeStart: StaffState.rangeStart ? cloneScheduleDate(StaffState.rangeStart) : null,
        rangeEnd: StaffState.rangeEnd ? cloneScheduleDate(StaffState.rangeEnd) : null,
        rangeMode: StaffState.rangeMode,
        activeDept: StaffState.activeDept,
        searchQuery: StaffState.searchQuery,
        healthFilter: StaffState.healthFilter,
        expandedScheduleGroups: new Set(
            StaffState.expandedScheduleGroups instanceof Set ? StaffState.expandedScheduleGroups : []
        )
    };
}

function restoreStaffScheduleRefreshState(snapshot = {}) {
    StaffState.weekStart = snapshot.weekStart ? cloneScheduleDate(snapshot.weekStart) : null;
    StaffState.rangeStart = snapshot.rangeStart ? cloneScheduleDate(snapshot.rangeStart) : null;
    StaffState.rangeEnd = snapshot.rangeEnd ? cloneScheduleDate(snapshot.rangeEnd) : null;
    StaffState.rangeMode = snapshot.rangeMode || StaffState.rangeMode;
    StaffState.activeDept = snapshot.activeDept || 'all';
    StaffState.searchQuery = String(snapshot.searchQuery || '');
    StaffState.healthFilter = snapshot.healthFilter || 'all';
    StaffState.expandedScheduleGroups = new Set(
        snapshot.expandedScheduleGroups instanceof Set ? snapshot.expandedScheduleGroups : []
    );
}

async function performStaffScheduleRefresh(options = {}) {
    if (!staffScheduleInitialized && staffScheduleInitPromise) {
        await staffScheduleInitPromise;
    }
    if (!staffScheduleInitialized) {
        return { success: false, skipped: true, reason: 'not_initialized' };
    }

    syncStaffScheduleCapabilities();
    if (!StaffState.canViewSchedule) {
        clearStaffScheduleAccessState();
        return { success: false, status: 403 };
    }
    const context = staffScheduleRequestContext();
    void loadStaffPersonalSchedule();
    const changedStaffId = normalizeScheduleFocusStaffId(options.staffId || options.changedStaffId);
    const preservedState = captureStaffScheduleRefreshState();
    const previousData = {
        professions: StaffState.professions,
        staff: StaffState.staff,
        departments: StaffState.departments,
        displayGroups: StaffState.displayGroups,
        scheduleCategoryContract: StaffState.scheduleCategoryContract
    };

    const [professionsResult, staffResult] = await Promise.all([
        fetchHrProfessions(),
        fetchStaff()
    ]);

    if (context !== staffScheduleRequestContext()) {
        clearStaffScheduleAccessState();
        return { success: false, stale: true };
    }
    if (professionsResult?.status === 401 || [401, 403].includes(staffResult?.status)) {
        clearStaffScheduleAccessState();
        return { success: false, restricted: true, professions: professionsResult, staff: staffResult };
    }
    if (professionsResult?.stale || staffResult?.stale) return { success: false, stale: true };
    const catalogRestricted = professionsResult?.status === 403;
    if (!professionsResult?.success && !catalogRestricted) StaffState.professions = previousData.professions;
    if (!staffResult?.success) {
        StaffState.staff = previousData.staff;
        StaffState.departments = previousData.departments;
        StaffState.displayGroups = previousData.displayGroups;
        StaffState.scheduleCategoryContract = previousData.scheduleCategoryContract;
    }
    if (changedStaffId) delete StaffState.shiftPreferences[changedStaffId];
    restoreStaffScheduleRefreshState(preservedState);
    syncStaffScheduleCapabilities();
    renderDeptFilter();
    renderSchedule();
    if (StaffState.showLoadView) renderLoadView();
    if (options.reloadRange && (professionsResult?.success || catalogRestricted) && staffResult?.success) {
        const range = scheduleCurrentRange();
        await goToScheduleRange(range.start, range.end, StaffState.rangeMode);
    }

    return {
        success: Boolean((professionsResult?.success || catalogRestricted) && staffResult?.success),
        professions: professionsResult,
        staff: staffResult
    };
}

function refreshStaffSchedulePage(options = {}) {
    const changedStaffId = normalizeScheduleFocusStaffId(options.staffId || options.changedStaffId);
    if (changedStaffId) {
        StaffState.shiftPreferencesLoadSeq += 1;
        delete StaffState.shiftPreferences[changedStaffId];
    }
    const refreshOptions = { ...options, changedStaffId };
    const refreshTask = staffScheduleRefreshQueue
        .catch(() => {})
        .then(() => performStaffScheduleRefresh(refreshOptions));
    staffScheduleRefreshQueue = refreshTask;
    return refreshTask;
}

// Without the roster the grid would look like a team with nobody in it, so say what failed instead.
function showScheduleRosterLoadError(retry) {
    setScheduleRangeLoadState('error', { error: 'Список працівників не отримано.' });
    const button = document.getElementById('scheduleRangeRetryBtn');
    if (!button) return;
    button.hidden = false;
    button.addEventListener('click', () => {
        button.hidden = true;
        void retry();
    }, { once: true });
}

// The phone shows only the team schedule; wider screens keep «Моя зміна» under the table.
function bindStaffMobileSchedule(host) {
    if (!host.querySelector('#staffPersonalSchedule') || host.dataset.mobileScheduleBound) return;
    host.dataset.mobileScheduleBound = 'true';
    const media = window.matchMedia(STAFF_SCHEDULE_PHONE_QUERY);
    const syncLayout = () => {
        host.toggleAttribute('data-mobile-schedule', media.matches);
        void loadStaffPersonalSchedule();
        if (StaffState.weekStart) renderSchedule();
    };
    host.toggleAttribute('data-mobile-schedule', media.matches);
    if (typeof media.addEventListener === 'function') media.addEventListener('change', syncLayout);
    else media.addListener(syncLayout);
}

async function initStaffSchedulePage(options = {}) {
    if (staffScheduleInitPromise) {
        await staffScheduleInitPromise;
        if (staffScheduleInitialized) {
            const accessRefresh = handleStaffScheduleAccessChanged();
            if (accessRefresh) await accessRefresh;
            syncStaffScheduleCapabilities();
            renderSchedule();
            if (!accessRefresh && staffScheduleAccessBlocked && StaffState.canViewSchedule) {
                return refreshStaffSchedulePage({ reloadRange: true });
            }
            const staleRefresh = refreshStaleScheduleAttendance();
            if (staleRefresh) return staleRefresh;
        }
        return;
    }
    staffScheduleInitPromise = (async () => {
        const mode = staffScheduleMode(options);
        staffScheduleHostMode = mode;
        const initialFocusStaffId = normalizeScheduleFocusStaffId(options.focusStaffId) || scheduleFocusStaffIdFromLocation();
        applyStaffScheduleHostMode(mode);
        hydrateScheduleExpandedGroups();
        const host = ensureStaffScheduleShell(options);
        if (!host) throw new Error('Staff schedule shell is not available');
        const query = new URLSearchParams(window.location.search);
        const linkedDate = parseScheduleDateInput(query.get('scheduleDate'));
        bindStaffMobileSchedule(host);
        setScheduleRangeLoadState('idle');

        if (typeof initDarkMode === 'function') initDarkMode();

        let user = options.user || (typeof AppState !== 'undefined' ? AppState.currentUser : null);
        if (!user && typeof apiVerifyToken === 'function') {
            user = await apiVerifyToken();
        }
        if (!user) {
            if (typeof handleTransientAuthSessionBootstrap === 'function'
                && handleTransientAuthSessionBootstrap({ retry: () => window.location.reload(), containerId: 'main-content' })) {
                staffScheduleInitPromise = null;
                return;
            }
            if (mode !== 'hr') window.location.href = '/';
            else throw new Error('Staff schedule user is not available');
            return;
        }

        let permissions = user.permissions || null;
        if (mode !== 'hr' && typeof hydrateActionPermissions === 'function') {
            permissions = await hydrateActionPermissions(user);
        }
        if (mode !== 'hr' && !permissions) {
            staffScheduleInitPromise = null;
            if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
            if (typeof renderPermissionBootstrapError === 'function') {
                renderPermissionBootstrapError({ target: host, retry: () => initStaffSchedulePage(options) });
            }
            return;
        }
        if (typeof AppState !== 'undefined') AppState.currentUser = user;
        if (mode !== 'hr') renderStaffPulseSwitcher();
        if (mode !== 'hr') {
            const _userEl = document.getElementById('currentUser');
            if (_userEl) _userEl.textContent = user.name;
            if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell();
            else if (typeof Sidebar !== 'undefined' && Sidebar.initUserCard) Sidebar.initUserCard();
            if (typeof bindLogoutButton === 'function') bindLogoutButton();
        }

        syncStaffScheduleCapabilities();
        void addPasswordQaAccountLauncher(user, host);
        void loadStaffPersonalSchedule();

        // Load data
        const initialContext = staffScheduleRequestContext();
        const professionsResult = await fetchHrProfessions();
        const staffResult = await fetchStaff();
        // The HR catalog is optional for the schedule. A permitted roster can
        // supply names and profession grouping without opening the catalog.
        if (initialContext !== staffScheduleRequestContext() || professionsResult?.stale || staffResult?.stale
            || professionsResult?.status === 401 || [401, 403].includes(staffResult?.status)) {
            clearStaffScheduleAccessState();
            staffScheduleInitPromise = null;
            return;
        }
        if (!staffResult?.success) {
            // The HR page shows its own message with a retry button when init fails.
            if (mode === 'hr') throw new Error('Staff schedule roster is not available');
            staffScheduleInitPromise = null;
            showScheduleRosterLoadError(() => initStaffSchedulePage(options));
            return;
        }
        syncStaffScheduleCapabilities();
        if (initialFocusStaffId) focusScheduleStaff(initialFocusStaffId, { render: false });
        renderDeptFilter();

        // Init the rolling window: yesterday, today, and the upcoming days.
        resetSchedulePrimaryViewMode();
        const linkedFreelanceStaffId = normalizeScheduleFocusStaffId(query.get('scheduleFreelanceStaff'));
        const draftToken = query.get('scheduleDraft');
        const hasFreelanceLink = linkedFreelanceStaffId && linkedDate;
        const draft = options.skipDraftRestore || (hasFreelanceLink && !draftToken) ? null : readScheduleHrDraft(draftToken || '');
        const openLinkedFreelance = hasFreelanceLink && !draft;
        if (StaffState.self && !initialFocusStaffId && !linkedDate && !draft && !openLinkedFreelance) {
            StaffState.expandedScheduleGroups = new Set([StaffState.self.department]);
            StaffState.initialSelfScrollPending = true;
        }
        if (openLinkedFreelance) await goToScheduleRange(linkedDate, linkedDate, 'custom', {
            restoreDraft: false,
            freelanceFocus: { staffId: linkedFreelanceStaffId, date: formatDateStr(linkedDate) }
        });
        else if (draft?.range?.from && draft?.range?.to) await goToScheduleRange(draft.range.from, draft.range.to, draft.rangeMode);
        else await goToWeek(getScheduleFocusStart(linkedDate || new Date()));
        if (initialContext !== staffScheduleRequestContext()) {
            clearStaffScheduleAccessState();
            staffScheduleInitPromise = null;
            return;
        }

        // Event listeners
        bindScheduleRangeControls();
        bindScheduleToolbar();
        bindScheduleLayoutViewportSync();
        bindScheduleViewSwitchControls();
        document.getElementById('prevWeekBtn')?.addEventListener('click', prevWeek);
        document.getElementById('nextWeekBtn')?.addEventListener('click', nextWeek);
        document.getElementById('todayWeekBtn')?.addEventListener('click', goToday);
        document.getElementById('scheduleMyRowBtn')?.addEventListener('click', goToMyScheduleRow);
        document.getElementById('schSaveBtn')?.addEventListener('click', handleSave);
        document.getElementById('schNote')?.addEventListener('input', syncScheduleSaveVisibility);
        document.getElementById('scheduleAddFreelanceBtn')?.addEventListener('click', event => {
            chooseFreelanceStaff(event.currentTarget);
        });
        document.getElementById('schReplaceBtn')?.addEventListener('click', handleReplaceSchedule);
        document.getElementById('schClearReplacementBtn')?.addEventListener('click', handleClearReplacement);
        document.getElementById('schCancelBtn')?.addEventListener('click', () => closeEditModal(false));
        document.getElementById('schStatus')?.addEventListener('change', () => {
            if (StaffState.editingCell) StaffState.editingCell.statusBeforeFreelanceCancellation = null;
            toggleTimeFields();
        });
        bindScheduleStatusSwitch();
        bindSchedulePlanEditor('schedule');
        document.getElementById('schShiftPreferencePanel')?.addEventListener('click', event => {
            const button = event.target.closest('[data-shift-pref-start][data-shift-pref-end]');
            if (!button || button.disabled || !StaffState.canManageSchedule) return;
            applyScheduleShiftPreference({
                professionKey: getActiveScheduleSegmentCard()?.querySelector('[data-segment-field="profession"]')?.value,
                dayType: button.dataset.shiftPrefDay,
                startTime: button.dataset.shiftPrefStart,
                endTime: button.dataset.shiftPrefEnd,
                isActive: true
            });
        });
        document.getElementById('schHistoryRefreshBtn')?.addEventListener('click', () => {
            const editing = StaffState.editingCell;
            if (editing) loadScheduleCellHistory(editing.staffId, editing.date);
        });

        document.getElementById('schModalOverlay')?.addEventListener('click', (e) => {
            if (e.target === e.currentTarget) closeEditModal(false);
        });

        // Fill week modal
        document.getElementById('fillWeekBtn')?.addEventListener('click', openFillWeekModal);
        document.getElementById('fillSaveBtn')?.addEventListener('click', handleFillWeekSave);
        document.getElementById('fillCancelBtn')?.addEventListener('click', () => closeFillWeekModal(false));
        document.getElementById('fillStatus')?.addEventListener('change', toggleFillTimeFields);
        document.getElementById('fillStaffSelect')?.addEventListener('change', () => {
            const primaryProfessionKey = document.getElementById('fillPrimaryProfession')?.value || '';
            renderSchedulePlanEditor('fill', readSchedulePlanSegments('fill'), { primaryProfessionKey });
        });
        bindSchedulePlanEditor('fill');
        document.getElementById('fillWeekOverlay')?.addEventListener('click', (e) => {
            if (e.target === e.currentTarget) closeFillWeekModal(false);
        });

        // Copy week
        document.getElementById('copyWeekBtn')?.addEventListener('click', handleCopyWeek);

        document.getElementById('exportExcelBtn')?.addEventListener('click', handleExcelExport);
        document.getElementById('printBtn')?.addEventListener('click', handlePrint);
        document.getElementById('scheduleRangeRetryBtn')?.addEventListener('click', retryScheduleRangeLoad);

        // Link modal
        document.getElementById('linkConfirmBtn')?.addEventListener('click', confirmLinkAccount);
        document.getElementById('linkCreateAccountBtn')?.addEventListener('click', createAccountForLinkingStaff);
        document.getElementById('linkCancelBtn')?.addEventListener('click', closeLinkModal);
        document.getElementById('linkSearchInput')?.addEventListener('input', (e) => {
            renderLinkUsersList(e.target.value);
        });
        document.getElementById('linkModalOverlay')?.addEventListener('click', (e) => {
            if (e.target === e.currentTarget) closeLinkModal();
        });

        // Bulk results modal
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (document.getElementById('fillWeekOverlay')?.classList.contains('visible')) closeFillWeekModal(false);
            else if (document.getElementById('linkModalOverlay')?.classList.contains('visible')) closeLinkModal();
        });

        staffScheduleInitialized = true;
        if (openLinkedFreelance) {
            await focusScheduleFreelance(linkedFreelanceStaffId, formatDateStr(linkedDate), { rangeLoaded: true });
        }
        staffScheduleAccessFingerprint = staffScheduleRequestContext();
        await restoreScheduleHrDraft(draft);
        const linkedSegment = Number(query.get('scheduleSegment'));
        if (!draft && initialFocusStaffId && linkedDate && Number.isSafeInteger(linkedSegment) && linkedSegment > 0) {
            const date = formatDateStr(linkedDate);
            const entry = StaffState.schedule[initialFocusStaffId + '_' + date];
            if (scheduleEntrySegmentsForUi(entry).some(segment => Number(segment.id) === linkedSegment && segment.workMode === 'freelance')) {
                openEditModal(initialFocusStaffId, date, { freelanceSegmentId: linkedSegment });
            }
        }
        window.addEventListener('pageshow', event => {
            if (event.persisted && StaffState.editingCell) void refreshScheduleProfessionRates('schedule');
        });
    })();
    staffScheduleInitPromise.catch(() => {
        staffScheduleInitPromise = null;
        staffScheduleInitialized = false;
    });
    return staffScheduleInitPromise;
}

let staffScheduleAttendanceStale = false;
let staffScheduleAttendanceRefreshTimer = null;

function scheduleWrapperVisible() {
    const wrapper = document.getElementById('scheduleWrapper');
    return Boolean(wrapper && wrapper.getClientRects().length && document.visibilityState !== 'hidden');
}

// Today («Сьогодні») and realtime check-ins change attendance: reload the grid now or on the next visit.
function handleExternalScheduleAttendanceChange(event) {
    if (!staffScheduleInitialized || event?.detail?.source === 'schedule') return;
    if (!scheduleWrapperVisible()) {
        staffScheduleAttendanceStale = true;
        return;
    }
    clearTimeout(staffScheduleAttendanceRefreshTimer);
    staffScheduleAttendanceRefreshTimer = setTimeout(() => {
        staffScheduleAttendanceStale = false;
        void refreshStaffSchedulePage({ reloadRange: true }).catch(error => console.warn('Schedule refresh after attendance change:', error));
    }, 300);
}

function refreshStaleScheduleAttendance() {
    if (!staffScheduleAttendanceStale || !staffScheduleInitialized || !scheduleWrapperVisible()) return null;
    staffScheduleAttendanceStale = false;
    return refreshStaffSchedulePage({ reloadRange: true });
}

window.addEventListener?.(SCHEDULE_ATTENDANCE_CHANGED_EVENT, handleExternalScheduleAttendanceChange);
window.addEventListener?.('ws:hr-attendance', handleExternalScheduleAttendanceChange);
document.addEventListener?.('visibilitychange', () => {
    void refreshStaleScheduleAttendance()?.catch(error => console.warn('Schedule refresh after attendance change:', error));
});

window.addEventListener?.('staff-substitution:changed', () => {
    if (!staffScheduleInitialized) return;
    void refreshStaffSchedulePage({ reloadRange: true }).catch(error => console.warn('Schedule refresh after substitution:', error));
});

window.StaffSchedulePage = {
    init: initStaffSchedulePage,
    refresh: refreshStaffSchedulePage,
    isInitialized: () => staffScheduleInitialized,
    focusStaff: focusScheduleStaff,
    focusFreelance: focusScheduleFreelance,
    openDayPlan: openScheduleDayPlan,
    renderSchedule,
    // Г16/Г25 entry points for the phone brush (pack 60).
    markerTargetEntry: scheduleMarkerTargetEntry,
    chooseProfession: chooseScheduleMarkerProfession,
    quickOffTypes: SCHEDULE_QUICK_OFF_TYPES,
    quickOffType: scheduleQuickOffType,
    rememberQuickOffType: rememberScheduleQuickOffType
};

for (const eventName of ['app:user-changed', 'crmBusinessContextChanged', 'crmBusinessScopeChanged',
    'crmBusinessContextHydrated', 'crmBusinessProfileChanged', 'timeline:business-context-changed',
    'permissions:lifecycle', 'roleSwitched', 'workingRoleChanged', 'rolePreviewChanged', 'crm:auth-cleared']) {
    window.addEventListener?.(eventName, handleStaffScheduleAccessChanged);
}

document.addEventListener('DOMContentLoaded', () => {
    if (shouldAutoInitStaffSchedulePage()) initStaffSchedulePage({ mode: 'standalone' });
});
})();
