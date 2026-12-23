/**
 * js/components/sidebar.js — Sidebar Aurora v0.50.10
 * Living dual-theme sidebar with micro-interactions.
 */
const Sidebar = (() => {
    // "Genix Чат" keeps the CRM menu dormant until enabled (js/chat-app-mode.js): nothing is rendered, bound or polled for it.
    // The session parts other scripts use (business profile, shell readiness, access) keep working.
    const _state = {
        deferredInitialRenderSelector: null,
        transitionsBound: false,
        navigationRecoveryTimer: null,
        navigationAttempt: 0,
        scrollRestored: false,
        userRetryStarted: false,
        operationalPolls: new Map(),
        identityMetaTimer: null,
        identityMetaLoading: false,
        identityMetaLoadedAt: 0,
        identityMetaDetails: {},
        identityMetaCurrencyStatus: 'loading',
        identityDetailOutsideBound: false,
        requestCache: new Map(),
        roleRenderApplied: false,
        extraEditingId: '',
        railCloseTimer: null,
        railActiveAnchor: null,
        railPinned: false,
        businessSwitching: false,
        businessSettingsOpen: false,
        businessSettingsDocumentBound: false,
        businessProfileHydrationContext: '',
        businessProfileHydrationPromise: null,
        timelineSummaryCache: new Map(),
        timelineSummaryCurrent: null,
        timelineSummaryRequestSeq: 0,
        timelineScopeRefreshQueued: false,
        timelineSummaryPromises: new Map(),
        taskEntry: null,
        taskEntryPromise: null,
        taskWidgetSeq: 0,
        taskWidgetLoaded: false
    };
    const GROUP_STATE_VERSION = 'ai-cockpit-v2';
    const EXTRA_MENU_HREFS = ['/', '/staff', '/chat', '/certificates'];
    const EXTRA_MENU_STORAGE_KEY = 'eg_sidebar_extra_menu_items_v3';
    const EXTRA_MENU_EDIT_STORAGE_KEY = 'eg_sidebar_extra_menu_edit_v1';
    const EXTRA_MENU_COLLAPSED_STORAGE_KEY = 'eg_sidebar_extra_menu_collapsed_v1';
    const PRODUCTIVITY_MENU_STORAGE_KEY = 'eg_sidebar_productivity_menu_items_v1';
    const FAVORITES_MERGED_STORAGE_KEY = 'eg_sidebar_favorites_productivity_merged_v1';
    const SIDEBAR_CURRENCY_SIGNAL_STORAGE_KEY = 'eg_sidebar_currency_signal_enabled_v1';
    const SIDEBAR_CURRENCY_CODE_STORAGE_KEY = 'eg_sidebar_currency_code_v1';
    const SIDEBAR_CURRENCY_RATES_STORAGE_KEY = 'eg_sidebar_currency_rates_v1';
    const SIDEBAR_CURRENCY_DEFAULT_CODE = 'USD';
    const SIDEBAR_CURRENCY_CODES = Object.freeze(['USD', 'EUR', 'PLN', 'GBP', 'CZK']);
    const SIDEBAR_CURRENCY_NAMES = Object.freeze({
        USD: 'Долар США',
        EUR: 'Євро',
        PLN: 'Злотий',
        GBP: 'Фунт стерлінгів',
        CZK: 'Чеська крона'
    });
    const SIDEBAR_CURRENCY_REFRESH_MS = 10 * 60 * 1000;
    const SIDEBAR_CURRENCY_LOCAL_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
    const MY_DAY_FAVORITE_HREF = '/profile?tab=myday';
    const REQUIRED_WORK_HREFS = new Set(['/tasks', '/staff', '/chat', '/afisha', '/training']);
    const PRODUCTIVITY_QUICK_ITEMS = Object.freeze([
        { href: MY_DAY_FAVORITE_HREF, icon: 'task', label: 'Мій день', description: 'сьогодні' },
        { href: '/tasks?view=my', icon: 'task', label: 'Мої задачі', description: 'повний список', access: 'tasks', businessModule: 'tasks', visible: _isTaskCenterEntryVisible },
        { href: '/tasks?view=today', icon: 'calendar', label: 'Сьогодні', description: 'план на день', access: 'tasks', businessModule: 'tasks', visible: _isTaskCenterEntryVisible },
        { href: '/tasks?view=waiting', icon: 'alert', label: 'Очікування', description: 'завислі задачі', access: 'tasks', businessModule: 'tasks', visible: _isTaskCenterEntryVisible }
    ]);
    const UTILITY_RAIL_PRIMARY_HREFS = ['/dashboard', '/', '/tasks', '/chat', '/finance'];
    const UTILITY_RAIL_CONTEXT_GROUPS = ['sales', 'product', 'team', 'system'];
    const UTILITY_RAIL_MAX_FAVORITES = 4;
    const UTILITY_RAIL_MAX_GROUP_LINKS = 5;
    const RAIL_SHORT_LABEL_BY_HREF = new Map([
        ['/dashboard', 'Даш'],
        ['/', 'ТЛ'],
        ['/maysternya-doli', 'МД'],
        ['/tasks', 'Задачі'],
        ['/chat', 'Чат'],
        ['/customers', 'Клієнт'],
        ['/sales-funnel', 'Ліди'],
        ['/omni', 'Omni'],
        ['/omni#accounts', 'Чати'],
        ['/reports', 'Звіти'],
        ['/finance', 'Фін'],
        ['/cashier-payments', '\u041e\u043f\u043b\u0430\u0442\u0430 \u0442\u0430 \u0447\u0435\u043a'],
        ['/staff', 'Графік'],
        ['/hr', 'Пульс'],
        ['/hr#team', 'Команда'],
        ['/hr#structure', 'Структ'],
        ['/hr#payroll', 'ЗП/KPI'],
        ['/hr#other', 'Ваканс'],
        ['/training', 'Навч'],
        ['/checkin', 'Check'],
        ['/programs', 'Прод'],
        ['/programs#kitchen-cakes', 'Торти'],
        ['/programs#kitchen-menu', 'Меню'],
        ['/programs#catalogs', 'Каталог'],
        ['/content', 'Контент'],
        ['/art', 'Арт'],
        ['/hermes-studio', 'Hermes'],
        ['/graduation', 'Випуск'],
        ['/designs', 'Дизайн'],
        ['/designer', 'Стиль'],
        ['/sound#projects', 'Звук'],
        ['/sound#library', 'Аудіо'],
        ['/sound#announcements', 'Огол'],
        ['/afisha', 'Афіша'],
        ['/certificates', 'Серти'],
        ['/certificates/new', 'Видати'],
        ['/certificates/batch', 'Пакет'],
        ['/guardian-ops', 'Ops'],
        ['/center', 'Центр'],
        ['/center?tab=tickets', 'Квитки'],
        ['/warehouse', 'Склад'],
        ['/game', 'Гра'],
        ['/demo', 'Demo'],
        ['#settings', 'Налашт']
    ]);
    const MAYSTERNYA_QUICK_ACCESS_HREFS = ['/maysternya-doli', '/sales-funnel', '/customers', '/omni#accounts', '/tasks', '/chat'];
    const MAYSTERNYA_SIDEBAR_HREFS = new Set([
        '/maysternya-doli',
        MY_DAY_FAVORITE_HREF,
        '/tasks',
        '/chat',
        '/customers',
        '/sales-funnel',
        '/omni',
        '/omni#accounts',
        '/reports',
        '#settings'
    ]);
    const SIDEBAR_TIMELINE_MODES = Object.freeze([
        Object.freeze({ key: 'animators', label: 'Свята' }),
        Object.freeze({ key: 'rooms', label: 'Кімнати' })
    ]);
    const SIDEBAR_TIMELINE_SUMMARY_CACHE_TTL = 60 * 1000;
    const SIDEBAR_OPERATIONAL_REQUEST_TTL = 5 * 1000;
    const SIDEBAR_OPERATIONAL_POLL_MS = 5 * 60 * 1000;
    const SHELL_NAVIGATION_RECOVERY_MS = 1800;
    const SIDEBAR_TIMELINE_COUNT_PLACEHOLDER = '–';
    const EXTRA_MENU_DEFAULT_DESCRIPTION = 'вкладка CRM';
    const EXTRA_MENU_CUSTOM_DESCRIPTION = 'користувацька сторінка';
    const EXTRA_MENU_ICON_FALLBACK = 'crm';
    const SIDEBAR_IDENTITY_WIDGETS = {
        currency: '/api/dashboard/widgets/currency'
    };
    const COMMAND_DEFAULT_STATE = {
        tasksActive: 0,
        tasksCompleted: 0,
        tasksOverdue: 0,
        alertsActive: 0,
        alertsUnread: 0,
        alertsCritical: 0,
        hotLeads: 0,
        newLeads: 0
    };

    function _isAuthenticatedSidebarRuntimeReady() {
        if (typeof window.isAuthenticatedRuntimeReady === 'function') {
            return window.isAuthenticatedRuntimeReady();
        }
        return Boolean(typeof AppState !== 'undefined' && AppState.currentUser);
    }

    const _commandState = { ...COMMAND_DEFAULT_STATE };
    const SIDEBAR_COMPONENTS = Object.freeze({
        SidebarShell: 'sidebar-nav',
        SidebarBrand: 'sidebar-brand',
        UserSummaryCard: 'sidebar-identity-card',
        MetricChip: 'focus-chip',
        QuickAccess: 'sidebar-design-extras',
        SidebarSection: 'sidebar-group',
        SidebarItem: 'nav-link'
    });

    // ═══ NAV_ITEMS ════════════════════════════════════════════════
    const NAV_ITEMS = [
        { type: 'group', key: 'today', label: 'Сьогодні', icon: '🏠', priority: 1, defaultOpen: true },
        { href: '/dashboard',    icon: '🏠', label: 'Дашборд',       access: 'all',            group: 'today' },
        { href: '/',             icon: '📅', label: 'Таймлайн', access: 'timeline',       group: 'today' },
        { href: '/?educationSchedule=today', icon: '🎓', label: 'Заняття', access: 'timeline', group: 'today', educationWorkspace: true, pageAccess: '/' },
        { href: '/maysternya-doli', icon: '◇', label: 'Таймлайн МД', access: 'maysternya_doli', group: 'today' },
        { href: '/tasks',        icon: '✅', label: 'Центр задач', access: 'tasks',          group: 'today', statusKey: 'tasks', visible: _isTaskCenterEntryVisible },
        { href: '/chat',         icon: '💬', label: 'Чат',           access: 'chat',           group: 'today', statusKey: 'chat' },
        { href: '/staff',        icon: '🗓️', label: 'Графік',        access: 'schedule_daily', group: 'today' },

        { type: 'group', key: 'sales', label: 'Продажі', icon: '🔥', priority: 2, defaultOpen: true },
        { href: '/',             icon: '📅', label: 'Таймлайн', access: 'timeline',       group: 'sales' },
        { href: '/customers',    icon: '👥', label: 'Клієнти',       access: 'customers',      group: 'sales' },
        { href: '/sales-funnel', icon: '🔥', label: 'Ліди',          access: 'leads',          group: 'sales', statusKey: 'leads' },
        { href: '/omni',         icon: '✉', label: 'Комунікації',    access: 'omni',           group: 'sales', statusKey: 'omni' },
        { href: '/omni#accounts', icon: '🔌', label: 'Підключення чатів', access: 'omni', group: 'sales', businessModule: 'omni' },
        { href: '/reports',      icon: '📋', label: 'Звіти',         access: 'reports',        group: 'sales' },
        { href: '/finance',      icon: '📊', label: 'Фінанси та аналітика', access: 'finance', group: 'sales' },
        { href: '/cashier-payments', icon: 'finance', label: '\u041e\u043f\u043b\u0430\u0442\u0430 \u0442\u0430 \u0447\u0435\u043a', access: '/cashier-payments', group: 'sales', businessModule: 'center' },
        { href: '/accounting-deposits', icon: 'finance', label: 'Перевірка завдатків', access: 'accounting_deposits', group: 'sales' },

        { type: 'group', key: 'team', label: 'HR', icon: '🤝', priority: 3, defaultOpen: false },
        { href: '/hr',           icon: '🤝', label: 'Пульс компанії', access: 'hr_page',        group: 'team', capabilityActions: ['hr.today.view', 'hr.schedule.view', 'hr.reports.view'], description: 'сьогодні, звіти', activeHashes: ['today', 'schedule', 'reports'] },
        { href: '/hr#team',      icon: '👥', label: 'Команда',       access: 'hr_page',        group: 'team', pageAccess: '/hr', capabilityActions: ['hr.staff.view'], description: 'робітники, стажери, резерв, чорний список, звільнені', activeHashes: ['team', 'workers', 'interns', 'reserve', 'blacklist', 'dismissed'] },
        { href: '/hr#structure', icon: 'center', label: 'Структура', access: 'hr_page',        group: 'team', pageAccess: '/hr', capabilityActions: ['hr.staff.view', 'manage_accounts'], description: 'структура, професії, чек-листи, акаунти', activeHashes: ['structure', 'professions', 'checklists', 'accounts'] },
        { href: '/hr#payroll',   icon: '📊', label: 'ЗП та KPI',     access: 'hr_page',        group: 'team', pageAccess: '/hr', capabilityActions: ['hr.payroll.view'], description: 'зарплата, ЗРС, KPI', activeHashes: ['payroll', 'salary', 'zrs', 'kpi', 'profiles'] },
        { href: '/checkin',      icon: '📸', label: 'Check-in',      access: 'hr_page',        group: 'team' },
        { href: '/hr#other',     icon: '🧭', label: 'Вакансії',     access: 'hr_page',        group: 'team', pageAccess: '/hr', capabilityActions: ['hr.staff.view'], description: 'вакансії, відгуки, співбесіди, шаблони', activeHashes: ['other', 'vacancies'] },
        { href: '/training',     icon: '🎓', label: 'Навчання',      access: 'training',       group: 'team', description: 'матеріали, тести, онбординг', activeHashes: ['materials', 'tests', 'progress', 'leaderboard', 'onboarding'] },

        { type: 'group', key: 'product', label: 'Продукт', icon: '🎨', priority: 4, defaultOpen: false },
        { href: '/programs',     icon: '🧩', label: 'Продукти',       access: 'programs',       group: 'product' },
        { href: '/programs#kitchen-cakes', icon: '🎂', label: 'Торти', access: 'programs',       group: 'product' },
        { href: '/programs#kitchen-menu', icon: '🍽️', label: 'Меню',  access: 'programs',       group: 'product' },
        { href: '/kitchen-queue', icon: '🍽️', label: 'Черга видачі', access: '/kitchen-queue', group: 'product' },
        { href: '/programs#catalogs', icon: '📚', label: 'Каталоги продуктів', access: 'programs', group: 'product' },
        { href: '/content',      icon: '📱', label: 'Контент',       access: 'content',        group: 'product' },
        { href: '/art',          icon: '🎨', label: 'Арт',           access: 'art',            group: 'product' },
        { href: '/hermes-studio', icon: 'ai', label: 'Hermes Studio', access: 'hermes_studio', group: 'product' },
        { href: '/graduation',   icon: '🎓', label: 'Випускний',     access: 'graduation',     group: 'product' },
        { href: '/designs',      icon: '🖼️', label: 'Дизайн-борд',   access: 'art',            group: 'product' },
        { href: '/sound#projects',      icon: '🎬', label: 'Звук',   access: 'sound',          group: 'product' },
        { href: '/sound#library',       icon: '🎵', label: 'Бібліотека звуку', access: 'sound', group: 'product' },
        { href: '/sound#announcements', icon: '📢', label: 'Оголошення', access: 'sound',      group: 'product' },
        { href: '/afisha',       icon: '🎭', label: 'Афіша',         access: 'afisha',         group: 'product' },
        { href: '/certificates', icon: '🎫', label: 'Сертифікати',   access: 'certificates',   group: 'product' },
        { href: '/certificates/new', icon: '🎫', label: 'Видати сертифікат або абонемент', access: 'certificates', group: 'product', quickAccessOnly: true },
        { href: '/certificates/batch', icon: '📦', label: 'Пакет сертифікатів на одноразовий вхід', access: 'certificates', group: 'product', quickAccessOnly: true },

        { type: 'group', key: 'system', label: 'Система', icon: '⚙️', priority: 5, defaultOpen: false },
        { href: '/guardian-ops', icon: '🛡️', label: 'Guardian Ops',  access: 'guardian_ops',   group: 'system' },
        { href: '/center',       icon: '🎛️', label: 'Центр керування', access: 'center',       group: 'system' },
        { href: '/center?tab=tickets', icon: '🎟️', label: 'Квитки', access: 'center', group: 'system', pageAccess: '/center' },
        { href: '/timeline-settings', icon: '📅', label: 'Налаштування таймлайну', access: 'settings', group: 'system' },
        { href: '/warehouse',    icon: '📦', label: 'Склад',         access: 'warehouse',      group: 'system' },
        { href: '/game',         icon: '🎮', label: 'Гра',           access: 'all',            group: 'system' },
        { href: '/demo',         icon: '🎬', label: 'Demo',          access: 'demo',           group: 'system' },
        { href: '#settings',     icon: '⚙️', label: 'Налаштування',  access: 'settings',       group: 'system',
          action: 'sidebarOpenSettings', isHashLink: true },
    ];

    // ═══ ACCESS MATRIX ════════════════════════════════════════════
    // Authorization is resolved by js/auth.js from the server capability snapshot.
    // NAV_ITEMS keeps presentation aliases only; it does not own role presets.
    const HR_TEAM_BUCKET_IDS = ['workers', 'interns', 'reserve', 'blacklist', 'dismissed'];
    const INTERNAL_SHORTCUT_ITEMS = Object.freeze([
        Object.freeze({
            href: '/hr#today',
            icon: '📋',
            label: 'Відмічалка на сьогодні',
            access: 'hr_page',
            pageAccess: '/hr',
            group: 'team',
            visible: user => typeof window.resolveCapability === 'function'
                ? window.resolveCapability(user, 'hr.today.view', { type: 'action' }).allowed === true
                : window.canAccess?.('hr.today.view') === true
        }),
        Object.freeze({
            href: '/designer',
            icon: '📖',
            label: 'Стайлгайд',
            access: 'art',
            group: 'product',
            description: 'внутрішній розділ Дизайн-борду'
        })
    ]);
    const HR_TEAM_BUCKET_VISIBILITY_MANAGERS = ['creator', 'director', 'vice_director'];
    const HR_TEAM_BUCKET_VISIBILITY = {
        creator: HR_TEAM_BUCKET_IDS,
        director: HR_TEAM_BUCKET_IDS,
        vice_director: HR_TEAM_BUCKET_IDS,
        senior_manager: ['workers', 'interns', 'reserve', 'dismissed'],
        manager: ['workers', 'interns', 'reserve', 'dismissed'],
        hr: HR_TEAM_BUCKET_IDS,
        admin: ['workers', 'interns', 'dismissed'],
        security: ['workers', 'blacklist'],
        it_specialist: ['workers', 'interns'],
        senior_instructor: ['workers', 'interns'],
        instructor: ['workers', 'interns'],
        accountant: ['workers'],
        marketer: ['workers'],
        art_director: ['workers'],
        reception: ['workers'],
        animator: ['workers'],
        pastry_chef: ['workers'],
        head_pastry: ['workers'],
        cook: ['workers'],
        head_chef: ['workers'],
        waiter: ['workers'],
        dishwasher: ['workers'],
        maintenance: ['workers'],
        cleaning: ['workers'],
        wardrobe: ['workers'],
        barista: ['workers'],
        default: ['workers']
    };

    // Template-only until HR gets a persistent settings screen for these rules.
    function _hrTeamBucketRoles(user, role) {
        const previewRole = typeof window !== 'undefined'
            ? (window.RolePreview?.getPreviewRole?.() || window.RolePreview?.getEffectiveRole?.())
            : '';
        if (previewRole) return [String(previewRole).trim()].filter(Boolean);
        const values = [role, user?.role, user?.account_role, user?.accountRole];
        if (Array.isArray(user?.roles)) values.push(...user.roles);
        if (Array.isArray(user?.extraRoles)) values.push(...user.extraRoles);
        if (Array.isArray(user?.extra_roles)) values.push(...user.extra_roles);
        return [...new Set(values.map(value => String(value || '').trim()).filter(Boolean))];
    }

    function _hrVisibleBucketsForRole(role) {
        const key = String(role || '').trim();
        const configured = HR_TEAM_BUCKET_VISIBILITY[key] || HR_TEAM_BUCKET_VISIBILITY.default;
        return new Set((Array.isArray(configured) ? configured : []).filter(id => HR_TEAM_BUCKET_IDS.includes(id)));
    }

    function _canSeeHrTeamBucket(bucketId, user = _getCurrentSidebarUser(), role = _getSidebarActiveRole(user)) {
        if (!HR_TEAM_BUCKET_IDS.includes(bucketId)) return false;
        // AC-25: the blacklist bucket follows the registry right the server filters by.
        if (bucketId === 'blacklist' && !_sidebarCapabilityAllowed(user, 'hr.staff.blacklist.view')) return false;
        const roles = _hrTeamBucketRoles(user, role);
        if (!roles.length) return _hrVisibleBucketsForRole('default').has(bucketId);
        if (roles.some(value => value === 'creator')) return true;
        const business = user?.activeBusinessMembership?.businessContext
            || user?.activeBusinessContext || window.CrmBusinessContext?.current?.();
        if (business === 'event_genix' && roles.includes('admin')) return true;
        const visible = new Set();
        roles.forEach(value => _hrVisibleBucketsForRole(value).forEach(id => visible.add(id)));
        return visible.has(bucketId);
    }

    function _canManageHrTeamBucketVisibility(user = _getCurrentSidebarUser(), role = _getSidebarActiveRole(user)) {
        return _hrTeamBucketRoles(user, role).some(value => HR_TEAM_BUCKET_VISIBILITY_MANAGERS.includes(value));
    }

    // Task Center entry targets. Server access to /tasks is unchanged: this only decides
    // where sidebar links lead. Managers use the same signal as the «Мій день» composer
    // (GET /api/tasks/permissions: canAssignAnyone or all/department visibility).
    const TASK_ENTRY_SCOPE_STORAGE_KEY = 'eg_task_entry_scope_v1';

    function _isTaskManagerPermissions(permissions) {
        return Boolean(permissions
            && (permissions.canAssignAnyone === true || ['all', 'department'].includes(permissions.taskVisibility)));
    }

    function _taskEntryKey(user = _getCurrentSidebarUser()) {
        return `${user?.id ?? user?.userId ?? user?.username ?? ''}:${_getSidebarActiveRole(user)}`;
    }

    // Returns 'manager', 'member' or 'unknown' (permissions not loaded yet).
    function _taskEntryScope(user = _getCurrentSidebarUser()) {
        const key = _taskEntryKey(user);
        if (_state.taskEntry?.key === key) return _state.taskEntry.scope;
        try {
            const cached = JSON.parse(sessionStorage.getItem(TASK_ENTRY_SCOPE_STORAGE_KEY) || 'null');
            if (cached?.key === key && (cached.scope === 'manager' || cached.scope === 'member')) {
                _state.taskEntry = { key, scope: cached.scope };
                return cached.scope;
            }
        } catch {}
        return 'unknown';
    }

    function _isTaskCenterEntryVisible(user = _getCurrentSidebarUser()) {
        return _taskEntryScope(user) !== 'member';
    }

    function _taskEntryHref(href, user = _getCurrentSidebarUser()) {
        const value = String(href || '');
        if (!/^\/tasks(?:\.html)?(?:[?#]|$)/.test(value)) return value;
        if (_taskEntryScope(user) !== 'member') return value;
        // A concrete task link keeps its target: «Мій день» opens the task by id.
        try {
            const url = new URL(value, 'https://crm.invalid');
            const raw = ['open', 'highlight', 'taskId', 'task'].map(name => url.searchParams.get(name)).find(Boolean);
            if (/^[1-9]\d*$/.test(raw || '')) {
                const query = new URLSearchParams({ tab: 'myday', open: raw });
                const context = url.searchParams.get('businessContext');
                if (/^[a-z][a-z0-9_]{0,63}$/.test(context || '')) query.set('businessContext', context);
                return `/profile?${query}`;
            }
        } catch {}
        return MY_DAY_FAVORITE_HREF;
    }

    if (typeof window !== 'undefined') {
        // Shared by pages that link to the Task Center (see docs/audits/mobile-2026-12-12/LINKS_HANDOFF.md).
        window.CrmTaskEntry = {
            href: _taskEntryHref,
            scope: _taskEntryScope,
            isManagerPermissions: _isTaskManagerPermissions
        };
    }

    function _syncTaskEntryAnchors() {
        document.querySelectorAll('a[data-task-entry]').forEach(link => {
            const original = link.getAttribute('data-task-entry') || link.getAttribute('href') || '';
            link.setAttribute('data-task-entry', original);
            const next = _taskEntryHref(original);
            if (link.getAttribute('href') !== next) link.setAttribute('href', next);
        });
    }

    function _applyTaskEntryScope() {
        const widget = document.getElementById('focusChipTasks');
        if (widget) widget.setAttribute('href', _taskEntryHref('/tasks?view=my'));
        const container = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
        if (container?.id) render('#' + container.id, { refreshOperational: false, refreshTimelineSummary: false });
        _syncTaskEntryAnchors();
        _refreshTaskMiniWidget({ force: false });
    }

    async function _ensureTaskEntryScope() {
        const token = localStorage.getItem('pzp_token');
        if (!token) return;
        const user = _getCurrentSidebarUser();
        const key = _taskEntryKey(user);
        if (_taskEntryScope(user) !== 'unknown') return;
        if (_state.taskEntryPromise?.key === key) return _state.taskEntryPromise.promise;
        const promise = fetch('/api/tasks/permissions', { headers: _sidebarAuthHeaders(token) })
            .then(response => response.ok ? response.json() : null)
            .then(payload => {
                if (!payload?.permissions || key !== _taskEntryKey()) return;
                const scope = _isTaskManagerPermissions(payload.permissions) ? 'manager' : 'member';
                _state.taskEntry = { key, scope };
                try { sessionStorage.setItem(TASK_ENTRY_SCOPE_STORAGE_KEY, JSON.stringify({ key, scope })); } catch {}
                if (scope === 'member') _applyTaskEntryScope();
            })
            .catch(() => {})
            .finally(() => {
                if (_state.taskEntryPromise?.key === key) _state.taskEntryPromise = null;
            });
        _state.taskEntryPromise = { key, promise };
        return promise;
    }

    function _isNavItemVisible(item, user = _getCurrentSidebarUser(), role = _getSidebarActiveRole(user)) {
        if (!item || typeof item.visible !== 'function') return true;
        try {
            return item.visible(user, role) !== false;
        } catch {
            return false;
        }
    }

    if (typeof window !== 'undefined') {
        window.HrTeamBucketAccess = {
            buckets: HR_TEAM_BUCKET_IDS.slice(),
            visibility: HR_TEAM_BUCKET_VISIBILITY,
            managers: HR_TEAM_BUCKET_VISIBILITY_MANAGERS.slice(),
            visibleBucketsForRole: (role) => Array.from(_hrVisibleBucketsForRole(role)),
            canSeeBucket: _canSeeHrTeamBucket,
            canManage: _canManageHrTeamBucketVisibility
        };
    }

    const ICON_ALIASES = {
        '📋': 'crm',
        '🏠': 'dashboard',
        '📅': 'calendar',
        '✅': 'task',
        '💬': 'chat',
        '📦': 'warehouse',
        '🎛️': 'center',
        '👔': 'management',
        '👥': 'users',
        '🔥': 'funnel',
        '✉': 'mail',
        '💰': 'finance',
        '📊': 'analytics',
        '🤖': 'ai',
        '🤝': 'hr',
        '🗓️': 'timeline',
        '🎓': 'training',
        '📸': 'camera',
        '🎨': 'art',
        '📱': 'content',
        '🎪': 'programs',
        '🎭': 'afisha',
        '🎫': 'ticket',
        '📐': 'designer',
        '🖼️': 'image',
        '📂': 'folder',
        '📖': 'book',
        '🔊': 'sound',
        '🎵': 'music',
        '📢': 'megaphone',
        '🎬': 'project',
        '⚙️': 'system',
        '🤖': 'ai',
        '🛡️': 'guardian',
        '🎮': 'game',
        '⚠️': 'alert',
        '📌': 'folder',
        '☀️': 'sun',
        '🌙': 'moon',
        task: 'task',
        alert: 'alert',
        funnel: 'funnel',
        calendar: 'calendar',
        timeline: 'timeline',
        chat: 'chat',
        sun: 'sun',
        moon: 'moon'
    };

    const ICON_DRAWINGS = {
        crm: '<path d="M9 3h6l1 2h2v16H6V5h2z"/><path d="M8 5h8M9 10h6M9 14h5M9 18h4"/>',
        dashboard: '<path d="M4 11l8-7 8 7"/><path d="M6 10v10h5v-6h2v6h5V10"/>',
        calendar: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M8 3v4M16 3v4M4 10h16M8 14h2M12 14h2M16 14h2"/>',
        timeline: '<path d="M5 7h14M5 17h14"/><circle cx="8" cy="7" r="2"/><circle cx="16" cy="17" r="2"/><path d="M10 7c4 0 0 10 4 10"/>',
        task: '<rect x="4" y="5" width="16" height="14" rx="3"/><path d="M8 12l3 3 5-6"/>',
        chat: '<path d="M5 6h14v9H9l-4 4z"/><path d="M8 10h8M8 13h5"/>',
        warehouse: '<path d="M4 9l8-5 8 5-8 5z"/><path d="M4 9v8l8 5 8-5V9"/><path d="M12 14v8"/>',
        center: '<path d="M5 7h14M5 12h14M5 17h14"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="11" cy="17" r="2"/>',
        management: '<path d="M8 6h8l-2 4h-4z"/><path d="M9 10l-2 10h10l-2-10"/><path d="M12 10v10"/>',
        users: '<circle cx="9" cy="8" r="3"/><path d="M3 20c1-4 4-6 6-6s5 2 6 6"/><circle cx="17" cy="9" r="2"/><path d="M15 15c2 0 4 2 5 5"/>',
        funnel: '<path d="M4 5h16l-6 7v5l-4 2v-7z"/>',
        mail: '<rect x="4" y="6" width="16" height="12" rx="2"/><path d="M4 8l8 6 8-6"/>',
        finance: '<path d="M5 8h14v10H5z"/><path d="M7 8V6h10v2"/><circle cx="12" cy="13" r="2"/>',
        analytics: '<path d="M5 19V5"/><path d="M5 19h14"/><path d="M8 16v-5M12 16V8M16 16v-8"/>',
        ai: '<rect x="6" y="7" width="12" height="10" rx="3"/><path d="M9 7V4M15 7V4M9 12h.01M15 12h.01M10 16h4"/><path d="M4 12h2M18 12h2"/>',
        hr: '<path d="M7 18c1-3 3-5 5-5s4 2 5 5"/><circle cx="12" cy="8" r="3"/><path d="M5 11l2 2M19 11l-2 2"/>',
        training: '<path d="M4 8l8-4 8 4-8 4z"/><path d="M8 11v4c2 2 6 2 8 0v-4"/><path d="M20 8v5"/>',
        camera: '<path d="M6 8h3l1.5-2h3L15 8h3v10H6z"/><circle cx="12" cy="13" r="3"/>',
        art: '<path d="M7 17c3 2 9 1 11-3 2-5-2-9-7-8-4 1-7 5-6 9 0 1 1 2 2 2z"/><circle cx="9" cy="10" r=".8"/><circle cx="12" cy="8" r=".8"/><circle cx="15" cy="10" r=".8"/>',
        content: '<rect x="8" y="3" width="8" height="18" rx="2"/><path d="M11 18h2M10 6h4"/>',
        programs: '<path d="M5 19h14L16 7l-4-3-4 3z"/><path d="M8 11h8M9 15h6"/>',
        afisha: '<path d="M7 5h10v14H7z"/><path d="M9 9h6M9 13h6M9 17h3"/>',
        ticket: '<path d="M5 8h14v8H5z"/><path d="M8 8c0 2-1 2-3 2M8 16c0-2-1-2-3-2M16 8c0 2 1 2 3 2M16 16c0-2 1-2 3-2M12 8v8"/>',
        designer: '<path d="M5 19l14-14"/><path d="M7 17h5v2H5v-7h2z"/><path d="M15 5l4 4"/>',
        image: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M6 17l4-4 3 3 2-2 3 3"/>',
        folder: '<path d="M4 7h6l2 2h8v9H4z"/>',
        book: '<path d="M5 5h7v15H5zM12 5h7v15h-7"/><path d="M8 9h2M15 9h2"/>',
        sound: '<path d="M5 10h4l5-4v12l-5-4H5z"/><path d="M17 9c1 2 1 4 0 6M19 7c2 3 2 7 0 10"/>',
        music: '<path d="M9 18a2 2 0 1 1-2-2"/><path d="M17 16a2 2 0 1 1-2-2"/><path d="M9 16V6l8-2v10"/>',
        megaphone: '<path d="M4 13h3l9 4V7l-9 4H4z"/><path d="M7 13l2 6"/>',
        project: '<path d="M5 6h14v12H5z"/><path d="M5 10h14M8 6l3 4M14 6l3 4"/>',
        system: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
        guardian: '<path d="M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z"/><path d="M9 12l2 2 4-5"/>',
        game: '<rect x="5" y="9" width="14" height="8" rx="4"/><path d="M8 13h4M10 11v4M16 12h.01M18 14h.01"/>',
        alert: '<path d="M12 4l9 16H3z"/><path d="M12 9v5M12 17h.01"/>',
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4 12H2M22 12h-2M5 5l1.5 1.5M17.5 17.5L19 19M19 5l-1.5 1.5M6.5 17.5L5 19"/>',
        moon: '<path d="M17 3a8 8 0 1 0 4 12 7 7 0 0 1-4-12z"/>'
    };

    function _iconKey(icon) {
        const raw = String(icon || 'crm');
        return ICON_ALIASES[raw] || raw;
    }

    function _renderIcon(icon, className = 'nav-icon') {
        const key = _iconKey(icon);
        const safeKey = ICON_DRAWINGS[key] ? key : 'crm';
        return `<span class="${className} eg-icon eg-icon--${safeKey}" aria-hidden="true"><span class="nav-icon-magnet"><svg class="eg-icon-svg" viewBox="0 0 24 24" focusable="false">${ICON_DRAWINGS[safeKey]}</svg></span></span>`;
    }

    function _renderStatusIcon(type) {
        const drawings = {
            tasks: '<rect x="6.2" y="6.2" width="11.6" height="11.6" rx="3.1"/><path d="M9.2 12.2l2 2 4-4.5"/><path d="M8.6 4.4h6.8"/><path d="M8.6 19.6h6.8"/>',
            alerts: '<path d="M8.1 10.4a3.9 3.9 0 0 1 7.8 0c0 3 1.3 4.1 2.1 5H6c.8-.9 2.1-2 2.1-5z"/><path d="M10.5 17.5a1.7 1.7 0 0 0 3 0"/><path d="M12 4.2v1.4"/><path d="M5.4 7.1l1.2 1.1M18.6 7.1l-1.2 1.1"/>',
            funnel: '<path d="M6.4 6.7h11.2l-4.2 5.2v3.3l-2.8 1.4v-4.7z"/><circle cx="8" cy="6.7" r="1.1"/><circle cx="16" cy="6.7" r="1.1"/><circle cx="12" cy="17.5" r="1.1"/><path d="M8 19.7h8"/>'
        };
        const safe = drawings[type] ? type : 'tasks';
        return `<svg class="sidebar-status-svg sidebar-status-svg--${safe}" viewBox="0 0 24 24" focusable="false" aria-hidden="true">${drawings[safe]}</svg>`;
    }

    function _renderGroupChevron() {
        return `
    <span class="sidebar-group-chevron" aria-hidden="true">
      <svg class="sidebar-group-chevron-svg" viewBox="0 0 20 20" focusable="false">
        <path d="M6 8l4 4 4-4"></path>
      </svg>
    </span>`;
    }

    // ═══ ACCORDION STATE ══════════════════════════════════════════
    function _getGroupState() {
        try {
            const parsed = JSON.parse(localStorage.getItem('pzp_sidebar_groups') || '{}');
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
            return parsed;
        }
        catch { return {}; }
    }
    function _ensureCollapsedGroupsBaseline() {
        try {
            if (localStorage.getItem('pzp_sidebar_group_state_version') === GROUP_STATE_VERSION) return;
            localStorage.setItem('pzp_sidebar_groups', '{}');
            localStorage.setItem('pzp_sidebar_group_state_version', GROUP_STATE_VERSION);
        } catch {}
    }

    function getRolePreferredGroups(role) {
        const map = {
            creator: ['today', 'sales'],
            director: ['today', 'sales'],
            vice_director: ['today', 'sales'],
            manager: ['today', 'sales'],
            senior_manager: ['today', 'sales'],
            admin: ['today', 'team'],
            hr: ['team'],
            accountant: ['sales'],
            marketer: ['sales', 'product'],
            art_director: ['product'],
            instructor: ['today', 'team'],
            senior_instructor: ['today', 'team'],
            security: ['today', 'system'],
            reception: ['today', 'sales'],
            it_specialist: ['today', 'system']
        };
        return map[String(role || '').trim()] || ['today'];
    }

    function _saveGroupStateFromDom(sidebar) {
        const root = sidebar || document.getElementById('sidebarNav');
        if (!root) return;
        const next = {};
        root.querySelectorAll('.sidebar-group[data-group-key]').forEach((group) => {
            const key = group.dataset.groupKey;
            const items = group.querySelector('.sidebar-group-items');
            if (!key || !items) return;
            next[key] = items.classList.contains('open');
        });
        localStorage.setItem('pzp_sidebar_groups', JSON.stringify(next));
    }
    function _isGroupOpen(key, defaultOpen, role, hasActive = false) {
        const s = _getGroupState();
        if (key in s) return s[key];
        if (hasActive) return true;
        const preferred = getRolePreferredGroups(role);
        if (preferred.includes(key)) return true;
        return !!defaultOpen && preferred.length === 0;
    }

    function _isSidebarItemActive(item, currentPath, currentHash) {
        if (!item || item.noActive || item.isHashLink) return false;
        const educationSchedule = new URLSearchParams(window.location.search || '').get('educationSchedule');
        const educationView = ['today', 'schedule', 'groups', 'attendance', 'reports'].includes(educationSchedule);
        if (item.educationWorkspace) return currentPath === '/' && educationView;
        if (item.href === '/' && educationView) return false;
        const href = String(item.href || '');
        if (href === '/certificates' && (currentPath === href || currentPath.startsWith(href + '/'))) return true;
        const itemPathWithSearch = href.split('#')[0];
        const searchIndex = itemPathWithSearch.indexOf('?');
        const itemBase = searchIndex >= 0 ? (itemPathWithSearch.slice(0, searchIndex) || '/') : itemPathWithSearch;
        const itemSearch = searchIndex >= 0 ? itemPathWithSearch.slice(searchIndex + 1) : '';
        const itemHash = href.includes('#') ? href.split('#')[1] : '';
        if (itemSearch) {
            try {
                const expected = new URLSearchParams(itemSearch);
                const current = new URLSearchParams(window.location.search || '');
                for (const [key, value] of expected.entries()) {
                    if (current.get(key) !== value) return false;
                }
            } catch {
                return false;
            }
        }
        const activeHashes = Array.isArray(item.activeHashes) ? item.activeHashes.map(String) : [];
        if (activeHashes.length && currentPath === itemBase) {
            if (currentHash) return activeHashes.includes(currentHash);
            if (!itemHash) return true;
        }
        if (itemHash) {
            if (currentPath !== itemBase) return false;
            if (currentHash) return currentHash === itemHash;
            const hasNonHashItem = NAV_ITEMS.some(n => !n.type && n.href === itemBase);
            if (hasNonHashItem) return false;
            const firstHash = NAV_ITEMS.find(n => !n.type && n.href?.startsWith(itemBase + '#'));
            return firstHash?.href === item.href;
        }
        if (!itemSearch && currentPath === itemBase) {
            const currentSearch = new URLSearchParams(window.location.search || '');
            const hasMatchingSearchVariant = NAV_ITEMS.some((candidate) => {
                const candidateHref = String(candidate?.href || '').split('#')[0];
                const candidateSearchIndex = candidateHref.indexOf('?');
                if (candidateSearchIndex < 0) return false;
                const candidateBase = candidateHref.slice(0, candidateSearchIndex) || '/';
                if (candidateBase !== itemBase) return false;
                const expected = new URLSearchParams(candidateHref.slice(candidateSearchIndex + 1));
                return [...expected.entries()].every(([key, value]) => currentSearch.get(key) === value);
            });
            if (hasMatchingSearchVariant) return false;
        }
        return currentPath === itemBase && !currentHash;
    }

    function _normalizeExtraHref(value) {
        let href = String(value || '').trim();
        if (!href) return '';
        if (/^(https?:\/\/|mailto:|tel:|#)/i.test(href)) return href;
        if (!href.startsWith('/')) href = '/' + href;
        return href.replace(/\.html(?=$|#|\?)/i, '');
    }

    function _isExternalExtraHref(href) {
        return /^(https?:\/\/|mailto:|tel:)/i.test(String(href || ''));
    }

    function _makeExtraMenuId() {
        return 'extra_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    }

    function _labelFromExtraHref(href) {
        const clean = String(href || '').replace(/^https?:\/\//i, '').replace(/^\/+/, '').split(/[?#]/)[0];
        const last = clean.split('/').filter(Boolean).pop();
        return last ? last.replace(/[-_]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()) : 'Сторінка';
    }

    function _normalizeCustomExtraItem(item) {
        if (!item || typeof item !== 'object') return null;
        const href = _normalizeExtraHref(item.href);
        if (!href) return null;
        return {
            id: String(item.id || _makeExtraMenuId()),
            label: String(item.label || _labelFromExtraHref(href)).trim() || 'Сторінка',
            href,
            description: String(item.description || EXTRA_MENU_CUSTOM_DESCRIPTION).trim() || EXTRA_MENU_CUSTOM_DESCRIPTION,
            icon: String(item.icon || EXTRA_MENU_ICON_FALLBACK).trim() || EXTRA_MENU_ICON_FALLBACK,
            hidden: item.hidden === true,
            custom: true
        };
    }

    function _readCustomExtraItems() {
        try {
            const parsed = JSON.parse(localStorage.getItem(EXTRA_MENU_STORAGE_KEY) || '[]');
            if (!Array.isArray(parsed)) return [];
            return parsed.map(_normalizeCustomExtraItem).filter(Boolean);
        } catch {
            return [];
        }
    }

    function _saveCustomExtraItems(items) {
        const normalized = (Array.isArray(items) ? items : []).map(_normalizeCustomExtraItem).filter(Boolean);
        try {
            localStorage.setItem(EXTRA_MENU_STORAGE_KEY, JSON.stringify(normalized));
        } catch {}
        return normalized;
    }

    function _getRoleQuickAccessHrefs(role, user = _getCurrentSidebarUser()) {
        if (_isMaysternyaSidebarContext(user)) return [MY_DAY_FAVORITE_HREF, ...MAYSTERNYA_QUICK_ACCESS_HREFS];
        const configured = window.RoleShell?.getQuickAccessHrefs?.(role);
        const source = Array.isArray(configured) && configured.length ? configured : EXTRA_MENU_HREFS;
        return [...new Set([MY_DAY_FAVORITE_HREF, ...source.map(_normalizeExtraHref).filter(Boolean)])];
    }

    function _useRoleQuickAccessDefaults() {
        return Boolean(window.RolePreview?.getPreviewRole?.());
    }

    function _getExtraGroupLabel(groupKey) {
        return NAV_ITEMS.find(item => item.type === 'group' && item.key === groupKey)?.label || EXTRA_MENU_DEFAULT_DESCRIPTION;
    }

    function _getSelectableExtraMenuItems(role) {
        const user = _getCurrentSidebarUser();
        const businessContext = window.CrmBusinessContext?.current?.(user);
        const seen = new Set();
        return NAV_ITEMS.concat(INTERNAL_SHORTCUT_ITEMS, PRODUCTIVITY_QUICK_ITEMS)
            .filter(item => item.href && item.type !== 'group' && String(item.href).startsWith('/'))
            .filter(item => {
                const href = _normalizeExtraHref(item.href);
                if (!href || seen.has(href)) return false;
                if (role && (item.access || !PRODUCTIVITY_QUICK_ITEMS.includes(item)) && !hasAccess(item, role)) return false;
                if (!_businessAllowsSidebarItem(item, user, businessContext)) return false;
                if (!_isNavItemVisible(item, user, role)) return false;
                if (!_sidebarItemHasAvailableTimelineMode(item, user)) return false;
                seen.add(href);
                return true;
            })
            .map(item => ({
                ...item,
                id: `crm_${_normalizeExtraHref(item.href).replace(/[^a-z0-9]+/gi, '_')}`,
                href: _normalizeExtraHref(item.href),
                description: item.statusKey ? '' : item.description || _getExtraGroupLabel(item.group),
                custom: true
            }));
    }

    function _hasSavedExtraMenuSelection() {
        try {
            return localStorage.getItem(EXTRA_MENU_STORAGE_KEY) !== null;
        } catch {
            return false;
        }
    }

    function _getSavedExtraMenuHrefs() {
        return _readCustomExtraItems()
            .filter(item => !item.hidden)
            .map(item => _normalizeExtraHref(item.href))
            .filter(Boolean);
    }

    function _saveExtraMenuSelection(hrefs, role) {
        const selected = new Set((Array.isArray(hrefs) ? hrefs : []).map(_normalizeExtraHref).filter(Boolean));
        const selectable = _getSelectableExtraMenuItems(role);
        const available = new Map(selectable.map(item => [item.href, item]));
        const outsideScope = _readCustomExtraItems().filter(item => !available.has(item.href));
        const saved = _saveCustomExtraItems([...selected].map(href => available.get(href)).filter(Boolean).concat(outsideScope));
        try { localStorage.setItem(FAVORITES_MERGED_STORAGE_KEY, 'true'); } catch {}
        return saved;
    }

    function _mergeLegacyProductivityFavorites(defaults) {
        try {
            if (localStorage.getItem(FAVORITES_MERGED_STORAGE_KEY) === 'true') return;
            const legacy = localStorage.getItem(PRODUCTIVITY_MENU_STORAGE_KEY);
            if (!_hasSavedExtraMenuSelection() && legacy === null) return;
            const saved = _hasSavedExtraMenuSelection()
                ? _readCustomExtraItems()
                : defaults.map(href => _normalizeCustomExtraItem({ href }));
            const byHref = new Map(saved.map(item => [item.href, item]));
            const imported = new Set([MY_DAY_FAVORITE_HREF, ..._getSavedProductivityHrefs()]);
            for (const item of PRODUCTIVITY_QUICK_ITEMS) {
                if (!imported.has(item.href)) continue;
                const existing = byHref.get(item.href) || _normalizeCustomExtraItem(item);
                byHref.set(item.href, { ...existing, hidden: false });
            }
            const myDay = byHref.get(MY_DAY_FAVORITE_HREF);
            byHref.delete(MY_DAY_FAVORITE_HREF);
            localStorage.setItem(EXTRA_MENU_STORAGE_KEY, JSON.stringify([{ ...myDay, hidden: false }, ...byHref.values()]));
            localStorage.setItem(FAVORITES_MERGED_STORAGE_KEY, 'true');
        } catch {}
    }

    function _getSelectedExtraMenuHrefs(role, selectable) {
        const defaults = _getRoleQuickAccessHrefs(role);
        if (!_useRoleQuickAccessDefaults()) _mergeLegacyProductivityFavorites(defaults);
        const saved = !_useRoleQuickAccessDefaults() && _hasSavedExtraMenuSelection()
            ? _getSavedExtraMenuHrefs()
            : defaults;
        const available = new Set(selectable.map(item => item.href));
        // Working sections remain discoverable after importing older favorites.
        // Availability still comes from the effective page and business policy.
        const required = [MY_DAY_FAVORITE_HREF, '/tasks', '/staff', '/kitchen-queue', '/chat', '/afisha', '/training'];
        return [...new Set([...required, ...saved])].filter(href => available.has(href));
    }

    function _getExtraMenuModel(role) {
        const selectable = _getSelectableExtraMenuItems(role);
        const byHref = new Map(selectable.map(item => [item.href, item]));
        const selectedHrefs = _getSelectedExtraMenuHrefs(role, selectable);
        const selected = selectedHrefs.map(href => byHref.get(href)).filter(item => item && !item.hidden);
        const educationItem = selectable.find(item => item.educationWorkspace);
        const items = educationItem ? [educationItem, ...selected.filter(item => !item.educationWorkspace)] : selected;
        return { selectable, selectedHrefs, items };
    }

    function _getSavedProductivityHrefs() {
        try {
            const parsed = JSON.parse(localStorage.getItem(PRODUCTIVITY_MENU_STORAGE_KEY) || '[]');
            if (!Array.isArray(parsed)) return [];
            return parsed.map(_normalizeExtraHref).filter(Boolean);
        } catch {
            return [];
        }
    }

    function _railKeyForItem(item) {
        return `${_normalizeExtraHref(item?.href || '')}|${item?.action || ''}`;
    }

    function _findNavItemByHref(href) {
        const normalized = _normalizeExtraHref(href);
        return NAV_ITEMS.find(item => item.href && _normalizeExtraHref(item.href) === normalized);
    }

    function _railRouteCue(item) {
        const href = String(item?.href || '');
        if (href.startsWith('/certificates')) return 'реєстр / видача / пакет';
        if (href === '/sales-funnel') return 'воронка лідів';
        if (href === '/omni#accounts') return 'підключення каналів';
        if (href === '/omni') return 'комунікації';
        if (href === '/finance') return 'фінанси';
        if (href === '/center') return 'центр керування';
        return href || 'CRM';
    }

    function _railMetaForItem(item) {
        const statusText = _navStatusFor(item);
        if (statusText) return statusText;
        const href = String(item?.href || '');
        if (href === '/dashboard') return _getSidebarSummaryState();
        if (href === '/') return 'операційний таймлайн';
        if (href === '/tasks') return 'усі задачі';
        if (href === '/chat') return 'командні повідомлення';
        if (href.startsWith('/certificates')) return 'сертифікати та швидка видача';
        if (href === '/omni#accounts') return 'канали та інтеграції';
        if (href === '/afisha') return 'афіша та події';
        if (href === '/customers') return 'клієнтська база';
        if (href === '/sales-funnel') return 'ліди та продажі';
        if (href === '/staff') return 'графік команди';
        if (href === '/warehouse') return 'складські операції';
        return item?.description || _getExtraGroupLabel(item?.group) || 'CRM сторінка';
    }

    function _railShortLabel(item) {
        const href = String(item?.href || '');
        if (RAIL_SHORT_LABEL_BY_HREF.has(href)) return RAIL_SHORT_LABEL_BY_HREF.get(href);
        const raw = String(item?.label || item?.description || href || 'CRM').trim();
        const firstWord = raw.split(/\s+/)[0] || 'CRM';
        return firstWord.length > 7 ? `${firstWord.slice(0, 7)}.` : firstWord;
    }

    function _railKindLabel(kind) {
        if (kind === 'favorite') return 'обране';
        if (kind === 'primary') return 'маршрут';
        return 'розділ';
    }

    function _railPrimaryItems(role, user = _getCurrentSidebarUser()) {
        const businessContext = window.CrmBusinessContext?.current?.(user);
        return UTILITY_RAIL_PRIMARY_HREFS
            .map(_findNavItemByHref)
            .filter(Boolean)
            .filter(item => (!role || hasAccess(item, role))
                && _businessAllowsSidebarItem(item, user, businessContext)
                && _isNavItemVisible(item, user, role)
                && _sidebarItemHasAvailableTimelineMode(item, user));
    }

    function _railFavoriteItems(items, usedKeys) {
        const seen = new Set(usedKeys);
        const favorites = [];
        items.forEach(item => {
            const key = _railKeyForItem(item);
            if (!key || seen.has(key)) return;
            if (item.href && !String(item.href).startsWith('/')) return;
            seen.add(key);
            favorites.push(item);
        });
        return favorites.slice(0, UTILITY_RAIL_MAX_FAVORITES);
    }

    function _railFlyoutGroups(role, currentPath, currentHash, usedKeys = new Set()) {
        const user = _getCurrentSidebarUser();
        const businessContext = window.CrmBusinessContext?.current?.(user);
        return UTILITY_RAIL_CONTEXT_GROUPS.map(groupKey => {
            const group = NAV_ITEMS.find(item => item.type === 'group' && item.key === groupKey);
            if (!group) return null;
            const children = NAV_ITEMS
                .filter(item => item.href && item.group === groupKey)
                .filter(item => {
                    if (role && !hasAccess(item, role)) return false;
                    if (!_businessAllowsSidebarItem(item, user, businessContext)) return false;
                    if (!_isNavItemVisible(item, user, role)) return false;
                    if (!_sidebarItemHasAvailableTimelineMode(item, user)) return false;
                    const href = String(item.href || '');
                    if (!href.startsWith('/') && !href.startsWith('#')) return false;
                    return !usedKeys.has(_railKeyForItem(item));
                })
                .slice(0, UTILITY_RAIL_MAX_GROUP_LINKS);
            if (!children.length) return null;
            return {
                ...group,
                children,
                active: children.some(item => _isSidebarItemActive(item, currentPath, currentHash))
            };
        }).filter(Boolean);
    }

    function _buildUtilityRailModel(role, currentPath, currentHash, extraItems = _getExtraMenuModel(role).items) {
        const primary = _railPrimaryItems(role);
        const used = new Set(primary.map(_railKeyForItem));
        const favorites = _railFavoriteItems(extraItems, used);
        favorites.forEach(item => used.add(_railKeyForItem(item)));
        const groups = _railFlyoutGroups(role, currentPath, currentHash, used);
        return { favorites, primary, groups };
    }

    function _isExtraMenuEditorOpen() {
        try {
            return localStorage.getItem(EXTRA_MENU_EDIT_STORAGE_KEY) === 'true';
        } catch {
            return false;
        }
    }

    function _setExtraMenuEditorOpen(open) {
        try {
            localStorage.setItem(EXTRA_MENU_EDIT_STORAGE_KEY, open ? 'true' : 'false');
        } catch {}
    }

    function _isExtraMenuCollapsed() {
        try {
            return localStorage.getItem(EXTRA_MENU_COLLAPSED_STORAGE_KEY) === 'true';
        } catch {
            return false;
        }
    }

    function _setExtraMenuCollapsed(collapsed) {
        try {
            localStorage.setItem(EXTRA_MENU_COLLAPSED_STORAGE_KEY, collapsed ? 'true' : 'false');
        } catch {}
    }

    function _isSidebarCurrencySignalEnabled() {
        try {
            return localStorage.getItem(SIDEBAR_CURRENCY_SIGNAL_STORAGE_KEY) !== 'false';
        } catch {
            return true;
        }
    }

    function _setSidebarCurrencySignalEnabled(enabled) {
        try {
            localStorage.setItem(SIDEBAR_CURRENCY_SIGNAL_STORAGE_KEY, enabled ? 'true' : 'false');
        } catch {}
        _state.identityMetaLoadedAt = 0;
        if (!enabled) _closeSidebarIdentityDetail({ restoreFocus: false });
    }

    function _getSidebarCurrencyCode() {
        try {
            const stored = String(localStorage.getItem(SIDEBAR_CURRENCY_CODE_STORAGE_KEY) || '').toUpperCase();
            if (SIDEBAR_CURRENCY_CODES.includes(stored)) return stored;
        } catch {}
        return SIDEBAR_CURRENCY_DEFAULT_CODE;
    }

    function _setSidebarCurrencyCode(code) {
        const next = String(code || '').toUpperCase();
        if (!SIDEBAR_CURRENCY_CODES.includes(next)) return;
        try {
            localStorage.setItem(SIDEBAR_CURRENCY_CODE_STORAGE_KEY, next);
        } catch {}
    }

    function _removeSidebarTodayDock() {
        document.getElementById('sidebarTodayDock')?.remove();
    }

    function _syncSidebarSectionOrder(sidebar, links) {
        if (!sidebar || !links) return;
        const deck = document.getElementById('sidebarCommandDeck');
        const extras = document.getElementById('sidebarDesignExtras');
        _removeSidebarTodayDock();

        if (extras && extras.nextElementSibling !== links) sidebar.insertBefore(extras, links);
        const anchor = extras || links;
        if (deck && deck.nextElementSibling !== anchor) sidebar.insertBefore(deck, anchor);
    }

    function _renderExtraMenuLinkBody(item, options = {}) {
        const statusText = _navStatusFor(item);
        const statusTone = _navStatusToneFor(item);
        const statusToneAttr = statusText && statusTone ? ` data-sidebar-status-tone="${_escAttr(statusTone)}"` : '';
        const badgeType = _badgeTypeFor(item);
        const badgeClass = badgeType === 'alerts' ? ' sidebar-design-extra-badge alert' : ' sidebar-design-extra-badge';
        const showDescription = options.showDescription !== false;
        const description = showDescription
            ? (item.statusKey
                ? `<small data-sidebar-status-key="${_escAttr(item.statusKey)}"${statusToneAttr}${statusText ? '' : ' hidden'}>${_escAttr(statusText || '')}</small>`
                : `<small>${_escAttr(item.description || EXTRA_MENU_DEFAULT_DESCRIPTION)}</small>`)
            : '';
        const body = `
            ${_renderIcon(item.icon, 'sidebar-design-extra-icon')}
            <span class="sidebar-design-extra-copy">
                <span>${_escAttr(item.label)}</span>
                ${description}
            </span>
            ${badgeType ? `${_badgeMarkup(badgeType, badgeClass.trim())}` : '<span class="sidebar-design-extra-open" aria-hidden="true">›</span>'}`;
        return body;
    }

    function _renderTimelineLauncher(item, timelineCard, currentPath, currentHash) {
        const isActive = _isSidebarItemActive(item, currentPath, currentHash);
        const activeMode = _sidebarCurrentTimelineView('', timelineCard.modes);
        const summaryModel = _sidebarTimelineSummaryModelForItem(item);
        const modeLinks = timelineCard.modes.map(mode => {
            const modeActive = mode.key === activeMode;
            const countText = _sidebarTimelineModeCountText(summaryModel, mode.key);
            const countStatus = _sidebarTimelineModeStatus(summaryModel, mode.key);
            return `<a class="sidebar-design-timeline-segment${modeActive ? ' active' : ''}" href="${_escAttr(mode.href)}" data-sidebar-timeline-mode="${_escAttr(mode.key)}" aria-pressed="${modeActive ? 'true' : 'false'}"${modeActive ? ' aria-current="page"' : ''} aria-label="${_escAttr(_sidebarTimelineModeAriaLabel(mode, summaryModel))}">
                <span class="sidebar-design-timeline-segment-label">${_escHtml(mode.label)}</span>
                <span class="sidebar-design-timeline-segment-count" data-sidebar-timeline-count-mode="${_escAttr(mode.key)}" data-sidebar-timeline-count-status="${_escAttr(countStatus)}" aria-hidden="true">${_escHtml(countText)}</span>
            </a>`;
        }).join('');
        return `<div class="sidebar-design-timeline-launcher${isActive ? ' active' : ''}" data-sidebar-timeline-launcher data-sidebar-timeline-mode-count="${timelineCard.modeCount}" data-sidebar-timeline-active-mode="${_escAttr(activeMode)}" role="group" aria-label="Швидкий вибір таймлайна">
            <a class="sidebar-design-timeline-main${isActive ? ' active' : ''}" href="${_escAttr(timelineCard.href)}">
                ${_renderExtraMenuLinkBody(item, { showDescription: false })}
            </a>
            <div class="sidebar-design-timeline-inset" role="group" aria-label="Режим таймлайна">
                ${modeLinks}
            </div>
        </div>`;
    }

    function _renderExtraMenuLink(item, currentPath, currentHash, options = {}) {
        const timelineCard = _sidebarTimelineCardModel(item);
        if (timelineCard && timelineCard.modeCount === 0) return '';
        if (timelineCard?.variant === 'launcher') {
            return _renderTimelineLauncher(item, timelineCard, currentPath, currentHash);
        }
        const isActive = _isSidebarItemActive(item, currentPath, currentHash);
        const navigationHref = timelineCard?.href || _sidebarNavigationHrefForBusinessItem(item);
        const targetAttrs = _isExternalExtraHref(navigationHref) ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `<a class="sidebar-design-extra-link${isActive ? ' active' : ''}" href="${_escAttr(navigationHref)}"${targetAttrs}>
            ${_renderExtraMenuLinkBody(item)}
        </a>`;
    }

    function _renderExtraMenuEditor(selectableItems, selectedHrefs) {
        const selected = new Set(selectedHrefs);
        const selectedCount = selectableItems.filter(item => selected.has(item.href)).length;
        const currencySignalEnabled = _isSidebarCurrencySignalEnabled();
        const pickerHtml = selectableItems.length ? selectableItems.map(item => {
            const checked = selected.has(item.href);
            const meta = item.description || item.href;
            const searchText = `${item.label || ''} ${meta || ''} ${item.href || ''}`.toLowerCase();
            return `<label class="sidebar-extra-check" data-sidebar-extra-row data-sidebar-extra-search-text="${_escAttr(searchText)}">
                <input type="checkbox" data-sidebar-extra-page value="${_escAttr(item.href)}"${checked ? ' checked' : ''}>
                <span class="sidebar-extra-checkmark" aria-hidden="true"></span>
                <span class="sidebar-extra-check-copy">
                    <b>${_escAttr(item.label)}</b>
                    <small>${_escAttr(meta)}</small>
                </span>
            </label>`;
        }).join('') : '<div class="sidebar-extra-empty">Для цієї ролі немає доступних CRM-сторінок.</div>';
        return `<div class="sidebar-extra-editor" data-sidebar-extra-editor>
            <div class="sidebar-extra-editor-title">
                <span>Сторінки обраного</span>
                <small data-sidebar-extra-count>${selectedCount} вибрано</small>
            </div>
            <div class="sidebar-extra-editor-tools">
                <input type="search" class="sidebar-extra-search" data-sidebar-extra-search placeholder="Знайти сторінку CRM..." aria-label="Знайти сторінку обраного">
            </div>
            <div class="sidebar-widget-settings" data-sidebar-widget-settings>
                <div class="sidebar-widget-settings-head">
                    <span>Налаштування віджетів</span>
                    <small>профіль sidebar</small>
                </div>
                <label class="sidebar-extra-preference">
                    <input type="checkbox" data-sidebar-currency-signal${currencySignalEnabled ? ' checked' : ''}>
                    <span class="sidebar-extra-preference-mark" aria-hidden="true"></span>
                    <span class="sidebar-extra-preference-copy">
                        <b>Курс валют у профілі</b>
                        <small>Клік по курсу відкриває вибір валюти (НБУ). Зміна застосовується після збереження.</small>
                    </span>
                </label>
            </div>
            <div class="sidebar-extra-picker" data-sidebar-extra-picker>
                ${pickerHtml}
            </div>
            <div class="sidebar-extra-form-actions">
                <button type="button" class="sidebar-extra-save" data-sidebar-extra-save>Зберегти</button>
            </div>
        </div>`;
    }

    function _updateExtraMenuEditorCount(extras) {
        const count = extras?.querySelectorAll('[data-sidebar-extra-page]:checked').length || 0;
        const counter = extras?.querySelector('[data-sidebar-extra-count]');
        if (counter) counter.textContent = `${count} вибрано`;
    }

    function _applyExtraMenuEditorFilter(extras) {
        const query = String(extras?.querySelector('[data-sidebar-extra-search]')?.value || '').trim().toLowerCase();
        extras?.querySelectorAll('[data-sidebar-extra-row]').forEach(row => {
            const haystack = row.dataset.sidebarExtraSearchText || '';
            row.hidden = Boolean(query && !haystack.includes(query));
        });
    }

    function _bindExtraMenuEditor(extras) {
        if (!extras) return;
        if (extras.dataset.sidebarExtraSectionBound !== 'true') {
            extras.dataset.sidebarExtraSectionBound = 'true';
            const isExtraSectionToggleEvent = (event) => {
                const target = event.target?.closest?.('[data-sidebar-extra-toggle-section]');
                return target && extras.contains(target) ? target : null;
            };
            const toggleExtraMenuSection = () => {
                const editorWasOpen = _isExtraMenuEditorOpen();
                if (editorWasOpen) {
                    _state.extraEditingId = '';
                    _setExtraMenuEditorOpen(false);
                    _setExtraMenuCollapsed(false);
                } else {
                    const nextCollapsed = !extras.classList.contains('is-collapsed');
                    _setExtraMenuCollapsed(nextCollapsed);
                }
                _ensureCommandDeck();
            };
            extras.addEventListener('click', (event) => {
                if (!isExtraSectionToggleEvent(event)) return;
                event.preventDefault();
                event.stopPropagation();
                toggleExtraMenuSection();
            });
            extras.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                if (!isExtraSectionToggleEvent(event)) return;
                event.preventDefault();
                event.stopPropagation();
                toggleExtraMenuSection();
            });
        }

        const toggle = extras.querySelector('[data-sidebar-extra-toggle-editor]');
        if (toggle && toggle.dataset.sidebarExtraToggleBound !== 'true') {
            toggle.dataset.sidebarExtraToggleBound = 'true';
            toggle.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                const nextOpen = !_isExtraMenuEditorOpen();
                _setExtraMenuEditorOpen(nextOpen);
                _setExtraMenuCollapsed(true);
                if (!nextOpen) _state.extraEditingId = '';
                _ensureCommandDeck();
            });
        }

        const savedUser = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(savedUser);
        const getCheckedHrefs = () => [...extras.querySelectorAll('[data-sidebar-extra-page]:checked')].map(input => input.value);
        const saveCurrentCheckboxes = () => {
            const checkedHrefs = getCheckedHrefs();
            const currencySignal = extras.querySelector('[data-sidebar-currency-signal]');
            if (currencySignal) _setSidebarCurrencySignalEnabled(currencySignal.checked);
            _saveExtraMenuSelection(checkedHrefs, role);
            _state.extraEditingId = '';
            _setExtraMenuEditorOpen(false);
            _setExtraMenuCollapsed(true);
            _ensureCommandDeck();
        };

        const search = extras.querySelector('[data-sidebar-extra-search]');
        if (search && search.dataset.sidebarExtraSearchBound !== 'true') {
            search.dataset.sidebarExtraSearchBound = 'true';
            search.addEventListener('input', () => _applyExtraMenuEditorFilter(extras));
        }

        const currencySignal = extras.querySelector('[data-sidebar-currency-signal]');
        if (currencySignal && currencySignal.dataset.sidebarCurrencySignalBound !== 'true') {
            currencySignal.dataset.sidebarCurrencySignalBound = 'true';
            currencySignal.addEventListener('change', () => {
                extras.classList.add('has-widget-settings-dirty');
            });
        }

        extras.querySelectorAll('[data-sidebar-extra-page]').forEach((input) => {
            if (input.dataset.sidebarExtraPageBound === 'true') return;
            input.dataset.sidebarExtraPageBound = 'true';
            input.addEventListener('change', () => _updateExtraMenuEditorCount(extras));
        });

        const save = extras.querySelector('[data-sidebar-extra-save]');
        if (save && save.dataset.sidebarExtraSaveBound !== 'true') {
            save.dataset.sidebarExtraSaveBound = 'true';
            save.addEventListener('click', saveCurrentCheckboxes);
        }
    }

    // ═══ RENDER ═══════════════════════════════════════════════════
    const sidebarMarkup = new WeakMap();

    function renderSidebarMarkup(root, html, scopeKey) {
        const previous = sidebarMarkup.get(root);
        // Availability annotations are applied after rendering and may need to be cleared by a new profile.
        if (scopeKey !== undefined && previous?.scopeKey === scopeKey && previous.html === html
            && !root.querySelector('[data-sidebar-work-unavailable]')) return;
        root.innerHTML = html;
        sidebarMarkup.set(root, { html, scopeKey });
    }

    function render(containerSelector, options = {}) {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return;
        const container = document.querySelector(containerSelector || '#sidebarNav .sidebar-links');
        if (!container) return;
        const currentPath = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
        const savedUser = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(savedUser);
        const businessContext = window.CrmBusinessContext?.current?.(savedUser);
        const currentHash = location.hash.replace('#', '');
        const extraMenu = _getExtraMenuModel(role);
        const pulsePinned = extraMenu.items.some(item => item.href === '/hr');

        let currentGroupKey = null;
        let html = '';

        for (const item of NAV_ITEMS) {
            // ── Group header ──────────────────────────────────────
            if (item.type === 'group') {
                // Close previous group
                if (currentGroupKey !== null && currentGroupKey !== '__skip__' && currentGroupKey !== '__skip_today__') {
                    html += '</div></div></div>'; // inner + items + group
                }
                currentGroupKey = item.key;
                if (item.key === 'today') {
                    currentGroupKey = '__skip_today__';
                    continue;
                }

                // Check if group has accessible children
                const hasChildren = NAV_ITEMS.some(c =>
                    c.group === item.key && !c.quickAccessOnly && (!role || hasAccess(c, role))
                        && _businessAllowsSidebarItem(c, savedUser, businessContext) && _isNavItemVisible(c, savedUser, role)
                );
                if (!hasChildren) { currentGroupKey = '__skip__'; continue; }

                // Mark group that contains the current page without forcing it open.
                const hasActive = NAV_ITEMS.some(c => {
                    if (c.group !== item.key || c.noActive || c.isHashLink || c.quickAccessOnly) return false;
                    const cBase = c.href.split('#')[0];
                    const matchesPath = currentPath === cBase || (cBase !== '/' && currentPath.startsWith(cBase));
                    return matchesPath && _businessAllowsSidebarItem(c, savedUser, businessContext)
                        && _isNavItemVisible(c, savedUser, role);
                });
                const finalOpen = _isGroupOpen(item.key, item.defaultOpen, role, hasActive);

                html += `
<div class="sidebar-group${hasActive ? ' has-active' : ''}" data-group-key="${item.key}">
  <button type="button" class="sidebar-group-header${finalOpen ? ' open' : ''}${hasActive ? ' has-active' : ''}"
          onclick="Sidebar.toggleGroup('${item.key}', this)"
          title="${item.label}"
          aria-expanded="${finalOpen ? 'true' : 'false'}"
          aria-controls="sidebarGroupItems-${item.key}">
    ${_renderIcon(item.icon)}
    <span class="nav-text sidebar-group-label">${item.label}</span>
    <span class="sidebar-group-signal" id="sidebarGroupSignal-${item.key}" aria-hidden="true"></span>
    ${_renderGroupChevron()}
  </button>
  <div class="sidebar-group-items${finalOpen ? ' open' : ''}" id="sidebarGroupItems-${item.key}" aria-hidden="${finalOpen ? 'false' : 'true'}"${finalOpen ? '' : ' inert'}>
    <div class="sidebar-group-inner">`;
                continue;
            }

            // Skip if group is blocked
            if (currentGroupKey === '__skip__' || currentGroupKey === '__skip_today__') continue;
            if (item.quickAccessOnly) continue;
            // A pinned company pulse is already one click away in the favorites.
            if (item.href === '/hr' && pulsePinned) continue;
            if (!_businessAllowsSidebarItem(item, savedUser, businessContext)) continue;
            if (!_isNavItemVisible(item, savedUser, role)) continue;
            if (!_sidebarItemHasAvailableTimelineMode(item, savedUser)) continue;

            // ── Skip no access ────────────────────────────────────
            if (role && !hasAccess(item, role)) continue;

            // ── Render nav-link ───────────────────────────────────
            const isActive = _isSidebarItemActive(item, currentPath, currentHash);

            // E9 FIX: simplified onclick
            let onclickAttr = '';
            if (item.action) {
                onclickAttr = ` onclick="event.preventDefault();if(typeof ${item.action}==='function')${item.action}();"`;
            }

            const badgeType = _badgeTypeFor(item);
            const badgeClass = badgeType === 'alerts' ? ' nav-badge alert' : ' nav-badge';

            const statusText = _navStatusFor(item);
            const statusTone = _navStatusToneFor(item);
            const statusToneAttr = statusText && statusTone ? ` data-sidebar-status-tone="${_escAttr(statusTone)}"` : '';
            const itemHref = _sidebarNavigationHrefForBusinessItem(item, savedUser);
            const legacyClass = item.navLegacy ? ' nav-link--legacy' : '';
            const legacyAttr = item.navLegacy ? ' data-sidebar-legacy="hr"' : '';
            const bucketAttr = item.hrTeamBucket ? ` data-hr-team-bucket="${_escAttr(item.hrTeamBucket)}"` : '';
            html += `<a href="${_escAttr(itemHref)}" class="nav-link${legacyClass}${isActive ? ' active' : ''}" data-page-access="${item.pageAccess || item.href}"${legacyAttr}${bucketAttr}${isActive ? ' aria-current="page"' : ''}${onclickAttr}>
  ${_renderIcon(item.icon)}
  <span class="nav-copy">
    <span class="nav-text">${item.label}</span>
    ${item.statusKey ? `<span class="nav-status" data-sidebar-status-key="${item.statusKey}"${statusToneAttr}${statusText ? '' : ' hidden'}>${statusText || ''}</span>` : ''}
  </span>
  ${badgeType ? `${_badgeMarkup(badgeType, badgeClass.trim())}` : ''}
</a>`;
        }

        // Close last group
        if (currentGroupKey && currentGroupKey !== '__skip__' && currentGroupKey !== '__skip_today__') {
            html += '</div></div></div>';
        }

        const scopeKey = _sidebarRequestScopeKey();
        renderSidebarMarkup(container, html, scopeKey);
        container.classList.add('rendered');

        _ensureAuroraLayer();
        _ensureCommandDeck(extraMenu, scopeKey);
        _ensureSidebarMiniRail(role, currentPath, currentHash, extraMenu.items, scopeKey);
        _ensureDashboardShortcut(role, currentPath, savedUser);
        _removeSidebarTodayDock();
        _syncGroupSignals();
        _ensureActiveIndicator();
        _syncSidebarGroupPanelStates(container);
        _initCollapsedRailInteractions(document.getElementById('sidebarNav'));
        _initSpotlight();
        _initRipple();
        _initMagnetic();
        _applyRequiredWorkAvailability(document.getElementById('sidebarNav'), savedUser);
        if (options.refreshOperational !== false) _refreshSidebarOperationalWidgets();
        if (options.refreshTimelineSummary !== false) _refreshSidebarTimelineSummary();
        _queueActiveIndicatorUpdate();
    }

    function _refreshSidebarOperationalWidgets(options = {}) {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return Promise.resolve([]);
        if (!_isAuthenticatedSidebarRuntimeReady()) return Promise.resolve([]);
        return Promise.allSettled([
            _fetchLiveBadges(options),
            _refreshTaskMiniWidget(options),
            _refreshFunnelWidget(options)
        ]);
    }

    function _cancelOperationalPoll(refresh) {
        clearTimeout(_state.operationalPolls.get(refresh));
        _state.operationalPolls.delete(refresh);
    }

    function _scheduleOperationalPoll(refresh) {
        _cancelOperationalPoll(refresh);
        _state.operationalPolls.set(refresh, setTimeout(() => {
            if (document.visibilityState === 'hidden') {
                _state.operationalPolls.set(refresh, null);
                return;
            }
            _state.operationalPolls.delete(refresh);
            return refresh();
        }, SIDEBAR_OPERATIONAL_POLL_MS));
    }

    function _resumeOperationalPolls() {
        if (document.visibilityState === 'hidden') return;
        for (const [refresh, timer] of _state.operationalPolls) {
            if (timer !== null) continue;
            _state.operationalPolls.delete(refresh);
            void refresh();
        }
    }

    function _markShellReady() {
        clearTimeout(_state.navigationRecoveryTimer);
        _state.navigationRecoveryTimer = null;
        document.body.classList.remove('shell-baseline', 'page-exiting');
        document.body.classList.add('shell-ready');
        document.body.removeAttribute('aria-busy');
        document.documentElement.classList.add('shell-ready');
        const selector = _state.deferredInitialRenderSelector;
        if (selector) {
            _state.deferredInitialRenderSelector = null;
            // Scope hydration normally renders the sidebar during this same turn.
            queueMicrotask(() => {
                if (!document.querySelector(selector)?.classList.contains('rendered')) render(selector);
            });
        }
    }

    function _clearShellReady() {
        document.body.classList.remove('shell-ready');
        document.documentElement.classList.remove('shell-ready');
    }

    function _recordRedirectDiagnostic(event, details = {}) {
        try {
            window.RedirectDiagnostics?.record(event, details);
        } catch {}
    }

    function _shellVisibilityContainers() {
        const selectors = ['#mainApp', '#main-content', '.page-container', '.main-content'];
        return Array.from(new Set(selectors
            .map(selector => document.querySelector(selector))
            .filter(Boolean)));
    }

    function _hasAuthenticatedShellState() {
        if (document.body.classList.contains('auth-screen')) return false;
        return document.body.classList.contains('authenticated-shell')
            || document.body.classList.contains('shell-ready');
    }

    function _isAuthenticatedShellVisible() {
        if (!_hasAuthenticatedShellState()) return false;
        const containers = _shellVisibilityContainers();
        if (!containers.length) return false;
        return containers.some(container => {
            if (container.classList.contains('hidden')) return false;
            if (container.hidden === true) return false;
            return container.style.display !== 'none';
        });
    }

    function _restoreShellAfterPageLifecycle(event = {}) {
        const needsRecovery = document.body.classList.contains('page-exiting') || event.persisted === true;
        if (!needsRecovery || !_isAuthenticatedShellVisible()) return;
        const stalledNavigation = event.type === 'navigation-watchdog';
        _recordRedirectDiagnostic(stalledNavigation ? 'navigation-transition' : 'shell-lifecycle', {
            ...(stalledNavigation ? { targetRoute: event.targetRoute } : {
                lifecycle: event.persisted === true ? 'pageshow-persisted' : 'visibility-resume'
            }),
            stage: 'recover-shell'
        });
        document.body.classList.remove('shell-baseline', 'page-exiting');
        document.body.removeAttribute('aria-busy');
        _shellVisibilityContainers().forEach(container => {
            container.classList.remove('hidden');
            if (container.style.display === 'none') container.style.display = '';
            if (container.style.visibility === 'hidden') container.style.visibility = '';
        });
        _markShellReady();
    }

    function _bindShellLifecycleRecovery() {
        if (_state.shellLifecycleRecoveryBound) return;
        _state.shellLifecycleRecoveryBound = true;
        window.addEventListener('pageshow', _restoreShellAfterPageLifecycle);
        window.addEventListener('pagehide', () => {
            clearTimeout(_state.navigationRecoveryTimer);
            _state.navigationRecoveryTimer = null;
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') _restoreShellAfterPageLifecycle();
        });
    }

    // ═══ TOGGLE GROUP ══════════════════════════════════════════════
    function _setSidebarGroupPanelState(btn, items, expanded) {
        if (!btn || !items) return;
        items.classList.toggle('open', expanded);
        btn.classList.toggle('open', expanded);
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        items.setAttribute('aria-hidden', expanded ? 'false' : 'true');
        if (expanded) {
            items.removeAttribute('inert');
        } else {
            items.setAttribute('inert', '');
        }
        try {
            items.inert = !expanded;
        } catch {}
    }

    function _syncSidebarGroupPanelStates(root = document) {
        root.querySelectorAll('.sidebar-group').forEach(group => {
            const btn = group.querySelector('.sidebar-group-header');
            const items = group.querySelector('.sidebar-group-items');
            if (!btn || !items) return;
            _setSidebarGroupPanelState(btn, items, items.classList.contains('open'));
        });
    }

    function toggleGroup(key, btn) {
        if (!btn) return;
        const group = btn.closest('.sidebar-group');
        if (!group) return;
        const items = group.querySelector('.sidebar-group-items');
        if (!items) return;
        const isOpen = items.classList.contains('open');
        _setSidebarGroupPanelState(btn, items, !isOpen);
        _saveGroupStateFromDom(document.getElementById('sidebarNav'));
        _queueActiveIndicatorUpdate();
        setTimeout(_queueActiveIndicatorUpdate, 260);
    }

    // ═══ ACCESS CHECK ══════════════════════════════════════════════
    function _sidebarPageCapability(item = {}) {
        if (item.pageAccess) return item.pageAccess;
        if (String(item.href || '').startsWith('#')) return null;
        return item.href || null;
    }

    function _sidebarCapabilityAllowed(user, key, type = 'action') {
        if (typeof window.resolveCapability === 'function') {
            // Role preview shows the previewed role's links, never the real user's extra rights.
            const previewRole = window.RolePreview?.getPreviewRole?.();
            const subject = previewRole ? { role: previewRole, roles: [previewRole] } : user;
            return window.resolveCapability(subject, key, { type }).allowed === true;
        }
        if (type === 'page') return window.canAccessPage?.(key) === true;
        return window.canAccess?.(key) === true;
    }

    function _certificateSidebarLanding() {
        const canOpen = typeof window.canAccessPage === 'function'
            ? window.canAccessPage
            : (typeof canAccessPage === 'function' ? canAccessPage : null);
        if (!canOpen) return null;
        if (canOpen('/certificates')) return '/certificates';
        if (canOpen('/certificates/check')) return '/certificates/check';
        return null;
    }

    function hasAccess(item, role) {
        // AC-26: every link is decided by the server capability snapshot (page, then the
        // registry action of the tab it opens). No business or role override.
        const user = _getCurrentSidebarUser();
        if (item?.href === '#settings') {
            return window.canOpenOrganizationSettings?.(user) === true
                || _sidebarCapabilityAllowed(user, 'manage_settings');
        }
        if (item?.href === '/certificates') return Boolean(_certificateSidebarLanding());
        const capability = _sidebarPageCapability(item);
        if (!capability) return false;
        let pageAllowed;
        if (typeof window.canAccessPage === 'function') {
            pageAllowed = window.canAccessPage(capability);
        } else if (typeof canAccessPage === 'function') {
            pageAllowed = canAccessPage(capability);
        } else {
            return item.access === 'all' && Boolean(role);
        }
        if (!pageAllowed) return false;
        const actions = Array.isArray(item?.capabilityActions) ? item.capabilityActions : [];
        return !actions.length || actions.some(action => _sidebarCapabilityAllowed(user, action));
    }

    const BUSINESS_MODULE_ACCESS_MAP = Object.freeze({
        timeline: 'timeline',
        maysternya_doli: 'timeline',
        tasks: 'tasks',
        chat: 'chat',
        customers: 'customers',
        leads: 'leads',
        omni: 'omni',
        reports: 'reports',
        finance: 'finance',
        analytics: 'finance',
        staff: 'staff',
        hr: 'hr',
        hr_page: 'hr',
        schedule_daily: 'staff',
        training: 'training',
        programs: 'programs',
        hermes_studio: 'art',
        content: 'content',
        graduation: 'graduation',
        art: 'art',
        sound: 'sound',
        afisha: 'afisha',
        certificates: 'certificates',
        guardian_ops: 'guardian',
        center: 'center',
        warehouse: 'warehouse',
        demo: 'demo',
        settings: 'settings'
    });

    function _businessModuleForItem(item = {}) {
        if (item.businessModule) return item.businessModule;
        if (item.href === '/dashboard') return 'dashboard';
        if (['/game', '/shop', '/quiz', '/room'].includes(item.href)) return 'game';
        if (item.href === '/kleshnya') return 'kleshnya';
        return BUSINESS_MODULE_ACCESS_MAP[item.access] || null;
    }

    function _sidebarUserHasCreator(user = _getCurrentSidebarUser()) {
        const roles = [user?.role, user?.account_role, user?.accountRole];
        if (Array.isArray(user?.roles)) roles.push(...user.roles);
        if (Array.isArray(user?.extraRoles)) roles.push(...user.extraRoles);
        if (Array.isArray(user?.extra_roles)) roles.push(...user.extra_roles);
        return roles.filter(Boolean).map(value => String(value).trim()).includes('creator');
    }

    function _isMaysternyaSidebarContext(user = _getCurrentSidebarUser()) {
        const api = window.CrmBusinessContext;
        if (api?.current) return api.current(user) === 'maysternya_doli';
        if (!_sidebarUserHasCreator(user)) return false;
        const rawDefault = user?.defaultBusinessContext || user?.default_business_context || '';
        return String(rawDefault).trim().toLowerCase() === 'maysternya_doli';
    }

    function _isMaysternyaSidebarHrefAllowed(item = {}) {
        const href = _normalizeExtraHref(item.href || '');
        return href ? MAYSTERNYA_SIDEBAR_HREFS.has(href) : true;
    }

    function _sidebarUserHasDirectorNavigation(user = _getCurrentSidebarUser()) {
        if (window.RolePreview?.getPreviewRole?.()) return false;
        if (_getSidebarPrimaryRole(user) !== 'director') return false;
        return !user?.accessContext?.status || user.accessContext.status === 'ready';
    }

    function _businessAllowsSidebarItem(item = {}, user = _getCurrentSidebarUser(),
        current = window.CrmBusinessContext?.current?.(user)) {
        if (item.href === '/kitchen-queue' && current !== 'event_genix') return false;
        const moduleId = _businessModuleForItem(item);
        const api = window.CrmBusinessContext;
        if (moduleId === 'game' && _sidebarBusinessProfileForContext(current)?.gamificationAvailable !== true) return false;
        if (item.educationWorkspace) {
            const profile = current ? _sidebarBusinessProfileForContext(current) : null;
            return Boolean(current && api?.canAccess?.(user, current) !== false
                && profile?.timeline?.mode === 'education' && profile?.timeline?.timelineEnabled !== false);
        }
        const isMaysternya = api?.current ? current === 'maysternya_doli' : _isMaysternyaSidebarContext(user);
        if (isMaysternya && !_isMaysternyaSidebarHrefAllowed(item)) return false;
        if (!moduleId || !api?.current || !api?.hasModule) return true;
        if (current === 'event_genix' && REQUIRED_WORK_HREFS.has(item.href)) return true;
        const creatorSurface = _sidebarUserHasCreator(user) && !window.RolePreview?.getPreviewRole?.();
        if (moduleId === 'timeline') {
            if (item.href === '/' && current === 'maysternya_doli') return false;
            if (item.href === '/maysternya-doli' && current !== 'maysternya_doli') return creatorSurface;
        }
        if (creatorSurface && current !== 'maysternya_doli') return true;
        // Directors retain the same page navigation as Creator. Page permissions
        // and server-side business/action guards still decide what can be opened.
        if (current && current !== 'maysternya_doli' && _sidebarUserHasDirectorNavigation(user)) return true;
        return api.hasModule(current, moduleId);
    }

    function _applyRequiredWorkAvailability(sidebar, user) {
        if (!sidebar) return;
        const api = window.CrmBusinessContext;
        if (api?.current?.(user) !== 'event_genix' || typeof api?.hasModule !== 'function') return;
        const profile = api.activeProfile?.();
        let index = 0;
        sidebar.querySelectorAll('a[href]').forEach(link => {
            const href = link.getAttribute('href');
            if (!REQUIRED_WORK_HREFS.has(href)) return;
            const item = NAV_ITEMS.find(item => item.href === href);
            const moduleId = _businessModuleForItem(item || {});
            if (!moduleId || api.hasModule('event_genix', moduleId)) return;
            const descriptor = profile?.modules?.descriptors?.find(module => module.key === moduleId);
            const reason = descriptor?.reason || 'Робочий модуль недоступний у цьому бізнесі. Попросіть власника перевірити його налаштування.';
            link.setAttribute('aria-disabled', 'true');
            link.dataset.sidebarWorkUnavailable = reason;
            const copy = link.querySelector('.sidebar-design-extra-copy, .nav-copy') || link;
            const label = copy.querySelector('span');
            const status = copy.querySelector('small, .nav-status') || document.createElement('small');
            const prefix = `sidebarWorkAvailability-${++index}`;
            status.id = prefix + '-reason';
            status.removeAttribute('data-sidebar-status-key');
            status.removeAttribute('data-sidebar-status-tone');
            status.textContent = descriptor?.canEnable === false ? 'Модуль ще не розмежовано' : 'Потребує налаштування';
            status.hidden = false;
            if (!status.parentElement) copy.append(status);
            if (label) {
                label.id = prefix + '-label';
                link.setAttribute('aria-labelledby', label.id);
            }
            link.setAttribute('aria-describedby', status.id);
        });
        if (sidebar.dataset.workAvailabilityBound === 'true') return;
        sidebar.dataset.workAvailabilityBound = 'true';
        sidebar.addEventListener('click', event => {
            const link = event.target.closest('[data-sidebar-work-unavailable]');
            if (!link) return;
            event.preventDefault();
            event.stopPropagation();
            if (typeof showNotification === 'function') showNotification(link.dataset.sidebarWorkUnavailable, 'warning');
        }, true);
    }

    function _sidebarHrefForBusinessItem(item = {}, user = _getCurrentSidebarUser()) {
        const href = String(item.href || '');
        if (href !== '/') return href;
        const api = window.CrmBusinessContext;
        const current = api?.current?.(user);
        if (!current || current === 'event_genix' || current === 'maysternya_doli') return href;
        if (!api.hasModule?.(current, 'timeline')) return href;
        return `/?businessContext=${encodeURIComponent(current)}`;
    }

    function _isSidebarTimelineItem(item = {}) {
        if (item.educationWorkspace) return false;
        const href = String(item.href || '').split(/[?#]/)[0].replace(/\.html$/i, '') || '/';
        return _businessModuleForItem(item) === 'timeline'
            && (href === '/' || href === '/maysternya-doli');
    }

    function _sidebarTimelineContextForItem(item = {}, user = _getCurrentSidebarUser()) {
        const href = String(item.href || '').split(/[?#]/)[0].replace(/\.html$/i, '') || '/';
        if (href === '/maysternya-doli') return 'maysternya_doli';
        return window.CrmBusinessContext?.current?.(user) || 'event_genix';
    }

    function _sidebarBusinessProfileForContext(context) {
        const api = window.CrmBusinessContext;
        const direct = api?.profileFor?.(context);
        if (direct) return direct;
        const active = api?.activeProfile?.();
        const activeContext = active?.key || active?.id || active?.businessContext;
        return active && activeContext === context ? active : null;
    }

    function _ensureSidebarBusinessProfile(user = _getCurrentSidebarUser()) {
        if (!_isAuthenticatedSidebarRuntimeReady()) return null;
        const api = window.CrmBusinessContext;
        if (typeof api?.hydrateProfile !== 'function') return null;
        const context = api.current?.(user) || 'event_genix';
        if (_sidebarBusinessProfileForContext(context)) return null;
        if (_state.businessProfileHydrationPromise
            && _state.businessProfileHydrationContext === context) {
            return _state.businessProfileHydrationPromise;
        }

        _state.businessProfileHydrationContext = context;
        const hydration = Promise.resolve(api.hydrateProfile({
            user,
            context,
            updateUrl: false,
            emit: true
        })).catch(error => {
            console.warn('[Sidebar] Business profile hydrate failed', error);
            return null;
        }).finally(() => {
            if (_state.businessProfileHydrationPromise === hydration) {
                _state.businessProfileHydrationPromise = null;
            }
        });
        _state.businessProfileHydrationPromise = hydration;
        return hydration;
    }

    function _sidebarTimelineViewHref(baseHref, mode) {
        try {
            const origin = window.location?.origin || 'http://localhost';
            const url = new URL(baseHref, origin);
            url.searchParams.set('timelineView', mode);
            // Copied/new-tab links must open the day shown by this launcher's counts.
            const targetContext = url.searchParams.get('businessContext');
            if (_sidebarTimelineIsTimelineSurface()
                && _sidebarTimelinePath(url.pathname) === _sidebarTimelinePath(window.location?.pathname)
                && (!targetContext || targetContext === _sidebarTimelineContextValue())) {
                url.searchParams.set('date', _sidebarTimelineCurrentDate());
            }
            return `${url.pathname}${url.search}${url.hash}`;
        } catch {
            const [pathAndSearch, hash = ''] = String(baseHref || '/').split('#', 2);
            const separator = pathAndSearch.includes('?') ? '&' : '?';
            return `${pathAndSearch}${separator}timelineView=${encodeURIComponent(mode)}${hash ? `#${hash}` : ''}`;
        }
    }

    function _getAvailableTimelineModes(item = { href: '/', access: 'timeline' }, user = _getCurrentSidebarUser()) {
        if (!_isSidebarTimelineItem(item)) return [];
        if (!_businessAllowsSidebarItem(item, user)) return [];
        const context = _sidebarTimelineContextForItem(item, user);
        const profile = _sidebarBusinessProfileForContext(context);
        const timeline = profile?.timeline;

        const baseHref = _sidebarHrefForBusinessItem(item, user);
        const available = [SIDEBAR_TIMELINE_MODES[0]];
        // Require the hydrated profile so stale local display settings cannot flash a Rooms launcher.
        const roomsAvailable = context === 'event_genix'
            && Boolean(timeline)
            && timeline.mode === 'park'
            && timeline.roomTimelineEnabled !== false;
        if (roomsAvailable) available.push(SIDEBAR_TIMELINE_MODES[1]);

        return available.map(mode => ({
            ...mode,
            href: _sidebarTimelineViewHref(baseHref, mode.key)
        }));
    }

    function _sidebarTimelineCardModel(item = {}, user = _getCurrentSidebarUser()) {
        if (!_isSidebarTimelineItem(item)) return null;
        const modes = _getAvailableTimelineModes(item, user);
        const modeCount = modes.length;
        return {
            modes,
            modeCount,
            variant: modeCount === 2 ? 'launcher' : (modeCount === 1 ? 'single' : 'hidden'),
            href: modeCount === 1 ? modes[0].href : _sidebarHrefForBusinessItem(item, user)
        };
    }

    function _sidebarItemHasAvailableTimelineMode(item = {}, user = _getCurrentSidebarUser()) {
        if (!_isSidebarTimelineItem(item)) return true;
        return _getAvailableTimelineModes(item, user).length > 0;
    }

    function _sidebarNavigationHrefForBusinessItem(item = {}, user = _getCurrentSidebarUser()) {
        if (item.href === '/certificates') return _certificateSidebarLanding() || '/certificates';
        if (item.educationWorkspace) {
            const current = window.CrmBusinessContext?.current?.(user);
            const params = new URLSearchParams();
            if (current && current !== 'event_genix') params.set('businessContext', current);
            params.set('educationSchedule', 'today');
            return `/${params.toString() ? `?${params.toString()}` : ''}`;
        }
        const timelineCard = _sidebarTimelineCardModel(item, user);
        if (timelineCard) return timelineCard.href;
        return _taskEntryHref(_sidebarHrefForBusinessItem(item, user), user);
    }

    function _sidebarNormalizeTimelineMode(value) {
        const normalized = String(value || '').trim().toLowerCase();
        return SIDEBAR_TIMELINE_MODES.some(mode => mode.key === normalized) ? normalized : '';
    }

    function _sidebarTimelineViewFromUrl() {
        try {
            const params = new URLSearchParams(window.location?.search || '');
            return _sidebarNormalizeTimelineMode(params.get('timelineView') || params.get('timeline_view'));
        } catch {
            return '';
        }
    }

    function _sidebarStoredTimelineView() {
        const keys = [];
        try {
            const scopedKey = window.TimelineBusinessContext?.storageKey?.('timeline_view');
            if (scopedKey) keys.push(scopedKey);
        } catch {}
        keys.push('pzp_timeline_view');
        for (const key of [...new Set(keys)]) {
            try {
                const mode = _sidebarNormalizeTimelineMode(localStorage.getItem(key));
                if (mode) return mode;
            } catch {}
        }
        return '';
    }

    function _sidebarDefaultTimelineView() {
        const context = _sidebarTimelineContextValue();
        const profile = _sidebarBusinessProfileForContext(context);
        return _sidebarNormalizeTimelineMode(profile?.timeline?.defaultTimelineView);
    }

    function _sidebarTimelineModeKeys(availableModes = SIDEBAR_TIMELINE_MODES) {
        const modes = Array.from(availableModes || [])
            .map(mode => _sidebarNormalizeTimelineMode(mode?.key || mode))
            .filter(Boolean);
        return [...new Set(modes)];
    }

    function _sidebarCurrentTimelineView(preferredView = '', availableModes = SIDEBAR_TIMELINE_MODES) {
        const availableKeys = _sidebarTimelineModeKeys(availableModes);
        const runtimeView = window.TimelineView?.current?.();
        const candidates = [
            runtimeView,
            preferredView,
            _sidebarTimelineViewFromUrl(),
            _sidebarStoredTimelineView(),
            _sidebarDefaultTimelineView()
        ].map(_sidebarNormalizeTimelineMode);
        return candidates.find(value => value && availableKeys.includes(value)) || availableKeys[0] || '';
    }

    function _syncSidebarTimelineLauncherState(preferredView = '') {
        document.querySelectorAll('[data-sidebar-timeline-launcher]').forEach(launcher => {
            const modeLinks = Array.from(launcher.querySelectorAll('[data-sidebar-timeline-mode]'));
            const activeMode = _sidebarCurrentTimelineView(preferredView, modeLinks.map(link => link.dataset.sidebarTimelineMode));
            launcher.dataset.sidebarTimelineActiveMode = activeMode;
            launcher.classList.toggle('has-active-mode', Boolean(activeMode));
            modeLinks.forEach(link => {
                const isActive = Boolean(activeMode) && link.dataset.sidebarTimelineMode === activeMode;
                link.classList.toggle('active', isActive);
                link.setAttribute('aria-pressed', isActive ? 'true' : 'false');
                if (isActive) link.setAttribute('aria-current', 'page');
                else link.removeAttribute('aria-current');
            });
        });
    }

    function _sidebarTimelinePath(value) {
        const path = String(value || '/').replace(/\.html$/i, '').replace(/\/+$/, '');
        return path || '/';
    }

    function _sidebarTimelineModeLinkTargetsCurrentSurface(link) {
        const href = link?.getAttribute?.('href') || '';
        if (!href) return false;
        try {
            const origin = window.location?.origin || 'http://localhost';
            const target = new URL(href, origin);
            if (_sidebarTimelinePath(target.pathname) !== _sidebarTimelinePath(window.location?.pathname)) return false;
            const targetContext = target.searchParams.get('businessContext');
            const currentContext = window.CrmBusinessContext?.current?.(_getCurrentSidebarUser());
            return !targetContext || !currentContext || targetContext === currentContext;
        } catch {
            return false;
        }
    }

    function _isSidebarPlainPrimaryClick(event) {
        if (!event || event.defaultPrevented) return false;
        if (typeof event.button === 'number' && event.button !== 0) return false;
        return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    }

    function _navigateSidebarTimelineModeFallback(link) {
        const href = link?.getAttribute?.('href') || '';
        if (!href) return;
        if (typeof window.location?.assign === 'function') window.location.assign(href);
        else window.location.href = href;
    }

    function _handleSidebarTimelineModeClick(event) {
        const link = event?.target?.closest?.('[data-sidebar-timeline-mode][href]');
        if (!link || !_isSidebarPlainPrimaryClick(event)) return false;
        const mode = String(link.dataset.sidebarTimelineMode || '');
        if (!SIDEBAR_TIMELINE_MODES.some(item => item.key === mode)) return false;
        if (!_sidebarTimelineModeLinkTargetsCurrentSurface(link) || typeof window.TimelineView?.set !== 'function') {
            return false;
        }

        event.preventDefault();
        try {
            const result = window.TimelineView.set(mode);
            if (result && typeof result.then === 'function') {
                result
                    .then(nextMode => {
                        _syncSidebarTimelineLauncherState(nextMode);
                    })
                    .catch(error => {
                        console.error('[Sidebar] Timeline view switch failed', error);
                        _navigateSidebarTimelineModeFallback(link);
                    });
            } else {
                _syncSidebarTimelineLauncherState(result || mode);
            }
        } catch (error) {
            console.error('[Sidebar] Timeline view switch failed', error);
            _navigateSidebarTimelineModeFallback(link);
        }
        return true;
    }

    function _handleSidebarTimelineModeKeydown(event) {
        if (event?.key !== ' ' || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
        const link = event.target?.closest?.('[data-sidebar-timeline-mode][href]');
        if (!link) return false;
        event.preventDefault();
        link.click();
        return true;
    }

    // Chat gets two badges: personal messages (DM) and group chats, each with its own look.
    function _badgeMarkup(badgeType, className) {
        if (badgeType === 'unread') {
            // One wrapper: menu rows are a 3-column grid (icon, text, badge).
            const rail = /sidebar-mini-badge/.test(className) && !/flyout/.test(className) ? ' chat-badges--rail' : '';
            return `<span class="chat-badges${rail}">`
                + '<span class="chat-badge chat-badge--direct" data-badge-type="unread_direct" style="display:none"></span>'
                + '<span class="chat-badge chat-badge--groups" data-badge-type="unread_groups" style="display:none"></span>'
                + '</span>';
        }
        return `<span class="${className}" data-badge-type="${badgeType}" style="display:none"></span>`;
    }

    function _syncChatBadges() {
        const state = typeof ChatState !== 'undefined' && ChatState ? ChatState : {};
        const direct = Number(state.directUnread || 0);
        const groups = Number(state.groupUnread || 0);
        _setBadge('unread_direct', direct > 0 ? direct : null, `Особисті повідомлення: ${direct}`);
        _setBadge('unread_groups', groups > 0 ? groups : null, `Повідомлення в групах: ${groups}`);
    }

    function _badgeTypeFor(item) {
        const href = String(item?.href || '');
        if (href === '/chat') return 'unread';
        if (href === '/sales-funnel') return 'leads_new';
        return '';
    }

    function _navStatusFor(item) {
        switch (item?.statusKey) {
            case 'tasks':
                if (_commandState.tasksOverdue > 0) return `${_formatSignalCount(_commandState.tasksOverdue)} простр.`;
                if (_commandState.tasksActive > 0) return `${_formatSignalCount(_commandState.tasksActive)} актив.`;
                return '';
            case 'leads':
                if (_commandState.hotLeads > 0) return `${_formatSignalCount(_commandState.hotLeads)} гарячих`;
                if (_commandState.newLeads > 0) return `${_formatSignalCount(_commandState.newLeads)} нових`;
                return '';
            case 'chat': {
                const state = typeof ChatState !== 'undefined' && ChatState ? ChatState : {};
                const direct = Number(state.directUnread || 0);
                const groups = Number(state.groupUnread || 0);
                const parts = [];
                if (direct > 0) parts.push(`${_formatSignalCount(direct)} особ.`);
                if (groups > 0) parts.push(`${_formatSignalCount(groups)} у групах`);
                return parts.join(' · ');
            }
            case 'omni':
                return _commandState.alertsCritical > 0 ? 'є ризики' : '';
            default:
                return '';
        }
    }

    function _navStatusToneFor(item) {
        switch (item?.statusKey) {
            case 'tasks':
                if (_commandState.tasksOverdue > 0) return 'critical';
                if (_commandState.tasksActive > 0) return 'neutral';
                return '';
            case 'leads':
                if (_commandState.hotLeads > 0) return 'warning';
                if (_commandState.newLeads > 0) return 'neutral';
                return '';
            case 'chat': {
                const state = typeof ChatState !== 'undefined' && ChatState ? ChatState : {};
                if (Number(state.directUnread || 0) > 0) return 'warning';
                return Number(state.groupUnread || 0) > 0 ? 'neutral' : '';
            }
            case 'omni':
                return _commandState.alertsCritical > 0 ? 'critical' : '';
            default:
                return '';
        }
    }

    function _syncNavStatusLabels() {
        document.querySelectorAll('[data-sidebar-status-key]').forEach((el) => {
            const key = el.dataset.sidebarStatusKey;
            const text = _navStatusFor({ statusKey: key });
            const tone = text ? _navStatusToneFor({ statusKey: key }) : '';
            el.textContent = text;
            el.hidden = !text;
            if (tone) el.dataset.sidebarStatusTone = tone;
            else el.removeAttribute('data-sidebar-status-tone');
        });
    }

    const GROUP_SIGNAL_SOURCES = {};

    const SIGNAL_RANK = { idle: 0, live: 1, hot: 2, critical: 3 };

    function _formatSignalCount(value) {
        const count = Number(value || 0);
        if (!Number.isFinite(count) || count <= 0) return '';
        return count > 99 ? '99+' : String(Math.floor(count));
    }

    function _formatTaskWidgetCount(value) {
        const count = Number(value || 0);
        if (!Number.isFinite(count) || count <= 0) return '0';
        return count > 99 ? '99+' : String(Math.floor(count));
    }

    function _toSidebarCounterValue(value) {
        const count = Number(value || 0);
        return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    }

    function _emptyBusinessLiveCounters() {
        return {
            leads: { new: 0, hot: 0 },
            tasks: { active: 0, overdue: 0 },
            alerts: { active: 0 }
        };
    }

    function _sidebarScopedApiUrl(url) {
        const apiUrl = window.CrmBusinessContext?.apiUrl;
        return typeof apiUrl === 'function' ? apiUrl(url) : url;
    }

    function _sidebarAuthHeaders(token = localStorage.getItem('pzp_token')) {
        if (typeof getAuthHeaders === 'function') return getAuthHeaders(false);
        return token ? { 'Authorization': 'Bearer ' + token } : {};
    }

    function _sidebarRequestScopeKey(url = '') {
        const user = _getCurrentSidebarUser() || {};
        const scope = window.CrmBusinessContext?.scope?.(user) || {};
        const selectedContexts = Array.isArray(scope.selectedContexts)
            ? scope.selectedContexts.map(value => String(value || '')).filter(Boolean).sort()
            : [];
        let sessionGeneration = '';
        try {
            sessionGeneration = localStorage.getItem('pzp_auth_session_generation') || '';
        } catch {}
        return JSON.stringify({
            user: String(user.id ?? user.userId ?? user.username ?? ''),
            role: _getSidebarActiveRole(user),
            sessionGeneration,
            mode: scope.mode || 'single',
            activeContext: scope.activeContext || window.CrmBusinessContext?.current?.(user) || '',
            selectedContexts,
            url
        });
    }

    function _coalesceSidebarRequest(kind, url, requestFactory, options = {}) {
        const key = `${kind}:${_sidebarRequestScopeKey(url)}`;
        const now = Date.now();
        _state.requestCache.forEach((entry, entryKey) => {
            if (!entry?.promise && entry?.expiresAt <= now) _state.requestCache.delete(entryKey);
        });
        const cached = _state.requestCache.get(key);
        // A forced read never joins an older in-flight request; the older one cannot
        // overwrite the newer cache entry (guarded by the identity check below).
        // Concurrent forced reads from one refresh burst (<250ms) may share a forced request.
        if (cached?.promise && (options.force !== true || (cached.forced && now - cached.startedAt < 250))) return cached.promise;
        if (options.force !== true && cached?.expiresAt > now) {
            return Promise.resolve(cached.value);
        }
        const request = Promise.resolve()
            .then(requestFactory)
            .then(value => {
                if (_state.requestCache.get(key)?.promise === request) {
                    if (value === null || value === undefined) {
                        _state.requestCache.delete(key);
                    } else {
                        _state.requestCache.set(key, {
                            value,
                            expiresAt: Date.now() + SIDEBAR_OPERATIONAL_REQUEST_TTL
                        });
                    }
                }
                return value;
            })
            .catch(() => {
                if (_state.requestCache.get(key)?.promise === request) _state.requestCache.delete(key);
                return null;
            });
        _state.requestCache.set(key, { promise: request, expiresAt: 0, value: null, forced: options.force === true, startedAt: now });
        return request;
    }

    async function _fetchBusinessLiveCounters(authHeaders = null, options = {}) {
        const token = localStorage.getItem('pzp_token');
        if (!token) return null;
        const url = _sidebarScopedApiUrl('/api/business/live-counters');
        const headers = authHeaders || _sidebarAuthHeaders(token);
        return _coalesceSidebarRequest('live-counters', url, () => fetch(url, { headers })
            .then(response => response.ok ? response.json() : null)
            .then(payload => payload?.success ? payload : null), options);
    }

    function _businessLiveCounterScope(payload = {}) {
        const safePayload = payload || {};
        const user = _getCurrentSidebarUser();
        const apiScope = window.CrmBusinessContext?.scope?.(user);
        const scope = safePayload.scope || apiScope || {};
        const selectedContexts = Array.isArray(scope.selectedContexts) && scope.selectedContexts.length
            ? scope.selectedContexts
            : [scope.activeContext || window.CrmBusinessContext?.current?.(user) || 'event_genix'];
        return {
            mode: scope.mode || 'single',
            activeContext: scope.activeContext || selectedContexts[0] || 'event_genix',
            selectedContexts,
            readOnly: scope.readOnly === true,
            canWrite: scope.canWrite !== false
        };
    }

    function _businessLiveCounterBucket(payload = {}) {
        const safePayload = payload || {};
        const counters = safePayload.counters || {};
        const scope = _businessLiveCounterScope(safePayload);
        if (scope.mode === 'multi' || scope.mode === 'all') return counters.total || _emptyBusinessLiveCounters();
        return counters.byBusiness?.[scope.activeContext] || counters.total || _emptyBusinessLiveCounters();
    }

    function _businessScopeCounterLabel(scope = {}) {
        const mode = scope.mode || 'single';
        if (mode === 'all') return 'усі доступні бізнеси, огляд без змін';
        if (mode === 'multi') {
            const count = Array.isArray(scope.selectedContexts) ? scope.selectedContexts.length : 0;
            return `${count || 'кілька'} вибрані бізнеси, огляд без змін`;
        }
        const user = _getCurrentSidebarUser();
        const state = window.CrmBusinessContext?.state?.(user);
        const active = scope.activeContext || window.CrmBusinessContext?.current?.(user);
        const context = state?.availableBusinesses?.find(ctx => (ctx.key || ctx.id) === active);
        const label = context ? _sidebarBusinessFullLabel(context) : '';
        return label ? `активний бізнес: ${label}` : 'активний бізнес';
    }

    function _sidebarKyivToday() {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Europe/Kyiv',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(new Date());
        const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
        return `${map.year}-${map.month}-${map.day}`;
    }


    function _sidebarDateKey(value) {
        if (!value) return _sidebarKyivToday();
        if (typeof formatDate === 'function' && value instanceof Date && !Number.isNaN(value.getTime())) {
            return formatDate(value);
        }
        return _sidebarTaskDateOnly(value);
    }

    function _sidebarTimelineIsTimelineSurface() {
        const path = String(window.location?.pathname || '/').replace(/\.html$/i, '').replace(/\/+$/, '') || '/';
        return path === '/' || path === '/index';
    }

    function _sidebarTimelineCurrentDate() {
        if (_sidebarTimelineIsTimelineSurface() && typeof AppState !== 'undefined' && AppState.selectedDate) {
            return _sidebarDateKey(AppState.selectedDate);
        }
        return _sidebarKyivToday();
    }

    function _sidebarTimelineCurrentViewMode() {
        if (_sidebarTimelineIsTimelineSurface() && typeof AppState !== 'undefined' && AppState.multiDayMode) return 'week';
        return 'day';
    }

    function _sidebarTimelineContextValue() {
        const user = _getCurrentSidebarUser();
        return window.CrmBusinessContext?.current?.(user) || 'event_genix';
    }

    function _sidebarTimelineSummaryCacheKey(model = {}, mode = '') {
        const url = _sidebarTimelineSummaryModeUrl(model, mode || model.timelineView);
        return JSON.stringify([model.businessContext || _sidebarTimelineContextValue(), _sidebarRequestScopeKey(url)]);
    }

    function _sidebarTimelineBookingPlural(count) {
        const safe = Math.max(0, Math.floor(Number(count) || 0));
        const mod10 = safe % 10;
        const mod100 = safe % 100;
        if (mod10 === 1 && mod100 !== 11) return `${safe} запис`;
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${safe} записи`;
        return `${safe} записів`;
    }

    function _sidebarTimelineBookingCanonicalId(booking = {}) {
        const candidates = [
            booking.canonicalBookingId,
            booking.canonical_booking_id,
            booking.primaryBookingId,
            booking.primary_booking_id,
            booking.rootBookingId,
            booking.root_booking_id,
            booking.parentBookingId,
            booking.parent_booking_id,
            booking.linkedTo,
            booking.linked_to,
            booking.sourceBookingId,
            booking.source_booking_id,
            booking.bookingId,
            booking.booking_id,
            booking.id
        ];
        const value = candidates.find(item => item !== undefined && item !== null && String(item).trim());
        return value === undefined || value === null ? '' : String(value).trim();
    }

    function _sidebarTimelineBookingHidden(booking = {}) {
        const projection = booking.timelineProjection || booking.timeline_projection || {};
        const surface = projection.displaySurface || projection.display_surface || booking.displaySurface || booking.display_surface;
        return String(surface || '').trim().toLowerCase() === 'hidden';
    }

    function _sidebarTimelineBookingsFromPayload(payload) {
        if (Array.isArray(payload)) return payload;
        if (Array.isArray(payload?.bookings)) return payload.bookings;
        if (Array.isArray(payload?.data?.bookings)) return payload.data.bookings;
        if (Array.isArray(payload?.data)) return payload.data;
        return [];
    }

    function _sidebarTimelineCountBookings(payload) {
        const seen = new Set();
        return _sidebarTimelineBookingsFromPayload(payload).reduce((count, booking) => {
            if (!booking || typeof booking !== 'object') return count;
            if (String(booking.status || '').toLowerCase() === 'cancelled') return count;
            if (_sidebarTimelineBookingHidden(booking)) return count;
            const canonicalId = _sidebarTimelineBookingCanonicalId(booking);
            if (canonicalId) {
                if (seen.has(canonicalId)) return count;
                seen.add(canonicalId);
            }
            return count + 1;
        }, 0);
    }

    function _sidebarTimelineCountStatus(value) {
        const status = String(value || '').trim().toLowerCase();
        return status === 'ready' || status === 'error' || status === 'loading' ? status : 'loading';
    }

    function _sidebarTimelineInputModeKeys(input = {}) {
        const keys = [];
        const directMode = _sidebarNormalizeTimelineMode(input.timelineView || input.timelineMode || input.mode || input.view);
        if (directMode) keys.push(directMode);
        [input.modes, input.counts, input.statuses].forEach(source => {
            if (!source || typeof source !== 'object') return;
            Object.keys(source).forEach(key => {
                const normalized = _sidebarNormalizeTimelineMode(key);
                if (normalized) keys.push(normalized);
            });
        });
        return [...new Set(keys)];
    }

    function _sidebarTimelineBuildSummary(input = {}) {
        const date = _sidebarDateKey(input.date || _sidebarTimelineCurrentDate());
        const viewMode = input.viewMode === 'week' ? 'week' : 'day';
        const businessContext = input.businessContext || _sidebarTimelineContextValue();
        const inputModeKeys = _sidebarTimelineInputModeKeys(input);
        const directMode = _sidebarNormalizeTimelineMode(input.timelineView || input.timelineMode || input.mode || input.view);
        const modes = {};
        SIDEBAR_TIMELINE_MODES.forEach(mode => {
            const key = mode.key;
            const modeInput = input.modes?.[key] && typeof input.modes[key] === 'object' ? input.modes[key] : {};
            let countValue;
            if (Object.prototype.hasOwnProperty.call(modeInput, 'count')) countValue = modeInput.count;
            else if (input.counts && Object.prototype.hasOwnProperty.call(input.counts, key)) countValue = input.counts[key];
            else if (directMode === key && Object.prototype.hasOwnProperty.call(input, 'count')) countValue = input.count;
            const hasCount = Number.isFinite(Number(countValue));
            let status = modeInput.status || input.statuses?.[key] || '';
            if (!status && directMode === key) status = input.status || '';
            if (!status && input.status && inputModeKeys.length === 0) status = input.status;
            modes[key] = {
                count: hasCount ? Math.max(0, Math.floor(Number(countValue))) : 0,
                status: _sidebarTimelineCountStatus(status || (hasCount ? 'ready' : 'loading'))
            };
        });
        return { date, viewMode, businessContext, modes };
    }

    function _sidebarTimelineSummaryModelForItem(item = {}) {
        if (!_isSidebarTimelineItem(item)) return null;
        const current = _state.timelineSummaryCurrent;
        const requested = {
            date: _sidebarTimelineCurrentDate(),
            viewMode: _sidebarTimelineCurrentViewMode(),
            businessContext: _sidebarTimelineContextValue()
        };
        if (current
            && current.requestScope === _sidebarRequestScopeKey()
            && current.date === requested.date
            && current.viewMode === requested.viewMode
            && current.businessContext === requested.businessContext) {
            return current;
        }
        return _sidebarTimelineBuildSummary(requested);
    }

    function _sidebarTimelineModeEntry(model = _state.timelineSummaryCurrent, modeKey = '') {
        const normalized = _sidebarNormalizeTimelineMode(modeKey);
        return normalized ? model?.modes?.[normalized] || null : null;
    }

    function _sidebarTimelineModeStatus(model = _state.timelineSummaryCurrent, modeKey = '') {
        return _sidebarTimelineModeEntry(model, modeKey)?.status || 'loading';
    }

    function _sidebarTimelineModeCountText(model = _state.timelineSummaryCurrent, modeKey = '') {
        const entry = _sidebarTimelineModeEntry(model, modeKey);
        if (!entry || entry.status !== 'ready') return SIDEBAR_TIMELINE_COUNT_PLACEHOLDER;
        return String(Math.max(0, Math.floor(Number(entry.count) || 0)));
    }

    function _sidebarTimelineModeLabel(modeKey = '') {
        return SIDEBAR_TIMELINE_MODES.find(mode => mode.key === _sidebarNormalizeTimelineMode(modeKey))?.label || '';
    }

    function _sidebarTimelineModeAriaLabel(mode = {}, model = _state.timelineSummaryCurrent) {
        const modeKey = _sidebarNormalizeTimelineMode(mode?.key || mode);
        const label = mode?.label || _sidebarTimelineModeLabel(modeKey) || modeKey;
        const text = _sidebarTimelineModeCountText(model, modeKey);
        if (/^\d+$/.test(text)) return `Відкрити таймлайн «${label}», ${_sidebarTimelineBookingPlural(Number(text))}`;
        return `Відкрити таймлайн «${label}», кількість оновлюється`;
    }

    function _syncSidebarTimelineSummaryDom(model = _state.timelineSummaryCurrent) {
        if (!model) return;
        document.querySelectorAll('[data-sidebar-timeline-count-mode]').forEach(el => {
            const mode = _sidebarNormalizeTimelineMode(el.dataset.sidebarTimelineCountMode);
            if (!mode) return;
            const text = _sidebarTimelineModeCountText(model, mode);
            const status = _sidebarTimelineModeStatus(model, mode);
            if (el.textContent !== text) el.textContent = text;
            el.dataset.sidebarTimelineCountStatus = status;
            const link = el.closest?.('[data-sidebar-timeline-mode]');
            if (link) {
                link.setAttribute('aria-label', _sidebarTimelineModeAriaLabel({ key: mode, label: _sidebarTimelineModeLabel(mode) }, model));
                link.setAttribute('href', _sidebarTimelineViewHref(link.getAttribute('href'), mode));
            }
        });
    }

    function _setSidebarTimelineSummary(model = {}, { cache = true } = {}) {
        const incomingModes = _sidebarTimelineInputModeKeys(model);
        const next = _sidebarTimelineBuildSummary(model);
        next.requestScope = _sidebarRequestScopeKey();
        const current = _state.timelineSummaryCurrent;
        const matchesCurrent = current
            && current.requestScope === next.requestScope
            && current.date === next.date
            && current.viewMode === next.viewMode
            && current.businessContext === next.businessContext;
        if (matchesCurrent && incomingModes.length) {
            SIDEBAR_TIMELINE_MODES.forEach(mode => {
                if (!incomingModes.includes(mode.key) && current.modes?.[mode.key]) {
                    next.modes[mode.key] = current.modes[mode.key];
                }
            });
        }
        _state.timelineSummaryCurrent = next;
        SIDEBAR_TIMELINE_MODES.forEach(mode => {
            const entry = next.modes?.[mode.key];
            if (cache && incomingModes.includes(mode.key) && entry?.status === 'ready') {
                _state.timelineSummaryCache.set(_sidebarTimelineSummaryCacheKey(next, mode.key), {
                    mode: mode.key,
                    model: {
                        date: next.date,
                        viewMode: next.viewMode,
                        businessContext: next.businessContext,
                        timelineView: mode.key,
                        count: entry.count,
                        status: entry.status
                    },
                    cachedAt: Date.now()
                });
            }
        });
        _syncSidebarTimelineSummaryDom(next);
        return next;
    }

    function _sidebarTimelineAvailableModeKeysFromDom() {
        const keys = Array.from(document.querySelectorAll('[data-sidebar-timeline-mode]'))
            .map(link => _sidebarNormalizeTimelineMode(link.dataset.sidebarTimelineMode))
            .filter(Boolean);
        return keys.length ? [...new Set(keys)] : _sidebarTimelineModeKeys(SIDEBAR_TIMELINE_MODES);
    }

    function _sidebarTimelineSummaryModeUrl(model = {}, modeKey = '') {
        const scoped = _sidebarScopedApiUrl(`/api/bookings/${encodeURIComponent(model.date || _sidebarTimelineCurrentDate())}`);
        const url = new URL(scoped, window.location?.origin || 'http://localhost');
        url.searchParams.set('timelineView', _sidebarNormalizeTimelineMode(modeKey) || 'animators');
        return /^https?:\/\//i.test(scoped) ? url.toString() : `${url.pathname}${url.search}${url.hash}`;
    }

    async function _fetchSidebarTimelineSummaryMode(requested, modeKey, options = {}) {
        if (!_isAuthenticatedSidebarRuntimeReady()) return null;
        const href = (requested.businessContext || _sidebarTimelineContextValue()) === 'maysternya_doli' ? '/maysternya-doli' : '/';
        if (!hasAccess({ href })) return null;
        const mode = _sidebarNormalizeTimelineMode(modeKey);
        if (!mode) return null;
        const model = _sidebarTimelineBuildSummary({ ...requested, timelineView: mode, status: 'loading' });
        const key = _sidebarTimelineSummaryCacheKey(model, mode);
        const seq = Number.isFinite(Number(options.seq)) ? Number(options.seq) : ++_state.timelineSummaryRequestSeq;
        const url = _sidebarTimelineSummaryModeUrl(model, mode);
        const requestScope = _sidebarRequestScopeKey(url);
        const isCurrentRead = () => typeof document !== 'undefined'
            && !document.body?.classList.contains('page-exiting')
            && seq === _state.timelineSummaryRequestSeq
            && requestScope === _sidebarRequestScopeKey(url);

        let request = _state.timelineSummaryPromises.get(key);
        if (!request && !options.force) {
            const cached = _state.timelineSummaryCache.get(key);
            if (cached && Date.now() - cached.cachedAt < SIDEBAR_TIMELINE_SUMMARY_CACHE_TTL) {
                if (seq !== _state.timelineSummaryRequestSeq) return null;
                return _setSidebarTimelineSummary({
                    date: model.date, viewMode: model.viewMode, businessContext: model.businessContext,
                    timelineView: mode, count: cached.model.count, status: 'ready'
                }, { cache: false });
            }
        }

        _setSidebarTimelineSummary({ date: model.date, viewMode: model.viewMode, businessContext: model.businessContext, timelineView: mode, status: 'loading' });
        if (!request || options.force) {
            request = fetch(url, { headers: _sidebarAuthHeaders(), keepalive: true })
                .then(response => {
                    if (!response.ok) throw new Error(`bookings summary ${response.status}`);
                    return response.json();
                })
                .finally(() => {
                    if (_state.timelineSummaryPromises.get(key) === request) _state.timelineSummaryPromises.delete(key);
                });
            _state.timelineSummaryPromises.set(key, request);
        }

        try {
            const payload = await request;
            if (!isCurrentRead()) return null;
            return _setSidebarTimelineSummary({
                date: model.date,
                viewMode: model.viewMode,
                businessContext: model.businessContext,
                timelineView: mode,
                count: _sidebarTimelineCountBookings(payload),
                status: 'ready'
            });
        } catch (error) {
            if (!isCurrentRead()) return null;
            console.warn('[Sidebar] Timeline summary failed', error);
            return _setSidebarTimelineSummary({ date: model.date, viewMode: model.viewMode, businessContext: model.businessContext, timelineView: mode, status: 'error' });
        }
    }

    async function _fetchSidebarTimelineSummary(requested, options = {}) {
        const modes = _sidebarTimelineModeKeys(options.modes || _sidebarTimelineAvailableModeKeysFromDom());
        const seq = Number.isFinite(Number(options.seq)) ? Number(options.seq) : ++_state.timelineSummaryRequestSeq;
        _setSidebarTimelineSummary({ ...requested, status: 'loading' });
        return Promise.all(modes.map(mode => _fetchSidebarTimelineSummaryMode(requested, mode, { ...options, seq })));
    }

    function _refreshSidebarTimelineSummary(options = {}) {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return;
        if (!_isAuthenticatedSidebarRuntimeReady()) return;
        if (options.clearCache) _state.timelineSummaryCache.clear();
        const requested = {
            date: _sidebarTimelineCurrentDate(),
            viewMode: _sidebarTimelineCurrentViewMode(),
            businessContext: _sidebarTimelineContextValue()
        };
        if (_sidebarTimelineIsTimelineSurface() && !options.allowTimelinePageFetch) {
            const current = _state.timelineSummaryCurrent;
            const matchesCurrent = current
                && current.requestScope === _sidebarRequestScopeKey()
                && current.date === requested.date
                && current.viewMode === requested.viewMode
                && current.businessContext === requested.businessContext;
            if (matchesCurrent) {
                _syncSidebarTimelineSummaryDom(current);
                return;
            }
            _state.timelineSummaryRequestSeq++;
            _setSidebarTimelineSummary({ ...requested, status: 'loading' });
            return;
        }
        void _fetchSidebarTimelineSummary(requested, options);
    }

    function _queueSidebarTimelineScopeRefresh() {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return;
        if (_state.timelineScopeRefreshQueued) return;
        _state.timelineScopeRefreshQueued = true;
        // Shell readiness and business hydration can run in the same turn.
        // Read the resulting scope once, while allowing later updates to invalidate it.
        queueMicrotask(() => {
            _state.timelineScopeRefreshQueued = false;
            _refreshSidebarTimelineSummary();
        });
    }

    function _handleTimelineSummaryChanged(event) {
        const detail = event?.detail || {};
        const viewMode = detail.viewMode === 'week' ? 'week' : 'day';
        const date = _sidebarDateKey(detail.date || _sidebarTimelineCurrentDate());
        const businessContext = detail.businessContext || _sidebarTimelineContextValue();
        const requested = { date, viewMode, businessContext };
        const mode = _sidebarNormalizeTimelineMode(detail.timelineView || detail.timelineMode || detail.mode || detail.view || _sidebarCurrentTimelineView('', _sidebarTimelineAvailableModeKeysFromDom()));
        const availableModes = _sidebarTimelineAvailableModeKeysFromDom();
        const seq = ++_state.timelineSummaryRequestSeq;
        const hasCount = Number.isFinite(Number(detail.count)) || Array.isArray(detail.bookings) || Array.isArray(detail?.data?.bookings) || Array.isArray(detail?.data);
        if (!mode || !hasCount) {
            _setSidebarTimelineSummary({ ...requested, status: 'loading' });
            void _fetchSidebarTimelineSummary(requested, { seq, modes: availableModes, force: false });
            return;
        }
        const count = Number.isFinite(Number(detail.count))
            ? Math.max(0, Math.floor(Number(detail.count)))
            : _sidebarTimelineCountBookings(detail.bookings || detail);
        _setSidebarTimelineSummary({ date, viewMode, businessContext, timelineView: mode, count, status: detail.status || 'ready' });
        availableModes
            .filter(item => item !== mode)
            .forEach(item => void _fetchSidebarTimelineSummaryMode(requested, item, { seq, force: false }));
    }

    function _sidebarTaskDateOnly(value) {
        if (!value) return '';
        const raw = String(value);
        if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return raw.slice(0, 10);
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Europe/Kyiv',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).formatToParts(d);
        const map = Object.fromEntries(parts.map(part => [part.type, part.value]));
        return `${map.year}-${map.month}-${map.day}`;
    }

    function _sidebarTaskWorkloadDate(task = {}) {
        return _sidebarTaskDateOnly(
            task.scheduledStartAt ||
            task.scheduled_start_at ||
            task.schedule?.startAt ||
            task.date ||
            task.deadline ||
            task.remindAt ||
            task.remind_at
        );
    }

    function _isSidebarTaskTodayOrUndated(task = {}, today = _sidebarKyivToday()) {
        const date = _sidebarTaskWorkloadDate(task);
        return !date || date === today;
    }

    function _isSidebarTaskOpen(task = {}) {
        return !['done', 'cancelled', 'archived'].includes(String(task.status || 'todo').toLowerCase());
    }

    function _isSidebarTaskCompletedToday(task = {}, today = _sidebarKyivToday()) {
        if (task.status !== 'done') return false;
        const completedDate = _sidebarTaskDateOnly(task.completedAt || task.completed_at);
        return Boolean(completedDate && completedDate === today);
    }

    function _sidebarTaskQuickCountsFromCabinet(cabinet = {}) {
        const stats = cabinet?.stats || {};
        const quick = stats.taskQuick || stats.tasksQuick || {};
        const completed = Number(quick.completedToday ?? stats.todayDone ?? quick.completed ?? stats.completedCount ?? stats.doneCount ?? 0);
        const allOpen = Array.isArray(cabinet?.all) ? cabinet.all.filter(_isSidebarTaskOpen).length : null;
        const open = Number(
            quick.sidebarOpenWorkload ??
            quick.openTotal ??
            quick.open ??
            stats.openTaskCount ??
            stats.activeOpenCount ??
            allOpen ??
            quick.remaining ??
            stats.todayWorkloadCount ??
            stats.todayPlanned ??
            0
        );
        const overdue = Number(stats.overdueCount ?? quick.overdueCarryover ?? 0)
            || (Array.isArray(cabinet?.overdue) ? cabinet.overdue.filter(_isSidebarTaskOpen).length : 0);
        return {
            completed: Number.isFinite(completed) && completed > 0 ? Math.floor(completed) : 0,
            open: Number.isFinite(open) && open > 0 ? Math.floor(open) : 0,
            remaining: Number.isFinite(open) && open > 0 ? Math.floor(open) : 0,
            overdue: Number.isFinite(overdue) && overdue > 0 ? Math.floor(overdue) : 0
        };
    }

    function _syncGroupSignals() {
        const sidebar = document.getElementById('sidebarNav');
        if (!sidebar) return;
        Object.entries(GROUP_SIGNAL_SOURCES).forEach(([groupKey, ids]) => {
            let total = 0;
            let topSeverity = 'idle';
            ids.forEach((id) => {
                const el = document.getElementById(id);
                if (!el || el.hidden) return;
                const count = Number(el.dataset.sidebarCount || 0);
                if (Number.isFinite(count) && count > 0) total += count;
                const severity = el.dataset.sidebarSeverity || 'idle';
                if ((SIGNAL_RANK[severity] || 0) > (SIGNAL_RANK[topSeverity] || 0)) topSeverity = severity;
            });
            const group = sidebar.querySelector(`.sidebar-group[data-group-key="${groupKey}"]`);
            const header = group?.querySelector('.sidebar-group-header');
            const signal = group?.querySelector('.sidebar-group-signal');
            if (!group || !header || !signal) return;
            const hasSignal = total > 0;
            signal.textContent = _formatSignalCount(total);
            signal.classList.toggle('is-visible', hasSignal);
            signal.setAttribute('aria-hidden', hasSignal ? 'false' : 'true');
            signal.classList.toggle('is-critical', topSeverity === 'critical');
            signal.classList.toggle('is-hot', topSeverity === 'hot');
            group.classList.toggle('has-signal', hasSignal);
            header.classList.toggle('has-signal', hasSignal);
            header.classList.toggle('signal-critical', topSeverity === 'critical');
            header.classList.toggle('signal-hot', topSeverity === 'hot');
        });
    }

    /**
     * @typedef {'tasks'|'alerts'|'leads'} MetricKind
     * @param {MetricKind} kind
     * @param {number} count
     */
    function getMetricTone(kind, count) {
        const safeCount = Math.max(0, Number(count || 0));
        switch (kind) {
            case 'tasks':
                if (safeCount === 0) return 'neutral';
                if (safeCount <= 3) return 'success';
                if (safeCount <= 7) return 'warning';
                return 'danger';
            case 'alerts':
                if (safeCount === 0) return 'success';
                if (safeCount <= 2) return 'warning';
                return 'danger';
            case 'leads':
                if (safeCount === 0) return 'neutral';
                if (safeCount <= 5) return 'info';
                if (safeCount <= 20) return 'success';
                return 'accent';
            default:
                return safeCount > 0 ? 'info' : 'neutral';
        }
    }

    function _queueActiveIndicatorUpdate() {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(_updateActiveIndicator);
        else setTimeout(_updateActiveIndicator, 0);
    }

    // ═══ COLLAPSED UTILITY RAIL PREVIEWS ═══
    function _isUtilityRailInteractionEnabled() {
        const sidebar = document.getElementById('sidebarNav');
        return Boolean(sidebar?.classList.contains('collapsed') && window.innerWidth > 768);
    }

    function _ensureRailFloat() {
        let panel = document.getElementById('sidebarRailFloat');
        if (!panel) {
            panel = document.createElement('div');
            panel.id = 'sidebarRailFloat';
            panel.className = 'sidebar-rail-float';
            panel.hidden = true;
            document.body.appendChild(panel);
        }
        if (panel.dataset.sidebarRailFloatBound !== 'true') {
            panel.dataset.sidebarRailFloatBound = 'true';
            panel.addEventListener('pointerenter', _cancelRailFloatClose);
            panel.addEventListener('pointerleave', (event) => {
                if (_state.railActiveAnchor?.contains(event.relatedTarget)) return;
                if (_state.railPinned) return;
                _scheduleRailFloatClose(120);
            });
            panel.addEventListener('focusout', () => {
                setTimeout(() => {
                    if (_state.railPinned) return;
                    if (panel.contains(document.activeElement)) return;
                    if (_state.railActiveAnchor?.contains(document.activeElement)) return;
                    _closeRailFloat();
                }, 0);
            });
            panel.addEventListener('keydown', (event) => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    const anchor = _state.railActiveAnchor;
                    _closeRailFloat();
                    anchor?.focus?.({ preventScroll: true });
                }
            });
            panel.addEventListener('click', (event) => {
                if (event.target.closest('a[href]')) _closeRailFloat();
            });
        }
        return panel;
    }

    function _positionRailFloat(anchor, panel) {
        if (!anchor || !panel) return;
        const rect = anchor.getBoundingClientRect();
        const sidebarRect = document.getElementById('sidebarNav')?.getBoundingClientRect();
        const gap = 10;
        panel.style.left = '0px';
        panel.style.top = '0px';
        const panelRect = panel.getBoundingClientRect();
        const maxLeft = Math.max(12, window.innerWidth - panelRect.width - 12);
        const preferredLeft = Math.max(rect.right + gap, (sidebarRect?.right || 0) + 8);
        const left = Math.min(maxLeft, preferredLeft);
        const maxTop = Math.max(12, window.innerHeight - panelRect.height - 12);
        const top = Math.min(maxTop, Math.max(12, rect.top + (rect.height / 2) - (panelRect.height / 2)));
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
    }

    function _renderRailPreviewPanel(anchor) {
        const title = anchor.dataset.sidebarRailTitle || anchor.getAttribute('aria-label') || 'CRM';
        const meta = anchor.dataset.sidebarRailMeta || '';
        const cue = anchor.dataset.sidebarRailCue || '';
        const kind = anchor.dataset.sidebarRailKind === 'favorite' ? 'Обране' : 'Маршрут';
        return `
            <div class="sidebar-rail-preview-head">
                <span>${_escHtml(kind)}</span>
                <strong>${_escHtml(title)}</strong>
            </div>
            ${meta ? `<p>${_escHtml(meta)}</p>` : ''}
            ${cue ? `<div class="sidebar-rail-preview-cue">${_escHtml(cue)}</div>` : ''}`;
    }

    function _renderRailFlyoutPanel(currentPath, currentHash) {
        const user = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(user);
        const { primary, favorites, groups } = _buildUtilityRailModel(role, currentPath, currentHash);
        const usedCount = primary.length + favorites.length;
        const sections = groups.map(group => {
            const links = group.children.map(item => {
                const isActive = _isSidebarItemActive(item, currentPath, currentHash);
                const onclickAttr = item.action
                    ? ` onclick="event.preventDefault();if(typeof ${item.action}==='function')${item.action}();"`
                    : '';
                const badgeType = _badgeTypeFor(item);
                const itemHref = _sidebarNavigationHrefForBusinessItem(item, user);
                return `<a href="${_escAttr(itemHref)}" class="sidebar-rail-flyout-link${isActive ? ' active' : ''}" role="menuitem"${isActive ? ' aria-current="page"' : ''}${onclickAttr}>
                    ${_renderIcon(item.icon, 'sidebar-rail-flyout-icon')}
                    <span class="sidebar-rail-flyout-copy">
                        <span>${_escHtml(item.label)}</span>
                        <small>${_escHtml(_railMetaForItem(item))}</small>
                    </span>
                    ${badgeType ? `${_badgeMarkup(badgeType, 'sidebar-mini-badge sidebar-rail-flyout-badge')}` : ''}
                </a>`;
            }).join('');
            return `<section class="sidebar-rail-flyout-section${group.active ? ' has-active' : ''}" role="presentation">
                <div class="sidebar-rail-flyout-section-head">
                    ${_renderIcon(group.icon, 'sidebar-rail-flyout-group-icon')}
                    <span>${_escHtml(group.label)}</span>
                </div>
                <div class="sidebar-rail-flyout-links">${links}</div>
            </section>`;
        }).join('');
        return `
            <div class="sidebar-rail-flyout-head">
                <span>Контекстні розділи</span>
                <strong>CRM command rail</strong>
                <small>${_escHtml(`${usedCount} закріплено у rail, інші доступні тут`)}</small>
            </div>
            <div class="sidebar-rail-flyout-body" role="menu" aria-label="Контекстні розділи CRM">
                ${sections || '<div class="sidebar-rail-flyout-empty">Для цієї ролі немає додаткових розділів.</div>'}
            </div>`;
    }

    function _setRailActiveAnchor(anchor) {
        if (_state.railActiveAnchor && _state.railActiveAnchor !== anchor && _state.railActiveAnchor.matches?.('[data-sidebar-rail-flyout]')) {
            _state.railActiveAnchor.setAttribute('aria-expanded', 'false');
        }
        _state.railActiveAnchor = anchor;
    }

    function _showRailPreview(anchor) {
        if (!_isUtilityRailInteractionEnabled() || !anchor) return;
        _cancelRailFloatClose();
        const panel = _ensureRailFloat();
        panel.className = 'sidebar-rail-float sidebar-rail-preview';
        panel.dataset.mode = 'preview';
        panel.innerHTML = _renderRailPreviewPanel(anchor);
        panel.hidden = false;
        panel.style.visibility = 'hidden';
        _state.railPinned = false;
        _setRailActiveAnchor(anchor);
        _positionRailFloat(anchor, panel);
        panel.style.visibility = '';
    }

    function _showRailFlyout(anchor, focusFirst = false, options = {}) {
        if (!_isUtilityRailInteractionEnabled() || !anchor) return;
        _cancelRailFloatClose();
        const currentPath = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
        const currentHash = location.hash.replace('#', '');
        const panel = _ensureRailFloat();
        panel.className = 'sidebar-rail-float sidebar-rail-flyout';
        panel.dataset.mode = 'flyout';
        panel.innerHTML = _renderRailFlyoutPanel(currentPath, currentHash);
        panel.hidden = false;
        panel.style.visibility = 'hidden';
        anchor.setAttribute('aria-expanded', 'true');
        _state.railPinned = options.pinned === true;
        _setRailActiveAnchor(anchor);
        _positionRailFloat(anchor, panel);
        panel.style.visibility = '';
        if (focusFirst) {
            setTimeout(() => panel.querySelector('a, button')?.focus?.({ preventScroll: true }), 0);
        }
        _syncNavStatusLabels();
    }

    function _closeRailFloat() {
        _cancelRailFloatClose();
        const panel = document.getElementById('sidebarRailFloat');
        if (panel) {
            panel.hidden = true;
            panel.removeAttribute('data-mode');
        }
        if (_state.railActiveAnchor?.matches?.('[data-sidebar-rail-flyout]')) {
            _state.railActiveAnchor.setAttribute('aria-expanded', 'false');
        }
        _state.railActiveAnchor = null;
        _state.railPinned = false;
    }

    function _scheduleRailFloatClose(delay = 90) {
        _cancelRailFloatClose();
        _state.railCloseTimer = setTimeout(_closeRailFloat, delay);
    }

    function _cancelRailFloatClose() {
        if (_state.railCloseTimer) {
            clearTimeout(_state.railCloseTimer);
            _state.railCloseTimer = null;
        }
    }

    function _handleRailFloatDocumentScroll(event) {
        const panel = document.getElementById('sidebarRailFloat');
        if (!panel || panel.hidden) return;
        const target = event.target;
        if (panel.contains(target)) return;
        if (_state.railActiveAnchor?.contains?.(target)) return;
        const sidebar = document.getElementById('sidebarNav');
        if (sidebar?.contains?.(target)) return;
        _closeRailFloat();
    }

    function _initCollapsedRailInteractions(sidebar) {
        if (!sidebar || sidebar.dataset.sidebarRailBound === 'true') return;
        sidebar.dataset.sidebarRailBound = 'true';

        sidebar.addEventListener('pointerover', (event) => {
            const flyout = event.target.closest('[data-sidebar-rail-flyout]');
            const item = event.target.closest('[data-sidebar-rail-item]');
            const anchor = flyout || item;
            if (!anchor || !sidebar.contains(anchor)) return;
            if (flyout) _showRailFlyout(flyout);
            else _showRailPreview(item);
        });

        sidebar.addEventListener('pointerout', (event) => {
            const anchor = event.target.closest('[data-sidebar-rail-flyout], [data-sidebar-rail-item]');
            if (!anchor || !sidebar.contains(anchor) || anchor.contains(event.relatedTarget)) return;
            const panel = document.getElementById('sidebarRailFloat');
            if (panel?.contains(event.relatedTarget)) return;
            if (_state.railPinned) return;
            _scheduleRailFloatClose(panel?.dataset.mode === 'flyout' ? 140 : 70);
        });

        sidebar.addEventListener('focusin', (event) => {
            const flyout = event.target.closest('[data-sidebar-rail-flyout]');
            const item = event.target.closest('[data-sidebar-rail-item]');
            const anchor = flyout || item;
            if (!anchor || !sidebar.contains(anchor)) return;
            if (flyout) _showRailFlyout(flyout);
            else _showRailPreview(item);
        });

        sidebar.addEventListener('focusout', () => {
            setTimeout(() => {
                if (_state.railPinned) return;
                const panel = document.getElementById('sidebarRailFloat');
                if (panel?.contains(document.activeElement)) return;
                if (sidebar.contains(document.activeElement)) return;
                _closeRailFloat();
            }, 0);
        });

        sidebar.addEventListener('click', (event) => {
            const flyout = event.target.closest('[data-sidebar-rail-flyout]');
            if (flyout && sidebar.contains(flyout)) {
                event.preventDefault();
                event.stopPropagation();
                const panel = document.getElementById('sidebarRailFloat');
                if (panel && !panel.hidden && panel.dataset.mode === 'flyout' && _state.railActiveAnchor === flyout && _state.railPinned) {
                    _closeRailFloat();
                } else {
                    _showRailFlyout(flyout, false, { pinned: true });
                }
                return;
            }
            if (event.target.closest('[data-sidebar-rail-item]')) _scheduleRailFloatClose(0);
        });

        sidebar.addEventListener('keydown', (event) => {
            const flyout = event.target.closest('[data-sidebar-rail-flyout]');
            if (event.key === 'Escape') {
                _closeRailFloat();
                return;
            }
            if (!flyout || !sidebar.contains(flyout)) return;
            if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowRight') {
                event.preventDefault();
                _showRailFlyout(flyout, true);
            }
        });

        document.addEventListener('click', (event) => {
            const panel = document.getElementById('sidebarRailFloat');
            if (!panel || panel.hidden) return;
            if (panel.contains(event.target)) return;
            if (_state.railActiveAnchor?.contains(event.target)) return;
            _closeRailFloat();
        }, true);

        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') _closeRailFloat();
        });
        window.addEventListener('resize', _closeRailFloat);
        window.addEventListener('scroll', _handleRailFloatDocumentScroll, true);
    }

    // ═══ LIVE BADGES ═══
    async function _fetchSidebarAlerts(authHeaders, options = {}) {
        const url = _sidebarScopedApiUrl('/api/dashboard/alerts');
        return _coalesceSidebarRequest('alerts', url, () => fetch(url, { headers: authHeaders })
            .then(response => response.ok ? response.json() : null), options);
    }

    async function _fetchLiveBadges(options = {}) {
        if (!_isAuthenticatedSidebarRuntimeReady()) return;
        _cancelOperationalPoll(_fetchLiveBadges);
        const token = localStorage.getItem('pzp_token');
        if (!token) return;
        const requestScope = _sidebarRequestScopeKey('operational-badges');
        try {
            const authHeaders = _sidebarAuthHeaders(token);
            const [alertsR, countersR] = await Promise.allSettled([
                _fetchSidebarAlerts(authHeaders, options),
                _fetchBusinessLiveCounters(authHeaders, options),
            ]);
            if (requestScope !== _sidebarRequestScopeKey('operational-badges')) return;
            const alerts = alertsR.status === 'fulfilled' ? alertsR.value : null;
            const alertCount = alerts?.count || 0;
            const liveCounters = countersR.status === 'fulfilled' ? countersR.value : null;
            const leadCounters = _businessLiveCounterBucket(liveCounters).leads || {};
            const leadsNew = _toSidebarCounterValue(leadCounters.new);
            const scopeLabel = _businessScopeCounterLabel(_businessLiveCounterScope(liveCounters || {}));
            if (alerts) {
                _setBadge('alerts', alertCount > 0 ? alertCount : null);
                _renderSidebarAlerts(alerts);
            }
            if (liveCounters) {
                _setBadge('leads_new', leadsNew > 0 ? leadsNew : null, `Нові ліди: ${leadsNew}. ${scopeLabel}.`);
            }
        } catch {}
        _syncChatBadges();
        _syncNavStatusLabels();
        _scheduleOperationalPoll(_fetchLiveBadges);
    }

    // js/ws.js publishes ChatState; repaint the two chat badges as soon as it changes.
    window.addEventListener('chat:unread-changed', () => {
        _syncChatBadges();
        _syncNavStatusLabels();
    });

    function _setBadge(type, value, accessibleLabel = '') {
        document.querySelectorAll(`[data-badge-type="${type}"]`).forEach(el => {
            if (value === null || value === undefined || value === 0) {
                el.style.display = 'none';
                el.removeAttribute('aria-label');
                el.removeAttribute('title');
            } else {
                el.style.display = 'inline-flex';
                el.textContent = typeof value === 'number' && value > 99 ? '99+' : String(value);
                if (accessibleLabel) {
                    el.setAttribute('aria-label', accessibleLabel);
                    el.setAttribute('title', accessibleLabel);
                }
            }
        });
    }

    // ═══ AURORA SHELL ═══
    function _ensureAuroraLayer() {
        const sidebar = document.getElementById('sidebarNav');
        if (!sidebar || sidebar.querySelector('.sidebar-aurora')) return;
        const aurora = document.createElement('div');
        aurora.className = 'sidebar-aurora';
        aurora.innerHTML = '<div class="sidebar-aurora-blob-1"></div><div class="sidebar-aurora-blob-2"></div>';
        sidebar.insertBefore(aurora, sidebar.firstChild);
    }

    function _sidebarRoleLabel(role) {
        const labels = {
            creator: 'Creator',
            director: 'Директор',
            vice_director: 'Заст. директора',
            senior_manager: 'Ст. менеджер',
            manager: 'Менеджер',
            admin: 'Адмін',
            hr: 'HR',
            hr_manager: 'HR',
            accountant: 'Бухгалтер',
            animator: 'Аніматор',
            instructor: 'Інструктор батутів',
            trampoline_instructor: 'Інструктор батутів',
            senior_instructor: 'Адміністратор ігрових зон',
            waiter: 'Офіціант',
            bartender: 'Бариста',
            barista: 'Бариста',
            cook: 'Кухар',
            head_cook: 'Кухар',
            head_chef: 'Кухар',
            cleaning: 'Прибиральник',
            cleaner: 'Прибиральник',
            maintenance: 'Технічний директор',
            technician: 'Технічний директор',
            art_director: 'Арт-директор',
            designer: 'Дизайнер',
            sound: 'Звук',
            warehouse: 'Склад'
        };
        const key = String(role || '').trim();
        return labels[key] || key;
    }

    function _sidebarRoleLine(user) {
        if (!user) return 'Гість';
        const rawRoles = Array.isArray(user.roles) && user.roles.length
            ? user.roles
            : [user.role || user.account_role || user.accountRole].filter(Boolean);
        const roles = rawRoles
            .map(_sidebarRoleLabel)
            .filter(Boolean)
            .filter((role, index, list) => list.indexOf(role) === index);
        return roles.length ? roles.slice(0, 3).join(' · ') : 'Користувач CRM';
    }

    function _sidebarRoleBadgeKey(user) {
        const raw = _getSidebarPrimaryRole(user) || 'crm';
        const key = String(raw || 'crm').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
        return key || 'crm';
    }

    function _sidebarRoleBadgeText(user) {
        const raw = _getSidebarPrimaryRole(user) || 'crm';
        const label = _sidebarRoleLabel(raw);
        return label || _sidebarRoleBadgeKey(user).replace(/_/g, ' ');
    }

    function _ensureCommandDeck(extraMenu, scopeKey) {
        const sidebar = document.getElementById('sidebarNav');
        if (!sidebar) return;
        sidebar.querySelector('.sidebar-pills')?.remove();
        sidebar.querySelector('.sidebar-dashboard-jump-wrap')?.remove();

        const links = sidebar.querySelector('.sidebar-links');
        if (!links) return;

        let deck = document.getElementById('sidebarCommandDeck');
        const currencySignalEnabled = _isSidebarCurrencySignalEnabled();
        if (!deck) {
            deck = document.createElement('div');
            deck.id = 'sidebarCommandDeck';
            deck.className = 'sidebar-command-deck';
            deck.innerHTML = `
                <span class="sidebar-command-kicker">Помічник · операційний стан</span>
                <div class="sidebar-identity-card" id="sidebarIdentityCard" aria-label="Відкрити профіль">
                    <span class="sidebar-identity-title-row">
                        <span class="sidebar-identity-title-line">
                            <span class="sidebar-identity-name" id="sidebarIdentityName">Event Genix</span>
                        </span>
                        <span class="sidebar-identity-role" id="sidebarIdentityRole">CRM</span>
                    </span>
                    <span class="sidebar-identity-portrait">
                        <span class="sidebar-identity-avatar" id="sidebarIdentityAvatar">?</span>
                        <span class="sidebar-identity-aux" id="sidebarIdentityAux" data-sidebar-stop-profile="true" aria-label="Час і дата">
                            <span class="sidebar-identity-aux-item" data-sidebar-meta="time" data-sidebar-static="true" aria-label="Поточний час">
                                <span class="sidebar-identity-aux-k">Час</span>
                                <span class="sidebar-identity-aux-v" id="sidebarIdentityTime">--:--</span>
                            </span>
                            <span class="sidebar-identity-aux-item" data-sidebar-meta="date" data-sidebar-static="true" aria-label="Сьогоднішній день">
                                <span class="sidebar-identity-aux-k">День</span>
                                <span class="sidebar-identity-aux-v" id="sidebarIdentityDate">--.--</span>
                            </span>
                        </span>
                    </span>
                    <span class="sidebar-identity-main">
                        <span class="sidebar-identity-summary" id="sidebarIdentitySummary">Операційний стан завантажується...</span>
                        <span class="sidebar-identity-meta" id="sidebarIdentityMeta" data-sidebar-stop-profile="true"${currencySignalEnabled ? '' : ' hidden'}>
                            <button type="button" class="sidebar-identity-meta-item" id="sidebarCurrencyButton" data-sidebar-meta="currency" data-sidebar-stop-profile="true" data-state="loading" aria-haspopup="dialog" aria-expanded="false" aria-controls="sidebarIdentityDetailPanel" aria-busy="true" aria-label="Курс валюти завантажується">
                                <span class="sidebar-identity-meta-k" id="sidebarIdentityCurrencyCode" aria-hidden="true">${_escHtml(_getSidebarCurrencyCode())}</span>
                                <span class="sidebar-identity-meta-v" id="sidebarIdentityCurrency" aria-hidden="true"></span>
                            </button>
                        </span>
                    </span>
                    <span class="sidebar-business-context" id="sidebarBusinessContextHost" data-sidebar-stop-profile="true"></span>
                    <span class="sidebar-identity-chevron" aria-hidden="true">›</span>
                </div>

                <div class="sidebar-focus-deck" id="sidebarFocusDeck" aria-label="Операційний фокус">
                    <a href="${_escAttr(_taskEntryHref('/tasks?view=my'))}" class="focus-chip focus-chip--tasks" id="focusChipTasks" data-metric-kind="tasks" aria-label="Мої задачі">
                        <span class="focus-chip-icon">${_renderStatusIcon('tasks')}</span>
                        <span class="focus-chip-task-split" aria-hidden="true">
                            <span class="focus-chip-task-part focus-chip-task-part--done">
                                <span class="focus-chip-task-mark">✓</span>
                                <span class="focus-chip-task-number" id="focusChipTasksDoneValue">0</span>
                            </span>
                            <span class="focus-chip-task-divider"></span>
                            <span class="focus-chip-task-part focus-chip-task-part--remaining">
                                <span class="focus-chip-task-mark">!</span>
                                <span class="focus-chip-value focus-chip-task-number" id="focusChipTasksValue">0</span>
                            </span>
                        </span>
                        <span class="focus-chip-label">Задачі</span>
                        <span class="focus-chip-meta" id="focusChipTasksMeta">спокійно</span>
                    </a>
                    <button type="button" class="focus-chip focus-chip--alerts" id="focusChipAlerts" data-metric-kind="alerts" aria-label="Алерти">
                        <span class="focus-chip-icon">${_renderStatusIcon('alerts')}</span>
                        <span class="focus-chip-value" id="focusChipAlertsValue">0</span>
                        <span class="focus-chip-label">Алерти</span>
                        <span class="focus-chip-meta" id="focusChipAlertsMeta">спокійно</span>
                    </button>
                    <a href="/sales-funnel" class="focus-chip focus-chip--funnel" id="focusChipFunnel" data-metric-kind="leads" aria-label="Ліди">
                        <span class="focus-chip-icon">${_renderStatusIcon('funnel')}</span>
                        <span class="focus-chip-value" id="focusChipFunnelValue">0</span>
                        <span class="focus-chip-label" id="focusChipFunnelLabel">Ліди</span>
                        <span class="focus-chip-meta" id="focusChipFunnelMeta">без нових</span>
                    </a>
                </div>`;
        }
        if (deck.parentElement !== sidebar) {
            sidebar.insertBefore(deck, links);
        }

        const savedUser = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(savedUser);
        const { items: selectedExtraItems, selectable: selectableExtraItems, selectedHrefs: selectedExtraHrefs }
            = extraMenu || _getExtraMenuModel(role);
        const timelineExtraItem = selectableExtraItems.find(item => _isSidebarTimelineItem(item)) || null;
        const extraItems = selectedExtraItems.filter(item => !_isSidebarTimelineItem(item));
        const editableExtraItems = selectableExtraItems.filter(item => !_isSidebarTimelineItem(item) && !item.educationWorkspace);
        const extraEditorOpen = _isExtraMenuEditorOpen();
        const extraCollapsed = _isExtraMenuCollapsed();
        const extraListHidden = extraEditorOpen || extraCollapsed;
        const currentPath = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
        const currentHash = location.hash.replace('#', '');
        let extras = document.getElementById('sidebarDesignExtras');
        if (!extras) {
            extras = document.createElement('div');
            extras.id = 'sidebarDesignExtras';
        }
        extras.className = `sidebar-design-extras${extraEditorOpen ? ' is-editing' : ''}${extraCollapsed && !extraEditorOpen ? ' is-collapsed' : ''}`;
        renderSidebarMarkup(extras, `
                <div class="sidebar-design-extras-head-row">
                <button type="button" class="sidebar-design-extras-head" data-sidebar-extra-toggle-section aria-expanded="${extraListHidden ? 'false' : 'true'}">
                    <span class="sidebar-design-extras-dot" aria-hidden="true"></span>
                    <span class="sidebar-design-extras-copy">
                        <span class="sidebar-design-extras-title">Обране</span>
                    </span>
                    <span class="sidebar-design-extras-chevron" aria-hidden="true">${extraListHidden ? '⌄' : '⌃'}</span>
                </button>
                    <button type="button" class="sidebar-design-extras-manage" data-sidebar-extra-toggle-editor aria-expanded="${extraEditorOpen ? 'true' : 'false'}" aria-label="${extraEditorOpen ? 'Завершити редагування обраного' : 'Редагувати обране'}" title="${extraEditorOpen ? 'Готово' : 'Редагувати обране'}">
                        <span class="sidebar-design-extras-gear" aria-hidden="true">⚙</span>
                        <span class="sidebar-design-extras-manage-text">${extraEditorOpen ? 'Готово' : 'Редагувати'}</span>
                    </button>
                </div>
                <div class="sidebar-design-extra-list"${extraListHidden ? ' hidden' : ''}>
                    ${timelineExtraItem ? `<div class="sidebar-design-timeline-slot">${_renderExtraMenuLink(timelineExtraItem, currentPath, currentHash)}</div>` : ''}
                    ${timelineExtraItem || extraItems.length ? extraItems.map(item => _renderExtraMenuLink(item, currentPath, currentHash, { editMode: extraEditorOpen })).join('') : '<div class="sidebar-design-extra-empty">Нічого не вибрано. Натисни шестерню і постав галочки.</div>'}
                </div>
                ${extraEditorOpen ? _renderExtraMenuEditor(editableExtraItems, selectedExtraHrefs) : ''}`, scopeKey);
        if (extras.parentElement !== sidebar) sidebar.insertBefore(extras, links);

        _syncSidebarSectionOrder(sidebar, links);
        _bindExtraMenuEditor(extras);
        _syncSidebarTimelineLauncherState();

        const alertsChip = document.getElementById('focusChipAlerts');
        if (alertsChip && alertsChip.dataset.alertsBound !== 'true') {
            alertsChip.dataset.alertsBound = 'true';
            alertsChip.addEventListener('click', openAlerts);
        }

        _hydrateCommandDeckUser();
        _ensureSidebarIdentityMeta();
        _syncFocusDeckAccess();
        _updateSidebarCommandDeck();
    }

    function _hydrateCommandDeckUser() {
        const user = _getCurrentSidebarUser();
        const avatarEl = document.getElementById('sidebarIdentityAvatar');
        const nameEl = document.getElementById('sidebarIdentityName');
        const roleEl = document.getElementById('sidebarIdentityRole');
        const cardEl = document.getElementById('sidebarIdentityCard');
        const ready = Boolean(user && cardEl?.isConnected && avatarEl && nameEl);
        if (!ready) {
            document.getElementById('sidebarNav')?.classList.remove('has-command-identity');
            return;
        }
        const roleKey = _sidebarRoleBadgeKey(user);
        _paintUserAvatar(avatarEl, user);
        if (nameEl) nameEl.textContent = user.name || user.username || 'Event Genix';
        if (roleEl) {
            roleEl.textContent = _sidebarRoleBadgeText(user);
            roleEl.dataset.role = roleKey;
            roleEl.setAttribute('aria-label', _sidebarRoleLine(user));
            roleEl.title = _sidebarRoleLine(user);
        }
        if (cardEl) cardEl.dataset.role = roleKey;
        _syncSidebarBusinessSwitcher(user);
        _bindProfileEntry(cardEl);
        document.getElementById('sidebarNav')?.classList.add('has-command-identity');
    }

    function _cleanSidebarBusinessLabel(value) {
        return String(value || '').replace(/\s+/g, ' ').trim();
    }

    function _firstSidebarBusinessWord(value) {
        return _cleanSidebarBusinessLabel(value).split(' ')[0] || '';
    }

    function _sidebarBusinessFullLabel(ctx = {}) {
        return _cleanSidebarBusinessLabel(ctx.label || ctx.brandName || ctx.name || ctx.shortLabel || ctx.key);
    }

    function _sidebarBusinessDisplayLabel(ctx = {}, options = {}) {
        const fullLabel = _sidebarBusinessFullLabel(ctx);
        const shortLabel = _cleanSidebarBusinessLabel(ctx.switchLabel || ctx.shortLabel);
        const firstWord = _firstSidebarBusinessWord(fullLabel);
        const keyLabel = _cleanSidebarBusinessLabel(ctx.key);
        const maxFullLength = options.compact ? 8 : 12;
        if (fullLabel && fullLabel.length <= maxFullLength) return fullLabel;
        if (shortLabel && shortLabel.length <= 12) return shortLabel;
        if (firstWord && firstWord.length >= 3 && firstWord.length <= 12) return firstWord;
        return shortLabel || firstWord || fullLabel || keyLabel;
    }

    function _syncSidebarBusinessSwitcher(user = _getCurrentSidebarUser()) {
        const host = document.getElementById('sidebarBusinessContextHost');
        const api = window.CrmBusinessContext;
        if (!host || !api?.options || !api?.current) return;
        _bindSidebarBusinessSettingsDismiss();
        const businessState = api.state?.(user) || null;
        const options = businessState?.availableBusinesses?.length
            ? businessState.availableBusinesses.map(ctx => ({
                key: ctx.key || ctx.id,
                label: ctx.label,
                shortLabel: ctx.shortLabel,
                switchLabel: ctx.switchLabel,
                route: ctx.route
            }))
            : api.options(user);
        if (!options.length) {
            host.innerHTML = '';
            host.hidden = true;
            _state.businessSettingsOpen = false;
            return;
        }
        host.hidden = false;
        host.setAttribute('role', 'group');
        host.setAttribute('aria-label', 'Бізнес CRM');
        host.dataset.switching = _state.businessSwitching ? 'true' : 'false';
        host.setAttribute('aria-busy', _state.businessSwitching ? 'true' : 'false');
        const scope = businessState?.scope || api.scope?.(user) || {
            mode: 'single',
            activeContext: businessState?.activeBusinessId || api.current(user),
            selectedContexts: [businessState?.activeBusinessId || api.current(user)],
            readOnly: false
        };
        const current = scope.activeContext || businessState?.activeBusinessId || api.current(user);
        const currentContext = options.find(ctx => ctx.key === current) || options[0];
        const sidebar = document.getElementById('sidebarNav');
        const compactBusinessLabel = sidebar?.classList.contains('collapsed');
        const businessLabelFor = (ctx) => _sidebarBusinessDisplayLabel(ctx, { compact: compactBusinessLabel });
        const businessFullLabelFor = (ctx) => _sidebarBusinessFullLabel(ctx) || businessLabelFor(ctx);
        host.dataset.activeBusiness = currentContext.key || current;
        if (options.length <= 1) {
            _state.businessSettingsOpen = false;
            host.innerHTML = `
                <span class="sidebar-business-chip" title="${_escAttr(businessFullLabelFor(currentContext))}" aria-label="${_escAttr(businessFullLabelFor(currentContext))}">${_escAttr(businessLabelFor(currentContext))}</span>`;
            return;
        }
        const tabPinned = Boolean(api.isTabPinned?.(user));
        const showTabPin = Boolean(api.canPinTab?.() && (tabPinned || scope.mode === 'single'));
        const aggregateAllowed = Boolean(!tabPinned
            && businessState?.canUseAggregateBusinessScope
            && typeof api.switchScope === 'function'
            && (typeof api.allowsAggregate !== 'function' || api.allowsAggregate(api.currentPage?.()))
        );
        const selectedContexts = Array.isArray(scope.selectedContexts) && scope.selectedContexts.length
            ? scope.selectedContexts
            : [currentContext.key || current];
        const selectedSet = new Set(selectedContexts);
        const activeMode = aggregateAllowed ? (scope.mode || 'single') : 'single';
        host.dataset.businessScope = activeMode;
        const scopeLabels = {
            single: 'Один',
            multi: 'Кілька',
            all: 'Усі'
        };
        if (!aggregateAllowed) _state.businessSettingsOpen = false;
        const settingsOpen = Boolean(_state.businessSettingsOpen);
        const scopeSummary = activeMode === 'all'
            ? 'Усі бізнеси'
            : (activeMode === 'multi' ? `${selectedContexts.length} бізнеси` : 'Один бізнес');
        const readOnlyNote = scope.readOnly
            ? '<span class="sidebar-business-readonly-note">Огляд без змін</span>'
            : '';
        const modeControls = aggregateAllowed ? `
            <span class="sidebar-business-scope" role="group" aria-label="Режим бізнес-огляду" data-sidebar-business-scope="true">
                ${['single', 'multi', 'all'].map(mode => `<button type="button" class="sidebar-business-scope-btn${mode === activeMode ? ' active' : ''}" data-business-scope-mode="${mode}" aria-pressed="${mode === activeMode ? 'true' : 'false'}"${_state.businessSwitching ? ' disabled' : ''}>${scopeLabels[mode]}</button>`).join('')}
            </span>
            ${readOnlyNote}
            ${activeMode === 'multi' ? `<span class="sidebar-business-multi" role="group" aria-label="Вибрані бізнеси">
                ${options.map(ctx => `<label class="sidebar-business-multi-option">
                    <input class="sidebar-business-multi-check" type="checkbox" value="${_escAttr(ctx.key)}"${selectedSet.has(ctx.key) ? ' checked' : ''}${_state.businessSwitching ? ' disabled' : ''}>
                    <span>${_escAttr(ctx.shortLabel || ctx.label || ctx.key)}</span>
                </label>`).join('')}
            </span>` : ''}
        ` : '';
        host.innerHTML = `
            <span class="sidebar-business-control-row">
                <span class="sidebar-business-select-shell">
                    <select class="sidebar-business-select" id="sidebarBusinessContextSelect" aria-label="${_escAttr(`Поточний бізнес CRM: ${businessFullLabelFor(currentContext)}`)}" title="${_escAttr(businessFullLabelFor(currentContext))}" data-sidebar-business-switcher="true"${_state.businessSwitching ? ' disabled' : ''}>
                        ${options.map(ctx => `<option value="${_escAttr(ctx.key)}"${ctx.key === current ? ' selected' : ''} title="${_escAttr(businessFullLabelFor(ctx))}" data-full-label="${_escAttr(businessFullLabelFor(ctx))}" data-display-label="${_escAttr(businessLabelFor(ctx))}">${_escAttr(compactBusinessLabel ? businessLabelFor(ctx) : businessFullLabelFor(ctx))}</option>`).join('')}
                    </select>
                    <span class="sidebar-business-name-viewport" aria-hidden="true"><span class="sidebar-business-name-text">${_escAttr(businessFullLabelFor(currentContext))}</span></span>
                </span>
            </span>
            ${showTabPin ? `
                <button type="button" class="sidebar-business-overview-toggle${tabPinned ? ' active' : ''}" data-sidebar-business-tab-pin aria-pressed="${tabPinned}"${_state.businessSwitching ? ' disabled' : ''}>
                    Закріпити бізнес у вкладці
                </button>` : ''}
            ${aggregateAllowed ? `
                <button type="button" class="sidebar-business-overview-toggle${settingsOpen ? ' active' : ''}" data-sidebar-business-settings-toggle aria-expanded="${settingsOpen ? 'true' : 'false'}" aria-controls="sidebarBusinessSettingsPanel"${_state.businessSwitching ? ' disabled' : ''}>
                    <span>Огляд: ${_escAttr(scopeSummary)}</span><span class="sidebar-business-overview-caret" aria-hidden="true">⌄</span>
                </button>
                <span class="sidebar-business-settings-panel${settingsOpen ? ' open' : ''}" id="sidebarBusinessSettingsPanel" role="group" aria-label="Налаштування бізнес-огляду" aria-hidden="${settingsOpen ? 'false' : 'true'}"${settingsOpen ? '' : ' inert'}>
                    ${modeControls}
                </span>` : ''}`;
        const select = host.querySelector('#sidebarBusinessContextSelect');
        if (!select) return;
        host.querySelector('[data-sidebar-business-tab-pin]')?.addEventListener('click', event => {
            event.stopPropagation();
            if (!api.setTabPinned(!tabPinned, user, current)) return;
            if (!tabPinned) api.setScope(scope, { user, emit: false, updateUrl: true });
            _syncSidebarBusinessSwitcher(user);
            host.querySelector('[data-sidebar-business-tab-pin]')?.focus();
        });
        select.title = businessFullLabelFor(currentContext);
        select.setAttribute('aria-label', `Поточний бізнес CRM: ${businessFullLabelFor(currentContext)}`);
        const nameText = host.querySelector('.sidebar-business-name-text');
        const finishSwitch = () => {
            if (window.__crmBusinessNavigationPending) return true;
            const container = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
            if (container?.id) render('#' + container.id);
            if (api.hasPageBinding?.()) return false;
            setTimeout(() => window.location.reload(), 50);
            return true;
        };
        const runBusinessSwitch = async (handler, resetValue = null) => {
            if (_state.businessSwitching) return;
            _state.businessSwitching = true;
            host.dataset.switching = 'true';
            host.setAttribute('aria-busy', 'true');
            host.querySelectorAll('select, button, input').forEach(control => { control.disabled = true; });
            let reloadPending = false;
            try {
                await handler();
                reloadPending = finishSwitch();
            } catch (error) {
                console.error('[sidebar] business switch failed', error);
                if (resetValue !== null) select.value = resetValue;
                if (typeof showNotification === 'function') {
                    showNotification('Не вдалося перемкнути бізнес. Оновіть сторінку і повторіть.', 'error');
                }
            } finally {
                if (!window.__crmBusinessNavigationPending && !reloadPending) {
                    _state.businessSwitching = false;
                    _syncSidebarBusinessSwitcher(user);
                }
            }
        };
        const settingsToggle = host.querySelector('[data-sidebar-business-settings-toggle]');
        if (settingsToggle) {
            settingsToggle.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                if (_state.businessSwitching) return;
                _state.businessSettingsOpen = !_state.businessSettingsOpen;
                _syncSidebarBusinessSwitcher(user);
                requestAnimationFrame(() => host.querySelector('[data-sidebar-business-settings-toggle]')?.focus());
            });
            settingsToggle.addEventListener('keydown', event => {
                event.stopPropagation();
                if (event.key !== 'Escape' || !_state.businessSettingsOpen) return;
                event.preventDefault();
                _state.businessSettingsOpen = false;
                _syncSidebarBusinessSwitcher(user);
                requestAnimationFrame(() => host.querySelector('[data-sidebar-business-settings-toggle]')?.focus());
            });
        }
        const settingsPanel = host.querySelector('#sidebarBusinessSettingsPanel');
        if (settingsPanel) {
            settingsPanel.addEventListener('click', event => event.stopPropagation());
            settingsPanel.addEventListener('keydown', event => {
                event.stopPropagation();
                if (event.key === 'Escape') {
                    _state.businessSettingsOpen = false;
                    _syncSidebarBusinessSwitcher(user);
                    requestAnimationFrame(() => host.querySelector('[data-sidebar-business-settings-toggle]')?.focus());
                }
            });
        }
        select.addEventListener('click', event => event.stopPropagation());
        select.addEventListener('keydown', event => event.stopPropagation());
        select.addEventListener('change', async event => {
            event.stopPropagation();
            if (_state.businessSwitching) {
                event.target.value = host.dataset.activeBusiness || current;
                return;
            }
            const previous = api.current(user);
            if (event.target.value === previous) return;
            const selectedName = event.target.selectedOptions[0]?.dataset.fullLabel || event.target.selectedOptions[0]?.textContent || '';
            if (nameText) nameText.textContent = selectedName;
            select.title = selectedName;
            select.setAttribute('aria-label', `Поточний бізнес CRM: ${selectedName}`);
            await runBusinessSwitch(async () => {
                await api.switchTo(event.target.value, { user, updateUrl: true, allowAggregate: true });
            }, previous);
        });
        host.querySelectorAll('[data-business-scope-mode]').forEach(button => {
            button.addEventListener('click', async event => {
                event.preventDefault();
                event.stopPropagation();
                const mode = event.currentTarget.dataset.businessScopeMode;
                if (!mode || mode === activeMode || _state.businessSwitching) return;
                const currentKey = select.value || currentContext.key || current;
                const fallbackSecond = options.find(ctx => ctx.key !== currentKey)?.key;
                const currentSelected = selectedContexts.filter(key => options.some(ctx => ctx.key === key));
                const multiContexts = currentSelected.length >= 2
                    ? currentSelected
                    : [currentKey, fallbackSecond].filter(Boolean);
                const nextScope = mode === 'all'
                    ? { mode: 'all', activeContext: currentKey }
                    : (mode === 'multi'
                        ? { mode: 'multi', activeContext: multiContexts[0] || currentKey, selectedContexts: multiContexts }
                        : { mode: 'single', activeContext: currentKey, selectedContexts: [currentKey] });
                await runBusinessSwitch(() => api.switchScope(nextScope, {
                    user,
                    updateUrl: true,
                    allowAggregate: true,
                    navigate: mode === 'single'
                }));
            });
        });
        host.querySelectorAll('.sidebar-business-multi-check').forEach(input => {
            input.addEventListener('click', event => event.stopPropagation());
            input.addEventListener('change', async event => {
                event.stopPropagation();
                if (_state.businessSwitching) return;
                const selected = Array.from(host.querySelectorAll('.sidebar-business-multi-check:checked')).map(item => item.value);
                if (selected.length < 2) {
                    event.target.checked = true;
                    if (typeof showNotification === 'function') {
                        showNotification('Для режиму “Кілька” залиште щонайменше два бізнеси.', 'warning');
                    }
                    return;
                }
                const activeContext = selected.includes(scope.activeContext) ? scope.activeContext : selected[0];
                await runBusinessSwitch(() => api.switchScope({
                    mode: 'multi',
                    activeContext,
                    selectedContexts: selected
                }, {
                    user,
                    updateUrl: true,
                    allowAggregate: true,
                    navigate: false
                }));
            });
        });
    }

    function _bindSidebarBusinessSettingsDismiss() {
        if (_state.businessSettingsDocumentBound || typeof document === 'undefined') return;
        _state.businessSettingsDocumentBound = true;
        document.addEventListener('click', event => {
            if (!_state.businessSettingsOpen) return;
            const host = document.getElementById('sidebarBusinessContextHost');
            if (host?.contains(event.target)) return;
            _state.businessSettingsOpen = false;
            _syncSidebarBusinessSwitcher();
        }, true);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !_state.businessSettingsOpen) return;
            _state.businessSettingsOpen = false;
            _syncSidebarBusinessSwitcher();
            requestAnimationFrame(() => document.querySelector('#sidebarBusinessContextHost [data-sidebar-business-settings-toggle]')?.focus());
        });
    }

    function _formatSidebarKyivTime(date = new Date()) {
        try {
            return new Intl.DateTimeFormat('uk-UA', {
                timeZone: 'Europe/Kyiv',
                hour: '2-digit',
                minute: '2-digit'
            }).format(date);
        } catch (err) {
            return date.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
        }
    }

    function _formatSidebarKyivDate(date = new Date()) {
        try {
            const parts = new Intl.DateTimeFormat('uk-UA', {
                timeZone: 'Europe/Kyiv',
                weekday: 'short',
                day: '2-digit'
            }).formatToParts(date);
            const weekday = (parts.find(part => part.type === 'weekday')?.value || '').replace(/\.$/, '');
            const day = parts.find(part => part.type === 'day')?.value || '';
            return [weekday, day].filter(Boolean).join(', ');
        } catch (err) {
            return date.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' });
        }
    }

    function _setSidebarIdentityMetaValue(id, value, state = '') {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = value;
        const item = el.closest('.sidebar-identity-meta-item');
        if (item) item.dataset.state = state || '';
    }

    function _escHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function _updateSidebarIdentityTime() {
        const now = new Date();
        _setSidebarIdentityMetaValue('sidebarIdentityTime', _formatSidebarKyivTime(now), 'live');
        _setSidebarIdentityMetaValue('sidebarIdentityDate', _formatSidebarKyivDate(now), 'live');
    }

    async function _fetchSidebarWidget(type) {
        if (!_isAuthenticatedSidebarRuntimeReady()) throw new Error('sidebar runtime is not authenticated');
        const url = SIDEBAR_IDENTITY_WIDGETS[type];
        if (!url) throw new Error(`unknown sidebar widget ${type}`);
        const token = localStorage.getItem('pzp_token');
        const response = await fetch(url, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
        if (!response.ok) throw new Error(`sidebar widget ${type} failed`);
        const body = await response.json();
        // Widget routes answer with the standard { success, data } envelope.
        return body && body.success === true && body.data && typeof body.data === 'object' ? body.data : body;
    }

    function _normalizeSidebarCurrencyRates(source) {
        const rates = {};
        const sourceRates = source?.rates && typeof source.rates === 'object' ? source.rates : {};
        SIDEBAR_CURRENCY_CODES.forEach((code) => {
            const value = Number(sourceRates[code] ?? source?.[code.toLowerCase()]);
            if (Number.isFinite(value) && value > 0) rates[code] = value;
        });
        const names = { ...SIDEBAR_CURRENCY_NAMES };
        if (source?.names && typeof source.names === 'object') {
            SIDEBAR_CURRENCY_CODES.forEach((code) => {
                if (typeof source.names[code] === 'string' && source.names[code].trim()) names[code] = source.names[code].trim();
            });
        }
        return {
            base: source?.base || 'UAH',
            source: source?.source || 'НБУ',
            date: source?.date || '',
            stale: source?.stale === true,
            names,
            rates
        };
    }

    function _hasSidebarCurrencyRates(details) {
        return Boolean(details && details.rates && Object.keys(details.rates).length);
    }

    function _readSidebarCurrencyLocal() {
        try {
            const raw = JSON.parse(localStorage.getItem(SIDEBAR_CURRENCY_RATES_STORAGE_KEY) || 'null');
            if (!raw || !raw.savedAt || Date.now() - Number(raw.savedAt) > SIDEBAR_CURRENCY_LOCAL_MAX_AGE_MS) return null;
            const details = _normalizeSidebarCurrencyRates(raw.details);
            return _hasSidebarCurrencyRates(details) ? details : null;
        } catch {
            return null;
        }
    }

    function _writeSidebarCurrencyLocal(details) {
        try {
            localStorage.setItem(SIDEBAR_CURRENCY_RATES_STORAGE_KEY, JSON.stringify({ savedAt: Date.now(), details }));
        } catch {}
    }

    function _formatSidebarRate(value) {
        const amount = Number(value);
        if (!Number.isFinite(amount) || amount <= 0) return '';
        return amount.toFixed(2);
    }

    // One place decides what the compact button shows: loading, ok, stale or error.
    function _renderSidebarCurrencyButton() {
        const button = document.getElementById('sidebarCurrencyButton');
        if (!button) return;
        const code = _getSidebarCurrencyCode();
        const details = _state.identityMetaDetails.currency;
        const status = _state.identityMetaCurrencyStatus || 'loading';
        const rate = _hasSidebarCurrencyRates(details) ? Number(details.rates[code]) : NaN;
        const codeEl = document.getElementById('sidebarIdentityCurrencyCode');
        const valueEl = document.getElementById('sidebarIdentityCurrency');
        let state = status;
        let valueText = '';
        let label = '';
        if (Number.isFinite(rate) && rate > 0) {
            state = details.stale ? 'stale' : 'ok';
            valueText = _formatSidebarRate(rate);
            const name = details.names?.[code] || code;
            label = `Курс НБУ: ${name}, ${valueText} гривні${details.date ? ` на ${details.date}` : ''}${details.stale ? ', останні збережені дані' : ''}. Обрати валюту`;
        } else if (status === 'loading') {
            label = 'Курс валюти завантажується';
        } else {
            state = 'error';
            valueText = 'н/д';
            label = `Курс ${code} зараз недоступний. Відкрити вибір валюти й повторити`;
        }
        if (codeEl) codeEl.textContent = code;
        if (valueEl) valueEl.textContent = valueText;
        button.dataset.state = state;
        button.setAttribute('aria-label', label);
        button.setAttribute('title', label);
        if (state === 'loading') button.setAttribute('aria-busy', 'true');
        else button.removeAttribute('aria-busy');
    }

    async function _loadSidebarIdentityMeta(force = false) {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return;
        if (!_isAuthenticatedSidebarRuntimeReady()) return;
        if (!_isSidebarCurrencySignalEnabled()) return;
        const now = Date.now();
        if (_state.identityMetaLoading) return;
        if (!force && _state.identityMetaLoadedAt && now - _state.identityMetaLoadedAt < SIDEBAR_CURRENCY_REFRESH_MS) {
            _renderSidebarCurrencyButton();
            return;
        }
        _state.identityMetaLoading = true;
        if (!_hasSidebarCurrencyRates(_state.identityMetaDetails.currency)) {
            const local = _readSidebarCurrencyLocal();
            if (local) {
                _state.identityMetaDetails.currency = { ...local, stale: true };
                _state.identityMetaCurrencyStatus = 'ok';
            } else {
                _state.identityMetaCurrencyStatus = 'loading';
            }
        }
        _renderSidebarCurrencyButton();
        _refreshOpenCurrencyPanel();
        try {
            const result = await _fetchSidebarWidget('currency');
            const details = _normalizeSidebarCurrencyRates(result && !result.error ? result : null);
            if (_hasSidebarCurrencyRates(details)) {
                _state.identityMetaDetails.currency = details;
                _state.identityMetaCurrencyStatus = 'ok';
                if (!details.stale) _writeSidebarCurrencyLocal(details);
            } else if (!_hasSidebarCurrencyRates(_state.identityMetaDetails.currency)) {
                _state.identityMetaCurrencyStatus = 'error';
            }
        } catch {
            if (!_hasSidebarCurrencyRates(_state.identityMetaDetails.currency)) _state.identityMetaCurrencyStatus = 'error';
        } finally {
            _state.identityMetaLoadedAt = Date.now();
            _state.identityMetaLoading = false;
            _renderSidebarCurrencyButton();
            _refreshOpenCurrencyPanel();
        }
    }

    function _ensureSidebarIdentityMeta() {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return;
        _updateSidebarIdentityTime();
        const enabled = _isSidebarCurrencySignalEnabled();
        const meta = document.getElementById('sidebarIdentityMeta');
        if (meta) meta.hidden = !enabled;
        _bindSidebarIdentityMetaInteractions();
        if (!_state.identityMetaTimer) {
            _state.identityMetaTimer = window.setInterval(_updateSidebarIdentityTime, 30 * 1000);
        }
        if (!enabled) {
            _closeSidebarIdentityDetail({ restoreFocus: false });
            return;
        }
        _renderSidebarCurrencyButton();
        _loadSidebarIdentityMeta();
    }

    function _renderSidebarCurrencyPanel() {
        const details = _state.identityMetaDetails.currency;
        const status = _state.identityMetaCurrencyStatus || 'loading';
        const selected = _getSidebarCurrencyCode();
        const hasRates = _hasSidebarCurrencyRates(details);
        const options = SIDEBAR_CURRENCY_CODES.map((code) => {
            const rate = hasRates ? _formatSidebarRate(details.rates[code]) : '';
            const name = (details?.names || SIDEBAR_CURRENCY_NAMES)[code] || code;
            const isSelected = code === selected;
            return `<button type="button" class="sidebar-currency-option" role="option" id="sidebarCurrencyOption${code}" data-sidebar-currency-code="${code}" aria-selected="${isSelected ? 'true' : 'false'}" tabindex="${isSelected ? '0' : '-1'}">
                        <b>${_escHtml(code)}</b>
                        <span class="sidebar-currency-option-name">${_escHtml(name)}</span>
                        <span class="sidebar-currency-option-rate">${rate ? `₴${_escHtml(rate)}` : '—'}</span>
                    </button>`;
        }).join('');
        let note = '';
        if (status === 'loading' && !hasRates) {
            note = '<span class="sidebar-identity-detail-muted" role="status">Завантажуємо курси НБУ…</span>';
        } else if (!hasRates) {
            note = `<span class="sidebar-currency-error" role="alert">Курси тимчасово недоступні.</span>
                    <button type="button" class="sidebar-currency-retry" data-sidebar-currency-retry>Спробувати ще раз</button>`;
        } else {
            const dateText = details.date ? `курс на ${_escHtml(details.date)}` : 'дату курсу не вказано';
            note = `<span class="sidebar-identity-detail-muted">${_escHtml(details.source || 'НБУ')} · ${dateText}${details.stale ? ' · останні збережені дані' : ''}</span>`;
        }
        return `
            <div class="sidebar-identity-detail-head">
                <strong id="sidebarCurrencyPanelTitle">Курс валют</strong>
                <button type="button" class="sidebar-identity-detail-close" data-sidebar-detail-close aria-label="Закрити вибір валюти">×</button>
            </div>
            <div class="sidebar-identity-detail-body">
                <div class="sidebar-currency-options" role="listbox" aria-labelledby="sidebarCurrencyPanelTitle" aria-describedby="sidebarCurrencyPanelHint">
                    ${options}
                </div>
                <span class="sidebar-currency-hint" id="sidebarCurrencyPanelHint">Оберіть валюту для профілю. Вибір зберігається в цьому браузері.</span>
                ${note}
            </div>
            <a class="sidebar-identity-detail-link" href="/finance?currency=rates" data-sidebar-currency-finance>Усі курси у фінансах ›</a>`;
    }

    function _getSidebarIdentityDetailPanel() {
        const deck = document.getElementById('sidebarCommandDeck');
        if (!deck) return null;
        let panel = document.getElementById('sidebarIdentityDetailPanel');
        if (!panel) {
            panel = document.createElement('div');
            panel.id = 'sidebarIdentityDetailPanel';
            panel.className = 'sidebar-identity-detail-panel';
            panel.setAttribute('data-sidebar-stop-profile', 'true');
            panel.setAttribute('role', 'dialog');
            panel.hidden = true;
            const card = document.getElementById('sidebarIdentityCard');
            if (card && card.parentElement === deck) card.insertAdjacentElement('afterend', panel);
            else deck.appendChild(panel);
            _bindSidebarIdentityDetailPanel(panel);
        }
        return panel;
    }

    function _refreshOpenCurrencyPanel() {
        const panel = document.getElementById('sidebarIdentityDetailPanel');
        if (!panel || panel.hidden || panel.dataset.type !== 'currency') return;
        const focusedCode = document.activeElement?.closest?.('[data-sidebar-currency-code]')?.dataset.sidebarCurrencyCode || '';
        panel.innerHTML = _renderSidebarCurrencyPanel();
        if (focusedCode) panel.querySelector(`[data-sidebar-currency-code="${focusedCode}"]`)?.focus();
    }

    function _showSidebarIdentityDetail(type) {
        if (type !== 'currency') return;
        const panel = _getSidebarIdentityDetailPanel();
        if (!panel) return;
        panel.dataset.type = 'currency';
        panel.setAttribute('aria-labelledby', 'sidebarCurrencyPanelTitle');
        panel.innerHTML = _renderSidebarCurrencyPanel();
        panel.hidden = false;
        document.getElementById('sidebarCurrencyButton')?.setAttribute('aria-expanded', 'true');
        const target = panel.querySelector('.sidebar-currency-option[aria-selected="true"]') || panel.querySelector('.sidebar-currency-option');
        target?.focus();
        if (_state.identityMetaCurrencyStatus === 'error') _loadSidebarIdentityMeta(true);
    }

    function _closeSidebarIdentityDetail({ restoreFocus = true } = {}) {
        const panel = document.getElementById('sidebarIdentityDetailPanel');
        const button = document.getElementById('sidebarCurrencyButton');
        button?.setAttribute('aria-expanded', 'false');
        if (!panel || panel.hidden) return;
        panel.hidden = true;
        if (restoreFocus && button && !button.closest('[hidden]')) button.focus();
    }

    function _selectSidebarCurrency(code) {
        _setSidebarCurrencyCode(code);
        _renderSidebarCurrencyButton();
        _closeSidebarIdentityDetail();
    }

    function _bindSidebarIdentityDetailPanel(panel) {
        panel.addEventListener('click', (event) => {
            event.stopPropagation();
            if (event.target.closest('[data-sidebar-detail-close]')) {
                _closeSidebarIdentityDetail();
                return;
            }
            if (event.target.closest('[data-sidebar-currency-retry]')) {
                _loadSidebarIdentityMeta(true);
                return;
            }
            const finance = event.target.closest('[data-sidebar-currency-finance]');
            if (finance) {
                event.preventDefault();
                _closeSidebarIdentityDetail({ restoreFocus: false });
                _openFinanceCurrencyRates();
                return;
            }
            const option = event.target.closest('[data-sidebar-currency-code]');
            if (option) _selectSidebarCurrency(option.dataset.sidebarCurrencyCode);
        });
        panel.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                _closeSidebarIdentityDetail();
                return;
            }
            const option = event.target.closest('[data-sidebar-currency-code]');
            if (!option) return;
            const options = Array.from(panel.querySelectorAll('[data-sidebar-currency-code]'));
            const index = options.indexOf(option);
            let next = null;
            if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = options[(index + 1) % options.length];
            else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = options[(index - 1 + options.length) % options.length];
            else if (event.key === 'Home') next = options[0];
            else if (event.key === 'End') next = options[options.length - 1];
            if (!next) return;
            event.preventDefault();
            options.forEach(item => item.setAttribute('tabindex', item === next ? '0' : '-1'));
            next.focus();
        });
        panel.addEventListener('focusout', (event) => {
            const to = event.relatedTarget;
            if (!to || panel.contains(to) || to.id === 'sidebarCurrencyButton') return;
            _closeSidebarIdentityDetail({ restoreFocus: false });
        });
        if (!_state.identityDetailOutsideBound) {
            _state.identityDetailOutsideBound = true;
            document.addEventListener('pointerdown', (event) => {
                const current = document.getElementById('sidebarIdentityDetailPanel');
                if (!current || current.hidden) return;
                if (current.contains(event.target) || event.target.closest?.('#sidebarCurrencyButton')) return;
                _closeSidebarIdentityDetail({ restoreFocus: false });
            });
        }
    }

    function _bindSidebarIdentityMetaInteractions() {
        const button = document.getElementById('sidebarCurrencyButton');
        if (!button || button.dataset.sidebarMetaBound === 'true') return;
        button.dataset.sidebarMetaBound = 'true';
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            const panel = document.getElementById('sidebarIdentityDetailPanel');
            if (panel && !panel.hidden && panel.dataset.type === 'currency') {
                _closeSidebarIdentityDetail();
                return;
            }
            _showSidebarIdentityDetail('currency');
        });
        button.addEventListener('keydown', (event) => {
            if (event.key === 'ArrowDown') {
                event.preventDefault();
                _showSidebarIdentityDetail('currency');
            }
        });
    }

    function _openFinanceCurrencyRates() {
        const normalizedPath = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
        if (normalizedPath === '/finance') {
            try {
                const url = new URL(window.location.href);
                url.searchParams.set('currency', 'rates');
                window.history.replaceState({}, '', url.toString());
            } catch {}
            window.dispatchEvent(new CustomEvent('finance:open-currency-rates', { detail: { source: 'sidebar' } }));
            return;
        }
        window.location.href = '/finance?currency=rates';
    }

    function _setCommandDescription(widget, text) {
        if (!widget || !text) return;
        widget.removeAttribute('title');
        widget.setAttribute('aria-label', text);
    }

    function _setFocusChipOperationalState(widget, count, options = {}) {
        if (!widget) return;
        const safeCount = Math.max(0, Number(count || 0));
        const severity = options.critical ? 'critical' : (options.hot ? 'hot' : (safeCount > 0 ? 'live' : 'idle'));
        const metricTone = getMetricTone(options.kind || widget.dataset.metricKind || 'tasks', safeCount);
        widget.dataset.sidebarCount = String(safeCount);
        widget.dataset.sidebarSeverity = severity;
        widget.dataset.metricTone = metricTone;
        widget.classList.remove('is-zero', 'is-live', 'is-hot', 'is-critical');
        widget.classList.add(safeCount > 0 ? 'is-live' : 'is-zero');
        if (severity === 'hot') widget.classList.add('is-hot');
        if (severity === 'critical') widget.classList.add('is-critical');
        _updateSidebarCommandDeck();
        _syncNavStatusLabels();
    }

    function _getSidebarSummaryState() {
        if (_commandState.alertsCritical > 0) return `Критичні алерти: ${_formatSignalCount(_commandState.alertsCritical)}`;
        if (_commandState.alertsUnread > 0) return `Нові алерти: ${_formatSignalCount(_commandState.alertsUnread)}`;
        if (_commandState.tasksOverdue > 0) return `Прострочені задачі: ${_formatSignalCount(_commandState.tasksOverdue)}`;
        if (_commandState.hotLeads > 0) return `Гарячі ліди: ${_formatSignalCount(_commandState.hotLeads)}`;
        if (_commandState.tasksActive > 0) return `Задачі в роботі: ${_formatSignalCount(_commandState.tasksActive)}`;
        return 'Термінового немає';
    }

    function _getSidebarHeroTone(state = _commandState) {
        if (state.alertsCritical > 0) return 'critical';
        if (state.alertsUnread > 0 || state.tasksOverdue > 0 || state.hotLeads > 0) return 'warning';
        if (state.tasksActive > 0 || state.newLeads > 0) return 'info';
        return 'ok';
    }

    function _sidebarToneLabel(tone) {
        return {
            critical: 'КРИТИЧНО',
            warning: 'УВАГА',
            info: 'ІНФО',
            ok: 'УСЕ ОК'
        }[tone] || 'ГОТОВО';
    }

    function _updateSidebarCommandDeck() {
        const tone = _getSidebarHeroTone(_commandState);
        const deck = document.getElementById('sidebarCommandDeck');
        if (deck) deck.dataset.tone = tone;

        const healthEl = document.getElementById('sidebarIdentityHealth');
        const healthLabel = document.getElementById('sidebarIdentityHealthLabel');
        if (healthEl) healthEl.dataset.tone = tone;
        if (healthLabel) healthLabel.textContent = _sidebarToneLabel(tone);

        const summaryEl = document.getElementById('sidebarIdentitySummary');
        if (summaryEl) summaryEl.textContent = _getSidebarSummaryState();
    }

    function _ensureActiveIndicator() {
        document.getElementById('sidebarActiveIndicator')?.remove();
    }

    function _updateActiveIndicator() {
        const indicator = document.getElementById('sidebarActiveIndicator');
        if (!indicator) return;
        indicator.remove();
    }

    function _initSpotlight() {
        const sidebar = document.getElementById('sidebarNav');
        if (!sidebar || sidebar.dataset.spotlightBound === 'true') return;
        sidebar.dataset.spotlightBound = 'true';
        sidebar.addEventListener('mousemove', (event) => {
            const rect = sidebar.getBoundingClientRect();
            sidebar.style.setProperty('--sb-mx', `${event.clientX - rect.left}px`);
            sidebar.style.setProperty('--sb-my', `${event.clientY - rect.top}px`);
        });
        sidebar.addEventListener('mouseleave', () => {
            sidebar.style.setProperty('--sb-mx', '50%');
            sidebar.style.setProperty('--sb-my', '-20%');
        });
    }

    function _initRipple() {
        return;
    }

    function _initMagnetic() {
        return;
    }

    function _alertSetFromStorage(key) {
        try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); }
        catch { return new Set(); }
    }

    function _renderSidebarAlerts(data) {
        const widget = document.getElementById('focusChipAlerts');
        if (!widget) return;
        const alerts = Array.isArray(data?.alerts) ? data.alerts : [];
        const dismissed = _alertSetFromStorage('crm_alerts_dismissed');
        const read = _alertSetFromStorage('crm_alerts_read_v2');
        const active = alerts.filter(alert => !dismissed.has(alert.id));
        const unread = active.filter(alert => !read.has(alert.id));
        const count = unread.length;
        const countEl = document.getElementById('focusChipAlertsValue');
        const metaEl = document.getElementById('focusChipAlertsMeta');
        if (countEl) {
            countEl.textContent = count > 99 ? '99+' : String(count);
        }
        if (metaEl) {
            if (!active.length) metaEl.textContent = 'спокійно';
            else if (count > 0) metaEl.textContent = 'нові';
            else metaEl.textContent = 'перегл.';
        }
        const alertTitle = !active.length
            ? 'Алерти: все спокійно. Натисніть, щоб відкрити повну інформацію.'
            : `Алерти: ${count} нових, ${active.length} активних. Натисніть, щоб відкрити повну інформацію.`;
        _commandState.alertsActive = active.length;
        _commandState.alertsUnread = count;
        _commandState.alertsCritical = unread.filter(alert => alert.level === 'critical').length;
        _setCommandDescription(widget, alertTitle);
        widget.classList.toggle('has-alerts', active.length > 0);
        widget.classList.toggle('has-critical', unread.some(alert => alert.level === 'critical'));
        _setFocusChipOperationalState(widget, active.length, {
            kind: 'alerts',
            critical: unread.some(alert => alert.level === 'critical'),
            hot: count > 0
        });
    }

    function openAlerts(event) {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        if (typeof _ensureAlertElements === 'function') _ensureAlertElements();
        if (typeof toggleAlertsPanel === 'function') {
            toggleAlertsPanel(event);
            return;
        }
        window.location.href = '/dashboard';
    }

    async function _refreshTaskMiniWidget(options = {}) {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return;
        if (!_isAuthenticatedSidebarRuntimeReady()) return;
        _cancelOperationalPoll(_refreshTaskMiniWidget);
        const widget = document.getElementById('focusChipTasks');
        if (!widget) return;
        if (!_canSeeSidebarTaskSurface()) {
            widget.hidden = true;
            _commandState.tasksActive = 0;
            _commandState.tasksCompleted = 0;
            _commandState.tasksOverdue = 0;
            _syncFocusDeckAccess();
            return;
        }
        widget.hidden = false;
        const token = localStorage.getItem('pzp_token');
        if (!token) return;
        void _ensureTaskEntryScope();
        _syncTaskEntryAnchors();
        const entryHref = _taskEntryHref('/tasks?view=my');
        if (widget.getAttribute('href') !== entryHref) widget.setAttribute('href', entryHref);
        const myDayTarget = _taskEntryScope() === 'member';
        if (window.location?.pathname === '/profile' || window.location?.pathname === '/profile.html') {
            // «Мій день» loads the same data itself: poll only until the first read,
            // afterwards refresh on crm:tasks-updated (force) to keep the load low.
            if (options.force !== true && _state.taskWidgetLoaded) {
                _scheduleOperationalPoll(_refreshTaskMiniWidget);
                return;
            }
        }
        const requestScope = _sidebarRequestScopeKey('task-widget');
        const readSeq = ++_state.taskWidgetSeq;
        const isCurrentRead = () => requestScope === _sidebarRequestScopeKey('task-widget')
            && readSeq === _state.taskWidgetSeq
            && !document.body?.classList.contains('page-exiting');
        try {
            const authHeaders = typeof getAuthHeaders === 'function'
                ? getAuthHeaders(false)
                : { 'Authorization': 'Bearer ' + token };
            const scopedApiUrl = window.CrmBusinessContext?.apiUrl || (url => url);
            const cabinetUrl = scopedApiUrl('/api/tasks/my-cabinet');
            const cabinet = await _coalesceSidebarRequest('task-cabinet', cabinetUrl, () => fetch(cabinetUrl, {
                headers: authHeaders, keepalive: true
            }).then(r => r.ok ? r.json() : null), options);
            if (!isCurrentRead()) return;
            let completedCount = 0;
            let activeCount = 0;
            let overdueCount = 0;
            if (cabinet?.success) {
                const quick = _sidebarTaskQuickCountsFromCabinet(cabinet);
                completedCount = quick.completed;
                activeCount = quick.open;
                overdueCount = quick.overdue;
            } else {
                const rows = await fetch(scopedApiUrl('/api/tasks?limit=200'), {
                    headers: authHeaders, keepalive: true
                }).then(r => r.ok ? r.json() : []).catch(() => []);
                if (!isCurrentRead()) return;
                const user = _getCurrentSidebarUser();
                const userId = Number(user?.id || user?.userId || 0);
                const tokens = new Set([user?.username, user?.name].map(v => String(v || '').trim()).filter(Boolean));
                const mine = Array.isArray(rows) ? rows.filter(task => {
                    const ownerId = Number(task.owner_user_id || task.ownerUserId || 0);
                    if (userId && ownerId && userId === ownerId) return true;
                    if (ownerId) return false;
                    return tokens.has(String(task.assigned_to || task.assignedTo || '').trim()) || tokens.has(String(task.owner || '').trim());
                }) : [];
                const today = _sidebarKyivToday();
                const openMine = mine.filter(_isSidebarTaskOpen);
                completedCount = mine.filter(task => _isSidebarTaskCompletedToday(task, today)).length;
                activeCount = openMine.length;
                overdueCount = openMine.filter(task => task.deadline && new Date(task.deadline) < new Date()).length;
            }
            const doneEl = document.getElementById('focusChipTasksDoneValue');
            const countEl = document.getElementById('focusChipTasksValue');
            const metaEl = document.getElementById('focusChipTasksMeta');
            if (doneEl) doneEl.textContent = _formatTaskWidgetCount(completedCount);
            if (countEl) countEl.textContent = _formatTaskWidgetCount(activeCount);
            if (metaEl) {
                const parts = ['відкриті'];
                if (overdueCount > 0) parts.push(`${overdueCount} простр.`);
                metaEl.textContent = parts.join(' · ');
            }
            const openHint = myDayTarget ? 'відкрити «Мій день»' : 'відкрити всі задачі';
            const taskTitle = overdueCount > 0
                ? `Задачі: ${completedCount} виконано сьогодні, ${activeCount} відкритих задач у поточному бізнес-контексті, ${overdueCount} прострочені. Натисніть, щоб ${openHint}.`
                : `Задачі: ${completedCount} виконано сьогодні, ${activeCount} відкритих задач у поточному бізнес-контексті. Натисніть, щоб ${openHint}.`;
            _state.taskWidgetLoaded = true;
            _commandState.tasksActive = activeCount;
            _commandState.tasksCompleted = completedCount;
            _commandState.tasksOverdue = overdueCount;
            _setCommandDescription(widget, taskTitle);
            widget.classList.toggle('has-overdue', overdueCount > 0);
            _setFocusChipOperationalState(widget, activeCount, { kind: 'tasks', critical: overdueCount > 0 });
        } catch {}
        if (isCurrentRead()) _scheduleOperationalPoll(_refreshTaskMiniWidget);
    }

    function _sidebarLeadNoun(count, capitalized = false) {
        const safe = Math.max(0, Math.floor(Number(count) || 0));
        const mod10 = safe % 10;
        const mod100 = safe % 100;
        let noun = 'лідів';
        if (mod10 === 1 && mod100 !== 11) noun = 'лід';
        else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) noun = 'ліди';
        return capitalized ? noun.charAt(0).toUpperCase() + noun.slice(1) : noun;
    }

    function _renderFunnelWidgetUnavailable(widget) {
        const countEl = document.getElementById('focusChipFunnelValue');
        const metaEl = document.getElementById('focusChipFunnelMeta');
        const labelEl = document.getElementById('focusChipFunnelLabel');
        if (countEl) countEl.textContent = '—';
        if (labelEl) labelEl.textContent = 'Ліди';
        if (metaEl) metaEl.textContent = 'немає даних';
        _setCommandDescription(widget, 'Воронка: не вдалося оновити лічильник лідів. Натисніть, щоб відкрити повну воронку.');
        widget.classList.remove('has-action', 'has-new');
        widget.href = '/sales-funnel';
    }

    async function _refreshFunnelWidget(options = {}) {
        if (!_isAuthenticatedSidebarRuntimeReady()) return;
        _cancelOperationalPoll(_refreshFunnelWidget);
        const widget = document.getElementById('focusChipFunnel');
        if (!widget) return;
        const user = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(user);
        const canSeeFunnel = role ? hasAccess({ access: 'leads' }, role) : true;
        widget.hidden = !canSeeFunnel;
        _syncFocusDeckAccess(canSeeFunnel);
        if (!canSeeFunnel) return;

        const token = localStorage.getItem('pzp_token');
        if (!token) return;
        try {
            const liveCounters = await _fetchBusinessLiveCounters(_sidebarAuthHeaders(token), options);
            if (!liveCounters) {
                _renderFunnelWidgetUnavailable(widget);
                _scheduleOperationalPoll(_refreshFunnelWidget);
                return;
            }
            const scope = _businessLiveCounterScope(liveCounters || {});
            const scopeLabel = _businessScopeCounterLabel(scope);
            const leadCounters = _businessLiveCounterBucket(liveCounters).leads || {};
            const actionCount = _toSidebarCounterValue(leadCounters.hot);
            const newCount = _toSidebarCounterValue(leadCounters.new);
            const displayCount = actionCount > 0 ? actionCount : newCount;
            const countEl = document.getElementById('focusChipFunnelValue');
            const metaEl = document.getElementById('focusChipFunnelMeta');
            const labelEl = document.getElementById('focusChipFunnelLabel');

            if (countEl) countEl.textContent = displayCount > 99 ? '99+' : String(displayCount);
            if (labelEl) labelEl.textContent = _sidebarLeadNoun(displayCount, true);
            if (metaEl) {
                if (actionCount > 0) {
                    metaEl.textContent = newCount > 0
                        ? `дії · ${newCount} нов.`
                        : 'дії';
                } else if (newCount > 0) {
                    metaEl.textContent = 'нові';
                } else {
                    metaEl.textContent = 'без нових';
                }
            }
            const funnelTitle = actionCount > 0
                ? `Воронка: чекають дії — ${actionCount}, нових — ${newCount}. Натисніть, щоб відкрити повну воронку.`
                : `Воронка: нових лідів — ${newCount}. Натисніть, щоб відкрити повну воронку.`;
            _commandState.hotLeads = actionCount;
            _commandState.newLeads = newCount;
            _setCommandDescription(widget, `${funnelTitle} ${scopeLabel}.`);
            widget.classList.toggle('has-action', actionCount > 0);
            widget.classList.toggle('has-new', actionCount === 0 && newCount > 0);
            _setFocusChipOperationalState(widget, displayCount, { kind: 'leads', hot: actionCount > 0 });
            widget.href = '/sales-funnel';
        } catch {}
        _scheduleOperationalPoll(_refreshFunnelWidget);
    }

    function _getCurrentSidebarUser() {
        let user = typeof AppState !== 'undefined' ? AppState.currentUser : null;
        if (user) return user;
        try {
            const saved = localStorage.getItem('pzp_current_user');
            return saved ? JSON.parse(saved) : null;
        } catch {
            return null;
        }
    }

    function _mergeVerifiedSidebarUser(user) {
        if (!user || typeof user !== 'object') return user;

        const sameIdentity = (left, right) => {
            const leftId = left?.id === undefined || left?.id === null ? '' : String(left.id);
            const rightId = right?.id === undefined || right?.id === null ? '' : String(right.id);
            if (leftId && rightId) return leftId === rightId;
            const leftUsername = String(left?.username || '').trim().toLowerCase();
            const rightUsername = String(right?.username || '').trim().toLowerCase();
            return Boolean(leftUsername && rightUsername && leftUsername === rightUsername);
        };
        const authorizationFingerprint = candidate => {
            const normalizeList = (...values) => Array.from(new Set(values
                .flatMap(value => Array.isArray(value) ? value : [])
                .map(value => String(value || '').trim().toLowerCase())
                .filter(Boolean)))
                .sort();
            const primaryRole = String(candidate?.role || '').trim().toLowerCase();
            return JSON.stringify({
                primaryRole,
                roles: normalizeList([primaryRole], candidate?.roles, candidate?.extraRoles, candidate?.extra_roles),
                pageAllowlist: normalizeList(candidate?.pageAllowlist, candidate?.page_allowlist),
                pageDenylist: normalizeList(candidate?.pageDenylist, candidate?.page_denylist),
                actionAllowlist: normalizeList(candidate?.actionAllowlist, candidate?.action_allowlist),
                actionDenylist: normalizeList(candidate?.actionDenylist, candidate?.action_denylist),
                businessContexts: normalizeList(candidate?.businessContexts, candidate?.business_contexts),
                defaultBusinessContext: String(candidate?.defaultBusinessContext || candidate?.default_business_context || '').trim().toLowerCase(),
                qaCreatorLeaseId: String(candidate?.qaCreatorLeaseId || candidate?.qa_creator_lease_id || '')
            });
        };

        let cachedUser = null;
        try {
            const saved = localStorage.getItem('pzp_current_user');
            cachedUser = saved ? JSON.parse(saved) : null;
        } catch {}

        const runtimeUser = typeof AppState !== 'undefined' && AppState.currentUser
            ? AppState.currentUser
            : null;
        const runtimeIdentityChanged = runtimeUser && !sameIdentity(runtimeUser, user);
        const cachedIdentityChanged = cachedUser && !sameIdentity(cachedUser, user);
        if (runtimeIdentityChanged || cachedIdentityChanged) {
            if (typeof setApiAuthSessionFailure === 'function') {
                setApiAuthSessionFailure('transient', { stage: 'sidebar', reason: 'session-changed' });
            }
            return null;
        }
        const baselineUser = runtimeUser && typeof runtimeUser === 'object'
            ? runtimeUser
            : cachedUser;
        const preserveRuntimeState = Boolean(baselineUser)
            && authorizationFingerprint(baselineUser) === authorizationFingerprint(user);
        const target = preserveRuntimeState && runtimeUser
            ? runtimeUser
            : (preserveRuntimeState ? { ...(baselineUser || {}), ...user } : { ...user });
        const hydratedPermissions = (typeof AppState !== 'undefined' && AppState.authPermissions)
            || runtimeUser?.permissions
            || cachedUser?.permissions
            || null;

        Object.assign(target, user);
        if (preserveRuntimeState && hydratedPermissions) target.permissions = hydratedPermissions;
        else if (!Object.prototype.hasOwnProperty.call(user, 'permissions')) delete target.permissions;
        if (!preserveRuntimeState && typeof clearRuntimePermissionCatalog === 'function') {
            clearRuntimePermissionCatalog(target);
        }
        if (!preserveRuntimeState && typeof setPermissionLifecycle === 'function') {
            setPermissionLifecycle('loading');
        }
        if (typeof AppState !== 'undefined') {
            if (!preserveRuntimeState) AppState.authPermissions = null;
            AppState.currentUser = target;
        }
        try {
            if (typeof window === 'undefined' || !window.CrmBusinessContext?.isTabPinned?.(target)) {
                localStorage.setItem('pzp_current_user', JSON.stringify(target));
            }
        } catch {}
        return target;
    }

    function _getSidebarPrimaryRole(user) {
        const roles = Array.isArray(user?.roles) ? user.roles : [];
        return String(user?.role || user?.account_role || user?.accountRole || roles[0] || '').trim();
    }

    function _getSidebarActiveRole(user = _getCurrentSidebarUser()) {
        try {
            const previewRole = window.RolePreview?.getEffectiveRole?.();
            if (previewRole) return String(previewRole || '').trim();
            const runtimeRole = typeof getUserRole === 'function' ? String(getUserRole() || '').trim() : '';
            return runtimeRole || _getSidebarPrimaryRole(user);
        } catch {
            return _getSidebarPrimaryRole(user);
        }
    }

    function _canSeeSidebarTaskSurface(user = _getCurrentSidebarUser()) {
        const role = _getSidebarActiveRole(user);
        const taskItem = { href: '/tasks', access: 'tasks' };
        return (role ? hasAccess(taskItem, role) : true) && _businessAllowsSidebarItem(taskItem, user);
    }

    function _syncFocusDeckAccess(forceFunnelAccess = null) {
        const deck = document.getElementById('sidebarFocusDeck');
        const tasks = document.getElementById('focusChipTasks');
        const funnel = document.getElementById('focusChipFunnel');
        if (!deck || !tasks || !funnel) return;
        const user = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(user);
        const leadItem = { href: '/sales-funnel', access: 'leads' };
        const canSeeTasks = _canSeeSidebarTaskSurface(user);
        const canSeeFunnel = forceFunnelAccess === null
            ? ((role ? hasAccess(leadItem, role) : true) && _businessAllowsSidebarItem(leadItem, user))
            : !!forceFunnelAccess;
        tasks.hidden = !canSeeTasks;
        funnel.hidden = !canSeeFunnel;
        deck.classList.toggle('has-tasks', canSeeTasks);
        deck.classList.toggle('has-funnel', canSeeFunnel);
        deck.dataset.visibleCount = String(1 + (canSeeTasks ? 1 : 0) + (canSeeFunnel ? 1 : 0));
    }

    // Pages ship only the brand and the empty navigation; everything else in the shell is built here.
    function _ensureSidebarShell() {
        const header = document.getElementById('sidebarHeader');
        if (!header) return;
        if (!document.getElementById('sidebarUserCard')) {
            header.insertAdjacentHTML('beforeend', `<div class="sidebar-user-card" id="sidebarUserCard">
  <div class="sidebar-user-avatar" id="sidebarUserAvatar">?</div>
  <div class="sidebar-user-info">
    <div class="sidebar-user-name" id="sidebarUserName"></div>
    <div class="sidebar-user-role" id="sidebarUserRole"></div>
  </div>
  <div class="sidebar-user-status online" id="sidebarUserStatus" role="img" aria-label="Онлайн">●</div>
</div>`);
        }
        if (!document.getElementById('sidebarDayContext')) {
            header.insertAdjacentHTML('beforeend', '<div class="sidebar-day-context" id="sidebarDayContext" style="display:none"></div>');
        }
    }
    if (typeof document !== 'undefined' && document.getElementById) _ensureSidebarShell();

    function initUserCard({ commandDeckCurrent = false } = {}) {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return;
        let user = _getCurrentSidebarUser();
        if (!user) return;
        const avatarEl = document.getElementById('sidebarUserAvatar');
        const compactAvatarEl = document.getElementById('sidebarCompactAvatar');
        const nameEl = document.getElementById('sidebarUserName');
        const roleEl = document.getElementById('sidebarUserRole');
        const cardEl = document.getElementById('sidebarUserCard');
        _paintUserAvatar(avatarEl, user);
        _paintUserAvatar(compactAvatarEl, user);
        if (nameEl) nameEl.textContent = user.name || user.username || '';
        if (roleEl) roleEl.textContent = _sidebarRoleLine(user);
        _bindProfileEntry(cardEl);
        _bindProfileEntry(nameEl);
        if (!commandDeckCurrent) {
            _hydrateCommandDeckUser();
            _syncFocusDeckAccess();
            _updateSidebarCommandDeck();
        }
        if (!_state.roleRenderApplied && Object.keys(_getGroupState()).length === 0) {
            _state.roleRenderApplied = true;
            const links = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
            if (links?.id) render('#' + links.id);
        }
        window.dispatchEvent(new CustomEvent('sidebar:user-ready'));
    }

    function _sidebarAvatarFallback(user) {
        const label = user?.name || user?.username || '?';
        const initial = label.trim().charAt(0).toUpperCase() || '?';
        const roleColors = {
            creator: '#f59e0b',
            director: '#6366f1',
            vice_director: '#8b5cf6',
            senior_manager: '#0ea5e9',
            manager: '#10b981',
            admin: '#06b6d4',
            hr: '#ec4899',
            accountant: '#22c55e',
            art_director: '#a855f7',
            marketer: '#f97316'
        };
        const colors = ['#6366f1','#8b5cf6','#06b6d4','#10b981','#f59e0b','#ef4444'];
        return {
            label: initial,
            background: user?.avatar_color || user?.avatarColor || roleColors[user?.role] || colors[(user?.id || 0) % colors.length]
        };
    }

    function _fitSidebarAvatarImage(img) {
        img.style.width = '100%';
        img.style.height = '100%';
        img.style.objectFit = 'cover';
        img.style.display = 'block';
    }

    function _paintUserAvatar(el, user) {
        if (!el || !user) return;
        const photo = user.avatar_url || user.avatarUrl || user.photo_url || user.photoUrl || user.image_url || user.imageUrl;
        const emoji = user.avatar_emoji || user.avatarEmoji;
        const fallback = _sidebarAvatarFallback(user);
        if (photo) {
            el.classList.add('has-photo');
            const img = document.createElement('img');
            img.src = photo;
            img.alt = '';
            img.loading = 'lazy';
            img.decoding = 'async';
            _fitSidebarAvatarImage(img);
            img.addEventListener('error', () => {
                el.classList.remove('has-photo');
                el.textContent = fallback.label;
                el.style.background = fallback.background;
            }, { once: true });
            el.replaceChildren(img);
            el.style.background = 'transparent';
            return;
        }
        el.classList.remove('has-photo');
        if (emoji) {
            el.textContent = emoji;
            el.style.background = user.avatar_color || user.avatarColor || '#f59e0b';
            return;
        }
        el.textContent = fallback.label;
        el.style.background = fallback.background;
    }

    function _bindProfileEntry(el) {
        if (!el || el.dataset.sidebarProfileBound === 'true') return;
        el.dataset.sidebarProfileBound = 'true';
        el.setAttribute('role', 'link');
        el.setAttribute('tabindex', '0');
        el.setAttribute('title', 'Відкрити профіль');
        const go = () => { window.location.href = '/profile'; };
        el.addEventListener('click', (e) => {
            if (e.target.closest('[data-sidebar-stop-profile="true"]')) return;
            e.preventDefault();
            go();
        });
        el.addEventListener('keydown', (e) => {
            if (e.target.closest('[data-sidebar-stop-profile="true"]')) return;
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                go();
            }
        });
    }

    function _escAttr(value) {
        return String(value || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    }

    function _ensureSidebarCollapseButton(sidebar) {
        if (!sidebar) return null;
        let btn = document.getElementById('sidebarCollapseBtn');
        if (btn) {
            btn.remove();
        }
        sidebar.classList.remove('collapsed');
        document.body.classList.remove('sidebar-is-collapsed');
        try { localStorage.removeItem('pzp_sidebar_collapsed'); } catch {}
        return null;
    }

    function _syncSidebarCollapseButton(sidebar) {
        const root = sidebar || document.getElementById('sidebarNav');
        const btn = document.getElementById('sidebarCollapseBtn');
        if (!root) return;
        const collapsed = root.classList.contains('collapsed');
        document.body.classList.toggle('sidebar-is-collapsed', collapsed);
        if (!btn) return;
        const icon = btn.querySelector('.collapse-icon');
        const text = btn.querySelector('.collapse-text');
        if (icon) icon.textContent = collapsed ? '›' : '‹';
        if (text) text.textContent = collapsed ? 'Розгорнути' : 'Згорнути';
        btn.setAttribute('aria-label', collapsed ? 'Розгорнути меню' : 'Згорнути меню');
        btn.setAttribute('title', collapsed ? 'Розгорнути меню' : 'Згорнути меню');
        btn.setAttribute('aria-pressed', collapsed ? 'true' : 'false');
    }

    function _notifyGlobalTaskTimerShellChanged() {
        try {
            if (window.GlobalTaskTimer && typeof window.GlobalTaskTimer.mount === 'function') {
                window.GlobalTaskTimer.mount();
            }
        } catch {}
        try {
            window.dispatchEvent(new CustomEvent('crm:sidebar-shell-changed'));
        } catch {}
    }

    function _setSidebarCollapsed(nextCollapsed, persist = true) {
        const sidebar = document.getElementById('sidebarNav');
        if (!sidebar) return;
        sidebar.classList.remove('collapsed');
        if (persist) {
            try { localStorage.removeItem('pzp_sidebar_collapsed'); } catch {}
        }
        _syncSidebarCollapseButton(sidebar);
        _syncSidebarBusinessSwitcher();
        _queueActiveIndicatorUpdate();
        _notifyGlobalTaskTimerShellChanged();
    }

    function _renderSidebarMiniLink(item, currentPath, currentHash, options = {}) {
        const isActive = _isSidebarItemActive(item, currentPath, currentHash);
        const onclickAttr = item.action
            ? ` onclick="event.preventDefault();if(typeof ${item.action}==='function')${item.action}();"`
            : '';
        const badgeType = _badgeTypeFor(item);
        const kind = options.kind || 'route';
        const meta = _railMetaForItem(item);
        const cue = options.cue || _railRouteCue(item);
        const itemHref = _sidebarNavigationHrefForBusinessItem(item);
        const shortLabel = _railShortLabel(item);
        const kindLabel = _railKindLabel(kind);
        return `<a href="${_escAttr(itemHref)}" class="sidebar-mini-link sidebar-mini-link--${_escAttr(kind)}${isActive ? ' active' : ''}" aria-label="${_escAttr(item.label)}"${isActive ? ' aria-current="page"' : ''}${onclickAttr}
            data-sidebar-rail-item
            data-sidebar-rail-kind="${_escAttr(kind)}"
            data-sidebar-rail-title="${_escAttr(item.label)}"
            data-sidebar-rail-meta="${_escAttr(meta)}"
            data-sidebar-rail-cue="${_escAttr(cue)}">
            <span class="sidebar-mini-current" aria-hidden="true"></span>
            ${_renderIcon(item.icon, 'sidebar-mini-icon')}
            <span class="sidebar-mini-label">${_escHtml(shortLabel)}</span>
            <span class="sidebar-mini-hint" aria-hidden="true">${_escHtml(kindLabel)}</span>
            ${badgeType ? `${_badgeMarkup(badgeType, 'sidebar-mini-badge')}` : ''}
        </a>`;
    }

    function _renderSidebarRailSection(kind, label, body) {
        if (!body) return '';
        return `<div class="sidebar-rail-section sidebar-rail-section--${_escAttr(kind)}" role="group" aria-label="${_escAttr(label)}">
            <span class="sidebar-rail-section-title" aria-hidden="true">${_escHtml(label)}</span>
            ${body}
        </div>`;
    }

    function _renderSidebarRailFlyoutButton(groups) {
        if (!groups.length) return '';
        const total = groups.reduce((sum, group) => sum + group.children.length, 0);
        const active = groups.some(group => group.active);
        return `<button type="button" class="sidebar-mini-link sidebar-mini-link--flyout${active ? ' active' : ''}" aria-label="Інші розділи CRM" aria-haspopup="menu" aria-expanded="false"
            data-sidebar-rail-flyout
            data-sidebar-rail-title="Розділи CRM"
            data-sidebar-rail-meta="${_escAttr(`${total} сторінок за вашим доступом`)}"
            data-sidebar-rail-cue="Продажі / продукт / команда / система">
            <span class="sidebar-mini-current" aria-hidden="true"></span>
            ${_renderIcon('system', 'sidebar-mini-icon')}
            <span class="sidebar-mini-label">Меню</span>
            <span class="sidebar-mini-count" aria-hidden="true">${_escHtml(String(total))}</span>
        </button>`;
    }

    function _ensureSidebarMiniRail(role, currentPath, currentHash, extraItems, scopeKey) {
        const sidebar = document.getElementById('sidebarNav');
        if (!sidebar) return;
        let rail = document.getElementById('sidebarMiniRail');
        if (!rail) {
            rail = document.createElement('nav');
            rail.id = 'sidebarMiniRail';
            rail.className = 'sidebar-mini-rail';
            rail.setAttribute('aria-label', 'Згорнуте меню сторінок');
        }
        const model = _buildUtilityRailModel(role, currentPath, currentHash, extraItems);
        const favorites = model.favorites.map(item => _renderSidebarMiniLink(item, currentPath, currentHash, { kind: 'favorite', cue: 'Обране' })).join('');
        const primary = model.primary.map(item => _renderSidebarMiniLink(item, currentPath, currentHash, { kind: 'primary' })).join('');
        const utility = _renderSidebarRailFlyoutButton(model.groups);
        renderSidebarMarkup(rail, [
            _renderSidebarRailSection('favorites', 'Обране', favorites),
            _renderSidebarRailSection('primary', 'Основні маршрути', primary),
            _renderSidebarRailSection('utility', 'Контекстні розділи', utility)
        ].join(''), scopeKey);
        const anchor = document.getElementById('sidebarCommandDeck') || sidebar.querySelector('.sidebar-links');
        if (anchor && rail.parentElement !== sidebar) sidebar.insertBefore(rail, anchor);
        else if (!rail.parentElement) sidebar.appendChild(rail);
        _initCollapsedRailInteractions(sidebar);
    }

    function _ensureDashboardShortcut(role, currentPath, user) {
        const item = _railPrimaryItems(role, user).find(entry => entry.href === '/dashboard');
        const header = document.querySelector('.header .header-content');
        let shortcut = document.getElementById('crmDashboardShortcut');
        if (!user || !role || !item || !header) {
            shortcut?.remove();
            return;
        }
        if (!shortcut) {
            shortcut = document.createElement('a');
            shortcut.id = 'crmDashboardShortcut';
            shortcut.className = 'crm-dashboard-shortcut';
            shortcut.setAttribute('aria-label', 'Відкрити дашборд');
            shortcut.title = 'Відкрити дашборд';
            shortcut.innerHTML = `${_renderIcon(item.icon)}<span>Дашборд</span>`;
        }
        if (shortcut.parentElement !== header) header.appendChild(shortcut);
        shortcut.href = _sidebarNavigationHrefForBusinessItem(item, user);
        if (currentPath === '/dashboard') shortcut.setAttribute('aria-current', 'page');
        else shortcut.removeAttribute('aria-current');
    }

    // ═══ TOGGLE SIDEBAR (mobile/desktop) ══════════════════════════
    function initToggle() {
        const toggle = document.getElementById('sidebarToggle');
        const sidebar = document.getElementById('sidebarNav');
        const overlay = document.getElementById('sidebarOverlay');
        const collapseBtn = _ensureSidebarCollapseButton(sidebar);
        _ensureCompactProfileAvatar(sidebar);
        if (sidebar) sidebar.dataset.sidebarStateOwner = 'aurora';
        if (sidebar) {
            _setSidebarCollapsed(localStorage.getItem('pzp_sidebar_collapsed') === 'true', false);
        }
        const isMobileSidebar = () => document.body.classList.contains('timeline-phone-layout')
            || document.body.classList.contains('staff-schedule-compact')
            || document.body.classList.contains('chat-phone-layout')
            || (window.matchMedia ? window.matchMedia('(max-width: 768px)').matches : window.innerWidth <= 768);
        const background = new Set();
        const setBackgroundInert = () => {
            for (let branch = sidebar; branch && branch !== document.body; branch = branch.parentElement) {
                for (const sibling of branch.parentElement.children) {
                    if (sibling === branch || sibling === overlay || sibling.inert || sibling.hidden
                        || ['SCRIPT', 'STYLE', 'LINK'].includes(sibling.tagName)) continue;
                    sibling.inert = true;
                    background.add(sibling);
                }
            }
        };
        const setMobileSidebarOpen = (open) => {
            if (!sidebar) return;
            const nextOpen = Boolean(open) && isMobileSidebar();
            const wasOpen = sidebar.classList.contains('open');
            sidebar.inert = isMobileSidebar() && !nextOpen;
            if (wasOpen === nextOpen) return;
            let closeButton = sidebar.querySelector('#sidebarMobileClose');
            if (nextOpen && !closeButton) {
                closeButton = document.createElement('button');
                closeButton.type = 'button';
                closeButton.id = 'sidebarMobileClose';
                closeButton.className = 'sidebar-mobile-close';
                closeButton.setAttribute('aria-label', 'Закрити меню');
                const icon = document.createElement('span');
                icon.className = 'sidebar-mobile-close-icon';
                icon.setAttribute('aria-hidden', 'true');
                closeButton.appendChild(icon);
                const brand = sidebar.querySelector('.sidebar-brand');
                if (brand) brand.appendChild(closeButton);
                else sidebar.prepend(closeButton);
            }
            if (nextOpen) {
                if (sidebar.dataset.sidebarMobileRestoreCollapsed === undefined) {
                    sidebar.dataset.sidebarMobileRestoreCollapsed = sidebar.classList.contains('collapsed') ? 'true' : 'false';
                }
                sidebar.classList.remove('collapsed');
            } else if (sidebar.dataset.sidebarMobileRestoreCollapsed !== undefined) {
                delete sidebar.dataset.sidebarMobileRestoreCollapsed;
                sidebar.classList.remove('collapsed');
            }
            sidebar.classList.toggle('open', nextOpen);
            if (overlay) {
                overlay.classList.toggle('hidden', !nextOpen);
                overlay.setAttribute('aria-hidden', nextOpen ? 'false' : 'true');
            }
            if (toggle) toggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
            document.body.classList.toggle('sidebar-mobile-open', nextOpen);
            if (nextOpen) {
                const originalRole = sidebar.getAttribute('role');
                const originalLabel = sidebar.getAttribute('aria-label');
                sidebar.dataset.sidebarDrawerRole = originalRole || '';
                sidebar.dataset.sidebarDrawerLabel = originalLabel || '';
                sidebar.setAttribute('role', 'dialog');
                sidebar.setAttribute('aria-label', 'Навігація CRM');
                sidebar.setAttribute('aria-modal', 'true');
                closeButton.hidden = false;
                setBackgroundInert();
                if (typeof openModal === 'function') {
                    openModal(sidebar, toggle, {
                        show() {},
                        hide() {},
                        initialFocus: closeButton,
                        onRequestClose: () => setMobileSidebarOpen(false)
                    });
                }
                closeButton.focus({ preventScroll: true });
            } else {
                for (const element of background) element.inert = false;
                background.clear();
                sidebar.removeAttribute('aria-modal');
                const { sidebarDrawerRole, sidebarDrawerLabel } = sidebar.dataset;
                if (sidebarDrawerRole) sidebar.setAttribute('role', sidebarDrawerRole);
                else sidebar.removeAttribute('role');
                if (sidebarDrawerLabel) sidebar.setAttribute('aria-label', sidebarDrawerLabel);
                else sidebar.removeAttribute('aria-label');
                delete sidebar.dataset.sidebarDrawerRole;
                delete sidebar.dataset.sidebarDrawerLabel;
                if (closeButton) closeButton.hidden = true;
                if (typeof closeModal === 'function') closeModal(sidebar, { force: true, hide() {} });
                toggle?.focus({ preventScroll: true });
            }
        };
        if (collapseBtn && sidebar && collapseBtn.dataset.sidebarCollapseBound !== 'true') {
            collapseBtn.dataset.sidebarCollapseOwner = 'aurora';
            collapseBtn.dataset.sidebarCollapseBound = 'true';
            collapseBtn.addEventListener('click', () => {
                _setSidebarCollapsed(!sidebar.classList.contains('collapsed'));
            });
        } else if (collapseBtn) {
            collapseBtn.dataset.sidebarCollapseOwner = 'aurora';
        }
        if (toggle && sidebar) {
            toggle.dataset.sidebarToggleOwner = 'aurora';
            toggle.setAttribute('aria-controls', 'sidebarNav');
            toggle.setAttribute('aria-expanded', sidebar.classList.contains('open') ? 'true' : 'false');
        }
        if (toggle && sidebar && toggle.dataset.sidebarToggleBound !== 'true') {
            toggle.dataset.sidebarToggleBound = 'true';
            const toggleMobileSidebar = (event) => {
                event?.preventDefault?.();
                event?.stopPropagation?.();
                setMobileSidebarOpen(!sidebar.classList.contains('open'));
            };
            // Opening on pointerup changes the hit target before Android's
            // native click: that click can hit the new overlay and close again.
            toggle.addEventListener('click', toggleMobileSidebar);
        }
        if (overlay && sidebar && overlay.dataset.sidebarOverlayBound !== 'true') {
            overlay.dataset.sidebarOverlayBound = 'true';
            overlay.setAttribute('aria-hidden', overlay.classList.contains('hidden') ? 'true' : 'false');
            const closeMobileSidebar = (event) => {
                if (!sidebar.classList.contains('open')) return;
                event?.preventDefault?.();
                event?.stopPropagation?.();
                setMobileSidebarOpen(false);
            };
            overlay.addEventListener('click', closeMobileSidebar);
        }
        if (sidebar && sidebar.dataset.sidebarMobileStateBound !== 'true') {
            sidebar.dataset.sidebarMobileStateBound = 'true';
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape' && sidebar.classList.contains('open')) {
                    setMobileSidebarOpen(false);
                }
            });
            window.addEventListener('resize', () => {
                setMobileSidebarOpen(isMobileSidebar() && sidebar.classList.contains('open'));
            });
        }
        if (sidebar && !sidebar.classList.contains('open')) sidebar.inert = isMobileSidebar();
        if (sidebar && sidebar.dataset.sidebarTimelineLauncherBound !== 'true') {
            sidebar.dataset.sidebarTimelineLauncherBound = 'true';
            sidebar.addEventListener('click', _handleSidebarTimelineModeClick);
            sidebar.addEventListener('keydown', _handleSidebarTimelineModeKeydown);
        }
        if (sidebar && sidebar.dataset.sidebarLinkBound !== 'true') {
            sidebar.dataset.sidebarLinkBound = 'true';
            sidebar.addEventListener('click', (e) => {
                if (e.target.closest('#sidebarMobileClose')) {
                    setMobileSidebarOpen(false);
                    return;
                }
                const link = e.target.closest('.nav-link, .sidebar-quick-nav-link, .focus-chip, .sidebar-primary-action, .sidebar-design-extra-link, .sidebar-mini-link, [data-sidebar-rail-item], [data-sidebar-timeline-mode]');
                if (!link) return;
                if (isMobileSidebar()) setMobileSidebarOpen(false);
            });
        }
        // Desktop collapsed state remains owned by the shared shell controls.
    }

    function _ensureCompactProfileAvatar(sidebar) {
        if (!sidebar || document.getElementById('sidebarCompactProfile')) return;
        const brand = sidebar.querySelector('.sidebar-brand');
        if (!brand) return;
        const link = document.createElement('a');
        link.id = 'sidebarCompactProfile';
        link.className = 'sidebar-compact-profile';
        link.href = '/profile';
        link.title = 'Відкрити профіль';
        link.innerHTML = '<span class="sidebar-user-avatar" id="sidebarCompactAvatar">?</span>';
        brand.appendChild(link);
    }

    function checkPageAccess() {
        const currentPath = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
        if (typeof canAccessPage === 'function' && !canAccessPage(currentPath)) {
            window.location.href = '/';
        }
    }

    function init(containerSelector, { deferInitialRender = false } = {}) {
        document.body.classList.add('shell-baseline');
        _ensureSidebarShell();
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) {
            void _ensureSidebarBusinessProfile();
            _bindShellLifecycleRecovery();
            return;
        }
        _ensureCollapsedGroupsBaseline();
        if (deferInitialRender) _state.deferredInitialRenderSelector = containerSelector || '#sidebarNav .sidebar-links';
        else render(containerSelector);
        void _ensureSidebarBusinessProfile();
        initToggle();
        _initPageTransitions();
        _bindShellLifecycleRecovery();
        // Fill user card immediately + keep retrying until avatar shows real initial
        if (!_state.userRetryStarted) {
            _state.userRetryStarted = true;
            _retryUserCard();
        } else {
            initUserCard();
        }
    }

    // ─── Page transition animations ────────────────────────────────
    function _initPageTransitions() {
        if (!_state.scrollRestored) {
            _state.scrollRestored = true;
            try {
                Object.keys(sessionStorage).forEach((key) => {
                    if (key.startsWith('sidebar_scroll_')) sessionStorage.removeItem(key);
                });
            } catch {}
            const sidebar = document.getElementById('sidebarNav');
            if (sidebar) {
                sidebar.scrollTop = 0;
            }
        }
        if (_state.transitionsBound) return;
        _state.transitionsBound = true;

        document.addEventListener('click', (e) => {
            const link = e.target.closest('.sidebar-links .nav-link[href]');
            if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            if (!link || link.getAttribute('onclick')) return;
            const href = link.getAttribute('href');
            if (!href || href.startsWith('#')) return;

            // Same-page hash navigation (e.g. /designs#catalogs while on /designs)
            const hrefBase = href.split('#')[0];
            const hrefHash = href.includes('#') ? href.split('#')[1] : '';
            const currentBase = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
            if (hrefBase === currentBase) {
                if (hrefHash) {
                    e.preventDefault();
                    window.location.hash = '#' + hrefHash;
                    // Update active states in sidebar
                    const container = link.closest('.sidebar-links');
                    if (container) {
                        container.querySelectorAll('.nav-link').forEach(l => {
                            const lHref = l.getAttribute('href') || '';
                            const lBase = lHref.split('#')[0];
                            const lHash = lHref.includes('#') ? lHref.split('#')[1] : '';
                            if (lBase === hrefBase) {
                                l.classList.toggle('active', lHash === hrefHash);
                            }
                        });
                        _queueActiveIndicatorUpdate();
                    }
                    return;
                }
                // Same path, no hash — already on page, do nothing
                if (!window.location.hash) return;
                // Had hash, clicking base link — clear hash and reload to reset tab
                e.preventDefault();
                window.location.hash = '';
                window.location.reload();
                return;
            }

            e.preventDefault();
            _recordRedirectDiagnostic('navigation-click', {
                stage: 'sidebar-click',
                targetRoute: href
            });
            const sidebar = document.getElementById('sidebarNav');
            if (sidebar) sidebar.scrollTop = 0;
            document.body.classList.add('shell-baseline', 'page-exiting');
            document.body.classList.remove('shell-ready');
            document.body.setAttribute('aria-busy', 'true');
            _recordRedirectDiagnostic('navigation-transition', {
                stage: 'page-exiting',
                targetRoute: href
            });
            let navigationStarted = false;
            const attempt = ++_state.navigationAttempt;
            clearTimeout(_state.navigationRecoveryTimer);
            _state.navigationRecoveryTimer = setTimeout(() => {
                if (attempt !== _state.navigationAttempt) return;
                _state.navigationRecoveryTimer = null;
                // A cancelled/204 navigation may leave this document alive
                // without pageshow or visibilitychange. Restore only its
                // already authenticated, visible shell; never retry a request.
                _restoreShellAfterPageLifecycle({ type: 'navigation-watchdog', targetRoute: href });
            }, SHELL_NAVIGATION_RECOVERY_MS);
            const navigate = () => {
                if (navigationStarted || attempt !== _state.navigationAttempt) return;
                navigationStarted = true;
                window.location.assign(href);
            };
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(navigate);
                setTimeout(navigate, 120);
            } else {
                navigate();
            }
        });
    }

    async function _retryUserCard() {
        initUserCard();
        const avatarEl = document.getElementById('sidebarUserAvatar');
        const stillDefault = !avatarEl || avatarEl.textContent.trim() === '?';
        if (!stillDefault) return; // Already showing real initial

        // Try polling AppState/localStorage a few times (page JS may set it async)
        if (!_retryUserCard._attempt) _retryUserCard._attempt = 0;
        _retryUserCard._attempt++;
        const delays = [100, 300, 600, 1000, 2000];
        if (_retryUserCard._attempt <= delays.length) {
            setTimeout(_retryUserCard, delays[_retryUserCard._attempt - 1]);
            return;
        }

        // Last resort: use the canonical stale-response-safe session verifier.
        try {
            if (typeof apiVerifyToken !== 'function') return;
            const user = await apiVerifyToken();
            if (user && user.name) {
                const mergedUser = _mergeVerifiedSidebarUser(user);
                if (!mergedUser) return;
                if (typeof hydrateBusinessOperatingProfile === 'function') {
                    await hydrateBusinessOperatingProfile(mergedUser);
                }
                if (typeof hydrateActionPermissions === 'function') {
                    const permissions = await hydrateActionPermissions(mergedUser);
                    if (!permissions) return;
                }
                window.WorkingRole?.hydrate?.();
                initUserCard();
            }
        } catch {}
    }

    document.addEventListener('visibilitychange', _resumeOperationalPolls);
    window.addEventListener('pageshow', _resumeOperationalPolls);
    window.addEventListener('roleSwitched', (event) => {
        if (event.detail?.shellApplied) return;
        const c = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
        if (c) render('#' + c.id);
    });
    window.addEventListener('rolePreviewChanged', (event) => {
        if (event.detail?.shellApplied) return;
        const c = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
        if (c) render('#' + c.id);
        initUserCard();
    });
    window.addEventListener('crm:alerts-updated', (event) => {
        _renderSidebarAlerts({ alerts: event.detail?.alerts || [] });
    });
    window.addEventListener('crm:tasks-updated', () => {
        _refreshTaskMiniWidget({ force: true });
    });
    window.addEventListener('crm:authenticated-runtime-ready', () => {
        void _ensureSidebarBusinessProfile();
        _refreshSidebarOperationalWidgets();
        _queueSidebarTimelineScopeRefresh();
        void _loadSidebarIdentityMeta(true);
        initUserCard();
        _notifyGlobalTaskTimerShellChanged();
    });
    window.addEventListener('crmBusinessContextChanged', () => {
        const c = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
        if (c?.id) render('#' + c.id, { refreshOperational: false, refreshTimelineSummary: false });
        initUserCard();
        _refreshSidebarOperationalWidgets();
        _queueSidebarTimelineScopeRefresh();
    });
    window.addEventListener('crmBusinessContextHydrated', () => {
        _state.businessSwitching = false;
        const c = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
        if (c?.id) render('#' + c.id, { refreshOperational: false, refreshTimelineSummary: false });
        initUserCard();
        _refreshSidebarOperationalWidgets();
        _queueSidebarTimelineScopeRefresh();
    });
    window.addEventListener('crmBusinessProfileChanged', () => {
        const c = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
        if (c?.id) render('#' + c.id, { refreshTimelineSummary: false });
        initUserCard({ commandDeckCurrent: Boolean(c?.id) });
        _queueSidebarTimelineScopeRefresh();
    });
    window.addEventListener('timeline:view-changed', event => {
        _syncSidebarTimelineLauncherState(event?.detail?.view || '');
    });
    window.addEventListener('timeline:schedule-view-mode-changed', () => {
        const expectedViewMode = _sidebarTimelineCurrentViewMode();
        if (_state.timelineSummaryCurrent?.viewMode !== expectedViewMode) _refreshSidebarTimelineSummary({ force: true });
    });
    window.addEventListener('timeline:summary-changed', _handleTimelineSummaryChanged);
    window.addEventListener('ws:booking', event => {
        if (_sidebarTimelineIsTimelineSurface()) return;
        const payload = event.detail?.payload || {};
        const date = _sidebarTimelineCurrentDate();
        const dates = [payload.date, payload.oldDate, payload.newDate, payload.booking?.date].filter(Boolean);
        if (dates.length && !dates.some(value => _sidebarDateKey(value) === date)) return;
        _refreshSidebarTimelineSummary({ clearCache: true, force: true });
    });

    // ─── Sidebar action helpers ──────────────────────────────────
    // On timeline (index.html) — open modal directly
    // On other pages — redirect to / with ?open= parameter
    window.sidebarOpenAfisha = function() {
        window.location.href = '/afisha';
    };
    window.sidebarOpenCertificates = function() {
        if (typeof openCertificatesPanel === 'function') {
            openCertificatesPanel();
        } else {
            window.location.href = '/certificates';
        }
    };
    window.sidebarOpenSettings = function() {
        if (typeof showSettings === 'function') {
            showSettings();
        } else if (window.canOpenOrganizationSettings?.(_getCurrentSidebarUser())) {
            void openOrganizationSettings();
        } else {
            window.location.href = '/?open=settings';
        }
    };

    return {
        init,
        render,
        initToggle,
        checkPageAccess,
        toggleGroup,
        openAlerts,
        async initialAlertData() {
            const scope = _sidebarRequestScopeKey('alerts');
            const data = await _fetchSidebarAlerts(_sidebarAuthHeaders());
            if (scope !== _sidebarRequestScopeKey('alerts')) throw new Error('Alert scope changed');
            return data;
        },
        refreshTaskMiniWidget: _refreshTaskMiniWidget,
        initUserCard,
        pendingBusinessProfile: () => _state.businessProfileHydrationPromise,
        markShellReady: _markShellReady,
        clearShellReady: _clearShellReady,
        mobileItems() {
            const user = _getCurrentSidebarUser();
            const role = _getSidebarActiveRole(user);
            const context = window.CrmBusinessContext?.current?.(user);
            if (!user || !role) return [];
            const links = new Map();
            for (const item of NAV_ITEMS) {
                if (!item.href?.startsWith('/') || item.quickAccessOnly || item.action
                    || !hasAccess(item, role) || !_businessAllowsSidebarItem(item, user, context)
                    || !_isNavItemVisible(item, user, role) || !_sidebarItemHasAvailableTimelineMode(item, user)) continue;
                const href = _sidebarNavigationHrefForBusinessItem(item, user);
                if (href && !links.has(href)) links.set(href, { href, key: item.href, label: item.label });
            }
            return [...links.values()];
        },
        NAV_ITEMS,
        INTERNAL_SHORTCUT_ITEMS,
        HR_TEAM_BUCKET_VISIBILITY,
        HR_TEAM_BUCKET_VISIBILITY_MANAGERS,
        hasAccess,
        taskEntryHref: _taskEntryHref,
        taskEntryScope: _taskEntryScope,
        isTaskManagerPermissions: _isTaskManagerPermissions,
        allowsBusinessNavigation: _businessAllowsSidebarItem,
        canSeeHrTeamBucket: _canSeeHrTeamBucket,
        canManageHrTeamBucketVisibility: _canManageHrTeamBucketVisibility,
        getMetricTone,
        SIDEBAR_COMPONENTS
    };
})();

// The mobile app entry belongs to the menu, so every page with the menu offers it.
if (typeof document !== 'undefined' && typeof window !== 'undefined' && document.currentScript?.src) {
    const assetVersion = new URL(document.currentScript.src).search;
    const mobileScript = document.createElement('script');
    mobileScript.src = '/js/mobile-navigation.js' + assetVersion;
    const mobileStyle = document.createElement('link');
    mobileStyle.rel = 'stylesheet';
    mobileStyle.href = '/css/mobile-navigation.css' + assetVersion;
    document.head.append(mobileStyle, mobileScript);
}
