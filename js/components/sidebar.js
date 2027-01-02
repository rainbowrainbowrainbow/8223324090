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
        userRetryStarted: false,
        operationalPolls: new Map(),
        requestCache: new Map(),
        roleRenderApplied: false,
        businessSwitching: false,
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
        taskWidgetLoaded: false,
        favoritesEditing: false,
        popDismissBound: false,
        mobileMenuOpener: null,
        setMobileMenuOpen: null,
        menuTop: null,
        menuHeight: 0,
        menuTouched: false,
        openGroup: null, // the group pressed on this page, '' when it was closed
        activeRow: { exact: '', near: '' },
        navItems: new Map(),
        menuPreview: null,
        menuConfirmed: false,
        previewDrawn: false,
        countsWaiting: false,
        backStep: { depth: 0, href: '', carry: null, leaving: false, unwinding: false, timer: null, guard: null, bound: false }
    };
    const MENU_SCROLL_KEY = 'pzp_sidebar_scroll';
    const LAST_MENU_KEY = 'pzp_sidebar_last_menu';
    const MENU_SETTLE_MS = 4000;
    const SHELL_PREVIEW_MAX_MS = 8000;
    const GROUP_STATE_VERSION = 'seven-groups-v1';
    const GROUP_OPEN_MS = 200; // .sbn-group-items opens in .18s
    const MENU_REVEAL_GAP = 12;
    const EXTRA_MENU_HREFS = ['/', '/staff', '/chat', '/certificates'];
    const EXTRA_MENU_STORAGE_KEY = 'eg_sidebar_extra_menu_items_v3';
    const PRODUCTIVITY_MENU_STORAGE_KEY = 'eg_sidebar_productivity_menu_items_v1';
    const FAVORITES_MERGED_STORAGE_KEY = 'eg_sidebar_favorites_productivity_merged_v1';
    const MY_DAY_FAVORITE_HREF = '/profile?tab=myday';
    const TABBAR_PAGES = [[MY_DAY_FAVORITE_HREF, 'Мій день'], ['/tasks', 'Задачі'], ['/staff', 'Графік'], ['/chat', 'Чат']];
    const REQUIRED_WORK_HREFS = new Set(['/tasks', '/staff', '/chat', '/afisha', '/training']);
    const PRODUCTIVITY_QUICK_ITEMS = Object.freeze([
        { href: MY_DAY_FAVORITE_HREF, icon: 'sun', label: 'Мій день', description: 'сьогодні' },
        { href: '/tasks?view=my', icon: 'task', label: 'Мої задачі', description: 'повний список', access: 'tasks', businessModule: 'tasks', visible: _isTaskCenterEntryVisible },
        { href: '/tasks?view=today', icon: 'calendar', label: 'Задачі: сьогодні', description: 'план на день', access: 'tasks', businessModule: 'tasks', visible: _isTaskCenterEntryVisible },
        { href: '/tasks?view=waiting', icon: 'alert', label: 'Задачі: очікують', description: 'завислі задачі', access: 'tasks', businessModule: 'tasks', visible: _isTaskCenterEntryVisible }
    ]);
    // A longer list stops being a shortcut. Lists that were longer before keep their pages.
    const FAVORITES_LIMIT = 7;
    // Outside the kitchen only these start with the queue; a default layout, not access.
    const QUEUE_STARTING_ROLES = ['manager'];
    const KITCHEN_ROLES = ['head_chef', 'cook', 'head_pastry', 'pastry_chef'];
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
    const COMMAND_DEFAULT_STATE = {
        tasksActive: 0,
        tasksOverdue: 0,
        alertsActive: 0,
        alertsUnread: 0,
        alertsCritical: 0,
        hotLeads: 0,
        newLeads: 0,
        omniNeedsReply: 0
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
        UserSummaryCard: 'sbn-profile',
        MetricChip: 'sbn-counter',
        QuickAccess: 'sbn-favorites',
        SidebarSection: 'sbn-group',
        SidebarItem: 'sbn-row'
    });

    // ═══ NAV_ITEMS ════════════════════════════════════════════════
    const NAV_ITEMS = [
        { type: 'group', key: 'today', label: 'Сьогодні', icon: '🏠', priority: 1 },
        { href: '/tasks',        icon: '✅', label: 'Центр задач', access: 'tasks',          group: 'today', statusKey: 'tasks', visible: _isTaskCenterEntryVisible },
        { href: '/chat',         icon: '💬', label: 'Чат',           access: 'chat',           group: 'today', statusKey: 'chat' },
        { href: '/staff',        icon: '🗓️', label: 'Графік',        access: 'schedule_daily', group: 'today' },
        { href: '/',             icon: '📅', label: 'Таймлайн', access: 'timeline',       group: 'today' },
        { href: '/dashboard',    icon: '🏠', label: 'Дашборд',       access: 'all',            group: 'today' },
        { href: '/agents',       icon: '🤖', label: 'Агенти',        access: '/agents',        group: 'today', visible: _isAgentsEntryVisible },
        { href: '/?educationSchedule=today', icon: '🎓', label: 'Заняття', access: 'timeline', group: 'today', educationWorkspace: true, pageAccess: '/' },
        { href: '/maysternya-doli', icon: '◇', label: 'Таймлайн МД', access: 'maysternya_doli', group: 'today' },

        { type: 'group', key: 'sales', label: 'Клієнти й продажі', icon: '🔥', priority: 2 },
        { href: '/sales-funnel', icon: '🔥', label: 'Ліди',          access: 'leads',          group: 'sales', statusKey: 'leads' },
        { href: '/omni',         icon: '✉', label: 'Комунікації',    access: 'omni',           group: 'sales', statusKey: 'omni' },
        { href: '/omni#accounts', icon: '🔌', label: 'Підключення чатів', access: 'omni', group: 'sales', businessModule: 'omni', tabOf: '/omni' },
        { href: '/customers',    icon: '👥', label: 'Клієнти',       access: 'customers',      group: 'sales' },
        { href: '/certificates', icon: '🎫', label: 'Сертифікати',   access: 'certificates',   group: 'sales' },
        { href: '/promos', icon: '🏷️', label: 'Промокоди', access: 'promos', group: 'sales', pageAccess: '/promos', capabilityActions: ['promos.report'] },
        { href: '/certificates/new', icon: '🎫', label: 'Видати сертифікат або абонемент', access: 'certificates', group: 'sales', quickAccessOnly: true },
        { href: '/certificates/batch', icon: '📦', label: 'Пакет сертифікатів на одноразовий вхід', access: 'certificates', group: 'sales', quickAccessOnly: true },

        { type: 'group', key: 'money', label: 'Гроші', icon: 'finance', priority: 3 },
        { href: '/cashier-payments', icon: 'finance', label: '\u041e\u043f\u043b\u0430\u0442\u0430 \u0442\u0430 \u0447\u0435\u043a', access: '/cashier-payments', group: 'money', businessModule: 'center' },
        { href: '/accounting-deposits', icon: 'finance', label: 'Перевірка завдатків', access: 'accounting_deposits', group: 'money' },
        { href: '/finance',      icon: '📊', label: 'Фінанси та аналітика', access: 'finance', group: 'money' },
        { href: '/reports',      icon: '📋', label: 'Фінзвіти команди', access: 'reports',        group: 'money' },

        { type: 'group', key: 'product', label: 'Продукти й склад', icon: '📦', priority: 4 },
        { href: '/programs',     icon: '🧩', label: 'Продукти',       access: 'programs',       group: 'product' },
        { href: '/programs#kitchen-cakes', icon: '🎂', label: 'Торти', access: 'programs',       group: 'product', tabOf: '/programs' },
        { href: '/programs#kitchen-menu', icon: '🍽️', label: 'Меню страв', access: 'programs',       group: 'product', tabOf: '/programs' },
        { href: '/programs#catalogs', icon: '📚', label: 'Каталоги продуктів', access: 'programs', group: 'product', tabOf: '/programs' },
        { href: '/center?tab=tickets', icon: '🎟️', label: 'Квитки', access: 'center', group: 'product', pageAccess: '/center' },
        { href: '/warehouse',    icon: '📦', label: 'Склад',         access: 'warehouse',      group: 'product' },
        { href: '/kitchen-queue', icon: '🍽️', label: 'Черга видачі', access: '/kitchen-queue', group: 'product' },

        { type: 'group', key: 'creative', label: 'Творчість', icon: '🎨', priority: 5 },
        { href: '/afisha',       icon: '🎭', label: 'Афіша',         access: 'afisha',         group: 'creative' },
        { href: '/art',          icon: '🎨', label: 'Арт',           access: 'art',            group: 'creative' },
        { href: '/designs',      icon: '🖼️', label: 'Дизайн-борд',   access: 'art',            group: 'creative' },
        { href: '/content',      icon: '📱', label: 'Контент',       access: 'content',        group: 'creative' },
        { href: '/sound#projects',      icon: '🎬', label: 'Звук',   access: 'sound',          group: 'creative' },
        { href: '/sound#library',       icon: '🎵', label: 'Бібліотека звуку', access: 'sound', group: 'creative', tabOf: '/sound#projects' },
        { href: '/sound#announcements', icon: '📢', label: 'Оголошення', access: 'sound',      group: 'creative', tabOf: '/sound#projects' },
        { href: '/graduation',   icon: '🎓', label: 'Випускний',     access: 'graduation',     group: 'creative' },
        { href: '/hermes-studio', icon: 'ai', label: 'Hermes Studio', access: 'hermes_studio', group: 'creative' },

        { type: 'group', key: 'team', label: 'Команда', icon: '🤝', priority: 6 },
        { href: '/hr',           icon: '🤝', label: 'Пульс компанії', access: 'hr_page',        group: 'team', capabilityActions: ['hr.today.view', 'hr.schedule.view', 'hr.reports.view'], description: 'сьогодні, звіти', activeHashes: ['today', 'schedule', 'reports'] },
        { href: '/hr#team',      icon: '👥', label: 'Працівники',       access: 'hr_page',        group: 'team', pageAccess: '/hr', capabilityActions: ['hr.staff.view'], description: 'робітники, стажери, резерв, чорний список, звільнені', activeHashes: ['team', 'workers', 'interns', 'reserve', 'blacklist', 'dismissed'] },
        { href: '/hr#structure', icon: 'center', label: 'Структура', access: 'hr_page',        group: 'team', pageAccess: '/hr', capabilityActions: ['hr.staff.view', 'manage_accounts'], description: 'структура, професії, чек-листи, акаунти', activeHashes: ['structure', 'professions', 'checklists', 'accounts'] },
        { href: '/hr#payroll',   icon: '📊', label: 'ЗП та KPI',     access: 'hr_page',        group: 'team', pageAccess: '/hr', capabilityActions: ['hr.payroll.view'], description: 'зарплата, ЗРС, KPI', activeHashes: ['payroll', 'salary', 'zrs', 'kpi', 'profiles'] },
        { href: '/hr#other',     icon: '🧭', label: 'Вакансії',     access: 'hr_page',        group: 'team', pageAccess: '/hr', capabilityActions: ['hr.staff.view'], description: 'вакансії, відгуки, співбесіди, шаблони', activeHashes: ['other', 'vacancies'] },
        { href: '/training',     icon: '🎓', label: 'Навчання',      access: 'training',       group: 'team', description: 'матеріали, тести, онбординг', activeHashes: ['materials', 'tests', 'progress', 'leaderboard', 'onboarding'] },
        { href: '/checkin',      icon: '📸', label: 'Check-in',      access: 'hr_page',        group: 'team' },

        { type: 'group', key: 'system', label: 'Система', icon: '⚙️', priority: 7 },
        { href: '/center',       icon: '🎛️', label: 'Центр керування', access: 'center',       group: 'system' },
        { href: '#settings',     icon: '⚙️', label: 'Налаштування організації', access: 'settings',       group: 'system',
          action: 'sidebarOpenSettings', isHashLink: true },
        { href: '/timeline-settings', icon: '📅', label: 'Налаштування таймлайну', access: 'settings', group: 'system' },
        { href: '/guardian-ops', icon: '🛡️', label: 'Guardian Ops',  access: 'guardian_ops',   group: 'system' },
        { href: '/demo',         icon: '🎬', label: 'Demo',          access: 'demo',           group: 'system' },
        { href: '/game',         icon: '🎮', label: 'Гра',           access: 'all',            group: 'system' },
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
            group: 'creative',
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
        // Shared by pages that link to the Task Center.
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

    // «Агенти» appears once the server says that agents are on for this person or that the person may turn them on.
    // Until then the menu is the same as before. js/agent-delegate.js reads the same answer, so a tab asks once per five minutes.
    const AGENTS_STATUS_STORAGE_KEY = 'eg_agent_work_status_v1';
    const AGENTS_STATUS_MS = 5 * 60 * 1000;

    function _agentsStatusOwner(user = _getCurrentSidebarUser()) {
        return `${user?.id ?? ''}:${window.CrmBusinessContext?.current?.(user) || ''}`;
    }

    function _savedAgentsStatus() {
        try {
            const saved = JSON.parse(sessionStorage.getItem(AGENTS_STATUS_STORAGE_KEY) || 'null');
            return saved?.owner === _agentsStatusOwner() ? saved : null;
        } catch {
            return null;
        }
    }

    function _isAgentsEntryVisible() {
        const status = _savedAgentsStatus()?.status;
        return status?.enabled === true || status?.canSwitch === true;
    }

    async function _ensureAgentsEntry({ fresh = false } = {}) {
        if (!_isAuthenticatedSidebarRuntimeReady() || !hasAccess({ href: '/agents' }, _getSidebarActiveRole())) return;
        const saved = _savedAgentsStatus();
        const owner = _agentsStatusOwner();
        if (_state.agentsStatusOwner === owner || (!fresh && saved && Date.now() - saved.at < AGENTS_STATUS_MS)) return;
        _state.agentsStatusOwner = owner;
        const before = _isAgentsEntryVisible();
        try {
            const response = await fetch(_sidebarScopedApiUrl('/api/agent-work/v1/status'), { headers: _sidebarAuthHeaders() });
            const status = response.ok ? await response.json() : null;
            if (!status || owner !== _agentsStatusOwner()) return;
            sessionStorage.setItem(AGENTS_STATUS_STORAGE_KEY, JSON.stringify({ owner, at: Date.now(),
                status: { enabled: status.enabled === true, canSwitch: status.canSwitch === true, halted: status.halted === true, hasAgents: status.hasAgents === true } }));
        } catch {} finally { _state.agentsStatusOwner = null; }
        if (before === _isAgentsEntryVisible()) return;
        const container = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
        if (container?.id) render('#' + container.id, { refreshOperational: false, refreshTimelineSummary: false });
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
        moon: '<path d="M17 3a8 8 0 1 0 4 12 7 7 0 0 1-4-12z"/>',

    };

    function _iconKey(icon) {
        const raw = String(icon || 'crm');
        return ICON_ALIASES[raw] || raw;
    }

    function _renderIcon(icon, className = 'sbn-icon') {
        const key = _iconKey(icon);
        const safeKey = ICON_DRAWINGS[key] ? key : 'crm';
        return `<span class="${className} eg-icon eg-icon--${safeKey}" aria-hidden="true"><svg class="eg-icon-svg" viewBox="0 0 24 24" focusable="false">${ICON_DRAWINGS[safeKey]}</svg></span>`;
    }

    // Drawings that belong to the column itself, not to a page.
    const FAVORITES_STORAGE_PREFIX = 'eg_sidebar_favorites_v4';
    const FAVORITES_PUSH_DELAY_MS = 400;
    const FAVORITES_SYNC_INTERVAL_MS = 60 * 1000;
    const TILES_STORAGE_PREFIX = 'eg_sidebar_tiles_v1';
    const POSITION_STORAGE_PREFIX = 'eg_sidebar_position_v1';
    // Counters above the menu. Each one is off until the person switches it on in the profile.
    const SIDEBAR_TILES = [
        { key: 'tasks', id: 'focusChipTasks', label: 'Мої задачі', hint: 'Скільки ваших задач відкрито' },
        { key: 'overdue', id: 'focusChipOverdue', label: 'Прострочені', hint: 'Скільки ваших задач прострочено' },
        { key: 'alerts', id: 'focusChipAlerts', label: 'Сповіщення', hint: 'Те саме число, що й на дзвіночку' },
        { key: 'leads', id: 'focusChipFunnel', label: 'Ліди', hint: 'Ліди всієї команди, на які варто відповісти' }
    ];
    const RAIL_STORAGE_KEY = 'eg_sidebar_rail_v1';
    const ASSET_VERSION = typeof document !== 'undefined' && document.currentScript?.src
        ? new URL(document.currentScript.src).search : '';
    const GLYPHS = {
        search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
        chevron: '<path d="M9 6l6 6-6 6"/>',
        bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z"/><path d="M10 20.5h4"/>',
        fold: '<path d="M4 5h16v14H4z"/><path d="M9 5v14"/><path d="M16 9.5L13.5 12l2.5 2.5"/>',
        moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>',
        exit: '<path d="M10 4H5v16h5"/><path d="M14 8l4 4-4 4"/><path d="M18 12H9"/>',
        building: '<path d="M5 20V5h9v15"/><path d="M14 10h5v10"/><path d="M8 8.5h3M8 12h3M8 15.5h3M3 20h18"/>',
        user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
        route: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.5"/>',
        phone: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 17.5h2"/>',
        sliders: '<path d="M4 8h9M17 8h3M4 16h3M11 16h9"/><circle cx="15" cy="8" r="2"/><circle cx="9" cy="16" r="2"/>',
        star: '<path d="M12 4l2.4 5 5.6.7-4.1 3.8 1.1 5.5-5-2.8-5 2.8 1.1-5.5L4 9.7 9.6 9z"/>',
        pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
        menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
        plus: '<path d="M12 5v14M5 12h14"/>',
        close: '<path d="M6 6l12 12M18 6L6 18"/>'
    };

    function _glyph(name, className = 'sbn-icon') {
        return `<span class="${className}" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false">${GLYPHS[name] || ''}</svg></span>`;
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

    // The first of these groups that has pages is open until a person opens another one.
    function getRolePreferredGroups(role) {
        const map = {
            creator: ['today', 'sales'],
            director: ['today', 'sales'],
            vice_director: ['today', 'sales'],
            manager: ['today', 'sales'],
            senior_manager: ['today', 'sales'],
            admin: ['today', 'team'],
            hr: ['team'],
            accountant: ['money'],
            marketer: ['sales', 'creative'],
            art_director: ['creative'],
            instructor: ['today', 'team'],
            senior_instructor: ['today', 'team'],
            security: ['today', 'system'],
            reception: ['today', 'sales'],
            it_specialist: ['today', 'system']
        };
        return map[String(role || '').trim()] || ['today'];
    }

    // One group is open at a time, so one choice is kept: the group that was pressed last.
    function _saveGroupState(key, open) {
        _state.openGroup = open ? key : '';
        try {
            localStorage.setItem('pzp_sidebar_groups', JSON.stringify({ [key]: open }));
        } catch {}
    }
    // A press on this page wins, then the group of the current page, then the saved choice.
    function _pickOpenGroup(groups, role, activeRow) {
        const listed = groups.filter(group => group.items.length);
        const has = key => listed.some(group => group.key === key);
        if (_state.openGroup === '' || has(_state.openGroup)) return _state.openGroup;
        const active = listed.find(group => _groupHasActive(group.items, activeRow));
        if (active) return active.key;
        const saved = Object.entries(_getGroupState());
        const opened = saved.find(([key, open]) => open && has(key));
        if (opened) return opened[0];
        if (saved.length && saved.every(([, open]) => !open)) return '';
        return getRolePreferredGroups(role).find(has) || '';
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
            .map(_toExtraMenuItem);
    }

    function _toExtraMenuItem(item) {
        return {
            ...item,
            id: `crm_${_normalizeExtraHref(item.href).replace(/[^a-z0-9]+/gi, '_')}`,
            href: _normalizeExtraHref(item.href),
            description: item.statusKey ? '' : item.description || _getExtraGroupLabel(item.group),
            custom: true
        };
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

    // Cakes are a tab of the products page; the kitchen still opens them in one tap.
    function _kitchenFavoriteHrefs(role) {
        if (KITCHEN_ROLES.includes(role)) return ['/kitchen-queue', '/programs#kitchen-cakes'];
        return QUEUE_STARTING_ROLES.includes(role) ? ['/kitchen-queue'] : [];
    }

    // Daily pages, then the pages of the role; the rest only fills the free places.
    function _getStandardFavorites(role, selectable) {
        const hrefs = [MY_DAY_FAVORITE_HREF, '/tasks', '/staff', ..._kitchenFavoriteHrefs(role), '/chat',
            ..._getRoleQuickAccessHrefs(role), '/afisha', '/training'];
        return _orderStartingFavorites([...new Set(hrefs)], selectable).slice(0, FAVORITES_LIMIT);
    }

    // The first list starts with the page people work in all day.
    function _orderStartingFavorites(hrefs, selectable) {
        const byHref = new Map(selectable.map(item => [item.href, item]));
        const selected = hrefs.map(href => byHref.get(href)).filter(item => item && !item.hidden);
        const first = selected.concat(selectable).find(item => item.educationWorkspace)
            || selected.find(item => _isSidebarTimelineItem(item));
        return first ? [first, ...selected.filter(item => item !== first)] : selected;
    }

    function _getStartingFavorites(role, selectable) {
        if (_useRoleQuickAccessDefaults()) return _getStandardFavorites(role, selectable);
        _mergeLegacyProductivityFavorites(_getRoleQuickAccessHrefs(role));
        if (!_hasSavedExtraMenuSelection()) return _getStandardFavorites(role, selectable);
        // Working sections remain discoverable after importing older favorites.
        // Availability still comes from the effective page and business policy.
        const required = [MY_DAY_FAVORITE_HREF, '/tasks', '/staff', ..._kitchenFavoriteHrefs(role), '/chat', '/afisha', '/training'];
        return _orderStartingFavorites([...new Set([...required, ..._getSavedExtraMenuHrefs()])], selectable);
    }

    // Browser copy of the favorites: one list per person and business.
    function _favoritesKey() {
        const user = _getCurrentSidebarUser();
        const userId = Number(user?.id || user?.userId || 0);
        const business = window.CrmBusinessContext?.current?.(user) || 'default';
        return userId ? `${FAVORITES_STORAGE_PREFIX}:${userId}:${business}` : '';
    }

    function _readFavoritesRecord() {
        const key = _favoritesKey();
        if (!key) return null;
        try {
            return JSON.parse(localStorage.getItem(key) || 'null');
        } catch {
            return null;
        }
    }

    function _readFavorites() {
        const record = _readFavoritesRecord();
        return Array.isArray(record?.hrefs) ? record : null;
    }

    function _writeFavorites(record) {
        const key = _favoritesKey();
        if (!key) return;
        try { localStorage.setItem(key, JSON.stringify(record)); } catch {}
    }

    function _canEditFavorites() {
        return !_useRoleQuickAccessDefaults() && Boolean(_favoritesKey());
    }

    function _getExtraMenuModel(role) {
        const selectable = _getSelectableExtraMenuItems(role);
        const own = _canEditFavorites() ? _readFavorites() : null;
        const byHref = new Map(selectable.map(item => [item.href, item]));
        const items = own
            ? own.hrefs.map(href => byHref.get(href)).filter(Boolean)
            : _getStartingFavorites(role, selectable);
        return { selectable, selectedHrefs: items.map(item => item.href), items };
    }

    // Pages that are closed for this person right now stay in the saved list,
    // so they come back together with the access.
    function _saveFavorites(hrefs) {
        if (!_canEditFavorites()) return;
        const { selectable } = _getExtraMenuModel(_getSidebarActiveRole(_getCurrentSidebarUser()));
        const available = new Set(selectable.map(item => item.href));
        const stored = _readFavorites()?.hrefs || _legacyFavoriteHrefs();
        const closed = stored.filter(href => !available.has(href));
        _writeFavorites({ hrefs: [...new Set([...hrefs, ...closed])], source: 'manual', pending: true });
        _rerenderMenu();
        _queueFavoritesPush();
    }

    function _legacyFavoriteHrefs() {
        return _hasSavedExtraMenuSelection() ? _getSavedExtraMenuHrefs() : [];
    }

    function _rerenderMenu() {
        const links = document.getElementById('sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
        if (links?.id) render('#' + links.id, { refreshOperational: false, refreshTimelineSummary: false });
    }

    function _favoritesLimitNote(count) {
        return count < FAVORITES_LIMIT ? '' : `В обраному вже ${count}, а межа ${FAVORITES_LIMIT} сторінок. Приберіть зайву, щоб додати іншу.`;
    }

    // Returns the reason when the page was not added.
    function _toggleFavorite(href) {
        const current = _getExtraMenuModel(_getSidebarActiveRole(_getCurrentSidebarUser())).selectedHrefs;
        const isRemoval = current.includes(href);
        const refusal = isRemoval ? '' : _favoritesLimitNote(current.length);
        if (!refusal) _saveFavorites(isRemoval ? current.filter(entry => entry !== href) : [...current, href]);
        return refusal;
    }

    // The server keeps the list, so it is the same on the phone and the computer.
    // An edit is stored in the browser first (pending) and survives a lost connection:
    // the next opened page sends it again.
    function _queueFavoritesPush() {
        clearTimeout(_state.favoritesPushTimer);
        _state.favoritesPushTimer = setTimeout(() => { _pushFavorites(); }, FAVORITES_PUSH_DELAY_MS);
    }

    function _favoritesRequest(options = {}, path = '') {
        const business = window.CrmBusinessContext?.current?.(_getCurrentSidebarUser());
        const query = business ? `?businessContext=${encodeURIComponent(business)}` : '';
        return fetch(`/api/sidebar-favorites${path}${query}`, {
            ...options,
            headers: { ..._sidebarAuthHeaders(), ...(options.body ? { 'Content-Type': 'application/json' } : {}) }
        });
    }

    async function _putFavorites(hrefs, source) {
        // keepalive: the edit is sent even when a link is opened right after it.
        const response = await _favoritesRequest({
            method: 'PUT', keepalive: true, body: JSON.stringify({ hrefs, source })
        });
        const payload = await response.json().catch(() => null);
        return { status: response.status, favorites: payload?.success ? payload.favorites : null };
    }

    async function _pushFavorites() {
        const key = _favoritesKey();
        const record = _readFavorites();
        if (!key || !record?.pending) return;
        try {
            const { status, favorites } = await _putFavorites(record.hrefs, 'manual');
            // A newer edit has its own push; a rejected list (400) would be rejected every time.
            if (key !== _favoritesKey() || (!favorites && status !== 400)) return;
            const current = _readFavorites();
            if (current?.hrefs.join('\n') !== record.hrefs.join('\n')) return;
            _writeFavorites({ ...current, pending: false, checkedAt: Date.now() });
        } catch {}
    }

    function _applyRemoteFavorites(favorites) {
        const before = _readFavorites()?.hrefs.join('\n');
        _writeFavorites({ hrefs: favorites.hrefs, source: favorites.source, pending: false, checkedAt: Date.now() });
        if (before !== favorites.hrefs.join('\n')) _rerenderMenu();
    }

    async function _syncFavorites() {
        if (!_isAuthenticatedSidebarRuntimeReady() || _state.favoritesSyncing || !localStorage.getItem('pzp_token')) return;
        if (!_canEditFavorites()) { await _syncPosition(); return; }
        const key = _favoritesKey();
        const known = _readFavoritesRecord();
        if (known?.pending) { await _pushFavorites(); return; }
        if (_readPosition() && Date.now() - Number(known?.checkedAt || 0) < FAVORITES_SYNC_INTERVAL_MS) return;
        _state.favoritesSyncing = true;
        const knownTiles = _state.tilesSaving ? null : _readTiles().join();
        const positionKey = _positionKey();
        try {
            const response = await _favoritesRequest();
            const payload = response.ok ? await response.json() : null;
            // The same answer carries the position and the counters chosen on another device.
            _applyPosition(payload, positionKey);
            if (payload?.success && Array.isArray(payload.tiles) && !_state.tilesSaving && knownTiles === _readTiles().join()) _applyTiles(payload.tiles);
            // The person may have edited the list or changed the business meanwhile.
            const isStale = () => key !== _favoritesKey() || _state.favoritesEditing || _readFavorites()?.pending;
            if (!payload?.success || isStale()) return;
            let favorites = payload.favorites;
            const firstOpenHere = !_readFavorites();
            if (firstOpenHere && _hasSavedExtraMenuSelection() && favorites?.source !== 'manual') {
                const shown = _getExtraMenuModel(_getSidebarActiveRole(_getCurrentSidebarUser())).items.map(item => item.href);
                const imported = await _putFavorites([...new Set([...shown, ..._getSavedExtraMenuHrefs()])], 'import');
                if (!imported.favorites || isStale()) return;
                favorites = imported.favorites;
            }
            if (favorites) _applyRemoteFavorites(favorites);
            // Nothing stored anywhere: the default list stays until the first edit.
            else _writeFavorites({ ...(known || {}), checkedAt: Date.now() });
        } catch {} finally {
            _state.favoritesSyncing = false;
        }
    }

    // Browser copy of the position from the employee card, for the first paint.
    function _positionKey() {
        const user = _getCurrentSidebarUser();
        const userId = Number(user?.id || user?.userId || 0);
        return userId ? `${POSITION_STORAGE_PREFIX}:${userId}` : '';
    }

    function _readPosition() {
        try {
            return JSON.parse(localStorage.getItem(_positionKey()) || 'null');
        } catch {
            return null;
        }
    }

    function _applyPosition(payload, key) {
        if (!key || !payload?.success) return;
        const before = _readPosition()?.position || '';
        // An answer without the field (the server could not read it) keeps the known caption.
        const position = payload.position === undefined ? before : String(payload.position || '');
        try { localStorage.setItem(key, JSON.stringify({ position, checkedAt: Date.now() })); } catch {}
        if (position !== before) _hydrateCommandDeckUser();
    }

    // People with a fixed menu do not load favourites, but their caption is the same.
    async function _syncPosition() {
        const key = _positionKey();
        if (!key || Date.now() - Number(_readPosition()?.checkedAt || 0) < FAVORITES_SYNC_INTERVAL_MS) return;
        _state.favoritesSyncing = true;
        try {
            const response = await _favoritesRequest();
            if (response.ok) _applyPosition(await response.json(), key);
        } catch {} finally {
            _state.favoritesSyncing = false;
        }
    }

    // Browser copy of the switched on counters, so they stand in place at the first paint.
    function _tilesKey() {
        const user = _getCurrentSidebarUser();
        const userId = Number(user?.id || user?.userId || 0);
        return userId ? `${TILES_STORAGE_PREFIX}:${userId}` : '';
    }

    function _readTiles() {
        try {
            const tiles = JSON.parse(localStorage.getItem(_tilesKey()) || '[]');
            return Array.isArray(tiles) ? tiles : [];
        } catch {
            return [];
        }
    }

    function _applyTiles(tiles) {
        const key = _tilesKey();
        if (!key || _readTiles().join() === tiles.join()) return;
        try { localStorage.setItem(key, JSON.stringify(tiles)); } catch {}
        _syncFocusDeckAccess();
        window.dispatchEvent(new CustomEvent('sidebar:tiles-changed'));
    }

    async function saveTile(tileKey, enabled) {
        const before = _readTiles();
        const next = SIDEBAR_TILES.map(tile => tile.key)
            .filter(key => key === tileKey ? enabled : before.includes(key));
        const owner = _tilesKey();
        _state.tilesSaving = true;
        _applyTiles(next);
        try {
            const response = await _favoritesRequest({ method: 'PUT', body: JSON.stringify({ tiles: next }) }, '/tiles');
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
        } catch (error) {
            if (owner === _tilesKey()) _applyTiles(before);
            throw error;
        } finally {
            _state.tilesSaving = false;
        }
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

    function _renderTimelineModes(item, timelineCard) {
        const activeMode = _sidebarCurrentTimelineView('', timelineCard.modes);
        const summaryModel = _sidebarTimelineSummaryModelForItem(item);
        const modeLinks = timelineCard.modes.map(mode => {
            const modeActive = mode.key === activeMode;
            const countText = _sidebarTimelineModeCountText(summaryModel, mode.key);
            const countStatus = _sidebarTimelineModeStatus(summaryModel, mode.key);
            return `<a class="sbn-mode" href="${_escAttr(mode.href)}" data-sidebar-timeline-mode="${_escAttr(mode.key)}" aria-pressed="${modeActive ? 'true' : 'false'}"${modeActive ? ' aria-current="page"' : ''} aria-label="${_escAttr(_sidebarTimelineModeAriaLabel(mode, summaryModel))}"><span>${_escHtml(mode.label)}</span><span class="sbn-mode-count" data-sidebar-timeline-count-mode="${_escAttr(mode.key)}" data-sidebar-timeline-count-status="${_escAttr(countStatus)}" aria-hidden="true">${_escHtml(countText)}</span></a>`;
        }).join('');
        return `<div class="sbn-modes" data-sidebar-timeline-launcher data-sidebar-timeline-mode-count="${timelineCard.modeCount}" data-sidebar-timeline-active-mode="${_escAttr(activeMode)}" role="group" aria-label="Режим таймлайна">${modeLinks}</div>`;
    }

    function _renderRowBadges(item) {
        const badgeType = _badgeTypeFor(item);
        const statusKey = badgeType ? '' : item.statusKey;
        if (!badgeType && !statusKey) return '';
        return `<span class="sbn-badges">${badgeType ? _badgeMarkup(badgeType) : `<span class="sbn-badge" data-sidebar-status-key="${_escAttr(statusKey)}" hidden></span>`}</span>`;
    }

    // One row for favorites and groups. The star is drawn only in groups:
    // in favorites a page is removed in the edit mode.
    // Keeps the item behind a drawn link, so its highlight can follow the address.
    function _navItemAttr(item) {
        _state.navItems.set(item.href, item);
        return `data-nav-item="${_escAttr(item.href)}"`;
    }

    function _setLinkActive(link, active) {
        link.classList.toggle('is-active', active);
        if (active) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    }

    // Several rows can fit one address (a page, its tab, a parent section). The menu marks one:
    // the most exact of them. `near` is the section of a page that has no row of its own.
    function _pickActiveRow(items, { currentPath, currentHash }) {
        const weight = href => (href.includes('?') ? 2 : href.includes('#') ? 1 : 0) * 1000 + href.length;
        const heaviest = rows => rows.reduce((best, item) => (!best || weight(item.href) > weight(best.href) ? item : best), null);
        const exact = heaviest(items.filter(item => _isSidebarItemActive(item, currentPath, currentHash)));
        if (exact) return { exact: exact.href, near: exact.href };
        const page = items.find(item => item.href.split(/[?#]/)[0] === currentPath && NAV_ITEMS.some(tab => tab.tabOf === item.href));
        if (page) return { exact: page.href, near: page.href };
        const section = heaviest(items.filter(item => {
            if (item.noActive || item.isHashLink || item.educationWorkspace) return false;
            const base = item.href.split(/[?#]/)[0];
            return currentPath === base || (base !== '/' && currentPath.startsWith(base + '/'));
        }));
        return { exact: '', near: section?.href || '' };
    }

    function _groupHasActive(items, activeRow) {
        return Boolean(activeRow.near) && items.some(item => item.href === activeRow.near);
    }

    // The address can change without a new page: tabs, "Back" and "Forward".
    function _syncActiveLinks() {
        const location = _currentSidebarLocation();
        const itemsIn = root => [...root.querySelectorAll('[data-nav-item]')]
            .map(link => _state.navItems.get(link.dataset.navItem)).filter(Boolean);
        const menu = document.getElementById('sidebarNav');
        const activeRow = _state.activeRow = _pickActiveRow(menu ? itemsIn(menu) : [], location);
        document.querySelectorAll('[data-nav-item]').forEach(link => {
            const item = _state.navItems.get(link.dataset.navItem);
            if (!item) return;
            _setLinkActive(link, menu?.contains(link)
                ? item.href === activeRow.exact
                : _isSidebarItemActive(item, location.currentPath, location.currentHash));
        });
        menu?.querySelectorAll('.sbn-group').forEach(group => {
            group.querySelector('.sbn-group-head')?.classList.toggle('has-active', _groupHasActive(itemsIn(group), activeRow));
        });
        // The timeline switch lives under the active timeline row.
        if (location.currentPath === '/') _rerenderMenu();
        _revealActiveRow();
    }

    function _bindActiveLinks() {
        if (_state.activeLinksBound) return;
        _state.activeLinksBound = true;
        let address = window.location.href;
        const follow = () => {
            if (window.location.href === address) return;
            address = window.location.href;
            _syncActiveLinks();
        };
        window.addEventListener('hashchange', follow);
        window.addEventListener('popstate', follow);
        // Pages also move between their tabs with pushState, which has no event of its own.
        window.navigation?.addEventListener?.('currententrychange', follow);
    }

    function _renderMenuRow(item, { user, inGroup = false }) {
        const timelineCard = _sidebarTimelineCardModel(item);
        if (timelineCard && timelineCard.modeCount === 0) return '';
        const isActive = item.href === _state.activeRow.exact;
        const href = timelineCard?.href || _sidebarNavigationHrefForBusinessItem(item, user);
        const label = _escHtml(item.label);
        const attrs = [
            `href="${_escAttr(href)}"`,
            _isExternalExtraHref(href) ? 'target="_blank" rel="noopener noreferrer"' : '',
            inGroup ? `data-page-access="${_escAttr(item.pageAccess || item.href)}"` : `data-sidebar-favorite="${_escAttr(item.href)}"`,
            item.navLegacy ? 'data-sidebar-legacy="hr"' : '',
            item.hrTeamBucket ? `data-hr-team-bucket="${_escAttr(item.hrTeamBucket)}"` : '',
            isActive ? 'aria-current="page"' : '',
            _navItemAttr(item),
            item.action ? `onclick="event.preventDefault();if(typeof ${item.action}==='function')${item.action}();"` : ''
        ].filter(Boolean).join(' ');
        const favoriteHref = _normalizeExtraHref(item.href);
        const star = inGroup && _canEditFavorites() && favoriteHref.startsWith('/')
            ? `<button type="button" class="sbn-star" data-sidebar-favorite-star="${_escAttr(favoriteHref)}" aria-pressed="false" aria-label="${label}: додати в обране" title="Додати в обране">${_glyph('star', 'sbn-star-icon')}</button>`
            : '';
        const modes = timelineCard?.variant === 'launcher' && isActive ? _renderTimelineModes(item, timelineCard) : '';
        return `<div class="sbn-row-wrap"><a class="sbn-row${isActive ? ' is-active' : ''}" ${attrs}>${_renderIcon(item.icon)}<span class="sbn-row-label">${label}</span>${_renderRowBadges(item)}</a>${star}</div>${modes}`;
    }

    function _favoritesSectionMarkup(extraMenu) {
        const canEdit = _canEditFavorites();
        const editing = canEdit && _state.favoritesEditing === true;
        if (!extraMenu.items.length && !canEdit) return '';
        const head = `<div class="sbn-section-head"><span id="sidebarFavoritesTitle">Обране</span>${editing
            ? '<button type="button" class="sbn-done" data-sidebar-favorites-edit="done">Готово</button>'
            : (canEdit ? '<button type="button" class="sbn-text-button" data-sidebar-favorites-edit="start" aria-label="Змінити обране">Змінити</button>' : '')}</div>`;
        if (!editing) {
            const user = _getCurrentSidebarUser();
            return `${head}<div data-sidebar-favorites role="group" aria-labelledby="sidebarFavoritesTitle">${extraMenu.items
                .map(item => _renderMenuRow(item, { user })).join('')}</div>`;
        }
        const rows = extraMenu.items.map(item => {
            const label = _escHtml(item.label);
            return `<div class="sbn-edit-row" data-sidebar-favorite-row="${_escAttr(item.href)}"><button type="button" class="sbn-grip" data-sidebar-favorite-grip aria-label="Перемістити «${label}» стрілками вгору та вниз" title="Перетягніть, щоб змінити порядок">⋮⋮</button>${_renderIcon(item.icon)}<span class="sbn-row-label">${label}</span><button type="button" class="sbn-icon-button" data-sidebar-favorite-remove aria-label="Прибрати «${label}» з обраного" title="Прибрати з обраного">×</button></div>`;
        }).join('');
        return `${head}<div data-sidebar-favorites-edit-list role="group" aria-labelledby="sidebarFavoritesTitle">${rows}</div>
<button type="button" class="sbn-add" data-sidebar-favorites-add aria-haspopup="dialog">${_glyph('plus')}<span>Додати сторінку</span></button>`;
    }

    function _favoriteRowHrefs(list) {
        return [...list.querySelectorAll('[data-sidebar-favorite-row]')].map(row => row.dataset.sidebarFavoriteRow);
    }

    function _bindFavorites(section) {
        if (section.dataset.favoritesBound) return;
        section.dataset.favoritesBound = '1';
        section.addEventListener('click', event => {
            const edit = event.target.closest('[data-sidebar-favorites-edit]');
            const remove = event.target.closest('[data-sidebar-favorite-remove]');
            const add = event.target.closest('[data-sidebar-favorites-add]');
            if (edit) {
                _state.favoritesEditing = edit.dataset.sidebarFavoritesEdit === 'start';
                _closePop();
                _rerenderMenu();
                section.querySelector('[data-sidebar-favorites-edit]')?.focus();
            } else if (remove) {
                const row = remove.closest('[data-sidebar-favorite-row]');
                const index = _favoriteRowHrefs(section).indexOf(row.dataset.sidebarFavoriteRow);
                _saveFavorites(_favoriteRowHrefs(section).filter(href => href !== row.dataset.sidebarFavoriteRow));
                const next = section.querySelectorAll('[data-sidebar-favorite-remove]');
                (next[Math.min(index, next.length - 1)] || section.querySelector('[data-sidebar-favorites-add]'))?.focus();
            } else if (add) {
                _openAddFavorite(add);
            }
        });
        section.addEventListener('keydown', event => {
            const grip = event.target.closest('[data-sidebar-favorite-grip]');
            const step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
            if (!grip || !step) return;
            event.preventDefault();
            const hrefs = _favoriteRowHrefs(section);
            const href = grip.closest('[data-sidebar-favorite-row]').dataset.sidebarFavoriteRow;
            const from = hrefs.indexOf(href);
            const to = from + step;
            if (to < 0 || to >= hrefs.length) return;
            hrefs.splice(to, 0, ...hrefs.splice(from, 1));
            _saveFavorites(hrefs);
            section.querySelectorAll('[data-sidebar-favorite-grip]')[to]?.focus();
        });
        section.addEventListener('pointerdown', event => {
            const grip = event.target.closest('[data-sidebar-favorite-grip]');
            if (!grip || event.button > 0) return;
            const row = grip.closest('[data-sidebar-favorite-row]');
            const list = row.parentElement;
            const before = _favoriteRowHrefs(list).join();
            grip.setPointerCapture(event.pointerId);
            row.classList.add('is-dragging');
            const move = moveEvent => {
                const others = [...list.children].filter(item => item !== row);
                const below = others.findIndex(item => {
                    const box = item.getBoundingClientRect();
                    return moveEvent.clientY < box.top + box.height / 2;
                });
                const split = below < 0 ? others.length : below;
                // The other rows move around the dragged one: taking it out of the page
                // would drop the pointer capture and end the drag after one step.
                const isAfter = item => Boolean(row.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING);
                others.slice(0, split).filter(isAfter).forEach(item => row.before(item));
                others.slice(split).filter(item => !isAfter(item)).reverse().forEach(item => row.after(item));
            };
            const stop = () => {
                grip.removeEventListener('pointermove', move);
                grip.removeEventListener('pointerup', stop);
                grip.removeEventListener('pointercancel', stop);
                row.classList.remove('is-dragging');
                const hrefs = _favoriteRowHrefs(list);
                if (hrefs.join() !== before) _saveFavorites(hrefs);
            };
            grip.addEventListener('pointermove', move);
            grip.addEventListener('pointerup', stop);
            grip.addEventListener('pointercancel', stop);
        });
    }

    function _openAddFavorite(anchor) {
        const pop = _popElement('sidebarAddFavorite', 'Додати сторінку в обране');
        pop.innerHTML = `<label class="sbn-find">${_glyph('search')}<input type="search" placeholder="Знайти сторінку" aria-label="Знайти сторінку" autocomplete="off"></label><p class="sbn-pop-note" data-sidebar-favorites-count role="status"></p><div class="sbn-add-list"></div><button type="button" class="sbn-menu-item sbn-restore" data-sidebar-favorites-restore></button>`;
        const input = pop.querySelector('input');
        const list = pop.querySelector('.sbn-add-list');
        const count = pop.querySelector('[data-sidebar-favorites-count]');
        const restore = pop.querySelector('[data-sidebar-favorites-restore]');
        // The list before «Повернути стандартне», while the restored one is still untouched.
        let replaced = null;
        const model = () => {
            const role = _getSidebarActiveRole(_getCurrentSidebarUser());
            const { selectable, selectedHrefs } = _getExtraMenuModel(role);
            return { selectable, selectedHrefs, standard: _getStandardFavorites(role, selectable).map(item => item.href) };
        };
        const paint = () => {
            const { selectable, selectedHrefs, standard } = model();
            const refusal = _favoritesLimitNote(selectedHrefs.length);
            const query = input.value.trim().toLocaleLowerCase('uk');
            const matches = selectable.filter(item => `${item.label} ${_getExtraGroupLabel(item.group || 'today')}`.toLocaleLowerCase('uk').includes(query));
            const found = matches.filter(item => !selectedHrefs.includes(item.href));
            count.textContent = refusal || `В обраному ${selectedHrefs.length} з ${FAVORITES_LIMIT} сторінок.`;
            count.classList.toggle('is-limit', Boolean(refusal));
            list.innerHTML = NAV_ITEMS.filter(item => item.type === 'group').map(group => {
                const rows = found.filter(item => (item.group || 'today') === group.key);
                return rows.length ? `<div role="group" aria-label="${_escAttr(group.label)}"><p class="sbn-pop-title">${_escHtml(group.label)}</p>${rows.map(item => `<button type="button" class="sbn-menu-item" data-sidebar-add-href="${_escAttr(item.href)}"${refusal ? ' disabled' : ''}>${_renderIcon(item.icon)}<span>${_escHtml(item.label)}</span>${_glyph('plus', 'sbn-icon sbn-plus')}</button>`).join('')}</div>` : '';
            }).join('') || `<p class="sbn-pop-note">${matches.length ? (query ? 'Ця сторінка вже в обраному.' : 'Усі доступні сторінки вже в обраному.') : 'Такої сторінки не знайдено.'}</p>`;
            restore.textContent = replaced ? 'Скасувати повернення' : 'Повернути стандартне';
            restore.disabled = !replaced && selectedHrefs.join() === standard.join();
        };
        restore.onclick = () => {
            const { selectedHrefs, standard } = model();
            const next = replaced || standard;
            replaced = replaced ? null : selectedHrefs;
            _saveFavorites(next);
            paint();
        };
        input.oninput = paint;
        list.onclick = event => {
            const button = event.target.closest('[data-sidebar-add-href]');
            if (!button) return;
            replaced = null;
            _toggleFavorite(button.dataset.sidebarAddHref);
            paint();
            input.focus();
        };
        paint();
        _openPop(pop, anchor);
        input.focus();
    }

    // ---------- popovers of the column ----------
    let openPop = null;

    function _popElement(id, label) {
        let pop = document.getElementById(id);
        if (!pop) {
            pop = document.createElement('div');
            pop.id = id;
            pop.className = 'sbn-pop';
            pop.hidden = true;
            document.getElementById('sidebarNav').append(pop);
        }
        pop.setAttribute('role', 'dialog');
        pop.setAttribute('aria-label', label);
        return pop;
    }

    // The top layer keeps a popover above the page and out of the column's clipping.
    function _showInTopLayer(el) {
        el.hidden = false;
        if (typeof el.showPopover !== 'function') return;
        el.setAttribute('popover', 'manual');
        if (!el.matches(':popover-open')) el.showPopover();
    }

    function _placePop(pop, anchor) {
        _showInTopLayer(pop);
        const gap = 6;
        const box = anchor.getBoundingClientRect();
        const { offsetWidth: width, offsetHeight: height } = pop;
        const beside = _isSidebarRail();
        const left = beside ? box.right + gap + 6 : box.left;
        const below = beside ? box.top : box.bottom + gap;
        const top = !beside && below + height > innerHeight - 12 && box.top - gap - height >= 12
            ? box.top - gap - height
            : below;
        pop.style.left = `${Math.max(12, Math.min(left, innerWidth - width - 12))}px`;
        pop.style.top = `${Math.max(12, Math.min(top, innerHeight - height - 12))}px`;
    }

    function _openPop(pop, anchor) {
        _hideTip();
        if (openPop && openPop.pop !== pop) _closePop();
        openPop = { pop, anchor, anchorId: anchor.id };
        anchor.setAttribute('aria-expanded', 'true');
        _placePop(pop, anchor);
        _queueBackStep();
        if (_state.popDismissBound) return;
        _state.popDismissBound = true;
        document.addEventListener('pointerdown', event => {
            if (openPop && !openPop.pop.contains(event.target) && !openPop.anchor.contains(event.target)) _closePop();
        }, true);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape' || !openPop) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            _closePop({ restoreFocus: true });
        }, true);
        // A phone keyboard changes only the height, and the page search inside a pop needs it.
        let width = window.innerWidth;
        window.addEventListener('resize', () => {
            if (window.innerWidth === width) return;
            width = window.innerWidth;
            _closePop();
        });
        document.getElementById('sidebarNav')?.addEventListener('scroll', event => {
            if (openPop && !openPop.pop.contains(event.target)) _closePop();
        }, true);
    }

    function _closePop({ restoreFocus = false } = {}) {
        if (!openPop) return;
        const { pop, anchor, anchorId } = openPop;
        openPop = null;
        if (pop.matches(':popover-open')) pop.hidePopover();
        pop.hidden = true;
        const button = anchor.isConnected ? anchor : document.getElementById(anchorId);
        button?.setAttribute('aria-expanded', 'false');
        if (restoreFocus) button?.focus();
        _queueBackStep();
    }

    // ---------- "Back" closes the phone menu ----------
    // Every open layer (the menu, then a window over it) holds one history entry of this
    // page. "Back" spends that entry instead of leaving, so the page is never reloaded.
    function _isMobileSidebar() {
        return ['timeline-phone-layout', 'staff-schedule-compact', 'chat-phone-layout']
            .some(name => document.body.classList.contains(name))
            || (window.matchMedia ? window.matchMedia('(max-width: 768px)').matches : window.innerWidth <= 768);
    }

    function _openLayerCount() {
        if (!_isMobileSidebar()) return 0;
        return Number(document.getElementById('sidebarNav')?.classList.contains('open') === true) + Number(Boolean(openPop));
    }

    function _markedDepth(state) {
        return Math.max(0, Number(state?.sidebarLayer) || 0);
    }

    // One click can close a layer and open the next one or leave the page: settle afterwards.
    function _queueBackStep() {
        const step = _state.backStep;
        if (!step.bound || step.timer) return;
        step.timer = setTimeout(() => {
            step.timer = null;
            _syncBackStep();
        }, 0);
    }

    function _syncBackStep() {
        const step = _state.backStep;
        if (step.leaving || step.unwinding) return;
        const wanted = _openLayerCount();
        if (wanted > step.depth) {
            while (step.depth < wanted) {
                step.depth += 1;
                history.pushState({ ...(history.state || {}), sidebarLayer: step.depth }, '', location.href);
            }
            step.href = location.href;
        } else if (wanted < step.depth) {
            _unwindBackStep(step.depth - wanted);
        }
    }

    // The closing phone menu still steps back in the history: a window with its own entry waits for it.
    async function _backStepSettled() {
        const step = _state.backStep;
        const deadline = Date.now() + 2000;
        while ((step.timer || step.unwinding) && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
    }

    function _unwindBackStep(count) {
        const step = _state.backStep;
        step.unwinding = true;
        // The page may have changed its address on the menu's entry: the entry under it must get it.
        step.carry = { href: location.href, state: history.state };
        history.go(-count);
        // A browser that refuses the step sends no event. Only the latest step is watched.
        clearTimeout(step.guard);
        step.guard = setTimeout(() => {
            if (!step.unwinding) return;
            step.unwinding = false;
            step.carry = null;
            step.depth = _markedDepth(history.state);
        }, 1000);
    }

    function _handleBackStep(event) {
        const step = _state.backStep;
        const depth = _markedDepth(event.state);
        const previous = step.depth;
        // Other listeners read the address on "popstate"; our own steps never change it.
        const own = step.unwinding || ((previous > 0 || depth > 0) && location.href === (step.href || location.href));
        step.depth = depth;
        if (own) event.stopImmediatePropagation();
        if (step.unwinding) {
            clearTimeout(step.guard);
            step.unwinding = false;
            const { href, state } = step.carry || {};
            step.carry = null;
            if (href && href !== location.href) history.replaceState({ ...(state || {}), sidebarLayer: depth }, '', href);
            _queueBackStep();
            return;
        }
        for (let left = previous - depth; left > 0 && _openLayerCount(); left -= 1) {
            if (openPop) _closePop({ restoreFocus: true });
            else _state.setMobileMenuOpen?.(false, _state.mobileMenuOpener);
        }
        // "Forward" or a reload can land on an entry whose menu is already closed.
        _queueBackStep();
    }

    function _bindBackStep() {
        const step = _state.backStep;
        if (step.bound || typeof window.history?.pushState !== 'function') return;
        step.bound = true;
        step.depth = _markedDepth(history.state);
        window.addEventListener('popstate', _handleBackStep, true);
        // A cancelled navigation leaves the page alive with its entry still in place.
        const stay = () => {
            if (!step.leaving) return;
            step.leaving = false;
            _queueBackStep();
        };
        window.addEventListener('pageshow', stay);
        window.addEventListener('pointerdown', stay, true);
        window.addEventListener('keydown', stay, true);
        window.addEventListener('beforeunload', () => { step.leaving = true; });
        // Any link leaves the page: going back at that moment would cancel the navigation.
        window.addEventListener('click', event => {
            const link = event.target.closest?.('a[href]');
            if (!link || event.defaultPrevented || link.target === '_blank' || link.hasAttribute('download')) return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            if (link.origin === location.origin && link.href.split('#')[0] === location.href.split('#')[0]) return;
            step.leaving = true;
        });
        _queueBackStep();
    }

    // A tab of the same page takes the place of the menu's entry too.
    function _openHashFromMenu(hash) {
        const step = _state.backStep;
        if (step.depth > 0) {
            window.location.replace(hash);
            step.depth = 0;
        } else {
            window.location.hash = hash;
        }
    }

    // The next page takes the place of the menu's entry, so "Back" returns here in one step.
    function _openFromMenu(href) {
        const step = _state.backStep;
        const replace = step.depth > 0;
        step.leaving = true;
        if (replace) window.location.replace(href);
        else window.location.assign(href);
    }

    // Moves the focus between menu items with the arrow keys.
    function _bindMenuArrows(menu) {
        menu.addEventListener('keydown', event => {
            const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
            // In the list of businesses the arrows choose a business.
            if (!step || event.target.matches('select')) return;
            event.preventDefault();
            const items = [...menu.querySelectorAll('.sbn-menu-item, .sbn-row')].filter(item => !item.hidden);
            const index = items.indexOf(document.activeElement);
            items[(index + step + items.length) % items.length]?.focus();
        });
    }

    // ---------- profile menu ----------
    function _isDarkTheme() {
        return document.body.classList.contains('dark-mode');
    }

    function _toggleTheme() {
        if (typeof applyCrmThemeMode === 'function') applyCrmThemeMode(!_isDarkTheme());
        _syncThemeLabels();
    }

    function _syncThemeLabels() {
        const dark = _isDarkTheme();
        const value = document.querySelector('[data-sidebar-menu="theme"] .sbn-menu-value');
        if (value) value.textContent = dark ? 'Темна' : 'Світла';
        const foot = document.getElementById('sidebarThemeButton');
        if (!foot) return;
        foot.innerHTML = `${_glyph(dark ? 'sun' : 'moon')}<span class="sbn-foot-label">${dark ? 'Світла' : 'Темна'}</span>`;
        foot.setAttribute('aria-label', dark ? 'Увімкнути світлу тему' : 'Увімкнути темну тему');
    }

    // The chat app detaches the whole sidebar when it returns to its own header.
    // The existing button keeps its auth binding as it moves between the two.
    let moveSignOut = null;

    function _ensureProfileMenu() {
        let menu = document.getElementById('sidebarProfileMenu');
        if (menu) return menu;
        menu = _popElement('sidebarProfileMenu', 'Профіль');
        menu.setAttribute('role', 'menu');
        const item = (key, icon, label, extra = '') => `<button type="button" class="sbn-menu-item" role="menuitem" data-sidebar-menu="${key}">${_glyph(icon)}<span>${label}</span>${extra}</button>`;
        menu.innerHTML = `<a class="sbn-menu-item" role="menuitem" href="/profile" data-sidebar-menu="profile">${_glyph('user')}<span>Профіль</span></a>`
            + item('theme', 'moon', 'Тема', '<span class="sbn-menu-value"></span>')
            + item('settings', 'sliders', 'Налаштування')
            + item('app', 'phone', 'Мобільний застосунок')
            + item('roadmap', 'route', 'Дорожня карта')
            + '<div class="sbn-business" id="sidebarBusinessContextHost" hidden></div>'
            + '<div class="sbn-menu-line" role="separator"></div>';
        // The page's own sign-out button moves here together with its handler.
        let logout = document.getElementById('logoutBtn');
        if (!logout) {
            logout = document.createElement('button');
            logout.id = 'logoutBtn';
        }
        const placeInMenu = () => {
            logout.type = 'button';
            logout.className = 'sbn-menu-item';
            logout.removeAttribute('style');
            logout.setAttribute('role', 'menuitem');
            logout.innerHTML = `${_glyph('exit')}<span>Вийти</span>`;
            menu.append(logout);
        };
        if (globalThis.CrmChatApp?.active && logout.closest('.header')) {
            const anchor = document.createComment('chat header sign-out');
            logout.before(anchor);
            const children = [...logout.childNodes];
            const attributes = ['class', 'role', 'style', 'type'].map(name => [name, logout.getAttribute(name)]);
            moveSignOut = (enabled) => {
                if (enabled) return placeInMenu();
                for (const [name, value] of attributes) {
                    if (value === null) logout.removeAttribute(name);
                    else logout.setAttribute(name, value);
                }
                logout.replaceChildren(...children);
                anchor.after(logout);
            };
        }
        placeInMenu();
        if (typeof bindLogoutButton === 'function') bindLogoutButton();
        menu.addEventListener('click', event => {
            const key = event.target.closest('[data-sidebar-menu]')?.dataset.sidebarMenu;
            if (key === 'theme') _toggleTheme();
            if (key === 'settings') {
                const opener = openPop?.anchor;
                _closePop({ restoreFocus: true });
                _state.setMobileMenuOpen?.(false);
                window.HeaderSettingsActions?.open?.({ opener });
            }
            if (key === 'app') {
                _closePop();
                window.CrmMobile?.open?.();
            }
            if (key === 'roadmap') _openRoadmap();
        });
        _bindMenuArrows(menu);
        return menu;
    }

    let roadmapAssets = null;

    // Only the drawing code is a static file. The text comes from /api/roadmap, which checks the right.
    function _loadRoadmapAssets() {
        const load = (tag, attributes) => new Promise((resolve, reject) => {
            const node = Object.assign(document.createElement(tag), attributes);
            node.onload = resolve;
            node.onerror = () => {
                node.remove();
                reject(new Error('Roadmap asset did not load'));
            };
            document.head.append(node);
        });
        roadmapAssets = roadmapAssets || Promise.all([
            load('link', { rel: 'stylesheet', href: '/css/roadmap.css' + ASSET_VERSION }),
            load('script', { src: '/js/roadmap.js' + ASSET_VERSION })
        ]).catch(error => {
            roadmapAssets = null;
            throw error;
        });
        return roadmapAssets;
    }

    async function _openRoadmap() {
        const opener = document.getElementById('sidebarIdentityCard');
        const phoneMenuOpen = _state.mobileMenuOpener;
        _closePop({ restoreFocus: true });
        _state.setMobileMenuOpen?.(false);
        try {
            await Promise.all([_loadRoadmapAssets(), _backStepSettled()]);
            window.EventGenixRoadmapView.open({ opener: _isMobileSidebar() ? phoneMenuOpen : opener });
        } catch {
            if (typeof showNotification === 'function') showNotification('Не вдалося відкрити дорожню карту. Перевірте інтернет і спробуйте ще раз.', 'error');
        }
    }

    // Settings always open something: the page's own, the organization's or the profile.
    function _settingsMenuTitle() {
        if (window.HeaderSettingsActions?.available?.() === true) return 'Налаштування цього розділу';
        return window.canOpenOrganizationSettings?.(_getCurrentSidebarUser()) ? 'Налаштування організації' : 'Мої налаштування';
    }

    function _toggleProfileMenu(button) {
        const menu = _ensureProfileMenu();
        if (openPop?.pop === menu) {
            _closePop({ restoreFocus: true });
            return;
        }
        _syncThemeLabels();
        menu.querySelector('[data-sidebar-menu="app"]').hidden = window.CrmMobile?.available !== true;
        menu.querySelector('[data-sidebar-menu="roadmap"]').hidden = !_sidebarCapabilityAllowed(_getCurrentSidebarUser(), 'roadmap.view');
        const settings = menu.querySelector('[data-sidebar-menu="settings"]');
        settings.title = _settingsMenuTitle();
        _openPop(menu, button);
        menu.querySelector('.sbn-menu-item')?.focus();
    }

    // ---------- footer and the 64 px column ----------
    function _isSidebarRail() {
        return document.documentElement.dataset.crmSidebar === 'rail' && innerWidth > 768;
    }

    function _setSidebarRail(rail) {
        if (rail) document.documentElement.dataset.crmSidebar = 'rail';
        else delete document.documentElement.dataset.crmSidebar;
        try {
            if (rail) localStorage.setItem(RAIL_STORAGE_KEY, '1');
            else localStorage.removeItem(RAIL_STORAGE_KEY);
        } catch {}
        _closePop();
        _hideTip();
        if (rail && _state.favoritesEditing) {
            _state.favoritesEditing = false;
            _rerenderMenu();
        }
        _syncFoldButton();
        _notifyGlobalTaskTimerShellChanged();
        window.dispatchEvent(new Event('resize'));
    }

    function _syncFoldButton() {
        const button = document.getElementById('sidebarFoldButton');
        if (!button) return;
        const rail = document.documentElement.dataset.crmSidebar === 'rail';
        button.setAttribute('aria-pressed', rail ? 'true' : 'false');
        button.setAttribute('aria-label', rail ? 'Розгорнути меню' : 'Згорнути меню');
        button.querySelector('.sbn-foot-label').textContent = rail ? 'Розгорнути' : 'Згорнути';
    }

    // js/crm-side-chat.js folds the menu while the chat stands beside a narrow page.
    window.addEventListener('crm:menu-folded', () => { _closePop(); _hideTip(); _syncFoldButton(); });

    function _ensureSidebarFooter() {
        const sidebar = document.getElementById('sidebarNav');
        if (!sidebar) return;
        if (!document.getElementById('sidebarFooter')) {
            const footer = document.createElement('div');
            footer.id = 'sidebarFooter';
            footer.className = 'sbn-footer';
            footer.innerHTML = `<button type="button" class="sbn-foot-button sbn-foot-fold" id="sidebarFoldButton">${_glyph('fold')}<span class="sbn-foot-label"></span></button><button type="button" class="sbn-foot-button sbn-foot-theme" id="sidebarThemeButton"></button>`;
            document.getElementById('sidebarLinks')?.after(footer);
            footer.querySelector('#sidebarFoldButton').addEventListener('click', () => {
                _setSidebarRail(document.documentElement.dataset.crmSidebar !== 'rail');
            });
            footer.querySelector('#sidebarThemeButton').addEventListener('click', _toggleTheme);
            window.addEventListener('crm:theme-changed', _syncThemeLabels);
            document.addEventListener('crm:theme-changed', _syncThemeLabels);
            sidebar.addEventListener('click', event => {
                const star = event.target.closest('[data-sidebar-favorite-star]');
                if (!star) return;
                const href = star.dataset.sidebarFavoriteStar;
                const refusal = _toggleFavorite(href);
                if (refusal && typeof showNotification === 'function') showNotification(refusal, 'warning');
                sidebar.querySelector(`[data-sidebar-favorite-star="${CSS.escape(href)}"]`)?.focus();
            });
            _bindRailTips(sidebar);
        }
        _syncFoldButton();
        _syncThemeLabels();
    }

    // In the narrow column a group opens beside its icon.
    function _toggleGroupFlyout(button, items) {
        const pop = _popElement('sidebarGroupFlyout', button.querySelector('.sbn-group-label')?.textContent || '');
        if (openPop?.anchor === button) {
            _closePop({ restoreFocus: true });
            return;
        }
        pop.innerHTML = `<div class="sbn-pop-title">${_escHtml(button.querySelector('.sbn-group-label')?.textContent)}</div>`;
        items.querySelectorAll('.sbn-row').forEach(row => pop.append(row.cloneNode(true)));
        if (!pop.dataset.arrowsBound) {
            pop.dataset.arrowsBound = '1';
            _bindMenuArrows(pop);
        }
        _openPop(pop, button);
        pop.querySelector('.sbn-row')?.focus();
    }

    let railTip = null;

    function _railTipText(target) {
        if (target.matches('.sbn-group-head')) {
            const count = Number(target.querySelector('.sbn-group-count')?.textContent || 0);
            return `${target.querySelector('.sbn-group-label')?.textContent} · ${count} ${_pluralUk(count, 'пункт', 'пункти', 'пунктів')}`;
        }
        if (target.matches('.sbn-profile')) {
            return ['sidebarIdentityName', 'sidebarIdentityBusiness'].map(id => document.getElementById(id)?.textContent).filter(Boolean).join(' · ') || 'Профіль';
        }
        const label = target.matches('.sbn-bell')
            ? 'Сповіщення'
            : target.querySelector('.sbn-row-label, .sbn-search-label, .sbn-foot-label')?.textContent || '';
        const badge = [...target.querySelectorAll('.sbn-badge')]
            .find(item => !item.hidden && item.style.display !== 'none' && item.textContent);
        return badge ? `${label} · ${badge.textContent}` : label;
    }

    function _pluralUk(count, one, few, many) {
        const mod10 = count % 10;
        const mod100 = count % 100;
        if (mod10 === 1 && mod100 !== 11) return one;
        return mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
    }

    function _hideTip() {
        if (!railTip || railTip.hidden) return;
        if (railTip.matches(':popover-open')) railTip.hidePopover();
        railTip.hidden = true;
    }

    function _bindRailTips(sidebar) {
        const show = event => {
            const target = event.target.closest?.('.sbn-row, .sbn-group-head, .sbn-search, .sbn-bell, .sbn-profile, .sbn-foot-button');
            if (!_isSidebarRail() || !target || openPop || target.closest('.sbn-pop')) {
                _hideTip();
                return;
            }
            const text = _railTipText(target);
            if (!text) return;
            if (!railTip) {
                railTip = document.createElement('div');
                railTip.className = 'sbn-tip';
                railTip.setAttribute('aria-hidden', 'true');
                sidebar.append(railTip);
            }
            railTip.textContent = text;
            _showInTopLayer(railTip);
            const box = target.getBoundingClientRect();
            railTip.style.left = `${box.right + 10}px`;
            railTip.style.top = `${box.top + (box.height - railTip.offsetHeight) / 2}px`;
        };
        sidebar.addEventListener('pointerover', show);
        sidebar.addEventListener('focusin', show);
        sidebar.addEventListener('pointerleave', _hideTip);
        sidebar.addEventListener('focusout', _hideTip);
        sidebar.addEventListener('scroll', _hideTip, true);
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

    // ─── Last known menu ───────────────────────────────────────────
    // Access and the business profile arrive after the page starts. Until then the menu is
    // drawn from the list this same person saw last, so rows do not appear one by one.
    // Only item keys are kept. Every page still checks access itself.
    function _menuItemKey(item) {
        return `${_normalizeExtraHref(item.href)}|${item.label}`;
    }

    function _menuOwnerKey() {
        const { user, role, mode, activeContext, selectedContexts } = JSON.parse(_sidebarRequestScopeKey());
        return user ? JSON.stringify([user, role, mode, activeContext, selectedContexts]) : '';
    }

    function _readLastMenu() {
        try {
            const menu = JSON.parse(localStorage.getItem(LAST_MENU_KEY));
            const valid = menu?.owner && menu.owner === _menuOwnerKey() && menu.pages && Array.isArray(menu.favorites);
            return valid ? menu : null;
        } catch {
            return null;
        }
    }

    function _rememberMenu(scope, extraMenu) {
        try {
            const owner = _menuOwnerKey();
            if (!owner) return;
            const allowed = _allowedTiles();
            const counters = [allowed.tasks && 'focusChipTasks', allowed.leads && 'focusChipFunnel'].filter(Boolean);
            const menu = JSON.stringify({
                owner,
                pages: Object.fromEntries(NAV_ITEMS.filter(item => item.type === 'group')
                    .map(group => [group.key, _visibleGroupItems(group.key, scope).map(_menuItemKey)])),
                favorites: extraMenu.items.map(_menuItemKey),
                counters,
                modes: _getAvailableTimelineModes().length
            });
            if (localStorage.getItem(LAST_MENU_KEY) !== menu) localStorage.setItem(LAST_MENU_KEY, menu);
        } catch {}
    }

    function _previewExtraMenu(preview) {
        const items = preview.favorites
            .map(key => NAV_ITEMS.concat(INTERNAL_SHORTCUT_ITEMS, PRODUCTIVITY_QUICK_ITEMS)
                .find(item => item.href && item.type !== 'group' && _menuItemKey(item) === key))
            .filter(Boolean)
            .map(_toExtraMenuItem);
        return { selectable: items, selectedHrefs: items.map(item => item.href), items };
    }

    function _menuContainer() {
        return document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
    }

    // The real list is final once the page has opened and the business profile is known.
    function _isMenuConfirmed(user, businessContext) {
        if (!_state.menuConfirmed) {
            _state.menuConfirmed = document.body?.classList.contains('shell-ready')
                && Boolean(_sidebarBusinessProfileForContext(businessContext));
        }
        return _state.menuConfirmed;
    }

    // The profile did not come: show what access allows now instead of the remembered list.
    function _confirmMenu() {
        if (_state.menuConfirmed || !document.body?.classList.contains('shell-ready')) return;
        _state.menuConfirmed = true;
        const container = _menuContainer();
        if (container?.id) render('#' + container.id, { refreshOperational: false, refreshTimelineSummary: false });
    }

    // All numbers of the menu appear together, after the first answers have come.
    function _showMenuCounts() {
        document.body?.classList.add('sbn-counts-ready');
    }

    // Items of one group this person may open here, in menu order. Tabs of a page have no
    // row of their own: they open from the page, from search and from favourites.
    function _visibleGroupItems(groupKey, { savedUser, role, businessContext, preview }) {
        if (preview) {
            return NAV_ITEMS.filter(item => item.type !== 'group' && item.group === groupKey && !item.quickAccessOnly && !item.tabOf
                && preview.pages[groupKey]?.includes(_menuItemKey(item)));
        }
        return NAV_ITEMS.filter(item => item.type !== 'group' && item.group === groupKey && !item.quickAccessOnly && !item.tabOf)
            .filter(item => _businessAllowsSidebarItem(item, savedUser, businessContext))
            .filter(item => _isNavItemVisible(item, savedUser, role))
            .filter(item => _sidebarItemHasAvailableTimelineMode(item, savedUser))
            .filter(item => !role || hasAccess(item, role));
    }

    // Phone panel: the same pages and access rules as the menu, with "Menu" always last.
    function _renderTabbar(scope, { currentPath, currentHash }) {
        let bar = document.getElementById('crmTabbar');
        if (typeof isEmbeddedShellMode === 'function' && isEmbeddedShellMode()) return;
        if (!bar) {
            bar = document.createElement('nav');
            bar.id = 'crmTabbar';
            bar.className = 'crm-tabbar';
            bar.setAttribute('aria-label', 'Швидкий перехід');
            bar.addEventListener('click', event => {
                const menu = event.target.closest('#crmTabbarMenu');
                if (menu) _state.setMobileMenuOpen?.(!document.getElementById('sidebarNav').classList.contains('open'), menu);
            });
            document.body.append(bar);
        }
        const pages = PRODUCTIVITY_QUICK_ITEMS.concat(_visibleGroupItems('today', scope));
        const items = TABBAR_PAGES.map(([href, label]) => {
            const item = pages.find(page => page.href === href);
            return item && { ...item, tabLabel: label };
        }).filter(Boolean);
        const badge = item => item.href === '/chat'
            ? '<span class="crm-tabbar-badge" data-badge-type="unread_total" style="display:none"></span>'
            : item.statusKey ? `<span class="crm-tabbar-badge" data-sidebar-status-key="${item.statusKey}" hidden></span>` : '';
        bar.innerHTML = items.map(item => {
            const active = _isSidebarItemActive(item, currentPath, currentHash);
            return `<a class="crm-tabbar-item${active ? ' is-active' : ''}" ${_navItemAttr(item)} href="${_escAttr(_sidebarNavigationHrefForBusinessItem(item, scope.savedUser))}"${active ? ' aria-current="page"' : ''}>${_renderIcon(item.icon)}<span>${item.tabLabel}</span>${badge(item)}</a>`;
        }).join('') + `<button type="button" class="crm-tabbar-item" id="crmTabbarMenu" aria-controls="sidebarNav" aria-expanded="${document.getElementById('sidebarNav')?.classList.contains('open') === true}">${_glyph('menu')}<span>Меню</span></button>`;
        document.body.classList.add('has-crm-tabbar');
    }

    function render(containerSelector, options = {}) {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return;
        const container = document.querySelector(containerSelector || '#sidebarNav .sidebar-links');
        if (!container) return;
        const { currentPath, currentHash } = _currentSidebarLocation();
        const savedUser = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(savedUser);
        const businessContext = window.CrmBusinessContext?.current?.(savedUser);
        const preview = _state.menuPreview = _isMenuConfirmed(savedUser, businessContext) ? null : _readLastMenu();
        const extraMenu = preview ? _previewExtraMenu(preview) : _getExtraMenuModel(role);
        const favorites = new Set(extraMenu.items.map(item => item.href));
        const scope = { savedUser, role, businessContext, preview };

        const listed = new Set(); // a page shared by two groups is listed in the first one only
        const groups = NAV_ITEMS.filter(item => item.type === 'group').map(group => {
            const items = (group.key === 'today' ? PRODUCTIVITY_QUICK_ITEMS.filter(item => item.href === MY_DAY_FAVORITE_HREF) : [])
                .concat(_visibleGroupItems(group.key, scope))
                // A page stands in one place: in the favorites or in its group.
                .filter(item => !favorites.has(_normalizeExtraHref(item.href)))
                .filter(item => !listed.has(item.href) && listed.add(item.href));
            return { ...group, items };
        });
        const favoriteRows = _state.favoritesEditing ? [] : extraMenu.items;
        const activeRow = _state.activeRow = _pickActiveRow(
            favoriteRows.concat(groups.flatMap(group => group.items)), { currentPath, currentHash });
        const openGroup = _pickOpenGroup(groups, role, activeRow);
        const html = groups.map(({ items, ...group }) => {
            if (!items.length) return '';
            const hasActive = _groupHasActive(items, activeRow);
            const open = group.key === openGroup;
            const rows = items.map(item => _renderMenuRow(item, { user: savedUser, inGroup: true })).join('');
            return `<div class="sbn-group" data-group-key="${group.key}">
  <button type="button" class="sbn-group-head${hasActive ? ' has-active' : ''}" onclick="Sidebar.toggleGroup('${group.key}', this)" aria-expanded="${open ? 'true' : 'false'}" aria-controls="sidebarGroupItems-${group.key}">${_renderIcon(group.icon)}<span class="sbn-group-label">${group.label}</span><span class="sbn-group-signal" role="img" aria-label="є термінове" aria-hidden="true"></span><span class="sbn-group-line" aria-hidden="true"></span><span class="sbn-group-count" aria-label="сторінок: ${items.length}">${items.length}</span>${_glyph('chevron', 'sbn-icon sbn-chevron')}</button>
  <div class="sbn-group-items${open ? ' is-open' : ''}" id="sidebarGroupItems-${group.key}"${open ? '' : ' inert'}><div class="sbn-group-inner">${rows}</div></div>
</div>`;
        }).join('');

        const scopeKey = _sidebarRequestScopeKey();
        renderSidebarMarkup(container, html, scopeKey);
        container.classList.add('rendered');
        _state.previewDrawn = Boolean(preview);

        _ensureCommandDeck(extraMenu, scopeKey);
        _ensureSidebarFooter();
        _renderTabbar(scope, { currentPath, currentHash });
        _syncSidebarGroupPanelStates(container);
        _syncNavStatusLabels();
        _syncChatBadges();
        _applyRequiredWorkAvailability(document.getElementById('sidebarNav'), savedUser);
        _placeMenuScroll();
        if (_state.menuConfirmed) _rememberMenu(scope, extraMenu);
        if (options.refreshOperational !== false) _refreshSidebarOperationalWidgets();
        if (options.refreshTimelineSummary !== false) _refreshSidebarTimelineSummary();
    }

    function _currentSidebarLocation() {
        return {
            currentPath: window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/',
            currentHash: location.hash.replace('#', '')
        };
    }

    function _refreshSidebarOperationalWidgets(options = {}) {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return Promise.resolve([]);
        if (!_isAuthenticatedSidebarRuntimeReady()) return Promise.resolve([]);
        const refreshed = Promise.allSettled([
            _fetchLiveBadges(options),
            _refreshTaskMiniWidget(options),
            _refreshFunnelWidget(options),
            _syncFavorites()
        ]);
        if (!_state.countsWaiting) {
            _state.countsWaiting = true;
            void refreshed.then(_showMenuCounts);
        }
        return refreshed;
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
        document.body.classList.remove('shell-baseline', 'page-exiting', 'shell-preview');
        document.body.classList.add('shell-ready');
        document.body.removeAttribute('aria-busy');
        document.documentElement.classList.add('shell-ready');
        _placeMenuScroll();
        const selector = _state.deferredInitialRenderSelector;
        if (selector) {
            _state.deferredInitialRenderSelector = null;
            // Scope hydration normally renders the sidebar during this same turn.
            queueMicrotask(() => {
                if (_state.previewDrawn || !document.querySelector(selector)?.classList.contains('rendered')) render(selector);
            });
        } else if (!_state.menuConfirmed) {
            const container = _menuContainer();
            if (container?.id) render('#' + container.id, { refreshOperational: false, refreshTimelineSummary: false });
        }
        if (!_state.menuConfirmed) setTimeout(_confirmMenu, MENU_SETTLE_MS);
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
        _state.backStep.leaving = false;
        _queueBackStep();
        _syncActiveLinks();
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
        items.classList.toggle('is-open', expanded);
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
        items.toggleAttribute('inert', !expanded);
    }

    function _syncSidebarGroupPanelStates(root = document) {
        root.querySelectorAll('.sbn-group').forEach(group => {
            const items = group.querySelector('.sbn-group-items');
            _setSidebarGroupPanelState(group.querySelector('.sbn-group-head'), items, items?.classList.contains('is-open'));
        });
    }

    function toggleGroup(key, btn) {
        const items = btn?.closest('.sbn-group')?.querySelector('.sbn-group-items');
        if (!items) return;
        if (_isSidebarRail()) {
            _toggleGroupFlyout(btn, items);
            return;
        }
        const open = !items.classList.contains('is-open');
        btn.closest('#sidebarNav, .sidebar-links')?.querySelectorAll('.sbn-group-items.is-open').forEach(other => {
            _setSidebarGroupPanelState(other.closest('.sbn-group').querySelector('.sbn-group-head'), other, false);
        });
        _setSidebarGroupPanelState(btn, items, open);
        _saveGroupState(key, open);
        clearTimeout(_state.groupRevealTimer);
        if (open) _state.groupRevealTimer = setTimeout(_revealGroup, GROUP_OPEN_MS, btn.closest('.sbn-group'));
    }

    // Brings the opened group into view; a group taller than the menu starts at its title.
    function _revealGroup(group) {
        const sidebar = document.getElementById('sidebarNav');
        if (!group.isConnected || !sidebar?.contains(group)) return;
        const { top, bottom } = _menuView(sidebar);
        const box = group.getBoundingClientRect();
        const toTop = box.top - top - MENU_REVEAL_GAP;
        const move = toTop < 0 ? toTop : Math.min(toTop, Math.max(0, box.bottom - bottom + MENU_REVEAL_GAP));
        if (move) _scrollMenuBy(sidebar, move);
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

    // May this person open the item in the current business: the phone list and the search ask here.
    function _canOpenNavItem(item, user, role, context) {
        return hasAccess(item, role) && _businessAllowsSidebarItem(item, user, context)
            && _isNavItemVisible(item, user, role) && _sidebarItemHasAvailableTimelineMode(item, user);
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
            const label = link.querySelector('.sbn-row-label');
            const status = document.createElement('small');
            const prefix = `sidebarWorkAvailability-${++index}`;
            status.id = prefix + '-reason';
            status.textContent = descriptor?.canEnable === false ? 'Модуль ще не розмежовано' : 'Потребує налаштування';
            status.className = 'sbn-row-reason';
            link.querySelector('.sbn-badges')?.remove();
            link.append(status);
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
            _confirmMenu();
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
        const preview = _state.menuPreview;
        if (!preview && !_businessAllowsSidebarItem(item, user)) return [];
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
        if (roomsAvailable || (preview?.modes > 1 && context === 'event_genix')) available.push(SIDEBAR_TIMELINE_MODES[1]);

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
    function _badgeMarkup(badgeType) {
        if (badgeType === 'unread') {
            return '<span class="sbn-badge is-red" data-badge-type="unread_direct" style="display:none"></span>'
                + '<span class="sbn-badge" data-badge-type="unread_groups" style="display:none"></span>';
        }
        return `<span class="sbn-badge" data-badge-type="${badgeType}" style="display:none"></span>`;
    }

    function _syncChatBadges() {
        const state = typeof ChatState !== 'undefined' && ChatState ? ChatState : {};
        const direct = Number(state.directUnread || 0);
        const groups = Number(state.groupUnread || 0);
        _setBadge('unread_direct', direct > 0 ? direct : null, `Особисті повідомлення: ${direct}`);
        _setBadge('unread_total', direct + groups > 0 ? direct + groups : null, `Непрочитані повідомлення: ${direct + groups}`);
        _setBadge('unread_groups', groups > 0 ? groups : null, `Повідомлення в групах: ${groups}`);
    }

    function _badgeTypeFor(item) {
        return String(item?.href || '') === '/chat' ? 'unread' : '';
    }

    // The number beside a menu row; its words stay in the tooltip and for screen readers.
    function _navStatusFor(statusKey) {
        const { tasksOverdue, tasksActive, hotLeads, newLeads, omniNeedsReply } = _commandState;
        if (statusKey === 'tasks') {
            if (tasksOverdue > 0) return { text: _formatSignalCount(tasksOverdue), label: `Мої прострочені задачі: ${tasksOverdue}`, tone: 'critical' };
            if (tasksActive > 0) return { text: _formatSignalCount(tasksActive), label: `Мої відкриті задачі: ${tasksActive}`, tone: 'neutral' };
        }
        if (statusKey === 'leads') {
            if (hotLeads > 0) return { text: _formatSignalCount(hotLeads), label: `Ліди, що чекають понад добу: ${hotLeads} (уся команда)`, tone: 'critical' };
            if (newLeads > 0) return { text: _formatSignalCount(newLeads), label: `Нові ліди: ${newLeads} (уся команда)`, tone: 'neutral' };
        }
        if (statusKey === 'omni' && omniNeedsReply > 0) {
            return { text: _formatSignalCount(omniNeedsReply), label: `Розмови, що чекають відповіді: ${omniNeedsReply} (уся команда)`, tone: 'critical' };
        }
        return null;
    }

    function _paintNavStatus(el) {
        const status = _navStatusFor(el.dataset.sidebarStatusKey);
        el.hidden = !status;
        el.textContent = status?.text || '';
        el.classList.toggle('is-red', status?.tone === 'critical');
        if (status) {
            el.dataset.sidebarStatusTone = status.tone;
            el.setAttribute('aria-label', status.label);
            el.title = status.label;
        } else {
            ['data-sidebar-status-tone', 'aria-label', 'title'].forEach(name => el.removeAttribute(name));
        }
    }

    function _syncNavStatusLabels() {
        document.querySelectorAll('[data-sidebar-status-key]').forEach(_paintNavStatus);
        _syncGroupSignals();
    }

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
        // The counts live on the mode switch of the timeline page. Without the switch
        // there is nothing to paint, so the bookings of the day are not downloaded.
        if (!document.querySelector('[data-sidebar-timeline-mode]')) return;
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
        if (detail.status === 'loading') {
            // The page is reading the same bookings and will publish them itself.
            _setSidebarTimelineSummary({ ...requested, status: 'loading' });
            return;
        }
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

    function _isSidebarTaskOpen(task = {}) {
        return !['done', 'cancelled', 'archived'].includes(String(task.status || 'todo').toLowerCase());
    }

    function _sidebarTaskQuickCountsFromCabinet(cabinet = {}) {
        const stats = cabinet?.stats || {};
        const quick = stats.taskQuick || stats.tasksQuick || {};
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
            open: Number.isFinite(open) && open > 0 ? Math.floor(open) : 0,
            remaining: Number.isFinite(open) && open > 0 ? Math.floor(open) : 0,
            overdue: Number.isFinite(overdue) && overdue > 0 ? Math.floor(overdue) : 0
        };
    }

    // A closed group shows a dot when one of its rows has a red counter.
    function _syncGroupSignals() {
        document.querySelectorAll('#sidebarNav .sbn-group').forEach(group => {
            const urgent = [...group.querySelectorAll('.sbn-badge.is-red')]
                .some(badge => !badge.hidden && badge.style.display !== 'none' && badge.textContent);
            const signal = group.querySelector('.sbn-group-signal');
            signal?.classList.toggle('is-on', urgent);
            signal?.setAttribute('aria-hidden', String(!urgent));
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

    // ═══ LIVE BADGES ═══
    async function _fetchSidebarAlerts(authHeaders, options = {}) {
        const url = _sidebarScopedApiUrl('/api/dashboard/alerts');
        return _coalesceSidebarRequest('alerts', url, () => fetch(url, { headers: authHeaders })
            .then(response => response.ok ? response.json() : null), options);
    }

    // The same number as «Чекають відповіді» on the conversations page.
    async function _fetchOmniNeedsReply(authHeaders, options = {}) {
        const user = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(user);
        const item = { href: '/omni', access: 'omni' };
        if (!role || !hasAccess(item, role) || !_businessAllowsSidebarItem(item, user)) return 0;
        const url = _sidebarScopedApiUrl('/api/omni/stats');
        const payload = await _coalesceSidebarRequest('omni-stats', url, () => fetch(url, { headers: authHeaders })
            .then(response => response.ok ? response.json() : null), options);
        return payload?.success ? _toSidebarCounterValue(payload.data?.needsReply) : null;
    }

    function _setOmniNeedsReply(count) {
        _commandState.omniNeedsReply = _toSidebarCounterValue(count);
        _syncNavStatusLabels();
    }

    async function _fetchLiveBadges(options = {}) {
        if (!_isAuthenticatedSidebarRuntimeReady()) return;
        _cancelOperationalPoll(_fetchLiveBadges);
        const token = localStorage.getItem('pzp_token');
        if (!token) return;
        const requestScope = _sidebarRequestScopeKey('operational-badges');
        try {
            const authHeaders = _sidebarAuthHeaders(token);
            const [alertsR, countersR, omniR] = await Promise.allSettled([
                _fetchSidebarAlerts(authHeaders, options),
                _fetchBusinessLiveCounters(authHeaders, options),
                _fetchOmniNeedsReply(authHeaders, options),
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
            // An unanswered request keeps the last number instead of showing a false empty badge.
            if (omniR.status === 'fulfilled' && omniR.value !== null) _commandState.omniNeedsReply = omniR.value;
            if (liveCounters) {
                _setBadge('leads_new', leadsNew > 0 ? leadsNew : null, `Нові ліди: ${leadsNew} (уся команда). ${scopeLabel}.`);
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

    window.addEventListener('omni:needs-reply', event => _setOmniNeedsReply(event.detail?.count));

    // A new customer message updates the number without waiting for the next poll.
    let _omniNeedsReplyTimer = 0;
    document.addEventListener('ws:omni', () => {
        if (location.pathname.replace(/\.html$/, '') === '/omni') return; // the page reports the number itself
        clearTimeout(_omniNeedsReplyTimer);
        _omniNeedsReplyTimer = setTimeout(async () => {
            const token = localStorage.getItem('pzp_token');
            if (!token || document.visibilityState === 'hidden') return;
            const requestScope = _sidebarRequestScopeKey('omni-needs-reply');
            const count = await _fetchOmniNeedsReply(_sidebarAuthHeaders(token), { force: true }).catch(() => null);
            if (count !== null && requestScope === _sidebarRequestScopeKey('omni-needs-reply')) _setOmniNeedsReply(count);
        }, 2000);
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

    function _sidebarRoleLabel(role) {
        const labels = {
            creator: 'Творець',
            director: 'Директор',
            vice_director: 'Заступник директора',
            senior_manager: 'Старший менеджер',
            manager: 'Менеджер',
            admin: 'Адміністратор',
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
        // One name of the access level everywhere: the shared list first.
        const shared = window.RoleShell?.getRoleLabel?.(key);
        return (key && shared !== key && shared) || labels[key] || key;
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

    function _ensureCommandDeck(extraMenu, scopeKey) {
        const sidebar = document.getElementById('sidebarNav');
        const links = sidebar?.querySelector('.sidebar-links');
        if (!links) return;
        let deck = document.getElementById('sidebarCommandDeck');
        if (!deck) {
            deck = document.createElement('div');
            deck.id = 'sidebarCommandDeck';
            deck.className = 'sidebar-command-deck';
            deck.innerHTML = `<div class="sbn-tools"><button type="button" class="sbn-search" id="sidebarSearchButton" aria-keyshortcuts="Control+K">${_glyph('search')}<span class="sbn-search-label">Пошук</span><kbd class="sbn-kbd" aria-hidden="true">${/Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘K' : 'Ctrl K'}</kbd></button><button type="button" class="sbn-bell" id="sidebarAlertsButton" title="Сповіщення" aria-label="Сповіщення">${_glyph('bell')}<span class="sbn-badge" id="sidebarAlertsBadge" hidden></span></button></div>
<button type="button" class="sbn-profile" id="sidebarIdentityCard" aria-haspopup="menu" aria-expanded="false" aria-controls="sidebarProfileMenu"><span class="sbn-avatar" id="sidebarIdentityAvatar">?</span><span class="sbn-profile-copy"><span class="sbn-profile-name" id="sidebarIdentityName"></span><span class="sbn-profile-role" id="sidebarIdentityRole"></span><span class="sbn-profile-business" id="sidebarIdentityBusiness" hidden></span></span>${_glyph('chevron', 'sbn-icon sbn-chevron')}</button>
<div class="sbn-counters" id="sidebarFocusDeck" role="group" aria-label="Лічильники" hidden>
  <a class="sbn-counter" id="focusChipTasks" href="${_escAttr(_taskEntryHref('/tasks?view=my'))}" data-metric-kind="tasks" hidden><span class="sbn-counter-value" id="focusChipTasksValue">–</span><span class="sbn-counter-label">задачі</span><span class="sbn-counter-scope">мої</span></a>
  <a class="sbn-counter" id="focusChipOverdue" href="${_escAttr(_taskEntryHref('/tasks?view=my&overdue_work=1'))}" data-metric-kind="overdue" hidden><span class="sbn-counter-value" id="focusChipOverdueValue">–</span><span class="sbn-counter-label">прострочені</span><span class="sbn-counter-scope">мої</span></a>
  <button type="button" class="sbn-counter" id="focusChipAlerts" data-metric-kind="alerts" hidden><span class="sbn-counter-value" id="focusChipAlertsValue">–</span><span class="sbn-counter-label">сповіщення</span><span class="sbn-counter-scope">мої</span></button>
  <a class="sbn-counter" id="focusChipFunnel" href="/sales-funnel" data-metric-kind="leads" hidden><span class="sbn-counter-value" id="focusChipFunnelValue">–</span><span class="sbn-counter-label" id="focusChipFunnelLabel">ліди</span><span class="sbn-counter-scope">уся команда</span></a>
</div>`;
            sidebar.insertBefore(deck, links);
            deck.querySelector('#sidebarSearchButton').addEventListener('click', () => {
                if (typeof openGlobalHeaderSearch === 'function') openGlobalHeaderSearch();
            });
            deck.querySelector('#sidebarIdentityCard').addEventListener('click', event => _toggleProfileMenu(event.currentTarget));
            deck.querySelector('#focusChipAlerts').addEventListener('click', openAlerts);
            deck.querySelector('#sidebarAlertsButton').addEventListener('click', openAlerts);
        }
        deck.querySelector('#sidebarSearchButton').hidden = typeof openGlobalHeaderSearch !== 'function';

        let favorites = document.getElementById('sidebarDesignExtras');
        if (!favorites) {
            favorites = document.createElement('section');
            favorites.id = 'sidebarDesignExtras';
            favorites.className = 'sbn-favorites';
            sidebar.insertBefore(favorites, links);
        }
        const html = _favoritesSectionMarkup(extraMenu);
        favorites.hidden = !html;
        renderSidebarMarkup(favorites, html, scopeKey);
        _bindFavorites(favorites);

        _syncSidebarTimelineLauncherState();
        _hydrateCommandDeckUser();
        _syncFocusDeckAccess();
    }

    function _hydrateCommandDeckUser() {
        const user = _getCurrentSidebarUser();
        const card = document.getElementById('sidebarIdentityCard');
        const sidebar = document.getElementById('sidebarNav');
        sidebar?.classList.toggle('has-command-identity', Boolean(user && card));
        if (!user || !card) return;
        const roleKey = _sidebarRoleBadgeKey(user);
        const roleEl = document.getElementById('sidebarIdentityRole');
        const name = user.name || user.username || 'Event Genix';
        _paintUserAvatar(document.getElementById('sidebarIdentityAvatar'), user);
        document.getElementById('sidebarIdentityName').textContent = name;
        // Without a position in the employee card the access level stands in for it.
        roleEl.textContent = _readPosition()?.position || _sidebarRoleLine(user);
        roleEl.dataset.role = roleKey;
        card.dataset.role = roleKey;
        card.setAttribute('aria-label', `${name}, ${roleEl.textContent}. Меню профілю`);
        _syncSidebarBusinessSwitcher(user);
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

    function _showIdentityBusiness(label) {
        const business = document.getElementById('sidebarIdentityBusiness');
        const card = document.getElementById('sidebarIdentityCard');
        if (!business || !card) return;
        business.textContent = label;
        business.hidden = !label;
        const words = ['sidebarIdentityName', 'sidebarIdentityRole', 'sidebarIdentityBusiness']
            .map(id => document.getElementById(id)?.textContent)
            .filter(Boolean);
        card.setAttribute('aria-label', `${words.join(', ')}. Меню профілю`);
    }

    function _businessControlSelector(control) {
        if (control?.id === 'sidebarBusinessContextSelect') return '#sidebarBusinessContextSelect';
        const mode = control?.dataset?.businessScopeMode;
        if (mode) return `[data-business-scope-mode="${mode}"]`;
        return control?.matches?.('.sidebar-business-multi-check') ? `.sidebar-business-multi-check[value="${control.value}"]` : '';
    }

    // The choice of business lives in the profile menu; the caption under the name shows the result.
    function _syncSidebarBusinessSwitcher(user = _getCurrentSidebarUser()) {
        _ensureProfileMenu();
        const host = document.getElementById('sidebarBusinessContextHost');
        const api = window.CrmBusinessContext;
        if (!host || !api?.options || !api?.current) return;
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
            _showIdentityBusiness('');
            return;
        }
        host.hidden = options.length <= 1;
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
        const businessLabelFor = (ctx) => _sidebarBusinessDisplayLabel(ctx, { compact: false });
        const businessFullLabelFor = (ctx) => _sidebarBusinessFullLabel(ctx) || businessLabelFor(ctx);
        host.dataset.activeBusiness = currentContext.key || current;
        if (options.length <= 1) {
            // Nothing to choose: the caption under the name says it all.
            host.innerHTML = '';
            _showIdentityBusiness(businessFullLabelFor(currentContext));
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
        const disabled = _state.businessSwitching ? ' disabled' : '';
        const modeControls = aggregateAllowed ? `
            <div class="sbn-pop-title">Які бізнеси показувати</div>
            <div role="group" aria-label="Режим бізнес-огляду" data-sidebar-business-scope="true">
                ${['single', 'multi', 'all'].map(mode => `<button type="button" class="sbn-menu-item" data-business-scope-mode="${mode}" aria-pressed="${mode === activeMode ? 'true' : 'false'}"${disabled}><span>${scopeLabels[mode]}</span>${mode === activeMode ? '<span class="sbn-menu-value" aria-hidden="true">✓</span>' : ''}</button>`).join('')}
            </div>
            ${scope.readOnly ? '<p class="sbn-pop-note">Огляд без змін</p>' : ''}
            ${activeMode === 'multi' ? `<div role="group" aria-label="Вибрані бізнеси">${options.map(ctx => `<label class="sbn-check"><input class="sidebar-business-multi-check" type="checkbox" value="${_escAttr(ctx.key)}"${selectedSet.has(ctx.key) ? ' checked' : ''}${disabled}><span>${_escHtml(businessFullLabelFor(ctx))}</span></label>`).join('')}</div>` : ''}` : '';
        const rowLabel = activeMode === 'all'
            ? 'Усі бізнеси'
            : (activeMode === 'multi' ? `Бізнесів: ${selectedContexts.length}` : businessFullLabelFor(currentContext));
        host.innerHTML = `<div class="sbn-menu-line" role="separator"></div>
            <div class="sbn-pop-title">Бізнес</div>
            <div class="sbn-business-row">${_glyph('building')}<span class="sbn-business-name" aria-hidden="true">${_escHtml(rowLabel)}</span>
            <select class="sbn-business-select" id="sidebarBusinessContextSelect" data-sidebar-stop-profile="true"${disabled}>
                ${options.map(ctx => `<option value="${_escAttr(ctx.key)}"${ctx.key === current ? ' selected' : ''} data-full-label="${_escAttr(businessFullLabelFor(ctx))}">${_escHtml(businessFullLabelFor(ctx))}</option>`).join('')}
            </select>${_glyph('chevron', 'sbn-icon sbn-chevron')}</div>
            ${showTabPin ? `<button type="button" class="sbn-menu-item" data-sidebar-business-tab-pin aria-pressed="${tabPinned}"${disabled}>${_glyph('pin')}<span>Закріпити бізнес у вкладці</span>${tabPinned ? '<span class="sbn-menu-value" aria-hidden="true">✓</span>' : ''}</button>` : ''}
            ${modeControls}`;
        _showIdentityBusiness(rowLabel);
        if (openPop?.pop.contains(host)) _placePop(openPop.pop, document.getElementById(openPop.anchorId) || openPop.anchor);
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
        const nameText = host.querySelector('.sbn-business-name');
        const finishSwitch = () => {
            if (window.__crmBusinessNavigationPending) return true;
            const container = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
            if (container?.id) render('#' + container.id);
            if (api.hasPageBinding?.()) return false;
            setTimeout(() => window.location.reload(), 50);
            return true;
        };
        // The page may ask about unsaved changes, and an open menu would cover that question.
        const closeBusinessMenu = () => {
            if (openPop?.pop.contains(host)) _closePop({ restoreFocus: true });
        };
        const runBusinessSwitch = async (handler, resetValue = null) => {
            if (_state.businessSwitching) return;
            _state.businessSwitching = true;
            const focused = _businessControlSelector(document.activeElement);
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
                    // The controls were drawn again: a keyboard user stays where they were.
                    if (focused && openPop?.pop.contains(host)) host.querySelector(focused)?.focus();
                }
            }
        };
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
            closeBusinessMenu();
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
                // "Several" stays open: the boxes to tick appear right there.
                if (mode !== 'multi') closeBusinessMenu();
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

    function _escHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function _setCommandDescription(widget, text) {
        if (!widget || !text) return;
        widget.title = text;
        widget.setAttribute('aria-label', text);
    }

    function _setFocusChipOperationalState(widget, count, { red = false, amber = false } = {}) {
        if (!widget) return;
        const safeCount = Math.max(0, Number(count || 0));
        widget.dataset.sidebarCount = String(safeCount);
        widget.classList.toggle('is-red', red);
        widget.classList.toggle('is-amber', amber && !red);
        _syncNavStatusLabels();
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
        // Finished checks are marked as read on the server, so the panel and the bell take their number from there.
        const serverUnread = data?.controlCompletions?.unread;
        const count = Number.isInteger(serverUnread)
            ? serverUnread + unread.filter(alert => alert.type !== 'control_completion').length
            : unread.length;
        const countText = count > 99 ? '99+' : String(count);
        const countEl = document.getElementById('focusChipAlertsValue');
        if (countEl) countEl.textContent = countText;
        const critical = unread.filter(alert => alert.level === 'critical').length;
        const alertTitle = !active.length
            ? 'Сповіщення: усе спокійно. Натисніть, щоб відкрити.'
            : `Сповіщення: ${count} нових${critical ? `, з них критичних ${critical}` : ''}, усього активних ${active.length}. Натисніть, щоб відкрити.`;
        _commandState.alertsActive = active.length;
        _commandState.alertsUnread = count;
        _commandState.alertsCritical = critical;
        _setCommandDescription(widget, alertTitle);
        _setFocusChipOperationalState(widget, count, { red: critical > 0, amber: count > 0 });
        _setCommandDescription(document.getElementById('sidebarAlertsButton'), alertTitle);
        const badge = document.getElementById('sidebarAlertsBadge');
        if (badge) {
            badge.textContent = count ? countText : '';
            badge.hidden = !count;
            badge.classList.toggle('is-red', critical > 0);
        }
    }

    function openAlerts(event) {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        if (typeof _ensureAlertElements === 'function') _ensureAlertElements();
        if (typeof toggleAlertsPanel === 'function') {
            // stopPropagation above keeps the column from closing itself, and an open phone menu covers the panel.
            if (document.body.classList.contains('sidebar-mobile-open')) _state.setMobileMenuOpen?.(false, _state.mobileMenuOpener);
            toggleAlertsPanel(event);
            return;
        }
        window.location.href = '/dashboard';
    }

    // «Мої» open and overdue tasks. The light route answers with the same two numbers
    // as the cabinet of «Мій день»; the cabinet stays the source until it is available.
    async function _readSidebarTaskCounts(headers, options = {}, isCurrentRead = () => true) {
        const read = (kind, path) => {
            const url = _sidebarScopedApiUrl(path);
            return _coalesceSidebarRequest(kind, url, () => fetch(url, { headers, keepalive: true })
                .then(response => response.ok ? response.json() : null), options);
        };
        const light = await read('task-counters', '/api/tasks/my-counters');
        if (light?.success && light.counters) {
            return {
                open: _toSidebarCounterValue(light.counters.open),
                overdue: _toSidebarCounterValue(light.counters.overdue)
            };
        }
        if (!isCurrentRead()) return null;
        const cabinet = await read('task-cabinet', '/api/tasks/my-cabinet');
        return cabinet?.success ? _sidebarTaskQuickCountsFromCabinet(cabinet) : null;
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
            _commandState.tasksOverdue = 0;
            _syncFocusDeckAccess();
            return;
        }
        _syncFocusDeckAccess();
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
            const counts = await _readSidebarTaskCounts(authHeaders, options, isCurrentRead);
            if (!isCurrentRead()) return;
            if (!counts) {
                _scheduleOperationalPoll(_refreshTaskMiniWidget);
                return;
            }
            const activeCount = counts.open;
            const overdueCount = counts.overdue;
            const countEl = document.getElementById('focusChipTasksValue');
            const overdueEl = document.getElementById('focusChipOverdueValue');
            const overdueWidget = document.getElementById('focusChipOverdue');
            if (countEl) countEl.textContent = _formatTaskWidgetCount(activeCount);
            if (overdueEl) overdueEl.textContent = _formatTaskWidgetCount(overdueCount);
            const openHint = myDayTarget ? 'відкрити «Мій день»' : 'відкрити всі задачі';
            _state.taskWidgetLoaded = true;
            _commandState.tasksActive = activeCount;
            _commandState.tasksOverdue = overdueCount;
            _setCommandDescription(widget, `Мої відкриті задачі: ${activeCount}. Натисніть, щоб ${openHint}.`);
            _setCommandDescription(overdueWidget, `Мої прострочені задачі: ${overdueCount}. Натисніть, щоб відкрити їх.`);
            _setFocusChipOperationalState(widget, activeCount);
            _setFocusChipOperationalState(overdueWidget, overdueCount, { red: overdueCount > 0 });
        } catch {}
        if (isCurrentRead()) _scheduleOperationalPoll(_refreshTaskMiniWidget);
    }

    function _renderFunnelWidgetUnavailable(widget) {
        const countEl = document.getElementById('focusChipFunnelValue');
        if (countEl) countEl.textContent = '–';
        _setCommandDescription(widget, 'Ліди: не вдалося оновити лічильник. Натисніть, щоб відкрити ліди.');
        widget.classList.remove('is-red', 'is-amber');
    }

    async function _refreshFunnelWidget(options = {}) {
        if (!_isAuthenticatedSidebarRuntimeReady()) return;
        _cancelOperationalPoll(_refreshFunnelWidget);
        const widget = document.getElementById('focusChipFunnel');
        if (!widget) return;
        const user = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(user);
        const leadItem = { href: '/sales-funnel', access: 'leads' };
        const canSeeFunnel = (role ? hasAccess(leadItem, role) : true) && _businessAllowsSidebarItem(leadItem, user);
        _syncFocusDeckAccess(canSeeFunnel);
        if (!canSeeFunnel) {
            widget.hidden = true;
            return;
        }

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
            const labelEl = document.getElementById('focusChipFunnelLabel');
            if (countEl) countEl.textContent = displayCount > 99 ? '99+' : String(displayCount);
            if (labelEl) labelEl.textContent = _pluralUk(displayCount, 'лід', 'ліди', 'лідів');
            const funnelTitle = actionCount > 0
                ? `Ліди: чекають понад добу — ${actionCount}, усього нових — ${newCount}, уся команда. Натисніть, щоб відкрити ліди.`
                : `Ліди: нових лідів — ${newCount}, уся команда. Натисніть, щоб відкрити ліди.`;
            _commandState.hotLeads = actionCount;
            _commandState.newLeads = newCount;
            _setCommandDescription(widget, `${funnelTitle} ${scopeLabel}.`);
            _setFocusChipOperationalState(widget, displayCount, { amber: actionCount > 0 });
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

    // Which counters the person may see at all; the choice in the profile comes on top.
    function _allowedTiles(forceFunnelAccess = null) {
        const user = _getCurrentSidebarUser();
        const role = _getSidebarActiveRole(user);
        const leadItem = { href: '/sales-funnel', access: 'leads' };
        const preview = _state.menuPreview;
        const canSeeTasks = preview ? preview.counters?.includes('focusChipTasks') === true : _canSeeSidebarTaskSurface(user);
        const canSeeFunnel = preview ? preview.counters?.includes('focusChipFunnel') === true : forceFunnelAccess === null
            ? ((role ? hasAccess(leadItem, role) : true) && _businessAllowsSidebarItem(leadItem, user))
            : !!forceFunnelAccess;
        return { tasks: canSeeTasks, overdue: canSeeTasks, alerts: true, leads: canSeeFunnel };
    }

    function _syncFocusDeckAccess(forceFunnelAccess = null) {
        const deck = document.getElementById('sidebarFocusDeck');
        if (!deck) return;
        const allowed = _allowedTiles(forceFunnelAccess);
        const chosen = _readTiles();
        let shown = 0;
        for (const tile of SIDEBAR_TILES) {
            const visible = allowed[tile.key] && chosen.includes(tile.key);
            const element = document.getElementById(tile.id);
            if (element) element.hidden = !visible;
            if (visible) shown += 1;
        }
        deck.hidden = shown === 0;
        deck.dataset.visibleCount = String(shown);
    }

    // The switches of the profile page: only counters this person may see.
    function tileOptions() {
        const allowed = _allowedTiles();
        const chosen = _readTiles();
        return SIDEBAR_TILES.filter(tile => allowed[tile.key])
            .map(({ key, label, hint }) => ({ key, label, hint, enabled: chosen.includes(key) }));
    }

    // Set before the first paint of the menu, so a narrow column does not jump.
    try {
        if (localStorage.getItem(RAIL_STORAGE_KEY) === '1') document.documentElement.dataset.crmSidebar = 'rail';
    } catch {}

    function initUserCard({ commandDeckCurrent = false } = {}) {
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) return;
        let user = _getCurrentSidebarUser();
        if (!user) return;
        if (!commandDeckCurrent) {
            _hydrateCommandDeckUser();
            _syncFocusDeckAccess();
        }
        if (!_state.roleRenderApplied && Object.keys(_getGroupState()).length === 0) {
            _state.roleRenderApplied = true;
            const links = document.querySelector('#sidebarLinks') || document.querySelector('#sidebarNav .sidebar-links');
            if (links?.id) render('#' + links.id);
        }
        void _ensureAgentsEntry();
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

    // ═══ TOGGLE SIDEBAR (mobile/desktop) ══════════════════════════
    function initToggle() {
        const toggle = document.getElementById('sidebarToggle');
        const sidebar = document.getElementById('sidebarNav');
        const overlay = document.getElementById('sidebarOverlay');
        _ensureSidebarCollapseButton(sidebar);
        if (sidebar) sidebar.dataset.sidebarStateOwner = 'aurora';
        const isMobileSidebar = _isMobileSidebar;
        const background = new Set();
        const setBackgroundInert = () => {
            for (let branch = sidebar; branch && branch !== document.body; branch = branch.parentElement) {
                for (const sibling of branch.parentElement.children) {
                    if (sibling === branch || sibling === overlay || sibling.inert || sibling.hidden
                        || sibling.classList.contains('crm-tabbar')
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
            sidebar.classList.toggle('open', nextOpen);
            if (overlay) {
                overlay.classList.toggle('hidden', !nextOpen);
                overlay.setAttribute('aria-hidden', nextOpen ? 'false' : 'true');
            }
            [toggle, document.getElementById('crmTabbarMenu')].forEach(button => button?.setAttribute('aria-expanded', String(nextOpen)));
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
                _placeMenuScroll();
                if (!_state.menuTouched) _revealActiveRow({ smooth: false });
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
                const opener = _state.mobileMenuOpener?.isConnected ? _state.mobileMenuOpener : toggle;
                opener?.focus({ preventScroll: true });
            }
            _queueBackStep();
        };
        _state.setMobileMenuOpen = (open, opener) => {
            _state.mobileMenuOpener = opener;
            setMobileSidebarOpen(open);
        };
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
                _state.mobileMenuOpener = toggle;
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
                if (event.key === 'Escape' && !openPop && sidebar.classList.contains('open')) {
                    setMobileSidebarOpen(false);
                }
            });
            window.addEventListener('resize', () => {
                setMobileSidebarOpen(isMobileSidebar() && sidebar.classList.contains('open'));
            });
        }
        if (sidebar && !sidebar.classList.contains('open')) sidebar.inert = isMobileSidebar();
        _bindBackStep();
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
                const link = e.target.closest('.sbn-row, .sbn-counter, .sbn-search, [data-sidebar-timeline-mode], a.sbn-menu-item');
                if (!link) return;
                if (isMobileSidebar()) setMobileSidebarOpen(false);
            });
        }
    }

    function checkPageAccess() {
        const currentPath = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
        if (typeof canAccessPage === 'function' && !canAccessPage(currentPath)) {
            window.location.href = '/';
        }
    }

    function init(containerSelector, { deferInitialRender = false } = {}) {
        document.body.classList.add('shell-baseline');
        setTimeout(_showMenuCounts, MENU_SETTLE_MS);
        if (globalThis.CrmChatApp?.active && !globalThis.CrmChatApp.menuEnabled) {
            void _ensureSidebarBusinessProfile();
            _bindShellLifecycleRecovery();
            return;
        }
        _ensureCollapsedGroupsBaseline();
        if (deferInitialRender) _state.deferredInitialRenderSelector = containerSelector || '#sidebarNav .sidebar-links';
        if (!deferInitialRender || _readLastMenu()) render(containerSelector, deferInitialRender ? { refreshOperational: false, refreshTimelineSummary: false } : {});
        void _ensureSidebarBusinessProfile();
        _ensureProfileMenu();
        _startShellPreview();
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

    // ─── Menu position between pages (one per browser tab) ─────────
    function _saveMenuScroll() {
        const sidebar = document.getElementById('sidebarNav');
        const top = _state.menuTouched ? sidebar?.scrollTop : _state.menuTop;
        if (!Number.isFinite(top)) return;
        try { sessionStorage.setItem(MENU_SCROLL_KEY, String(Math.round(top))); } catch {}
    }

    // The menu grows while access is loading, so its place is set again whenever its height
    // changes, until the person moves it.
    function _placeMenuScroll() {
        const sidebar = document.getElementById('sidebarNav');
        if (!sidebar?.clientHeight || _state.menuTouched || _state.menuHeight === sidebar.scrollHeight) return;
        _state.menuHeight = sidebar.scrollHeight;
        if (_state.menuTop === null) {
            try { _state.menuTop = Number(sessionStorage.getItem(MENU_SCROLL_KEY)) || 0; } catch { _state.menuTop = 0; }
        }
        sidebar.scrollTop = _state.menuTop;
        _revealActiveRow({ smooth: false });
    }

    function _revealActiveRow({ smooth = true } = {}) {
        const sidebar = document.getElementById('sidebarNav');
        const rows = [...sidebar?.querySelectorAll('.sbn-row[aria-current="page"]') || []].filter(row => row.offsetParent && !row.closest('[inert]:not(#sidebarNav)'));
        if (!rows.length) return;
        const { top: viewTop, bottom } = _menuView(sidebar);
        const moves = rows.map(row => {
            const box = row.getBoundingClientRect();
            if (box.top < viewTop) return box.top - viewTop - MENU_REVEAL_GAP;
            return box.bottom > bottom ? box.bottom - bottom + MENU_REVEAL_GAP : 0;
        });
        // A favourite page is listed twice: one visible row is enough.
        if (moves.includes(0)) return;
        const top = moves.reduce((best, move) => (Math.abs(move) < Math.abs(best) ? move : best));
        _scrollMenuBy(sidebar, top, smooth);
    }

    // The part of the menu that is not covered by the search on top and the row at the bottom.
    function _menuView(sidebar) {
        const view = sidebar.getBoundingClientRect();
        const footer = sidebar.querySelector('.sbn-footer')?.getBoundingClientRect();
        const tools = sidebar.querySelector('.sbn-tools');
        const pinned = tools && window.getComputedStyle?.(tools).position === 'sticky' ? tools.getBoundingClientRect().height : 0;
        return { top: view.top + pinned, bottom: footer?.height ? Math.min(view.bottom, footer.top) : view.bottom };
    }

    function _scrollMenuBy(sidebar, top, smooth = true) {
        const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        _state.menuTop = Math.max(0, sidebar.scrollTop + top);
        sidebar.scrollBy({ top, behavior: calm || !smooth ? 'auto' : 'smooth' });
    }

    function _bindMenuScroll() {
        const sidebar = document.getElementById('sidebarNav');
        if (!sidebar || sidebar.dataset.sidebarScrollBound === 'true') return;
        sidebar.dataset.sidebarScrollBound = 'true';
        const touched = () => {
            _state.menuTouched = true;
        };
        ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach(name => sidebar.addEventListener(name, touched, { passive: true }));
        window.addEventListener('pagehide', _saveMenuScroll);
    }

    // ─── Page frame while a page opens ─────────────────────────────
    // The menu stays in its place and grey blocks stand where the page will be.
    function _ensureShellSkeleton() {
        let skeleton = document.getElementById('crmShellSkeleton');
        if (!skeleton) {
            skeleton = document.createElement('div');
            skeleton.id = 'crmShellSkeleton';
            skeleton.className = 'crm-shell-skeleton';
            skeleton.setAttribute('aria-hidden', 'true');
            skeleton.innerHTML = `<div class="crm-shell-skeleton-bar"></div><div class="crm-shell-skeleton-title"></div><div class="crm-shell-skeleton-cards">${'<i></i>'.repeat(6)}</div>`;
            document.body.append(skeleton);
        }
        const sidebar = document.getElementById('sidebarNav');
        const left = sidebar && !_isMobileSidebar() ? Math.max(0, Math.round(sidebar.getBoundingClientRect().right)) : 0;
        skeleton.style.setProperty('--crm-shell-left', `${left}px`);
    }

    // Shows the frame of the new page before its access check has finished. Pages keep their
    // own content hidden until then, and the sign-in screen never gets the frame.
    function _startShellPreview() {
        const { classList } = document.body;
        if (classList.contains('shell-ready') || classList.contains('auth-screen') || !document.getElementById('mainApp')) return;
        if (typeof isEmbeddedShellMode === 'function' && isEmbeddedShellMode()) return;
        try {
            if (!localStorage.getItem('pzp_token') || !_getCurrentSidebarUser()) return;
        } catch {
            return;
        }
        classList.add('shell-preview');
        _ensureShellSkeleton();
        _placeMenuScroll();
        setTimeout(() => classList.remove('shell-preview'), SHELL_PREVIEW_MAX_MS);
    }

    function _highlightPressed(link) {
        const pressed = link.dataset.navItem;
        if (!pressed) return;
        document.querySelectorAll('[data-nav-item]').forEach(item => _setLinkActive(item, item.dataset.navItem === pressed));
    }

    // ─── Page transition animations ────────────────────────────────
    function _initPageTransitions() {
        _bindActiveLinks();
        _bindMenuScroll();
        if (_state.transitionsBound) return;
        _state.transitionsBound = true;

        document.addEventListener('click', (e) => {
            const link = e.target.closest('.sidebar-links .sbn-row[href], #sidebarDesignExtras .sbn-row[href], #sidebarGroupFlyout .sbn-row[href], .sbn-counter[href], #crmTabbar a[href]');
            if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            if (!link || link.getAttribute('onclick') || link.target === '_blank' || link.getAttribute('aria-disabled') === 'true') return;
            const href = link.getAttribute('href');
            if (!href || href.startsWith('#')) return;

            // Same-page hash navigation (e.g. /designs#catalogs while on /designs)
            const hrefBase = href.split('#')[0];
            const hrefHash = href.includes('#') ? href.split('#')[1] : '';
            const currentBase = window.location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
            if (hrefBase === currentBase) {
                if (hrefHash) {
                    e.preventDefault();
                    _openHashFromMenu('#' + hrefHash);
                    return;
                }
                // Same path, no hash — already on page, do nothing
                if (!window.location.hash) return;
            }

            e.preventDefault();
            _state.backStep.leaving = true;
            _recordRedirectDiagnostic('navigation-click', {
                stage: 'sidebar-click',
                targetRoute: href
            });
            _saveMenuScroll();
            _ensureShellSkeleton();
            _highlightPressed(link);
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
                _openFromMenu(href);
            };
            if (typeof requestAnimationFrame === 'function') {
                // The second frame lets the pressed row and the grey blocks reach the screen first.
                requestAnimationFrame(() => requestAnimationFrame(navigate));
                setTimeout(navigate, 120);
            } else {
                navigate();
            }
        });
    }

    async function _retryUserCard() {
        initUserCard();
        const avatarEl = document.getElementById('sidebarIdentityAvatar');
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
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && _isAuthenticatedSidebarRuntimeReady()) void _syncFavorites();
    });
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
    window.addEventListener('agent-work:status', () => { void _ensureAgentsEntry({ fresh: true }); });
    window.addEventListener('crm:authenticated-runtime-ready', () => {
        void _ensureSidebarBusinessProfile();
        _refreshSidebarOperationalWidgets();
        _queueSidebarTimelineScopeRefresh();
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
        tileOptions,
        saveTile,
        async initialAlertData() {
            const scope = _sidebarRequestScopeKey('alerts');
            const data = await _fetchSidebarAlerts(_sidebarAuthHeaders());
            if (scope !== _sidebarRequestScopeKey('alerts')) throw new Error('Alert scope changed');
            return data;
        },
        refreshTaskMiniWidget: _refreshTaskMiniWidget,
        initUserCard,
        setProfileMenuActive(enabled) { moveSignOut?.(enabled); },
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
                    || !_canOpenNavItem(item, user, role, context)) continue;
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
        canOpenItem(item) {
            const user = _getCurrentSidebarUser();
            const role = _getSidebarActiveRole(user);
            return Boolean(user && role)
                && _canOpenNavItem(item, user, role, window.CrmBusinessContext?.current?.(user));
        },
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
