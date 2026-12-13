/**
 * js/dashboard-page.js — Dashboard page logic (v0.50.11)
 * Personalized widget dashboard: day orientation banner + flat 12-column widget grid.
 * Legacy layout fields (layout.boardState etc.) are passed through untouched for saved layouts.
 */

const DashboardPage = (() => {
    function notifyDashboardIssue(message) {
        const text = String(message || 'Не вдалося виконати дію');
        if (typeof showNotification === 'function') {
            showNotification(text, 'error');
            return;
        }
        console.warn('[dashboard]', text);
    }

    function normalizeDashboardApiResult(errorOrPayload = {}, fallbackMessage = 'Не вдалося зберегти налаштування dashboard') {
        if (typeof normalizeApiErrorResult === 'function') {
            return normalizeApiErrorResult(errorOrPayload, fallbackMessage);
        }
        if (errorOrPayload?.success) return errorOrPayload;
        const payload = errorOrPayload instanceof Error
            ? { error: errorOrPayload.message, offline: true }
            : (errorOrPayload || {});
        return {
            ...payload,
            success: false,
            error: payload.error || payload.message || fallbackMessage,
            offline: Boolean(payload.offline),
            status: payload.status || null,
            requestId: payload.requestId || payload.request_id || null
        };
    }

    async function dashboardMutationJson(resp, fallbackMessage) {
        if (typeof handleAuthError === 'function' && handleAuthError(resp)) {
            return normalizeDashboardApiResult({ status: resp?.status || 401 }, fallbackMessage);
        }
        const payload = await resp.json().catch(() => ({}));
        if (!resp.ok || payload?.success === false) {
            return normalizeDashboardApiResult({ ...payload, status: resp.status }, fallbackMessage);
        }
        return payload;
    }

    // Widget definitions — all available widgets
    const WIDGET_DEFS = {
        quick_stats:    { icon: '📊', title: 'Швидка статистика' },
        tasks:          { icon: '📋', title: 'Мої задачі' },
        my_focus:       { icon: '🎯', title: 'Мій фокус' },
        nearest_event: { icon: '🎬', title: 'Найближча подія' },
        bookings_today: { icon: '📅', title: 'Бронювання сьогодні' },
        my_schedule:    { icon: '🕐', title: 'Мій графік' },
        team_online:    { icon: '👥', title: 'Команда онлайн' },
        alerts:         { icon: '🔔', title: 'Сповіщення' },
        event_risk_summary: { icon: '⚠️', title: 'Ризики подій' },
        exceptions:     { icon: '🚨', title: 'Що потребує уваги' },
        leads_new:      { icon: '🔥', title: 'Ліди на етапі «Нові»' },
        funnel:         { icon: '◈', title: 'Воронка' },
        finance_today:  { icon: '💰', title: 'Фінанси сьогодні' },
        weather:        { icon: '🌤', title: 'Погода' },
        currency:       { icon: '💱', title: 'Курси валют' },
        announcements:  { icon: '📢', title: 'Оголошення' },
        reports_today:  { icon: '📋', title: 'Звіти сьогодні' },
        staff_today:    { icon: '👷', title: 'Хто на зміні' },
        team_tasks:     { icon: '📝', title: 'Задачі команди' },
        hr_overview:    { icon: '🏥', title: 'HR дайджест' },
        director_pnl:   { icon: '💹', title: 'Вартість бронювань' },
    };
    const DASHBOARD_REVENUE_WIDGETS = new Set([
        'finance_today',
        'reports_today',
        'director_pnl'
    ]);
    const WIDGET_DATA_TTL_MS = 90 * 1000;
    const DAY_ORIENTATION_SOURCE_TYPES = ['nearest_event', 'my_focus', 'funnel'];
    const DAY_ORIENTATION_SOURCE_LABELS = {
        nearest_event: 'найближча подія',
        my_focus: 'мій фокус',
        funnel: 'воронка'
    };
    // Lead stage names come from js/lead-dictionary.js (L-13); only keys outside it live here.
    const FUNNEL_STAGE_LABELS = Object.freeze({
        booked: 'Заброньовано'
    });
    const DASHBOARD_TODAY_DEFAULT_WIDGETS = Object.freeze([
        'quick_stats',
        'my_focus',
        'nearest_event',
        'funnel',
        'bookings_today',
        'staff_today',
        'team_online',
        'event_risk_summary',
        'weather',
        'tasks',
        'my_schedule',
        'alerts'
    ]);
    const DASHBOARD_RECOMMENDED_WIDGET_SETS = {
        creator: ['quick_stats', 'my_focus', 'nearest_event', 'funnel', 'bookings_today', 'event_risk_summary', 'staff_today', 'team_tasks'],
        director: ['quick_stats', 'my_focus', 'nearest_event', 'funnel', 'bookings_today', 'event_risk_summary', 'staff_today', 'team_tasks'],
        vice_director: ['quick_stats', 'my_focus', 'nearest_event', 'funnel', 'bookings_today', 'event_risk_summary', 'staff_today', 'team_tasks'],
        senior_manager: ['quick_stats', 'my_focus', 'nearest_event', 'funnel', 'leads_new', 'bookings_today'],
        manager: ['quick_stats', 'my_focus', 'nearest_event', 'funnel', 'leads_new', 'bookings_today'],
        admin: ['quick_stats', 'my_focus', 'nearest_event', 'bookings_today', 'event_risk_summary', 'staff_today'],
        hr: ['my_focus', 'hr_overview', 'staff_today', 'team_online'],
        art_director: ['my_focus', 'nearest_event', 'tasks', 'bookings_today'],
        _default: ['my_focus', 'nearest_event', 'my_schedule', 'bookings_today']
    };

    const DASHBOARD_WIDGET_SIZES = {
        quick_stats: 'full',
        my_focus: 'wide',
        nearest_event: 'standard',
        funnel: 'standard',
        bookings_today: 'standard',
        staff_today: 'standard',
        team_online: 'standard',
        event_risk_summary: 'standard',
        announcements: 'standard',
        weather: 'standard',
        currency: 'standard',
        alerts: 'standard'
    };

    let _config = createDefaultDashboardConfig();
    let _widgetData = {};
    let _widgetDataMeta = {};
    const _widgetDataRequests = new Map();
    const _widgetDataContextKeys = new Map();
    const _widgetInvalidationVersions = new Map();
    let _dashboardSessionKey = 'eg_dashboard_session_guest';
    let _dashboardConfigWritable = true;
    let _dashboardConfigLoadError = null;
    let _dashboardLocalRevision = 0;
    let _dashboardLastConfirmedRevision = 0;
    let _dashboardServerRevision = null;
    let _dashboardSaveSequence = Promise.resolve();
    let _dashboardInitPromise = null;
    let _dashboardConfigState = 'idle';
    let _dashboardViewportBound = false;
    let _settingsOverlayInitialState = '';
    const _dashboardTaskCompletionPending = new Set();
    const _dashboardTaskCompletionErrors = new Map();
    const _dashboardTaskActionPending = new Set();
    const _dashboardTaskActionErrors = new Map();
    let _dashboardDayOrientationDateKey = '';
    let _dashboardDayOrientationClock = null;
    let _dashboardDayOrientationLoading = false;

    function createDefaultDashboardConfig() {
        return {
            widgets: [...DASHBOARD_TODAY_DEFAULT_WIDGETS],
            layout: {},
            theme: 'default'
        };
    }

    function deepClone(value) {
        return JSON.parse(JSON.stringify(value));
    }

    function safeObject(value, fallback = {}) {
        if (value && typeof value === 'object' && !Array.isArray(value)) return value;
        return fallback;
    }

    function canUseWidget(widgetKey) {
        return canUseWidgetForRole(widgetKey, getEffectiveDashboardRole());
    }

    function canUseDashboardAction(action, type = 'action') {
        const resolver = window.resolveCapability;
        const user = AppState.currentUser;
        if (typeof resolver !== 'function' || !user) return false;

        try {
            const realDecision = resolver(user, action, {
                type,
                previewRole: ''
            });
            if (realDecision?.allowed !== true) return false;

            const previewRole = String(window.RolePreview?.getPreviewRole?.() || '').trim();
            if (!previewRole) return true;
            return resolver(user, action, {
                type,
                previewRole,
                ignoreServer: true
            })?.allowed === true;
        } catch (err) {
            console.warn(`[dashboard] Capability resolution failed for ${action}:`, err);
            return false;
        }
    }

    function canViewDashboardRevenue() {
        return canUseDashboardAction('view_revenue');
    }

    function getRecommendedDashboardWidgets(role = getEffectiveDashboardRole()) {
        const recommended = DASHBOARD_RECOMMENDED_WIDGET_SETS[role] || DASHBOARD_RECOMMENDED_WIDGET_SETS._default;
        return normalizeDashboardWidgets(recommended).filter(key => canUseWidgetForRole(key, role));
    }

    function getWidgetPresentationSize(widgetKey) {
        const value = _config?.layout?.widgetSizes?.[widgetKey] || DASHBOARD_WIDGET_SIZES[widgetKey];
        return ['standard', 'wide', 'full'].includes(value) ? value : 'standard';
    }

    // AC-24/AC-26: mirrors services/dashboardWidgetAccess.js. Each gated widget maps to one
    // registry capability; null means a personal/public widget open to every dashboard user.
    const DASHBOARD_WIDGET_CAPABILITIES = Object.freeze({
        tasks: null,
        my_focus: null,
        nearest_event: null,
        my_schedule: null,
        alerts: null,
        announcements: null,
        weather: null,
        personal_tasker: 'dashboard.widget.personal_tasker',
        bookings_today: 'dashboard.widget.bookings_today',
        quick_stats: 'dashboard.widget.operations_overview',
        event_risk_summary: 'dashboard.widget.operations_overview',
        catalogs: 'dashboard.widget.operations_overview',
        week_bookings: 'dashboard.widget.operations_overview',
        exceptions: 'dashboard.widget.exceptions',
        team_online: 'dashboard.widget.team_online',
        team_tasks: 'dashboard.widget.team_overview',
        task_health: 'dashboard.widget.team_overview',
        account_stats: 'dashboard.widget.team_overview',
        staff_today: 'dashboard.widget.staff_today',
        currency: 'dashboard.widget.currency',
        finance_today: 'dashboard.widget.finance_today',
        reports_today: 'dashboard.widget.reports_today',
        director_pnl: 'dashboard.widget.director_pnl',
        content_pipeline: 'dashboard.widget.content_pipeline',
        operations: 'dashboard.widget.operations',
        leads_new: '/sales-funnel',
        funnel: '/sales-funnel',
        hr_overview: 'hr.staff.view'
    });
    // Server answer from GET /api/dashboard/config (widgetAccess); null until it is loaded.
    let _dashboardWidgetAccess = null;

    function setDashboardWidgetAccess(list) {
        _dashboardWidgetAccess = Array.isArray(list) ? new Set(list.map(String)) : null;
    }

    function canAccessDashboardWidget(widgetKey) {
        if (!Object.prototype.hasOwnProperty.call(DASHBOARD_WIDGET_CAPABILITIES, widgetKey)) return false;
        const previewRole = String(window.RolePreview?.getPreviewRole?.() || '').trim();
        if (_dashboardWidgetAccess && !_dashboardWidgetAccess.has(widgetKey)) return false;
        const capability = DASHBOARD_WIDGET_CAPABILITIES[widgetKey];
        if (!capability) return true;
        if (_dashboardWidgetAccess && !previewRole) return true;
        return canUseDashboardAction(capability, capability.startsWith('/') ? 'page' : 'action');
    }

    function canUseWidgetForRole(widgetKey, role) {
        const def = WIDGET_DEFS[widgetKey];
        if (!def) return false;
        if (['my_schedule', 'staff_today'].includes(widgetKey) && typeof resolveCapability === 'function'
            && (!resolveCapability(AppState.currentUser, 'hr.schedule.view', { type: 'action' }).allowed
                || resolveCapability(AppState.currentUser, '/staff', { type: 'page' }).source === 'explicit_deny')) return false;
        if (DASHBOARD_REVENUE_WIDGETS.has(widgetKey) && !canViewDashboardRevenue()) return false;
        return canAccessDashboardWidget(widgetKey);
    }

    function normalizeDashboardServerRevision(value) {
        if (value === null || value === undefined) return null;
        const text = String(value || '').trim();
        return text || null;
    }

    function normalizeDashboardConfig(config) {
        const defaults = createDefaultDashboardConfig();
        const source = safeObject(config, {});
        // Legacy board fields (layout.boardState, layout.boardMeta, scene options) are carried
        // through untouched: the board editor is gone, but saved layouts must round-trip losslessly.
        return {
            ...defaults,
            ...source,
            layout: { ...safeObject(source.layout, {}) },
            widgets: normalizeDashboardWidgets(source.widgets || defaults.widgets),
            theme: source.theme || defaults.theme,
            serverRevision: normalizeDashboardServerRevision(source.serverRevision || source.server_revision || source.configRevision || source.updatedAt || source.updated_at)
        };
    }

    function applyDashboardConfig(config) {
        _config = normalizeDashboardConfig(config);
        _dashboardServerRevision = normalizeDashboardServerRevision(_config.serverRevision);
        return _config;
    }

    function dashboardSessionKeyForUser(user = AppState.currentUser || {}) {
        const id = user.id || user.username || user.name || 'guest';
        return `eg_dashboard_session_${id}`;
    }

    function setDashboardSessionKey() {
        _dashboardSessionKey = dashboardSessionKeyForUser(AppState.currentUser || {});
    }

    function touchDashboardConfigRevision() {
        _dashboardLocalRevision += 1;
        return _dashboardLocalRevision;
    }

    function currentDashboardUserIdentity() {
        const user = AppState.currentUser || {};
        return {
            id: user.id == null ? '' : String(user.id),
            username: String(user.username || ''),
            name: String(user.name || '')
        };
    }

    function captureDashboardSaveContext() {
        const user = AppState.currentUser || {};
        const sessionSnapshot = typeof captureApiAuthSessionSnapshot === 'function'
            ? captureApiAuthSessionSnapshot(user)
            : typeof captureAuthBootstrapSession === 'function'
                ? captureAuthBootstrapSession(user)
                : null;
        return {
            authToken: localStorage.getItem('pzp_token') || '',
            generation: localStorage.getItem('pzp_auth_session_generation') || '',
            sessionKey: _dashboardSessionKey,
            expectedSessionKey: dashboardSessionKeyForUser(user),
            userIdentity: currentDashboardUserIdentity(),
            sessionSnapshot
        };
    }

    function isDashboardSaveContextCurrent(context) {
        if (!context) return false;
        if (context.sessionKey !== _dashboardSessionKey) return false;
        if (context.sessionKey !== context.expectedSessionKey) return false;
        if (context.expectedSessionKey !== dashboardSessionKeyForUser(AppState.currentUser || {})) return false;
        if ((localStorage.getItem('pzp_token') || '') !== context.authToken) return false;
        if ((localStorage.getItem('pzp_auth_session_generation') || '') !== context.generation) return false;
        const currentIdentity = currentDashboardUserIdentity();
        if (context.userIdentity.id && currentIdentity.id && context.userIdentity.id !== currentIdentity.id) return false;
        if (context.userIdentity.username && currentIdentity.username && context.userIdentity.username !== currentIdentity.username) return false;
        if (context.sessionSnapshot && typeof isApiAuthSessionSnapshotCurrent === 'function') {
            return isApiAuthSessionSnapshotCurrent(context.sessionSnapshot, AppState.currentUser || {}) !== false;
        }
        if (context.sessionSnapshot && typeof isAuthBootstrapSessionCurrent === 'function') {
            return isAuthBootstrapSessionCurrent(context.sessionSnapshot, AppState.currentUser || {}) !== false;
        }
        return true;
    }

    function dashboardConfigNotWritableResult() {
        return {
            success: false,
            retryable: true,
            blockedWrite: true,
            error: _dashboardConfigLoadError?.message || 'Dashboard config is not loaded. Retry loading before saving.'
        };
    }

    function buildDashboardConfigPayload(patch = {}) {
        // Widget-only payload: the server keeps the stored legacy board state untouched.
        return {
            baseRevision: _dashboardServerRevision || null,
            widgets: patch.widgets || [],
            layout: {
                ...safeObject(patch.layout, {}),
                presentationMode: 'flat-grid',
                widgetGridVersion: 1
            }
        };
    }

    function queueDashboardConfigSave(job) {
        const run = () => sendDashboardConfigSave(job);
        const queued = _dashboardSaveSequence.catch(() => {}).then(run);
        _dashboardSaveSequence = queued.catch(() => {});
        return queued;
    }

    async function sendDashboardConfigSave(job) {
        if (!_dashboardConfigWritable) return dashboardConfigNotWritableResult();
        if (!isDashboardSaveContextCurrent(job.context)) {
            return {
                success: false,
                retryable: true,
                staleSession: true,
                error: 'Dashboard session changed before save completed.'
            };
        }

        let result;
        try {
            const resp = await fetch('/api/dashboard/config', {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + job.context.authToken
                },
                body: JSON.stringify(job.payload)
            });
            result = await dashboardMutationJson(resp, 'Не вдалося зберегти налаштування dashboard');
        } catch (err) {
            result = normalizeDashboardApiResult(err, 'Не вдалося зберегти налаштування dashboard');
        }

        result.dashboardSaveRevision = job.revision;
        if (result.conflict || result.status === 409) {
            return {
                ...result,
                success: false,
                conflict: true,
                retryable: false,
                appliedConfig: false,
                staleServerRevision: true
            };
        }
        if (!result.success) return result;
        if (!isDashboardSaveContextCurrent(job.context)) {
            return {
                ...result,
                success: false,
                retryable: true,
                staleSession: true,
                error: 'Dashboard session changed after save completed.'
            };
        }
        if (job.revision !== _dashboardLocalRevision) {
            return {
                ...result,
                staleLocalChanges: true,
                appliedConfig: false
            };
        }
        if (result.config) {
            applyDashboardConfig(result.config);
        }
        _dashboardLastConfirmedRevision = job.revision;
        return {
            ...result,
            appliedConfig: Boolean(result.config),
            staleLocalChanges: false
        };
    }

    async function saveDashboardConfig(patch = {}) {
        if (!_config) _config = createDefaultDashboardConfig();
        if (!_dashboardConfigWritable) return dashboardConfigNotWritableResult();
        const payload = deepClone(buildDashboardConfigPayload(patch));
        const revision = touchDashboardConfigRevision();
        const context = captureDashboardSaveContext();
        return queueDashboardConfigSave({ payload, revision, context });
    }

    async function init() {
        if (_dashboardInitPromise) return _dashboardInitPromise;
        _dashboardInitPromise = runDashboardInit()
            .then(() => true)
            .catch(err => {
                console.error('[dashboard:init] fatal openability failure:', err);
                handleDashboardInitFailure(err);
                return false;
            });
        const initialized = await _dashboardInitPromise;
        if (!initialized) _dashboardInitPromise = null;
        return initialized;
    }

    function dashboardBootstrapError(message, code, options = {}) {
        const error = new Error(message);
        error.code = code;
        Object.assign(error, options);
        return error;
    }

    function hasStoredDashboardSession() {
        if (typeof apiHasStoredAuthSession === 'function') return apiHasStoredAuthSession();
        return Boolean(
            localStorage.getItem('pzp_token')
            || localStorage.getItem('pzp_access_token')
            || localStorage.getItem('pzp_refresh_token')
        );
    }

    function captureDashboardSession(user) {
        if (typeof captureAuthBootstrapSession === 'function') return captureAuthBootstrapSession(user);
        if (typeof captureApiAuthSessionSnapshot === 'function') return captureApiAuthSessionSnapshot(user);
        throw dashboardBootstrapError('Shared authentication session snapshot helper is unavailable', 'auth_bootstrap_unavailable');
    }

    function isDashboardSessionCurrent(snapshot, user) {
        if (typeof isAuthBootstrapSessionCurrent === 'function') return isAuthBootstrapSessionCurrent(snapshot, user);
        if (typeof isApiAuthSessionSnapshotCurrent === 'function') return isApiAuthSessionSnapshotCurrent(snapshot, user);
        return false;
    }

    function assertDashboardSessionCurrent(snapshot, user, stage) {
        if (isDashboardSessionCurrent(snapshot, user)) return;
        if (typeof authBootstrapSessionChangedError === 'function') throw authBootstrapSessionChangedError(stage);
        throw dashboardBootstrapError('Authentication session changed during dashboard bootstrap', 'auth_session_transient', {
            authFailure: { kind: 'transient', transient: true, stage, reason: 'session-changed' }
        });
    }

    function retryDashboardInit() {
        _dashboardInitPromise = null;
        return init();
    }

    function handleDashboardInitFailure(error) {
        if (error?.code === 'permission_bootstrap_failed') {
            if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell({ markRuntimeReady: false });
            if (typeof renderPermissionBootstrapError === 'function') {
                renderPermissionBootstrapError({ containerId: 'main-content', retry: retryDashboardInit });
                return;
            }
        }

        const authFailure = error?.authFailure
            || (typeof getApiAuthSessionFailure === 'function' ? getApiAuthSessionFailure() : null);
        const isAuthBootstrapFailure = [
            'auth_session_transient',
            'auth_session_terminal',
            'auth_session_changed',
            'auth_bootstrap_unavailable'
        ].includes(error?.code)
            || error?.authFailure?.reason === 'session-changed';
        if (isAuthBootstrapFailure) {
            if (typeof showAuthenticatedPageShell === 'function') showAuthenticatedPageShell({ markRuntimeReady: false });
            if (typeof renderAuthSessionBootstrapError === 'function') {
                renderAuthSessionBootstrapError({
                    containerId: 'main-content',
                    failure: authFailure || { status: Number(error?.status || 0), retryable: true, stage: 'dashboard-bootstrap' },
                    retry: retryDashboardInit
                });
                return;
            }
        }

        revealDashboardShell();
        renderDashboardOpenFallback(error, 'init');
    }

    async function bootstrapDashboardSession() {
        if (typeof apiVerifyToken !== 'function' || typeof hydrateActionPermissions !== 'function') {
            throw dashboardBootstrapError('Shared authentication runtime is unavailable', 'auth_bootstrap_unavailable');
        }
        if (!hasStoredDashboardSession()) {
            window.location.href = '/';
            return null;
        }

        const user = await apiVerifyToken();
        if (!user) {
            const authFailure = typeof getApiAuthSessionFailure === 'function'
                ? getApiAuthSessionFailure()
                : null;
            const isTransient = (typeof navigator !== 'undefined' && navigator.onLine === false)
                || (typeof isApiAuthSessionFailureTransient === 'function' && isApiAuthSessionFailureTransient(authFailure));
            if (isTransient) {
                throw dashboardBootstrapError('Dashboard session verification is temporarily unavailable', 'auth_session_transient', {
                    authFailure
                });
            }
            if (typeof clearAuthStorage === 'function') clearAuthStorage();
            else if (typeof clearApiAuthSessionStorage === 'function') clearApiAuthSessionStorage('dashboard-verify-terminal');
            window.location.href = '/';
            return null;
        }

        AppState.currentUser = user;
        const sessionSnapshot = captureDashboardSession(user);
        assertDashboardSessionCurrent(sessionSnapshot, user, 'dashboard-verify');
        if (typeof hydrateBusinessOperatingProfile === 'function') {
            await hydrateBusinessOperatingProfile(user, { sessionSnapshot });
            assertDashboardSessionCurrent(sessionSnapshot, user, 'dashboard-profile');
        }
        const permissions = await hydrateActionPermissions(user, { sessionSnapshot });
        assertDashboardSessionCurrent(sessionSnapshot, user, 'dashboard-permissions');
        if (!permissions) {
            throw dashboardBootstrapError('Permission catalog is temporarily unavailable', 'permission_bootstrap_failed');
        }
        window.WorkingRole?.hydrate?.();
        if (typeof enforceCurrentPageAccess === 'function' && !enforceCurrentPageAccess(user)) return null;
        assertDashboardSessionCurrent(sessionSnapshot, user, 'dashboard-access');
        return { user, sessionSnapshot };
    }

    async function runDashboardInit() {
        const bootstrap = await bootstrapDashboardSession();
        if (!bootstrap?.user) return;
        const verified = bootstrap.user;

        const el = document.getElementById('currentUser');
        if (el) el.textContent = verified.name || verified.username || '';
        if (typeof Sidebar !== 'undefined' && Sidebar.initUserCard) Sidebar.initUserCard();
        setDashboardSessionKey();
        initDashboardViewportHeight();
        revealDashboardShell();

        // Decision Screen — before dashboard loads
        if (typeof DecisionScreen !== 'undefined') {
            try { await DecisionScreen.init(); } catch(e) { console.error('[Dashboard] DecisionScreen.init failed:', e); }
        }

        // Load config
        await loadConfig();

        // Render greeting
        renderGreeting();
        initDashboardDayOrientationClock();
        renderDayOrientation();
        revealDashboardShell();
    }

    function revealDashboardShell() {
        if (typeof showAuthenticatedPageShell === 'function') {
            showAuthenticatedPageShell();
            return;
        }
        document.body?.classList?.remove('auth-screen');
        document.body?.classList?.add('authenticated-shell', 'shell-ready');
        document.getElementById('loginScreen')?.classList.add('hidden');
        const mainApp = document.getElementById('mainApp');
        if (mainApp) {
            mainApp.classList.remove('hidden');
            if (mainApp.style.display === 'none') mainApp.style.display = '';
            mainApp.style.visibility = 'visible';
        }
        if (typeof Sidebar !== 'undefined' && Sidebar.markShellReady) Sidebar.markShellReady();
    }

    function syncDashboardViewportHeight() {
        const height = Number(window.visualViewport?.height || window.innerHeight || 0);
        if (!height || !Number.isFinite(height)) return;
        document.documentElement.style.setProperty('--eg-viewport-height', `${Math.round(height)}px`);
    }

    function initDashboardViewportHeight() {
        syncDashboardViewportHeight();
        if (_dashboardViewportBound) return;
        _dashboardViewportBound = true;
        window.addEventListener?.('resize', syncDashboardViewportHeight, { passive: true });
        window.visualViewport?.addEventListener?.('resize', syncDashboardViewportHeight, { passive: true });
        window.visualViewport?.addEventListener?.('scroll', syncDashboardViewportHeight, { passive: true });
    }

    function renderDashboardOpenFallback(error, source = 'render') {
        clearDeferredWeather();
        if (_dashboardConfigWritable === false) {
            renderDashboardConfigLoadError(_dashboardConfigLoadError || error || new Error('Dashboard config не завантажився'));
            return;
        }
        revealDashboardShell();
        const grid = document.getElementById('dashboardGrid');
        if (grid) {
            grid.className = 'dashboard-grid dashboard-widget-grid' + (_layoutEditing ? ' is-layout-editing' : '');
            grid.removeAttribute('aria-hidden');
            grid.innerHTML = `
                <div class="widget-empty" role="alert" data-dashboard-open-fallback="${escapeHtml(source)}">
                    <strong>Не вдалося відкрити віджети</strong>
                    <p>Спробуйте завантажити дашборд ще раз.</p>
                    <button type="button" class="dashboard-btn" onclick="DashboardPage.retryDashboard()">Повторити</button>
                </div>
            `;
            return;
        }
        if (typeof renderStandaloneFatalError === 'function') {
            renderStandaloneFatalError({
                moduleName: 'dashboard',
                title: 'Не вдалося відкрити віджети',
                message: 'Спробуйте оновити сторінку.',
                error
            });
        }
    }

    function renderWidgetsSafely(source = 'dashboard') {
        try {
            renderWidgets();
            return true;
        } catch (err) {
            console.error(`[dashboard:${source}] render failed:`, err);
            renderDashboardOpenFallback(err, source);
            return false;
        }
    }

    function renderDashboardConfigLoadError(error) {
        clearDeferredWeather();
        const grid = document.getElementById('dashboardGrid');
        if (grid) {
            grid.innerHTML = `
                <section class="widget-card dashboard-config-retry" role="alert" data-dashboard-open-fallback="config">
                    <div class="widget-header">
                        <div class="widget-title">
                            <span class="widget-title-icon">⚠️</span>
                            Dashboard config не завантажився
                        </div>
                    </div>
                    <p>Не записую default-стан поверх ваших налаштувань. Повторіть завантаження, коли API відповість.</p>
                    <p class="widget-empty">${escapeHtml(error?.message || 'Невідома помилка конфігурації')}</p>
                    <button type="button" class="dashboard-btn primary" onclick="DashboardPage.retryConfigLoad()">Повторити</button>
                </section>
            `;
        }
    }

    async function retryConfigLoad() {
        return loadConfig();
    }

    async function loadConfig() {
        if (_dashboardConfigState === 'loading') return;
        const loadOwner = dashboardConfigOwnerKey();
        _dashboardConfigState = 'loading';
        _dashboardConfigWritable = false;
        _dashboardConfigLoadError = null;
        try {
            const resp = await fetch('/api/dashboard/config', {
                headers: { 'Authorization': 'Bearer ' + localStorage.getItem('pzp_token') }
            });
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const data = await resp.json();

            if (loadOwner !== dashboardConfigOwnerKey()) {
                _dashboardConfigState = 'idle';
                return loadConfig();
            }

            if (!data.success) {
                throw new Error(data.error || 'Не вдалося завантажити налаштування');
            }

            setDashboardWidgetAccess(data.widgetAccess);
            _dashboardConfigWritable = true;
            _dashboardConfigState = 'ready';
            _dashboardConfigLoadError = null;
            applyDashboardConfig(data.config);
            if (data.isDefault === true || data.config?.isDefault === true) {
                _config.widgets = getRecommendedDashboardWidgets();
                _config.layout = { ..._config.layout, ...recommendedLayoutMetadata(_config.widgets) };
            }
            _dashboardContextFingerprint = dashboardContextFingerprint();
            setDashboardSessionKey();
            _dashboardLocalRevision = 0;
            _dashboardLastConfirmedRevision = 0;
            renderWidgetsSafely('config');
        } catch (err) {
            _dashboardConfigState = 'error';
            console.error('Dashboard config error:', err);
            _dashboardConfigWritable = false;
            _dashboardConfigLoadError = err instanceof Error ? err : new Error(String(err || 'Dashboard config error'));
            applyDashboardConfig(createDefaultDashboardConfig());
            renderDashboardConfigLoadError(_dashboardConfigLoadError);
        }
    }

    function renderGreeting() {
        const greetingEl = document.getElementById('dashboardGreeting');
        if (!greetingEl || !AppState.currentUser) return;

        const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: 'numeric', hourCycle: 'h23' }).format(new Date()));
        const contextEl = document.getElementById('dashboardContext');
        if (contextEl) contextEl.textContent = new Date().toLocaleDateString('uk-UA', { timeZone:'Europe/Kyiv', weekday:'long', day:'numeric', month:'long' }) + ' · ' + formatDashboardBusinessScopeLabel({});
        let greeting = 'Привіт';
        if (hour < 6) greeting = 'Доброї ночі';
        else if (hour < 12) greeting = 'Доброго ранку';
        else if (hour < 18) greeting = 'Доброго дня';
        else greeting = 'Доброго вечора';

        const role = getUserRole();
        const roleName = ROLE_NAMES[role] || role;
        greetingEl.textContent = `${greeting}, ${AppState.currentUser.name}!`;
        announceDashboardContextToAssistant(roleName);
    }

    // The global CRM assistant rail (js/assistant-rail.js) reads the dashboard context through
    // DashboardPage.getAssistantContext(); this only announces a role change to it.
    function announceDashboardContextToAssistant(roleName = '') {
        if (!window.CrmAssistantRail?.announceFromPage) return;
        const label = roleName || roleDisplayName(getEffectiveDashboardRole());
        window.CrmAssistantRail.announceFromPage(`Я бачу dashboard для ролі ${label}. Можу коротко пояснити віджети, пріоритети і наступний крок.`);
    }

    function getDashboardAssistantWidgetsContext() {
        const domWidgets = Array.from(document.querySelectorAll('#dashboardGrid [data-widget]'))
            .map(el => el.dataset.widget)
            .filter(Boolean);
        const source = domWidgets.length ? domWidgets : normalizeDashboardWidgets(_config?.widgets || []);
        return [...new Set(source.filter(canUseWidget))].slice(0, 30);
    }

    function getAssistantContext() {
        const role = typeof getUserRole === 'function' ? getUserRole() : AppState.currentUser?.role || '';
        const effectiveRole = getEffectiveDashboardRole();
        return {
            role,
            displayRole: roleDisplayName(effectiveRole),
            page: 'dashboard',
            widgets: getDashboardAssistantWidgetsContext(),
            scenePreset: effectiveRole,
            sceneTitle: 'Сьогодні',
            previewRole: window.RolePreview?.getPreviewRole?.() || '',
            intent: 'Поясни dashboard, bottlenecks і наступну найкориснішу дію.'
        };
    }

    function getEffectiveDashboardRole() {
        const shellRole = window.RolePreview?.getEffectiveRole?.() || (typeof getUserRole === 'function' ? getUserRole() : '');
        const ownRole = shellRole || AppState.currentUser?.role || 'manager';
        return ownRole;
    }

    function roleDisplayName(role) {
        const labels = { creator: 'Творець', director: 'Керівник', vice_director: 'Заступник керівника', senior_manager: 'Старший менеджер', manager: 'Менеджер', admin: 'Адміністратор', hr: 'HR', art_director: 'Артдиректор', animator: 'Аніматор', employee: 'Співробітник' };
        return (typeof ROLE_NAMES !== 'undefined' && ROLE_NAMES[role]) || labels[role] || role;
    }

    function renderSceneWidgetCard(widgetKey, tone = 'default') {
        const def = WIDGET_DEFS[widgetKey];
        if (!def) return '';
        const safeKey = escapeHtml(widgetKey);
        const size = getWidgetPresentationSize(widgetKey);
        return `
            <section class="widget-card scene-tone-${escapeHtml(tone)}" data-widget="${safeKey}" data-widget-size="${escapeHtml(size)}">
                <div class="widget-header">
                    <button type="button" class="widget-drag-handle" title="Перетягніть віджет або змініть порядок клавішами зі стрілками" aria-label="Перемістити: ${escapeHtml(def.title)}" aria-describedby="dashboardWidgetHint">⠿</button>
                    <h2 class="widget-title" tabindex="-1">
                        <span class="widget-title-icon">${dashboardWidgetIcon(widgetKey)}</span>
                        ${escapeHtml(def.title)}
                    </h2>
                    <div class="widget-actions">
                        <button class="widget-action-btn" onclick="DashboardPage.refreshWidget('${escapeJsString(widgetKey)}')" title="Оновити" aria-label="Оновити">↻</button>
                    </div>
                </div>
                <div class="widget-layout-controls">
                    <button type="button" onclick="DashboardPage.moveLayoutWidget('${safeKey}', -1)" aria-label="Вище: ${escapeHtml(def.title)}">Вище</button>
                    <button type="button" onclick="DashboardPage.moveLayoutWidget('${safeKey}', 1)" aria-label="Нижче: ${escapeHtml(def.title)}">Нижче</button>
                    <label class="widget-layout-size">Розмір <select aria-label="Розмір: ${escapeHtml(def.title)}" onchange="DashboardPage.resizeLayoutWidget('${safeKey}', this.value)">
                        ${[['standard', 'Звичайний'], ['wide', 'Широкий'], ['full', 'На всю ширину']].map(([value, label]) => '<option value="' + value + '"' + (size === value ? ' selected' : '') + '>' + label + '</option>').join('')}
                    </select></label>
                    <button type="button" onclick="DashboardPage.hideLayoutWidget('${safeKey}')">Приховати</button>
                </div>
                <div class="widget-body" id="widget-${safeKey}">
                    <div class="widget-loading">Завантаження...</div>
                </div>
            </section>
        `;
    }

    function dashboardWidgetIcon(key) {
        const paths = {
            my_focus: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M17 7l4-4M17 3v4h4"/>',
            nearest_event: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 11h18m-13 5h4"/>',
            quick_stats: '<path d="M4 20V10m8 10V4m8 16v-7"/>',
            funnel: '<path d="M3 4h18l-7 8v7l-4 2v-9z"/>',
            tasks: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 3h6v4H9m0 6 2 2 4-4"/>',
            staff_today: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3m1-16a3 3 0 0 1 0 6m3 10v-3a6 6 0 0 0-3-5"/>',
            event_risk_summary: '<path d="m12 3 10 18H2zM12 9v5m0 3v1"/>',
            weather: '<path d="M6 19a4 4 0 1 1 1-8 6 6 0 0 1 11 1 4 4 0 0 1 0 8H6z"/>',
            currency: '<path d="M16 6H9a4 4 0 0 0 0 8h6a4 4 0 0 1 0 8H6M12 2v20"/>',
            announcements: '<path d="m3 9 15-5v16L3 15zm3 7 2 6m13-12v4"/>'
        };
        const aliases = { bookings_today: 'nearest_event', my_schedule: 'nearest_event', team_tasks: 'tasks', team_online: 'staff_today', hr_overview: 'staff_today', leads_new: 'funnel', alerts: 'event_risk_summary', exceptions: 'event_risk_summary', finance_today: 'quick_stats', director_pnl: 'quick_stats' };
        return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (paths[key] || paths[aliases[key]] || '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>') + '</svg>';
    }

    function recommendedLayoutMetadata(widgets) {
        const priority = ['my_focus', 'nearest_event', 'quick_stats'];
        return {
            widgetSizes: Object.fromEntries(widgets.map(key => [key, DASHBOARD_WIDGET_SIZES[key] || 'standard'])),
            mobileOrder: [...priority.filter(key => widgets.includes(key)), ...widgets.filter(key => !priority.includes(key))]
        };
    }

    function isRecommendedMobileLayout() {
        return window.matchMedia?.('(max-width: 767px)').matches && Array.isArray(_config?.layout?.mobileOrder);
    }

    function syncDashboardMobileOrder(grid = document.getElementById('dashboardGrid')) {
        if (!grid || !_config || _widgetLayoutSaving) return;
        const widgets = normalizeDashboardWidgets(_config.widgets || []);
        const order = isRecommendedMobileLayout()
            ? [..._config.layout.mobileOrder.filter(key => widgets.includes(key)), ...widgets.filter(key => !_config.layout.mobileOrder.includes(key))]
            : widgets;
        restoreWidgetOrder(grid, order);
    }

    function toggleLayoutEditing() {
        if (!isWidgetConfigReady()) return;
        _layoutEditing = !_layoutEditing;
        syncDashboardLayoutModeControls();
        setWidgetLayoutStatus(_layoutEditing ? 'Перетягніть віджети або використайте «Вище / Нижче». Зміни зберігаються автоматично.' : '');
    }

    function syncDashboardLayoutModeControls() {
        document.getElementById('dashboardGrid')?.classList.toggle('is-layout-editing', _layoutEditing);
        const customizeButton = document.getElementById('dashboardCustomizeButton');
        if (customizeButton) {
            customizeButton.textContent = _layoutEditing ? 'Готово' : 'Налаштувати';
            customizeButton.setAttribute('aria-pressed', String(_layoutEditing));
            customizeButton.setAttribute('aria-label', _layoutEditing ? 'Завершити налаштування дашборду' : 'Відкрити налаштування дашборду');
        }
        const addButton = document.getElementById('dashboardAddWidgetButton');
        if (addButton) addButton.hidden = !_layoutEditing;
        const hint = document.getElementById('dashboardWidgetHint');
        if (hint) hint.hidden = !_layoutEditing;
    }

    function moveLayoutWidget(key, offset) {
        if (!_layoutEditing || _widgetLayoutSaving) return;
        const grid = document.getElementById('dashboardGrid');
        const cards = Array.from(grid?.querySelectorAll('.widget-card[data-widget]') || []);
        const index = cards.findIndex(card => card.dataset.widget === key);
        const target = cards[index + offset];
        if (index < 0 || !target) return;
        grid.insertBefore(cards[index], offset > 0 ? target.nextSibling : target);
        persistWidgetGridOrder(grid);
    }

    async function saveLayoutChange(patch, restoreFocusKey) {
        if (_widgetLayoutSaving || !isWidgetConfigReady()) return;
        const previous = deepClone(_config);
        const owner = dashboardConfigOwnerKey();
        _widgetLayoutSaving = true;
        setWidgetLayoutStatus('Зберігаємо вигляд…', 'saving');
        try {
            const result = await saveDashboardConfig({ widgets: _config.widgets, ...patch, widgetsOnly: true });
            if (owner !== dashboardConfigOwnerKey()) return;
            if (!result?.success || result.staleLocalChanges) throw new Error(result?.error || 'Не вдалося зберегти вигляд');
            renderWidgets();
            setWidgetLayoutStatus('Вигляд збережено');
        } catch (err) {
            if (owner !== dashboardConfigOwnerKey()) return;
            applyDashboardConfig(previous);
            renderWidgets();
            setWidgetLayoutStatus('Не збережено. Попередній вигляд відновлено — спробуйте ще раз.', 'error');
        } finally {
            _widgetLayoutSaving = false;
            syncDashboardMobileOrder();
            const card = Array.from(document.querySelectorAll('.widget-card[data-widget]')).find(item => item.dataset.widget === restoreFocusKey);
            (card?.querySelector('.widget-layout-controls button') || document.getElementById('dashboardCustomizeButton'))?.focus({ preventScroll: true });
        }
    }

    function resizeLayoutWidget(key, value) {
        if (!_layoutEditing || !canUseWidget(key) || !['standard', 'wide', 'full'].includes(value)) return;
        return saveLayoutChange({ layout: { widgetSizes: { ...(_config.layout.widgetSizes || {}), [key]: value } } }, key);
    }

    function hideLayoutWidget(key) {
        if (!_layoutEditing || !canUseWidget(key)) return;
        return saveLayoutChange({ widgets: _config.widgets.filter(item => item !== key) }, key);
    }

    window.matchMedia?.('(max-width: 767px)').addEventListener?.('change', () => syncDashboardMobileOrder());

    function clearDeferredWeather() {
        _deferredWeather?.observer.disconnect();
        _deferredWeather = null;
    }

    function renderFlatWidgetGrid(grid, options = {}) {
        clearDeferredWeather();
        grid.className = 'dashboard-grid dashboard-widget-grid' + (_layoutEditing ? ' is-layout-editing' : '');
        syncDashboardLayoutModeControls();
        const widgets = Array.isArray(options.widgetKeys)
            ? normalizeDashboardWidgets(options.widgetKeys)
            : normalizeDashboardWidgets(_config.widgets || []);
        grid.innerHTML = '';
        let renderedCount = 0;

        for (const widgetKey of widgets) {
            if (!canUseWidget(widgetKey)) continue;
            grid.insertAdjacentHTML('beforeend', renderSceneWidgetCard(widgetKey, 'default'));
            renderedCount += 1;
            if (options.hydrateData === false) continue;
            if (widgetKey === 'weather' && typeof IntersectionObserver === 'function') {
                const card = grid.lastElementChild;
                const container = card.querySelector('.widget-body');
                const observer = new IntersectionObserver(entries => {
                    if (!entries.some(entry => entry.isIntersecting)) return;
                    if (_deferredWeather?.observer !== observer) return;
                    clearDeferredWeather();
                    if (container.isConnected) loadWidgetData(widgetKey, container);
                }, { rootMargin: '160px 0px' });
                _deferredWeather = { observer, container };
                observer.observe(card);
            } else {
                loadWidgetData(widgetKey);
            }
        }

        if (renderedCount === 0) {
            grid.innerHTML = '<div class="widget-empty">Оберіть потрібні віджети для свого робочого дня.<br><button type="button" class="dashboard-btn primary" onclick="DashboardPage.openWidgetManager()">Додати віджет</button></div>';
        }
        syncDashboardMobileOrder(grid);
        initWidgetGridDragging(grid);
    }

    let _widgetLayoutSaving = false;
    let _layoutEditing = false;
    let _settingsRecommendedPending = false;
    let _dashboardContextFingerprint = '';
    let _widgetLayoutStatusTimer = null;
    let _widgetDragCleanup = null;
    let _deferredWeather = null;

    function setWidgetLayoutStatus(message, state = 'saved') {
        const status = document.getElementById('dashboardLayoutStatus');
        if (!status) return;
        if (_widgetLayoutStatusTimer) {
            window.clearTimeout?.(_widgetLayoutStatusTimer);
            _widgetLayoutStatusTimer = null;
        }
        status.textContent = message || '';
        status.dataset.state = state || '';
        if (state === 'saved' && message) {
            _widgetLayoutStatusTimer = window.setTimeout?.(() => {
                status.textContent = '';
                delete status.dataset.state;
                _widgetLayoutStatusTimer = null;
            }, 1800) || null;
        }
    }

    function restoreWidgetOrder(grid, order) {
        const focused = document.activeElement;
        const cards = new Map(Array.from(grid.querySelectorAll('.widget-card[data-widget]'))
            .map(card => [card.dataset.widget, card]));
        order.forEach(key => { if (cards.has(key)) grid.appendChild(cards.get(key)); });
        if (focused && grid.contains(focused)) focused.focus({ preventScroll: true });
    }

    async function persistWidgetGridOrder(grid) {
        if (_widgetLayoutSaving) return;
        const owner = dashboardConfigOwnerKey();
        const mobile = isRecommendedMobileLayout();
        const previous = [...(mobile ? _config.layout.mobileOrder : _config.widgets)];
        const visible = Array.from(grid.querySelectorAll('.widget-card[data-widget]')).map(card => card.dataset.widget);
        const visibleKeys = new Set(visible);
        let position = 0;
        // Keep widgets hidden by role preview in their original slots.
        const next = previous.map(key => visibleKeys.has(key) ? visible[position++] : key);
        if (next.every((key, index) => key === previous[index])) return;
        _widgetLayoutSaving = true;
        grid.setAttribute('aria-busy', 'true');
        setWidgetLayoutStatus('Зберігаємо порядок…', 'saving');
        try {
            const result = await saveDashboardConfig({ widgets: mobile ? _config.widgets : next, layout: mobile ? { mobileOrder: next } : {}, widgetsOnly: true });
            if (owner !== dashboardConfigOwnerKey()) return;
            if (!result?.success) throw new Error(result?.error || 'Не вдалося зберегти порядок');
            if (mobile) _config.layout.mobileOrder = next;
            else _config.widgets = next;
            setWidgetLayoutStatus('Порядок збережено');
        } catch (err) {
            if (owner !== dashboardConfigOwnerKey()) return;
            if (mobile) _config.layout.mobileOrder = previous;
            else _config.widgets = previous;
            restoreWidgetOrder(grid, previous);
            setWidgetLayoutStatus('Не збережено. Попередній порядок відновлено — спробуйте ще раз.', 'error');
            notifyDashboardIssue(err.message || 'Не вдалося зберегти порядок віджетів');
        } finally {
            _widgetLayoutSaving = false;
            grid.removeAttribute('aria-busy');
        }
    }

    function initWidgetGridDragging(grid) {
        grid.querySelectorAll('.widget-drag-handle').forEach(handle => {
            handle.addEventListener('keydown', event => {
                const offsets = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };
                if (!(event.key in offsets)) return;
                event.preventDefault();
                if (_widgetLayoutSaving || !_layoutEditing) return;
                const card = handle.closest('.widget-card');
                const cards = Array.from(grid.querySelectorAll('.widget-card[data-widget]'));
                const index = cards.indexOf(card);
                const target = cards[index + offsets[event.key]];
                if (!target) return;
                grid.insertBefore(card, offsets[event.key] > 0 ? target.nextSibling : target);
                handle.focus({ preventScroll: true });
                persistWidgetGridOrder(grid);
            });
            handle.addEventListener('pointerdown', event => {
                if (event.button !== 0 || event.isPrimary === false || _widgetLayoutSaving || !_layoutEditing) return;
                event.preventDefault();
                _widgetDragCleanup?.();
                const card = handle.closest('.widget-card');
                const startX = event.clientX;
                const startY = event.clientY;
                const startScroll = window.scrollY;
                let target = null;
                let moved = false;
                handle.focus({ preventScroll: true });
                captureBoardPointerSafely(handle, event);
                const move = current => {
                    if (current.pointerId !== event.pointerId) return;
                    const dx = current.clientX - startX;
                    const dy = current.clientY - startY;
                    if (!moved && Math.hypot(dx, dy) < 6) return;
                    moved = true;
                    card.classList.add('is-dragging');
                    card.style.transform = `translate(${dx}px, ${dy + window.scrollY - startScroll}px)`;
                    target?.classList.remove('is-drop-target');
                    target = Array.from(grid.querySelectorAll('.widget-card[data-widget]')).find(other => {
                        if (other === card) return false;
                        const rect = other.getBoundingClientRect();
                        return current.clientX >= rect.left && current.clientX <= rect.right
                            && current.clientY >= rect.top && current.clientY <= rect.bottom;
                    }) || null;
                    target?.classList.add('is-drop-target');
                    if (current.clientY > window.innerHeight - 60) window.scrollBy(0, 18);
                    else if (current.clientY < 80) window.scrollBy(0, -18);
                };
                const cleanup = () => {
                    card.classList.remove('is-dragging');
                    card.style.removeProperty('transform');
                    target?.classList.remove('is-drop-target');
                    window.removeEventListener('pointermove', move);
                    window.removeEventListener('pointerup', finish);
                    window.removeEventListener('pointercancel', cancel);
                    window.removeEventListener('keydown', escape);
                    window.removeEventListener('blur', cleanup);
                    handle.removeEventListener('lostpointercapture', cleanup);
                    try {
                        if (handle.hasPointerCapture?.(event.pointerId)) handle.releasePointerCapture(event.pointerId);
                    } catch { /* The browser may already have released a cancelled pointer. */ }
                    _widgetDragCleanup = null;
                };
                const finish = current => {
                    if (current.pointerId !== event.pointerId) return;
                    cleanup();
                    if (!moved || !target) return;
                    const cards = Array.from(grid.querySelectorAll('.widget-card[data-widget]'));
                    const after = cards.indexOf(card) < cards.indexOf(target);
                    grid.insertBefore(card, after ? target.nextSibling : target);
                    handle.focus({ preventScroll: true });
                    persistWidgetGridOrder(grid);
                };
                const cancel = current => { if (current.pointerId === event.pointerId) cleanup(); };
                const escape = current => { if (current.key === 'Escape') cleanup(); };
                _widgetDragCleanup = cleanup;
                window.addEventListener('pointermove', move);
                window.addEventListener('pointerup', finish);
                window.addEventListener('pointercancel', cancel);
                window.addEventListener('keydown', escape);
                window.addEventListener('blur', cleanup);
                handle.addEventListener('lostpointercapture', cleanup);
            });
        });
    }

    function getDashboardRolePreviewState() {
        if (window.RolePreview?.getState) return window.RolePreview.getState();
        const role = typeof getUserRole === 'function' ? getUserRole() : AppState.currentUser?.role || '';
        const label = roleDisplayName(role);
        return {
            realRole: role,
            previewRole: '',
            effectiveRole: role,
            canPreview: false,
            roles: role ? [role] : [],
            realLabel: label,
            effectiveLabel: label,
            startPage: '/dashboard'
        };
    }

    function renderDashboardRolePreviewMenu() {
        const menu = document.getElementById('dashboardRolePreviewMenu');
        if (!menu) return;
        const state = getDashboardRolePreviewState();
        const roles = Array.isArray(state.roles) ? state.roles : [];
        const roleButtons = roles.map(role => {
            const isReal = role === state.realRole;
            const isActive = role === state.effectiveRole;
            const label = window.RoleShell?.getRoleLabel?.(role) || roleDisplayName(role);
            return `<button type="button" class="dashboard-role-preview-option${isActive ? ' active' : ''}" data-dashboard-role-preview-role="${escapeHtml(role)}" role="menuitem">
                <span>${escapeHtml(label)}</span>
                <em>${isReal ? 'реальна роль' : 'перегляд'}</em>
            </button>`;
        }).join('');
        menu.innerHTML = `
            <div class="dashboard-role-preview-head">
                <span>Перегляд ролі</span>
                <strong>${escapeHtml(state.effectiveLabel || roleDisplayName(state.effectiveRole))}</strong>
            </div>
            <div class="dashboard-role-preview-note">
                Реальна роль акаунта: <b>${escapeHtml(state.realLabel || roleDisplayName(state.realRole))}</b>. Перегляд змінює тільки меню, дашборд і швидкий доступ; права API лишаються реальними.
            </div>
            <div class="dashboard-role-preview-options">${roleButtons}</div>
            <div class="dashboard-role-preview-actions">
                <button type="button" data-dashboard-role-preview-home>Старт ролі</button>
                ${state.previewRole ? '<button type="button" data-dashboard-role-preview-clear>Вийти з перегляду</button>' : ''}
            </div>
        `;
    }

    function closeDashboardRolePreviewMenu(event) {
        const menu = document.getElementById('dashboardRolePreviewMenu');
        const button = document.getElementById('dashboardRolePreviewButton');
        if (menu) menu.classList.add('hidden');
        if (button) button.setAttribute('aria-expanded', 'false');
        document.removeEventListener('keydown', handleDashboardRolePreviewKeydown);
        if (event?.key === 'Escape') button?.focus({ preventScroll: true });
        document.removeEventListener('click', handleDashboardRolePreviewOutsideClick, true);
        window.removeEventListener('resize', closeDashboardRolePreviewMenu);
        window.removeEventListener('scroll', handleDashboardRolePreviewScroll, true);
    }

    function openDashboardRolePreviewMenu() {
        const wrapper = document.getElementById('dashboardRolePreview');
        const menu = document.getElementById('dashboardRolePreviewMenu');
        const button = document.getElementById('dashboardRolePreviewButton');
        const state = getDashboardRolePreviewState();
        if (!wrapper || !menu || !button || !state.canPreview) return;
        renderDashboardRolePreviewMenu();
        menu.classList.remove('hidden');
        button.setAttribute('aria-expanded', 'true');
        document.addEventListener('keydown', handleDashboardRolePreviewKeydown);
        menu.querySelector('button')?.focus({ preventScroll: true });
        document.addEventListener('click', handleDashboardRolePreviewOutsideClick, true);
        window.addEventListener('resize', closeDashboardRolePreviewMenu, { once: true });
        window.addEventListener('scroll', handleDashboardRolePreviewScroll, { capture: true });
    }

    function handleDashboardRolePreviewKeydown(event) {
        if (event.key === 'Escape') { event.preventDefault(); closeDashboardRolePreviewMenu(event); }
    }

    function handleDashboardRolePreviewScroll(event) {
        const menu = document.getElementById('dashboardRolePreviewMenu');
        if (!menu?.contains(event.target)) closeDashboardRolePreviewMenu();
    }

    function toggleRolePreviewMenu(event) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        const menu = document.getElementById('dashboardRolePreviewMenu');
        if (menu && !menu.classList.contains('hidden')) {
            closeDashboardRolePreviewMenu();
        } else {
            openDashboardRolePreviewMenu();
        }
    }

    function handleDashboardRolePreviewOutsideClick(event) {
        const wrapper = document.getElementById('dashboardRolePreview');
        if (!wrapper || wrapper.contains(event.target)) return;
        closeDashboardRolePreviewMenu();
    }

    function handleRolePreviewMenuClick(event) {
        const roleBtn = event.target.closest('[data-dashboard-role-preview-role]');
        const clearBtn = event.target.closest('[data-dashboard-role-preview-clear]');
        const homeBtn = event.target.closest('[data-dashboard-role-preview-home]');
        if (roleBtn) {
            event.preventDefault();
            setDashboardRolePreview(roleBtn.dataset.dashboardRolePreviewRole || '');
            return;
        }
        if (clearBtn) {
            event.preventDefault();
            setDashboardRolePreview('');
            return;
        }
        if (homeBtn) {
            event.preventDefault();
            const state = getDashboardRolePreviewState();
            window.location.href = state.startPage || '/dashboard';
        }
    }

    function updateDashboardRolePreviewControl() {
        const wrapper = document.getElementById('dashboardRolePreview');
        const button = document.getElementById('dashboardRolePreviewButton');
        const label = document.getElementById('dashboardRolePreviewCurrent');
        if (!wrapper || !button || !label) return;
        const state = getDashboardRolePreviewState();
        wrapper.hidden = !state.canPreview;
        wrapper.classList.toggle('is-preview-active', Boolean(state.previewRole));
        if (!state.canPreview) {
            closeDashboardRolePreviewMenu();
            return;
        }
        const effectiveLabel = state.effectiveLabel || roleDisplayName(state.effectiveRole);
        label.textContent = effectiveLabel;
        button.setAttribute('aria-label', `Перегляд як: ${effectiveLabel}. Відкрити перемикач preview ролі.`);
        if (!document.getElementById('dashboardRolePreviewMenu')?.classList.contains('hidden')) {
            renderDashboardRolePreviewMenu();
        }
    }

    function renderWidgets() {
        const grid = document.getElementById('dashboardGrid');
        if (!grid || !_config) return;
        _config = normalizeDashboardConfig(_config);
        _widgetDragCleanup?.();
        updateDashboardRolePreviewControl();
        renderFlatWidgetGrid(grid);
        renderDayOrientation();
        loadDayOrientationSources({ missingOnly: true });
        grid.removeAttribute('aria-hidden');
    }

    function captureBoardPointerSafely(target, event) {
        if (!target || typeof target.setPointerCapture !== 'function' || event?.pointerId == null) return;
        try {
            target.setPointerCapture(event.pointerId);
        } catch (err) {
            console.warn('[dashboard:board] pointer capture skipped:', err);
        }
    }

    function setDashboardRolePreview(role) {
        if (_widgetLayoutSaving) return;
        if (!window.RolePreview?.canPreview?.()) return;
        const nextRole = String(role || '').trim();
        const state = getDashboardRolePreviewState();
        if (!nextRole) {
            window.RolePreview.clearPreviewRole();
        } else if (nextRole === state.realRole) {
            window.RolePreview.clearPreviewRole();
        } else {
            window.RolePreview.setPreviewRole(nextRole);
        }
        closeDashboardRolePreviewMenu();
        updateDashboardRolePreviewControl();
        renderWidgets();
        announceDashboardContextToAssistant();
    }

    function normalizeDashboardWidgets(widgets) {
        const list = Array.isArray(widgets)
            ? widgets.filter(Boolean).filter(widgetKey => WIDGET_DEFS[widgetKey])
            : [];
        return [...new Set(list)];
    }

    function isTeamOnlineHistoryEnabled() {
        return localStorage.getItem('pzp_team_online_history') === '1';
    }

    function setTeamOnlineHistory(enabled) {
        if (enabled) localStorage.setItem('pzp_team_online_history', '1');
        else localStorage.removeItem('pzp_team_online_history');
        refreshWidget('team_online');
    }

    function dashboardScopedApiUrl(path) {
        const apiUrl = window.CrmBusinessContext?.apiUrl;
        return typeof apiUrl === 'function' ? apiUrl(path) : path;
    }

    function buildWidgetDataUrl(type) {
        const url = new URL(`/api/dashboard/widgets/${type}`, window.location.origin);
        if (type === 'team_online') {
            url.searchParams.set('scope', isTeamOnlineHistoryEnabled() ? 'history' : 'online');
            url.searchParams.set('limit', isTeamOnlineHistoryEnabled() ? '80' : '30');
        }
        const path = url.pathname + url.search;
        return dashboardScopedApiUrl(path);
    }

    function dashboardBusinessScopeKey() {
        const context = window.CrmBusinessContext;
        let current = '';
        let scope = {};
        try {
            current = typeof context?.current === 'function' ? context.current() : '';
            scope = typeof context?.scope === 'function' ? (context.scope() || {}) : {};
        } catch {}
        return {
            current: String(current || ''),
            mode: String(scope.mode || ''),
            activeContext: String(scope.activeContext || ''),
            selectedContexts: Array.isArray(scope.selectedContexts)
                ? scope.selectedContexts.map(value => String(value || '')).filter(Boolean)
                : []
        };
    }

    function formatDashboardBusinessScopeLabel(meta = {}) {
        const scope = meta.businessScope || dashboardBusinessScopeKey();
        const selected = Array.isArray(scope.selectedContexts)
            ? scope.selectedContexts.map(value => String(value || '').trim()).filter(Boolean)
            : [];
        if (scope.mode === 'all') return 'усі бізнеси';
        if (scope.mode === 'multi' && selected.length > 1) return `${selected.length} бізнеси`;
        const raw = String(scope.activeContext || selected[0] || '').trim();
        const labels = {
            event_genix: 'Event Genix',
            eventgenix: 'Event Genix',
            dar: 'DAR',
            park: 'Парк'
        };
        if (raw && labels[raw.toLowerCase()]) return labels[raw.toLowerCase()];
        return raw ? raw.replace(/[_-]+/g, ' ') : 'поточний бізнес';
    }

    function formatDashboardPeriodLabel(period = {}) {
        const key = String(period.date || '').slice(0, 10);
        if (!key) return 'Поточний період';
        if (key === getKyivDashboardDateKey()) return 'Сьогодні';
        try {
            return new Date(`${key}T12:00:00`).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
        } catch {
            return key;
        }
    }

    function widgetInvalidationVersion(type) {
        return Number(_widgetInvalidationVersions.get(type) || 0);
    }

    function bumpWidgetInvalidation(type) {
        _widgetInvalidationVersions.set(type, widgetInvalidationVersion(type) + 1);
    }

    function dashboardWidgetRequestContext(type) {
        const user = AppState.currentUser || {};
        let sessionGeneration = '';
        try {
            sessionGeneration = localStorage.getItem('pzp_auth_session_generation') || '';
        } catch {}
        const url = buildWidgetDataUrl(type);
        return {
            url,
            invalidationVersion: widgetInvalidationVersion(type),
            key: JSON.stringify({
                type,
                url,
                user: String(user.id ?? user.userId ?? user.username ?? ''),
                role: getEffectiveDashboardRole(),
                sessionGeneration,
                business: dashboardBusinessScopeKey(),
                invalidationVersion: widgetInvalidationVersion(type)
            })
        };
    }

    function requestWidgetData(type, requestContext = dashboardWidgetRequestContext(type)) {
        const pending = _widgetDataRequests.get(requestContext.key);
        if (pending) return pending;
        const headers = { 'Authorization': 'Bearer ' + localStorage.getItem('pzp_token') };
        const transport = type === 'funnel'
            ? fetch(dashboardScopedApiUrl('/api/dashboard/widgets/funnel'), { headers })
            : fetch(requestContext.url, { headers });
        const request = transport.then(async response => ({
            ok: response.ok,
            status: response.status,
            result: response.ok ? await response.json().catch(() => ({ success: false, error: 'Invalid JSON' })) : null,
            requestKey: requestContext.key
        })).finally(() => {
            if (_widgetDataRequests.get(requestContext.key) === request) {
                _widgetDataRequests.delete(requestContext.key);
            }
        });
        _widgetDataRequests.set(requestContext.key, request);
        return request;
    }

    function hasCurrentWidgetData(type, requestKey) {
        return _widgetDataContextKeys.get(type) === requestKey
            && Object.prototype.hasOwnProperty.call(_widgetData, type);
    }

    function isWidgetDataFresh(type, requestKey = dashboardWidgetRequestContext(type).key) {
        if (!hasCurrentWidgetData(type, requestKey) || _widgetDataMeta[type]?.error) return false;
        const fetchedAt = Number(_widgetDataMeta[type]?.fetchedAt || 0);
        return fetchedAt > 0 && (Date.now() - fetchedAt) <= WIDGET_DATA_TTL_MS;
    }

    function isCurrentWidgetRequest(type, requestKey) {
        return dashboardWidgetRequestContext(type).key === requestKey;
    }

    function widgetContainersForRender(type, targetContainer = null) {
        const containers = dashboardWidgetContainers(type);
        if (targetContainer && !containers.includes(targetContainer)) containers.push(targetContainer);
        return containers.filter(Boolean);
    }

    function formatWidgetRefreshTime(timestamp) {
        if (!timestamp) return '';
        try {
            return new Date(timestamp).toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
        } catch {
            return '';
        }
    }

    function appendWidgetRefreshMeta(type, container, options = {}) {
        const timestamp = options.fetchedAt || _widgetDataMeta[type]?.fetchedAt || null;
        const time = formatWidgetRefreshTime(timestamp);
        if (!time || !container) return;
        const staleText = options.stale ? ' · показано останні успішні дані' : '';
        container.insertAdjacentHTML('beforeend', `<div class="widget-refresh-meta">Оновлено ${escapeHtml(time)}${staleText}</div>`);
    }

    function renderWidgetData(type, data, container, options = {}) {
        const sourceStates = data?.meta?.sourceStates || {};
        const unavailable = Object.entries(sourceStates).filter(([, state]) => state !== 'ready' && state !== 'ok');
        const knownPartialEvent = type === 'nearest_event' && data?.event && sourceStates.bookings === 'ready';
        if (unavailable.length && !knownPartialEvent && !['funnel', 'finance_today', 'director_pnl'].includes(type)) {
            container.innerHTML = renderWidgetStateMarkup(type, 'error', {
                message: 'Частина джерел недоступна. Показники не можна підтвердити — повторіть оновлення.',
                compact: true
            });
            return;
        }
        renderWidgetContent(type, data || {}, container);
        // Legacy widget renderers use inline styles; keep their text on the scoped theme scale.
        container.querySelectorAll('[style]').forEach(element => {
            if (element.style.fontSize && Number.parseFloat(element.style.fontSize) < 12) element.style.fontSize = '12px';
            if (element.style.color === 'rgb(245, 158, 11)') element.style.color = 'var(--dash-warning)';
            if (element.style.color === 'rgb(239, 68, 68)') element.style.color = 'var(--dash-danger)';
        });
        container.querySelectorAll('.stat-value, .personal-tasker-metric strong, .finance-stat-value').forEach(value => {
            if (/^0(?:[.,]0+)?(?:\s*₴)?$/.test(value.textContent.trim())) value.style.color = 'var(--dash-text)';
        });
        if (unavailable.length) {
            container.insertAdjacentHTML('afterbegin', renderWidgetStateMarkup(type, 'error', {
                message: 'Показано доступну частину даних. Деякі джерела недоступні.',
                compact: true
            }));
        }
        appendWidgetRefreshMeta(type, container, options);
        if (options.stale) {
            container.insertAdjacentHTML('afterbegin', renderWidgetStateMarkup(type, 'stale', {
                message: options.message || 'Не вдалося оновити. Показано останні успішні дані.',
                compact: true
            }));
        }
    }

    function renderWidgetDataAcrossContainers(type, data, targetContainer = null, options = {}) {
        const containers = widgetContainersForRender(type, targetContainer);
        containers.forEach(container => renderWidgetData(type, data, container, options));
    }

    function renderWidgetStateMarkup(type, state, options = {}) {
        const safeType = escapeJsString(type);
        const labels = {
            loading: ['Завантаження…', 'Отримую актуальні дані.'],
            error: ['Не вдалося оновити', 'Повторіть оновлення, щоб отримати актуальні показники.'],
            denied: ['Недоступно для ролі', 'Цей віджет не відкривається з поточними правами.'],
            stale: ['Дані можуть бути застарілими', 'Показано останній успішний результат.']
        };
        const [title, fallback] = labels[state] || labels.error;
        const retry = state === 'loading' ? '' : `<button type="button" class="dashboard-btn widget-retry-btn" onclick="DashboardPage.refreshWidget('${safeType}')">Спробувати ще</button>`;
        const compactClass = options.compact ? ' is-compact' : '';
        return `
            <div class="widget-state widget-state-${escapeHtml(state)}${compactClass}" role="${state === 'loading' ? 'status' : 'alert'}">
                <strong>${escapeHtml(options.title || title)}</strong>
                <span>${escapeHtml(options.message || fallback)}</span>
                ${retry}
            </div>
        `;
    }

    function renderWidgetState(type, state, targetContainer = null, options = {}) {
        widgetContainersForRender(type, targetContainer).forEach(container => {
            container.innerHTML = renderWidgetStateMarkup(type, state, options);
        });
    }

    function updateWidgetSuccess(type, data, requestKey, targetContainer = null) {
        _widgetData[type] = data || {};
        _widgetDataContextKeys.set(type, requestKey);
        _widgetDataMeta[type] = { fetchedAt: Date.now(), error: null };
        renderWidgetDataAcrossContainers(type, _widgetData[type], targetContainer, { fetchedAt: _widgetDataMeta[type].fetchedAt });
        renderDayOrientation();
    }

    function renderWidgetFailure(type, targetContainer, requestKey, error, options = {}) {
        if (options.denied) {
            delete _widgetData[type];
            _widgetDataContextKeys.delete(type);
        }
        const hasLastData = Object.prototype.hasOwnProperty.call(_widgetData, type);
        const message = options.message || error?.message || 'Не вдалося отримати дані.';
        _widgetDataMeta[type] = {
            ...(_widgetDataMeta[type] || {}),
            error: message,
            failedAt: Date.now()
        };
        if (hasLastData) {
            renderWidgetDataAcrossContainers(type, _widgetData[type], targetContainer, {
                fetchedAt: _widgetDataMeta[type]?.fetchedAt,
                stale: true,
                message
            });
            renderDayOrientation();
            return { staleData: true };
        }
        _widgetDataContextKeys.delete(type);
        renderWidgetState(type, options.denied ? 'denied' : 'error', targetContainer, { message });
        renderDayOrientation();
        return { staleData: false };
    }

    function markDayOrientationSourceError(type, message) {
        _widgetDataMeta[type] = {
            ...(_widgetDataMeta[type] || {}),
            error: message || 'Не вдалося отримати дані.',
            failedAt: Date.now()
        };
        renderDayOrientation();
    }

    async function loadDayOrientationWidgetData(type, options = {}) {
        if (!type || !WIDGET_DEFS[type] || !canUseWidget(type)) return { skipped: true };
        if (options.force === true) bumpWidgetInvalidation(type);
        const requestContext = dashboardWidgetRequestContext(type);
        if (options.force !== true && isWidgetDataFresh(type, requestContext.key)) return { cached: true };
        const visibleContainer = dashboardWidgetContainers(type)[0];
        if (visibleContainer) return loadWidgetData(type, visibleContainer, options);
        try {
            const response = await requestWidgetData(type, requestContext);
            if (!isCurrentWidgetRequest(type, response.requestKey)) return { stale: true };
            if (response.status === 403 || response.status === 401) {
                return renderWidgetFailure(type, null, response.requestKey, new Error('Джерело недоступне з поточними правами'), { denied: true });
            }
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const result = response.result || {};
            if (result.success === false) throw new Error(result.error || 'API повернув помилку джерела');
            updateWidgetSuccess(type, result.data || {}, response.requestKey, null);
            return { success: true };
        } catch (err) {
            if (!isCurrentWidgetRequest(type, requestContext.key)) return { stale: true };
            const message = err?.message || 'Не вдалося отримати дані.';
            markDayOrientationSourceError(type, message);
            return { error: message };
        }
    }

    function loadDayOrientationSources(options = {}) {
        const container = document.getElementById('dashboardDayOrientation');
        if (!container) return Promise.resolve([]);
        const types = DAY_ORIENTATION_SOURCE_TYPES
            .filter(type => WIDGET_DEFS[type] && canUseWidget(type))
            .filter(type => options.force === true || !isWidgetDataFresh(type));
        if (!types.length) {
            renderDayOrientation();
            return Promise.resolve([]);
        }
        _dashboardDayOrientationLoading = Number(_dashboardDayOrientationLoading) + 1;
        renderDayOrientation();
        return Promise.allSettled(types.map(type => loadDayOrientationWidgetData(type, options)))
            .finally(() => {
                _dashboardDayOrientationLoading -= 1;
                renderDayOrientation();
            });
    }

    async function refreshDayOrientation(event) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        if (_dashboardDayOrientationLoading) return;
        return loadDayOrientationSources({ force: true, missingOnly: false });
    }

    async function loadWidgetData(type, targetContainer = null, options = {}) {
        const container = targetContainer || document.getElementById(`widget-${type}`);
        if (DASHBOARD_REVENUE_WIDGETS.has(type) && !canViewDashboardRevenue()) {
            delete _widgetData[type];
            delete _widgetDataMeta[type];
            _widgetDataContextKeys.delete(type);
            if (container) renderWidgetState(type, 'denied', container, { message: 'Фінансовий віджет недоступний для поточної ролі.' });
            return { denied: true };
        }
        if (!container) return;

        const requestContext = dashboardWidgetRequestContext(type);
        if (options.force !== true && isWidgetDataFresh(type, requestContext.key)) {
            try {
                renderWidgetData(type, _widgetData[type], container, { fetchedAt: _widgetDataMeta[type]?.fetchedAt });
                return { cached: true };
            } catch (err) {
                console.error(`Widget ${type} cached render error:`, err);
                renderWidgetState(type, 'error', container, { message: 'Помилка відображення кешованих даних.' });
                return;
            }
        }

        if (type === 'funnel') {
            return loadFunnelWidget(container, options, requestContext);
        }

        if (!hasCurrentWidgetData(type, requestContext.key)) {
            renderWidgetState(type, 'loading', container);
        }

        try {
            const response = await requestWidgetData(type, requestContext);
            if (!isCurrentWidgetRequest(type, response.requestKey)) return { stale: true };
            if (response.status === 403 || response.status === 401) {
                return renderWidgetFailure(type, container, response.requestKey, new Error('Недоступно для поточної ролі'), { denied: true });
            }
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const result = response.result || {};

            if (result.success) {
                updateWidgetSuccess(type, result.data || {}, response.requestKey, container);
                return { success: true };
            }
            return renderWidgetFailure(type, container, response.requestKey, new Error(result.error || 'API повернув помилку віджета'));
        } catch (err) {
            if (!isCurrentWidgetRequest(type, requestContext.key)) return { stale: true };
            console.error(`Widget ${type} load error:`, err);
            return renderWidgetFailure(type, container, requestContext.key, err, { message: err.message || 'Помилка з’єднання' });
        }
    }

    async function loadFunnelWidget(container, options = {}, requestContext = dashboardWidgetRequestContext('funnel')) {
        if (options.force !== true && isWidgetDataFresh('funnel', requestContext.key)) {
            try {
                renderWidgetData('funnel', _widgetData.funnel, container, { fetchedAt: _widgetDataMeta.funnel?.fetchedAt });
                return { cached: true };
            } catch (err) {
                console.error('Funnel widget cached render error:', err);
                renderWidgetState('funnel', 'error', container, { message: 'Не вдалося відобразити кеш воронки.' });
                return;
            }
        }
        if (!hasCurrentWidgetData('funnel', requestContext.key)) {
            renderWidgetState('funnel', 'loading', container);
        }
        try {
            const response = await requestWidgetData('funnel', requestContext);
            if (!isCurrentWidgetRequest('funnel', response.requestKey)) return { stale: true };
            if (response.status === 403 || response.status === 401) {
                return renderWidgetFailure('funnel', container, response.requestKey, new Error('Воронка недоступна для вашої ролі'), { denied: true });
            }
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const result = response.result || {};
            if (result.success === false) {
                return renderWidgetFailure('funnel', container, response.requestKey, new Error(result.error || 'API повернув помилку воронки'));
            }
            const queue = result.data || {};
            updateWidgetSuccess('funnel', queue, response.requestKey, container);
            return { success: true };
        } catch (err) {
            if (!isCurrentWidgetRequest('funnel', requestContext.key)) return { stale: true };
            console.error('Funnel widget load error:', err);
            return renderWidgetFailure('funnel', container, requestContext.key, err, { message: err.message || 'Не вдалося завантажити воронку' });
        }
    }

    function renderCompactFunnelWidget(queue, container) {
        const funnel = queue?.meta?.funnelInsights || {};
        const partial = queue?.meta?.partial === true || (Array.isArray(queue?.meta?.sourceErrors) && queue.meta.sourceErrors.length > 0);
        if (partial) {
            container.innerHTML = `
                <div class="dashboard-funnel-compact empty is-partial">
                    <div>
                        <strong>Частина воронки недоступна</strong>
                        <span>Показники не оновлені повністю, тому не роблю висновок про спокійний день.</span>
                    </div>
                    <a class="dashboard-funnel-open" href="${escapeHtml(funnel.href || '/sales-funnel')}">Відкрити</a>
                </div>
            `;
            return;
        }
        const stages = Array.isArray(funnel.stages)
            ? funnel.stages
                .filter(stage => Number(stage.total || 0) > 0)
                .sort((a, b) => {
                    const waitingDiff = Number(b.waitingAction || 0) - Number(a.waitingAction || 0);
                    return waitingDiff || Number(b.total || 0) - Number(a.total || 0);
                })
                .slice(0, 4)
            : [];
        const total = Number(funnel.total || 0);
        const waitingAction = Number(funnel.waitingAction || 0);
        const hotStage = funnel.hotStage || stages.find(stage => Number(stage.waitingAction || 0) > 0) || stages[0] || null;
        const hiddenCount = Math.max(0, (Array.isArray(funnel.stages) ? funnel.stages.filter(stage => Number(stage.total || 0) > 0).length : 0) - stages.length);

        if (!total && !stages.length) {
            container.innerHTML = `
                <div class="dashboard-funnel-compact empty">
                    <div>
                        <strong>Воронка спокійна</strong>
                        <span>Немає лідів, які чекають дії.</span>
                    </div>
                    <a class="dashboard-funnel-open" href="${escapeHtml(funnel.href || '/sales-funnel')}">Відкрити</a>
                </div>
            `;
            return;
        }

        const stageChips = stages.map(stage => {
            const waiting = Number(stage.waitingAction || 0);
            const count = Number(stage.total || 0);
            const href = dashboardFunnelHref(stage);
            const attentionHref = dashboardFunnelHref(stage, { attention: 'stale_contact_48h' });
            return `
                <a class="dashboard-funnel-stage-chip${waiting > 0 ? ' needs-action' : ''}" href="${escapeHtml(waiting > 0 ? attentionHref : href)}" title="${waiting > 0 ? 'Без контакту понад 48 год' : 'Усі активні ліди етапу'}">
                    <span>${escapeHtml(dashboardFunnelStageLabel(stage))}</span>
                    <strong>${waiting > 0 ? waiting : count}</strong>${waiting > 0 ? '<small>без контакту</small>' : ''}
                </a>
            `;
        }).join('');
        const allFunnelHref = dashboardFunnelHref(null);
        const waitingHref = dashboardFunnelHref(null, { attention: 'stale_contact_48h' });
        const hotStageHref = hotStage ? dashboardFunnelHref(hotStage) : allFunnelHref;

        container.innerHTML = `
            <div class="dashboard-funnel-compact">
                <div class="dashboard-funnel-metrics-row">
                    <a class="dashboard-funnel-metric" href="${escapeHtml(allFunnelHref)}">
                        <strong>${total}</strong>
                        <span>активних</span>
                    </a>
                    <a class="dashboard-funnel-metric ${waitingAction > 0 ? 'warning' : ''}" href="${escapeHtml(waitingHref)}">
                        <strong>${waitingAction}</strong>
                        <span>без контакту 48 год</span>
                    </a>
                    <a class="dashboard-funnel-metric subtle" href="${escapeHtml(hotStageHref)}">
                        <strong>${escapeHtml(hotStage ? dashboardFunnelStageLabel(hotStage) : 'без етапу')}</strong>
                        <span>гарячий етап</span>
                    </a>
                </div>
                <div class="dashboard-funnel-stages">
                    ${stageChips}
                    ${hiddenCount ? `<span class="dashboard-funnel-stage-chip muted">+${hiddenCount} ще</span>` : ''}
                </div>
                <div class="dashboard-funnel-footer">
                    <span>${waitingAction > 0 ? 'Потрібна дія по лідах' : 'Немає критичної черги'}</span>
                    <a class="dashboard-funnel-open" href="${escapeHtml(allFunnelHref)}">Відкрити</a>
                </div>
            </div>
        `;
    }

    function getKyivDashboardDateKey(date = new Date()) {
        try {
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Europe/Kyiv',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            }).format(date);
        } catch {
            return new Date(date).toISOString().slice(0, 10);
        }
    }

    function formatUkrainianCount(count, forms) {
        const value = Math.abs(Number(count || 0));
        const mod10 = value % 10;
        const mod100 = value % 100;
        if (mod10 === 1 && mod100 !== 11) return `${count} ${forms[0]}`;
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} ${forms[1]}`;
        return `${count} ${forms[2]}`;
    }

    function isDayOrientationSourceReady(type) {
        if (!canUseWidget(type) || !isWidgetDataFresh(type)) return false;
        const data = _widgetData[type];
        if (data?.meta?.partial || Object.values(data?.meta?.sourceStates || {}).some(state => !['ready', 'ok'].includes(state))) return false;
        if (type === 'nearest_event') return data.event === null || Boolean(data.event && data.preparation && Number.isFinite(data.preparation.totalCount));
        if (type === 'my_focus') return Array.isArray(data.tasks) && Number.isFinite(data.overdueCount) && Number.isFinite(data.waitingCount);
        if (type === 'funnel') return !data.meta?.partial && Number.isFinite(data.meta?.funnelInsights?.waitingAction);
        return false;
    }

    function dayOrientationSourceIssueText() {
        const availableTypes = DAY_ORIENTATION_SOURCE_TYPES.filter(type => WIDGET_DEFS[type] && canUseWidget(type));
        const issues = availableTypes
            .filter(type => !isDayOrientationSourceReady(type))
            .map(type => DAY_ORIENTATION_SOURCE_LABELS[type] || type);
        if (!issues.length) return '';
        return `Не вдалося оновити: ${issues.join(', ')}.`;
    }

    function normalizeDashboardEventTime(value) {
        const raw = String(value || '').trim();
        if (!raw) return '';
        const match = raw.match(/(\d{1,2}):(\d{2})/);
        if (!match) return raw.slice(0, 16);
        return `${match[1].padStart(2, '0')}:${match[2]}`;
    }

    function dashboardEventHref(event = {}) {
        const href = String(event.canonicalHref || '').trim();
        if (href) return href;
        const date = String(event.date || '').trim();
        return date ? `/?date=${encodeURIComponent(date)}` : '/';
    }

    function dashboardHrefWithParams(href, params = {}) {
        try {
            const url = new URL(String(href || '/sales-funnel'), window.location.origin);
            Object.entries(params || {}).forEach(([key, value]) => {
                const clean = String(value || '').trim();
                if (clean) url.searchParams.set(key, clean);
                else url.searchParams.delete(key);
            });
            return `${url.pathname}${url.search}${url.hash}`;
        } catch {
            return href || '/sales-funnel';
        }
    }

    function dashboardFunnelHref(stage = null, options = {}) {
        const baseHref = stage?.href || '/sales-funnel';
        let stageKey = '';
        if (stage && typeof stage === 'object') {
            stageKey = String(stage.stage || stage.pipelineStage || '').trim();
            if (!stageKey && stage.href) {
                try {
                    const url = new URL(stage.href, window.location.origin || 'https://eventgenix.local');
                    stageKey = String(url.searchParams.get('pipeline_stage') || '').trim();
                } catch {}
            }
        } else {
            stageKey = String(stage || '').trim();
        }
        return dashboardScopedApiUrl(dashboardHrefWithParams(baseHref, {
            view: 'kanban',
            lead_type: 'quality',
            pipeline_stage: stageKey,
            attention: options.attention || '',
            lifecycle: 'active'
        }));
    }

    function dashboardFunnelStageLabel(stage = null) {
        const dictionary = window.LeadDictionary || null;
        const stageKey = String(stage?.stage || stage?.pipelineStage || stage?.key || '').trim();
        if (stageKey && dictionary?.stage(stageKey)) return dictionary.stageLabel(stageKey);
        if (stageKey && FUNNEL_STAGE_LABELS[stageKey]) return FUNNEL_STAGE_LABELS[stageKey];
        const rawLabel = String(stage?.label || '').trim();
        const normalizedRawLabel = rawLabel.toLowerCase().replace(/[_-]+/g, ' ');
        const rawKey = normalizedRawLabel.replace(/ /g, '_');
        if (rawKey && dictionary?.stage(rawKey)) return dictionary.stageLabel(rawKey);
        if (/[А-ЯҐЄІЇа-яґєії]/.test(rawLabel) && !/[_=]/.test(rawLabel)) return rawLabel;
        return 'Етап';
    }

    function dashboardNearestEventDayText(nearest = {}, event = {}) {
        const scope = event.dateScope || nearest?.meta?.dateScope || '';
        if (scope === 'tomorrow') return 'завтра';
        if (scope === 'today' || !scope || !event.date) return 'сьогодні';
        try {
            return new Date(`${event.date}T12:00:00`).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
        } catch {
            return event.date;
        }
    }

    function isBookingConfirmationActionable(status, label) {
        const value = String(status || label || '').trim().toLowerCase();
        if (!value) return false;
        return ['preliminary', 'pending', 'draft', 'tentative', 'unconfirmed', 'new'].some(marker => value.includes(marker))
            || ['поперед', 'очіку', 'не підтвер'].some(marker => value.includes(marker));
    }

    function buildFunnelOrientationSignal() {
        if (!isDayOrientationSourceReady('funnel')) return null;
        const queue = _widgetData.funnel || {};
        const funnel = queue?.meta?.funnelInsights || {};
        const waitingAction = Number(funnel.waitingAction || 0);
        if (waitingAction <= 0) return null;
        const stages = Array.isArray(funnel.stages) ? funnel.stages : [];
        const hotStage = funnel.hotStage || stages
            .filter(stage => Number(stage.waitingAction || 0) > 0 || Number(stage.total || 0) > 0)
            .sort((a, b) => Number(b.waitingAction || 0) - Number(a.waitingAction || 0) || Number(b.total || 0) - Number(a.total || 0))[0] || null;
        const href = hotStage
            ? dashboardFunnelHref(hotStage, { attention: 'stale_contact_48h' })
            : dashboardFunnelHref(null, { attention: 'stale_contact_48h' });
        const stageLabel = hotStage ? dashboardFunnelStageLabel(hotStage) : 'воронці';
        return {
            tone: 'sales',
            source: 'Воронка',
            title: `У воронці ${formatUkrainianCount(waitingAction, ['лід чекає', 'ліди чекають', 'лідів чекають'])} дії.`,
            reason: `Найгарячіший етап: ${stageLabel}. Дані взяті з поточної воронки CRM.`,
            href,
            cta: 'Відкрити етап',
            priority: '4'
        };
    }

    function dashboardFocusTaskCandidates(data = _widgetData.my_focus || {}) {
        const rows = [...(data.selectedTasks || []), ...(data.recommendedTasks || []), ...(data.tasks || [])];
        const unique = new Map(rows.filter(task => task?.id).map(task => [String(task.id), task]));
        const now = Date.now();
        return [...unique.values()].filter(task => !isDashboardTaskClosed(task) && !task.archived_at
            && !(task.snoozed_until && new Date(task.snoozed_until).getTime() > now)).map(task => {
            const selected = task.isSelectedFocus === true || Number(task.focus_rank ?? task.focusRank ?? 0) > 0;
            const dueAt = task.effectiveDueAt || null;
            const nearDue = dueAt && new Date(dueAt).getTime() >= now && new Date(dueAt).getTime() <= now + 2 * 3600000;
            const urgent = nearDue || (['urgent', 'high', 'critical'].includes(task.priority) && task.dueState === 'today');
            const priority = urgent ? 1 : selected ? 3 : ['overdue', 'review'].includes(task.dueState) ? 5 : 4;
            const reason = urgent ? 'Наближається актуальний робочий строк.'
                : selected ? 'Ви обрали цю задачу у фокус.'
                : ['overdue', 'review'].includes(task.dueState) ? 'Накопичена справа: перегляньте актуальність і наступний крок.'
                : 'Актуальна доступна задача у вашій черзі.';
            return { task, priority, dueAt, selected, tone: urgent ? 'urgent' : 'focus',
                source: selected ? 'Обрано у фокус' : 'Рекомендовано',
                title: String(task.title || 'Задача без назви'), reason,
                href: TaskLinks.taskUrl(task.id, { businessContext: task.business_context }), cta: 'Відкрити задачу' };
        }).sort((a, b) => a.priority - b.priority
            || (a.selected && b.selected ? Number(a.task.focus_rank || 0) - Number(b.task.focus_rank || 0) : 0)
            || (a.dueAt || '9999').localeCompare(b.dueAt || '9999'));
    }

    function dashboardDayCandidates() {
        const candidates = isDayOrientationSourceReady('my_focus') ? dashboardFocusTaskCandidates() : [];
        const nearest = buildNearestEventOrientationSignal();
        if (nearest) candidates.push(nearest);
        const funnel = _widgetData.funnel || {};
        const followUps = Array.isArray(funnel.meta?.followUps) ? funnel.meta.followUps : [];
        if (canUseWidget('funnel') && isWidgetDataFresh('funnel') && funnel.meta?.sourceStates?.followUps === 'ready') {
            followUps.filter(item => item.dueAt && new Date(item.dueAt).getTime() <= Date.now()).forEach(item => {
                candidates.push({ priority: 2, tone: 'sales', source: 'Домовленість із клієнтом',
                    title: item.title || 'Настав час зв’язатися з клієнтом',
                    reason: 'Незавершена домовленість зі строком: ' + new Date(item.dueAt).toLocaleString('uk-UA', {timeZone:'Europe/Kyiv', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'}),
                    href: item.href || item.link || '/sales-funnel', cta: 'Відкрити домовленість', dueAt: item.dueAt });
            });
        }
        const staleContact = buildFunnelOrientationSignal();
        if (staleContact) candidates.push({ ...staleContact, priority: 7,
            title: 'Перегляньте лідів без контакту понад 48 год',
            reason: 'Перегляньте, чи потрібен наступний контакт із цими клієнтами.' });
        const dueTime = value => { const parsed = Date.parse(value || ''); return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER; };
        return candidates.sort((a,b) => Number(a.priority)-Number(b.priority)
            || (a.selected && b.selected ? Number(a.task.focus_rank || a.task.focusRank || 0) - Number(b.task.focus_rank || b.task.focusRank || 0) : 0)
            || dueTime(a.dueAt) - dueTime(b.dueAt));
    }

    function buildNearestEventOrientationSignal() {
        if (!isDayOrientationSourceReady('nearest_event')) return null;
        const nearest = _widgetData.nearest_event || {};
        const event = nearest.event || null;
        if (!event) return null;
        const preparation = nearest.preparation || {};
        const confirmation = nearest.confirmation || {};
        const openCount = Number(preparation.openCount || 0);
        const overdueCount = Number(preparation.overdueCount || 0);
        const totalCount = Number(preparation.totalCount || 0);
        const time = normalizeDashboardEventTime(event.time || event.startTime);
        const dayText = dashboardNearestEventDayText(nearest, event);
        const eventTimeText = time ? (dayText === 'сьогодні' ? `о ${time}` : `${dayText} о ${time}`) : dayText;
        const href = dashboardEventHref(event);
        const currentTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
        const minutes = value => { const parts = String(value).split(':').map(Number); return parts[0] * 60 + parts[1]; };
        const untilStart = minutes(time) - minutes(currentTime);
        const imminent = dayText === 'сьогодні' && untilStart >= 0 && untilStart <= 120;
        const eventPriority = overdueCount > 0 || imminent ? 1 : 4;
        const dueAt = event.startsAt || null;
        if (overdueCount > 0 || openCount > 0) {
            const actionableCount = overdueCount > 0 ? overdueCount : openCount;
            const countText = formatUkrainianCount(actionableCount, ['задача', 'задачі', 'задач']);
            const openVerb = actionableCount === 1 ? 'залишилася' : 'залишилися';
            const title = overdueCount > 0
                ? `До події ${eventTimeText} є ${countText} із простроченням.`
                : `До події ${eventTimeText} ${openVerb} ${countText}.`;
            return {
                tone: overdueCount > 0 ? 'urgent' : 'event',
                source: 'Найближча подія',
                title,
                reason: `Підготовка прив’язана до бронювання: ${openCount} відкрито, ${Number(preparation.doneCount || 0)} виконано.`,
                href,
                cta: 'Відкрити подію',
                priority: eventPriority,
                dueAt
            };
        }
        if (isBookingConfirmationActionable(confirmation.status || event.status, confirmation.label)) {
            return {
                tone: 'event',
                source: 'Найближча подія',
                title: `Подія ${eventTimeText} ще потребує підтвердження бронювання.`,
                reason: `Статус у CRM: ${nearestEventStatusLabel(confirmation.status || event.status, confirmation.label)}.`,
                href,
                cta: 'Відкрити подію',
                priority: eventPriority,
                dueAt
            };
        }
        if (totalCount <= 0) {
            return {
                tone: 'neutral',
                source: 'Найближча подія',
                title: `Подія ${eventTimeText} є в розкладі, але доступних підготовчих задач немає.`,
                reason: 'Готовність не підтверджена. Перевірте підготовку події з відповідальним.',
                href,
                cta: 'Перевірити подію',
                priority: 6,
                dueAt
            };
        }
        return null;
    }

    function buildDayOrientation() {
        // Shared order: urgent action/event, due follow-up, selected focus,
        // other current work, accumulated overdue work, then review-only signals.
        const sourceIssue = dayOrientationSourceIssueText();
        const signal = dashboardDayCandidates()[0] || null;
        if (!_dashboardDayOrientationLoading && signal) return { ...signal, note: sourceIssue };
        if (_dashboardDayOrientationLoading) {
            return {
                tone: 'loading',
                source: 'Орієнтир дня',
                title: 'Збираю актуальні сигнали…',
                reason: 'Оновлюю подію, особисті задачі та воронку.',
                cta: 'Оновити сигнали',
                action: 'refresh',
                priority: '—',
                note: ''
            };
        }
        if (sourceIssue) {
            return {
                tone: 'neutral',
                source: 'Орієнтир дня',
                title: 'Частина сигналів дня недоступна.',
                reason: 'Оновіть дані, щоб визначити наступний крок.',
                cta: 'Оновити сигнали',
                action: 'refresh',
                priority: '—',
                note: sourceIssue
            };
        }
        return {
            tone: 'calm',
            source: 'Орієнтир дня',
            title: 'Термінових справ у доступних даних немає.',
            reason: 'Можна переглянути свої задачі та запланувати наступний крок.',
            href: '/tasks',
            cta: 'Переглянути задачі',
            priority: '5'
        };
    }

    function dashboardOrientationIcon(orientation = {}) {
        if (orientation.tone === 'urgent') return '↗';
        if (orientation.tone === 'event') return '↗';
        if (orientation.tone === 'sales') return '↗';
        if (orientation.tone === 'loading') return '↻';
        if (orientation.tone === 'calm') return '✓';
        return '↗';
    }

    function dashboardOrientationStatusLabel(orientation = {}) {
        if (orientation.tone === 'urgent') return 'Терміново';
        if (orientation.tone === 'event') return 'Подія';
        if (orientation.tone === 'sales') return 'Продажі';
        if (orientation.tone === 'loading') return 'Оновлення';
        if (orientation.tone === 'calm') return 'Спокійно';
        return 'Сигнал';
    }

    function renderDayOrientation() {
        const container = document.getElementById('dashboardDayOrientation');
        if (!container) return;
        const orientation = buildDayOrientation();
        container.dataset.tone = orientation.tone || 'neutral';
        container.dataset.priority = orientation.priority || '';
        const action = orientation.action === 'refresh'
            ? `<button type="button" class="dashboard-day-orientation-action" onclick="DashboardPage.refreshDayOrientation(event)" ${_dashboardDayOrientationLoading ? 'disabled aria-busy="true"' : ''}>${_dashboardDayOrientationLoading ? 'Оновлюю…' : escapeHtml(orientation.cta || 'Оновити')}</button>`
            : `<a class="dashboard-day-orientation-action" href="${escapeHtml(orientation.href || '/dashboard')}">${escapeHtml(orientation.cta || 'Відкрити')}</a>`;
        const note = orientation.note ? `<span class="dashboard-day-orientation-note">${escapeHtml(orientation.note)}</span>` : '';
        container.innerHTML = `
            <div class="dashboard-day-orientation-badge" aria-hidden="true">${escapeHtml(dashboardOrientationIcon(orientation))}</div>
            <div class="dashboard-day-orientation-main">
                <div class="dashboard-day-orientation-meta">
                    <span class="dashboard-day-orientation-kicker">Орієнтир дня${orientation.source && orientation.source !== 'Орієнтир дня' ? ` · ${escapeHtml(orientation.source)}` : ''}</span>
                    <span class="dashboard-day-orientation-status" data-tone="${escapeHtml(orientation.tone || 'neutral')}">${escapeHtml(dashboardOrientationStatusLabel(orientation))}</span>
                </div>
                <strong>${escapeHtml(orientation.title || '')}</strong>
                <span>${escapeHtml(orientation.reason || '')}</span>
                ${note}
            </div>
            ${action}
        `;
    }

    function checkDashboardDayBoundary(now = new Date()) {
        if (document.hidden) return;
        const nextKey = getKyivDashboardDateKey(now);
        const changedDay = _dashboardDayOrientationDateKey && nextKey !== _dashboardDayOrientationDateKey;
        _dashboardDayOrientationDateKey = nextKey;
        if (changedDay) {
            invalidateWidgetData('all');
            renderGreeting();
        } else {
            const event = _widgetData.nearest_event?.event;
            const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
            if (event && (event.date !== nextKey || normalizeDashboardEventTime(event.time || event.startTime) < time)) {
                invalidateWidgetData('nearest_event');
            }
        }
        return Promise.allSettled([refreshStaleVisibleWidgets(), loadDayOrientationSources()]);
    }

    function initDashboardDayOrientationClock() {
        if (_dashboardDayOrientationClock || !document.getElementById('dashboardDayOrientation')) return;
        _dashboardDayOrientationDateKey = getKyivDashboardDateKey();
        const clock = window.setInterval?.(checkDashboardDayBoundary, 60 * 1000);
        if (clock && typeof clock.unref === 'function') clock.unref();
        _dashboardDayOrientationClock = clock || true;
    }

    function renderWidgetContent(type, data, container) {
        switch (type) {
            case 'funnel':
                renderCompactFunnelWidget(data, container);
                break;
            case 'quick_stats':
                renderQuickStats(data, container);
                break;
            case 'tasks':
                renderTasks(data, container);
                break;
            case 'my_focus':
                renderMyFocus(data, container);
                break;
            case 'nearest_event':
                renderNearestEvent(data, container);
                break;
            case 'bookings_today':
                renderBookings(data, container);
                break;
            case 'my_schedule':
                renderSchedule(data, container);
                break;
            case 'team_online':
                renderTeamOnline(data, container);
                break;
            case 'weather':
                renderWeather(data, container);
                break;
            case 'currency':
                renderCurrency(data, container);
                break;
            case 'announcements':
                renderAnnouncements(data, container);
                break;
            case 'alerts':
                renderAlerts(data, container);
                break;
            case 'event_risk_summary':
                renderEventRiskSummary(data, container);
                break;
            case 'exceptions':
                renderExceptions(data, container);
                break;
            case 'leads_new':
                renderLeadsNew(data, container);
                break;
            case 'finance_today':
                renderFinanceToday(data, container);
                break;
            case 'reports_today':
                renderReportsToday(data, container);
                break;
            case 'staff_today':
                renderStaffToday(data, container);
                break;
            case 'team_tasks':
                renderTeamTasks(data, container);
                break;
            case 'hr_overview':
                renderHrOverview(data, container);
                break;
            case 'director_pnl':
                renderDirectorPnl(data, container);
                break;
            default:
                container.innerHTML = '<div class="widget-empty">Невідомий віджет</div>';
        }
    }

    function renderQuickStats(data, container) {
        const meta = data.meta || {};
        const period = meta.period || {};
        const periodText = `${formatDashboardPeriodLabel(period)} · ${formatDashboardBusinessScopeLabel(meta)}`;
        const coldLeads = Number(data.coldLeads || 0);
        const revenueStat = canViewDashboardRevenue() ? `
                <div class="stat-item" title="Вартість підтверджених бронювань">
                    <div class="stat-value">${formatCurrency(data.revenueToday)} ₴</div>
                    <div class="stat-label">Вартість підтверджених бронювань</div>
                </div>` : '';
        container.innerHTML = `
            <div class="stats-grid">
                <div class="stat-item">
                    <div class="stat-value">${data.bookingsToday || 0}</div>
                    <div class="stat-label">Бронювань</div>
                </div>
                <div class="stat-item">
                    <div class="stat-value">${data.activeTasks || 0}</div>
                    <div class="stat-label">Задачі в роботі</div>
                </div>
                ${revenueStat}
            </div>
            <div class="dashboard-widget-footnote">${escapeHtml(periodText)} · Без контакту понад 48 год: ${coldLeads}</div>
        `;
    }

    function renderEventRiskSummary(data, container) {
        const cards = Array.isArray(data.cards) ? data.cards : [];
        if (!cards.length) {
            container.innerHTML = '<div class="widget-empty">Немає доступних сигналів ризику подій</div>';
            return;
        }
        const html = cards.map(card => {
            const count = Number(card.count || 0);
            const tone = card.kind === 'late_preliminary' && count > 0
                ? 'critical'
                : (count > 0 ? 'warning' : 'quiet');
            return `
                <a class="event-risk-card ${tone}" href="${escapeHtml(card.href || '/tasks')}" title="${escapeHtml(card.why || '')}">
                    <span>${escapeHtml(card.label || card.key || 'Ризик')}</span>
                    <strong>${count}</strong>
                </a>
            `;
        }).join('');
        container.innerHTML = `
            <div class="event-risk-summary-grid">${html}</div>
            <p class="event-risk-summary-note">
                Підтвердження, підготовка і ресурси показані окремо. Подія, що скоро почнеться, є сигналом для перевірки часу, а не оцінкою готовності бронювання.
            </p>
        `;
    }

    function renderTasks(data, container) {
        if (!data.tasks || data.tasks.length === 0) {
            container.innerHTML = '<div class="widget-empty">Немає активних задач</div>';
            return;
        }

        const items = data.tasks.slice(0, 3).map(t => {
            const priorityCls = t.priority || 'medium';
            const deadline = dashboardTaskDueLabel(t);
            const catInfo = { event: '🎉', purchase: '🛒', admin: '📎', trampoline: '🤸', personal: '👤', improvement: '⚡' };
            const catIcon = catInfo[t.category] || '📋';
            const statusLabel = taskerStatusLabel(t.status);
            return `<div class="widget-task-item" onclick="DashboardPage.openTask(${t.id})" title="Відкрити задачу">
                <div class="widget-task-icon ${priorityCls}"></div>
                <div class="widget-task-info">
                    <div class="widget-task-title">${escapeHtml(t.title)}</div>
                    <div class="widget-task-meta">${catIcon} ${statusLabel}${deadline ? ' · ' + deadline : ''}</div>
                    ${renderDashboardTaskSubstitution(t)}
                </div>
                <div class="widget-task-arrow">›</div>
            </div>`;
        }).join('');

        const footer = `<div class="widget-footer"><a href="/tasks" class="widget-footer-link">Всі задачі →</a></div>`;
        container.innerHTML = `<div class="widget-task-list">${items}</div>${footer}`;
    }

    function isDashboardTaskClosed(task = {}) {
        return ['done', 'completed', 'complete', 'cancelled', 'canceled', 'archived'].includes(String(task.status || '').trim().toLowerCase());
    }

    function dashboardTaskActionKey(taskId, action) {
        return `${String(action || 'action')}:${Number(taskId || 0)}`;
    }

    function dashboardTaskActionError(taskId) {
        const id = Number(taskId || 0);
        if (!id) return '';
        return _dashboardTaskCompletionErrors.get(id)
            || _dashboardTaskActionErrors.get(dashboardTaskActionKey(id, 'complete'))
            || _dashboardTaskActionErrors.get(dashboardTaskActionKey(id, 'focus'))
            || _dashboardTaskActionErrors.get(dashboardTaskActionKey(id, 'snooze'))
            || '';
    }

    function renderFocusTaskActions(task = {}, options = {}) {
        const id = Number(task.id || 0);
        if (!id || isDashboardTaskClosed(task)) return '';
        const pendingComplete = _dashboardTaskCompletionPending.has(id) || _dashboardTaskActionPending.has(dashboardTaskActionKey(id, 'complete'));
        const pendingFocus = _dashboardTaskActionPending.has(dashboardTaskActionKey(id, 'focus'));
        const pendingSnooze = _dashboardTaskActionPending.has(dashboardTaskActionKey(id, 'snooze'));
        const inFocus = task.isSelectedFocus === true || Number(task.focusRank ?? task.focus_rank ?? 0) > 0;
        const pending = pendingComplete || pendingFocus || pendingSnooze;
        const error = dashboardTaskActionError(id);
        const completeLabel = pendingComplete ? 'Виконується…' : (error ? 'Повторити' : 'Виконати');
        const focusButton = inFocus ? '' : `
                <button type="button"
                        class="focus-task-action-btn secondary"
                        data-dashboard-task-action="focus"
                        data-dashboard-task-id="${id}"
                        onclick="DashboardPage.focusDashboardTask(${id}, this, event)"
                        onpointerdown="event.stopPropagation()"
                        onmousedown="event.stopPropagation()"
                        ${pending ? 'disabled aria-busy="true"' : ''}>
                    ${pendingFocus ? 'Додаю…' : 'У фокус'}
                </button>`;
        return `
            <div class="focus-task-action-row">
                <button type="button"
                        class="focus-task-action-btn focus-task-complete-btn"
                        data-dashboard-task-complete="${id}"
                        data-dashboard-task-action="complete"
                        data-dashboard-task-id="${id}"
                        onclick="DashboardPage.completeFocusTask(${id}, this, event)"
                        onpointerdown="event.stopPropagation()"
                        onmousedown="event.stopPropagation()"
                        ${pending ? 'disabled aria-busy="true"' : ''}>
                    ${escapeHtml(completeLabel)}
                </button>
${focusButton}
                <button type="button"
                        class="focus-task-action-btn secondary"
                        data-dashboard-task-action="snooze"
                        data-dashboard-task-id="${id}"
                        onclick="DashboardPage.snoozeDashboardTask(${id}, this, event)"
                        onpointerdown="event.stopPropagation()"
                        onmousedown="event.stopPropagation()"
                        ${pending ? 'disabled aria-busy="true"' : ''}>
                    ${pendingSnooze ? 'Відкладаю…' : 'Відкласти'}
                </button>
                ${error ? `<span class="focus-task-action-error" role="alert">${escapeHtml(error)}</span>` : ''}
            </div>
        `;
    }

    function renderDashboardTaskSubstitution(task) {
        const { id, state } = task.substitution || {};
        if (!id || !['active', 'completed'].includes(state)) return '';
        const label = state === 'active' ? 'погоджено' : 'завершено';
        return `<span class="dashboard-task-substitution">Підміна №${escapeHtml(id)} · ${label}</span>`;
    }

    function dashboardTaskDueLabel(task) {
        const date = task.effectiveDate;
        if (task.effectiveDueAt) return new Date(task.effectiveDueAt).toLocaleString('uk-UA', { timeZone:'Europe/Kyiv', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit' });
        if (date) return (task.dueState === 'today' ? 'Сьогодні' : new Date(date + 'T12:00:00Z').toLocaleDateString('uk-UA', { timeZone:'Europe/Kyiv', day:'numeric', month:'short' }))
            + (task.dueState === 'overdue' ? ' · робочий строк минув' : '');
        return 'Робочий строк не вказано';
    }

    function dashboardFocusTaskStatusLabel(task = {}, candidate = {}) {
        if (candidate.tone === 'urgent') return 'Терміново';
        if (task.dueState === 'overdue') return 'Прострочено';
        if (task.dueState === 'review') return 'Перегляд';
        if (candidate.selected) return 'Фокус';
        return 'Наступний крок';
    }

    function renderMyFocus(data, container) {
        const candidates = dashboardFocusTaskCandidates(data).slice(0, 3);
        const selectedCount = data.selectedCount ?? (data.tasks || []).filter(task => Number(task.focus_rank || 0) > 0).length;
        const recommendedCount = data.recommendedCount ?? 0;
        const total = data.actionableCount ?? (selectedCount + recommendedCount);
        const items = candidates.map(candidate => {
            const t = candidate.task;
            const status = dashboardFocusTaskStatusLabel(t, candidate);
            return '<div class="widget-task-item focus-task-card ' + escapeHtml(candidate.tone || 'focus') + '" data-focus-task="' + Number(t.id) + '">'
                + '<div class="widget-task-info"><div class="focus-task-head"><span class="focus-task-source">' + escapeHtml(candidate.source || '') + '</span><span class="focus-task-status">' + escapeHtml(status) + '</span></div>'
                + '<a class="widget-task-title focus-task-detail-link" href="' + escapeHtml(candidate.href) + '">' + escapeHtml(t.title || 'Задача без назви') + '</a>'
                + '<div class="widget-task-meta">' + escapeHtml(dashboardTaskDueLabel(t)) + (t.ownerLabel ? ' · ' + escapeHtml(t.ownerLabel) : '') + '</div>'
                + renderDashboardTaskSubstitution(t)
                + renderFocusTaskActions(t) + '</div></div>';
        }).join('');
        container.innerHTML = '<div class="focus-summary"><span><strong>' + Number(selectedCount) + '</strong> обрано у фокус</span>'
            + '<span><strong>' + Number(recommendedCount) + '</strong> рекомендовано</span>'
            + (Number(data.overdueCount) > 0 ? '<a href="' + escapeHtml(dashboardHrefWithParams('/tasks', { dashboardFilter: 'my-overdue', businessContext: dashboardBusinessScopeKey().activeContext })) + '">' + Number(data.overdueCount) + ' прострочено за робочим строком</a>' : '') + '</div>'
            + (items ? '<div class="widget-task-list">' + items + '</div>' : '<div class="widget-empty">Доступних актуальних задач немає. Можна обрати наступну справу.</div>')
            + '<div class="widget-footer"><span>' + (total > candidates.length ? 'Ще ' + (total-candidates.length) + ' у черзі' : '') + '</span><a href="/tasks" class="widget-footer-link">Усі задачі →</a></div>';
    }

    function taskerStatusLabel(status) {
        const labels = { todo: 'До виконання', in_progress: 'В роботі', done: 'Виконано', cancelled: 'Скасовано', archived: 'Архів' };
        return labels[status] || status || 'До виконання';
    }

    function dashboardWidgetBookingIsBanquet(booking = {}) {
        const category = String(booking.category || '').toLowerCase();
        return category === 'banquet'
            || Boolean(booking.banquetGuests || booking.banquet_guests)
            || Boolean(booking.banquetAdults || booking.banquet_adults)
            || Boolean(booking.banquetTables || booking.banquet_tables)
            || Boolean(booking.banquetMenu || booking.banquet_menu);
    }

    function dashboardWidgetBookingTimeText(booking = {}) {
        const time = booking.start_time ? String(booking.start_time).substring(0, 5) : '';
        return dashboardWidgetBookingIsBanquet(booking) && time ? `Прихід гостей: ${time}` : time;
    }

    function nearestEventStatusClass(status) {
        const value = String(status || '').trim().toLowerCase();
        if (value === 'confirmed') return 'confirmed';
        if (value === 'preliminary') return 'preliminary';
        if (value === 'completed') return 'completed';
        return 'unknown';
    }

    function nearestEventStatusLabel(status, fallback) {
        const value = String(status || '').trim().toLowerCase();
        if (value === 'confirmed') return 'Підтверджено';
        if (value === 'preliminary') return 'Попередньо';
        if (value === 'completed') return 'Завершено';
        return fallback || (status ? String(status) : 'Статус не вказаний');
    }

    function nearestEventTaskStatusLabel(status) {
        const value = String(status || '').trim().toLowerCase();
        if (value === 'todo') return 'До виконання';
        if (value === 'in_progress') return 'В роботі';
        if (value === 'done' || value === 'completed' || value === 'complete') return 'Виконано';
        if (value === 'waiting') return 'Очікує';
        return status ? String(status) : 'Статус не вказаний';
    }

    function renderNearestEvent(data, container) {
        const event = data?.event || null;
        if (!event) {
            container.innerHTML = `
                <div class="nearest-event-empty">
                    <div class="nearest-event-empty-icon" aria-hidden="true">🌿</div>
                    <div>
                        <strong>Сьогодні й завтра немає майбутніх подій у видимому розкладі.</strong>
                        <span>Якщо подія має бути тут, перевірте дату, час або доступ до бронювання.</span>
                    </div>
                </div>
            `;
            return;
        }

        const confirmation = data?.confirmation || {};
        const preparation = data?.preparation || {};
        const tasks = Array.isArray(preparation.tasks) ? preparation.tasks : [];
        const time = event.time || event.startTime || '—';
        const title = event.program || event.programName || event.programCode || 'Програма не вказана';
        const client = event.clientName ? `<span>${escapeHtml(event.clientName)}</span>` : '';
        const room = event.room || 'Кімната не вказана';
        const responsible = event.responsibleLabel || 'Відповідальний не вказаний';
        const statusLabel = nearestEventStatusLabel(confirmation.status || event.status, confirmation.label);
        const statusClass = nearestEventStatusClass(confirmation.status || event.status);
        const dayText = dashboardNearestEventDayText(data, event);
        const dateText = event.date && event.dateScope === 'tomorrow' ? ` · ${escapeHtml(event.date)}` : '';
        const visiblePrepTasks = tasks.slice(0, 2);
        const hiddenPrepTasks = Math.max(0, tasks.length - visiblePrepTasks.length);
        const taskRows = visiblePrepTasks.map(task => {
            const status = nearestEventTaskStatusLabel(task.status);
            const deadline = dashboardTaskDueLabel(task);
            const owner = task.ownerLabel ? ` · ${escapeHtml(task.ownerLabel)}` : '';
            return `
                <div class="nearest-event-task">
                    <div class="nearest-event-task-main">
                        <strong>${escapeHtml(task.title || 'Підготовча задача')}</strong>
                        <span>${escapeHtml(status)}${deadline ? ` · ${escapeHtml(deadline)}` : ''}${owner}</span>
                        ${renderDashboardTaskSubstitution(task)}
                    </div>
                </div>
            `;
        }).join('');
        const overflowRow = hiddenPrepTasks
            ? `<a class="nearest-event-task-more" href="${escapeHtml(event.canonicalHref || `/?date=${encodeURIComponent(event.date || '')}`)}">Ще ${hiddenPrepTasks} у деталях події →</a>`
            : '';
        const preparationUnavailable = data?.meta?.sourceStates?.preparation === 'error' || (data.preparation === null && data?.meta?.partial);
        const taskSummary = preparationUnavailable
            ? 'Не вдалося завантажити підготовчі задачі.'
            : Number(preparation.totalCount || tasks.length) > 0
            ? `${preparation.openCount || 0} відкрито · ${preparation.doneCount || 0} виконано${preparation.overdueCount ? ` · ${preparation.overdueCount} протерм.` : ''}`
            : 'Підготовчі задачі не знайдені у надійному зв’язку з бронюванням.';
        const honestEmptyNote = preparationUnavailable
            ? '<p class="nearest-event-honest-note">Стан підготовки невідомий. Повторіть оновлення.</p>'
            : Number(preparation.totalCount || tasks.length) > 0
            ? ''
            : '<p class="nearest-event-honest-note">Це не означає, що все готово — у CRM просто немає прив’язаних задач підготовки.</p>';
        const footerHref = event.canonicalHref || `/?date=${encodeURIComponent(event.date || '')}`;

        container.innerHTML = `
            <div class="nearest-event-widget">
                <div class="nearest-event-hero">
                    <div class="nearest-event-time">${escapeHtml(time)}</div>
                    <div class="nearest-event-title-block">
                        <div class="nearest-event-kicker">Найближча подія ${escapeHtml(dayText)}${dateText}</div>
                        <h3>${escapeHtml(title)}</h3>
                        <div class="nearest-event-client">${client}</div>
                    </div>
                    <a class="nearest-event-open" href="${escapeHtml(footerHref)}" aria-label="Відкрити огляд події">Відкрити</a>
                </div>
                <div class="nearest-event-facts">
                    <div><span>Кімната</span><strong>${escapeHtml(room)}</strong></div>
                    <div><span>Відповідальний</span><strong>${escapeHtml(responsible)}</strong></div>
                </div>
                <div class="nearest-event-readiness">
                    <section>
                        <div class="nearest-event-section-title">Підтвердження бронювання</div>
                        <span class="nearest-event-status ${escapeHtml(statusClass)}">${escapeHtml(statusLabel)}</span>
                    </section>
                    <section>
                        <div class="nearest-event-section-title">Підготовка</div>
                        <strong>${escapeHtml(taskSummary)}</strong>
                        ${honestEmptyNote}
                        ${taskRows || overflowRow ? `<div class="nearest-event-task-list">${taskRows}${overflowRow}</div>` : ''}
                    </section>
                </div>
            </div>
        `;
    }

    function renderBookings(data, container) {
        if (!data.bookings || data.bookings.length === 0) {
            container.innerHTML = '<div class="widget-empty">Немає бронювань на сьогодні</div>';
            return;
        }

        const items = data.bookings.slice(0, 6).map(b => {
            const time = dashboardWidgetBookingTimeText(b);
            const statusCls = b.status || 'preliminary';
            const statusLabel = b.status === 'confirmed' ? 'Підтв.' : 'Попер.';
            return `<div class="widget-booking-item">
                <div class="widget-booking-time">${escapeHtml(time)}</div>
                <div class="widget-booking-info">
                    <div class="widget-booking-name">${escapeHtml(b.client_name || '')}</div>
                    <div class="widget-booking-program">${escapeHtml(b.program || '')} · ${b.children_count || 0} діт.</div>
                </div>
                <span class="widget-booking-status ${statusCls}">${statusLabel}</span>
            </div>`;
        }).join('');

        container.innerHTML = items;
    }

    function renderSchedule(data, container) {
        if (!data.shifts || data.shifts.length === 0) {
            container.innerHTML = '<div class="widget-empty">Немає запланованих змін</div>';
            return;
        }

        const statusMap = { working: 'На зміні', dayoff: 'Вихідний', day_off: 'Вихідний', vacation: 'Відпустка', sick: 'Лікарняний', remote: 'Віддалено' };
        const items = data.shifts.map(s => {
            const date = new Date(s.date).toLocaleDateString('uk-UA', { weekday: 'short', day: 'numeric', month: 'short' });
            const statusLabel = statusMap[s.status] || s.status;
            const statusCls = s.status === 'working' ? 'working' : 'dayoff';
            const segments = Array.isArray(s.segments) ? s.segments : [];
            const timeStr = segments.length
                ? segments.map(segment => `${escapeHtml(segment.start || '')}–${escapeHtml(segment.end || '')}${segment.professionKey ? ` · ${escapeHtml(segment.professionKey)}` : ''}`).join('<br>')
                : (s.start_time && s.end_time ? `${s.start_time.substring(0,5)}–${s.end_time.substring(0,5)}` : '');
            return `<div class="schedule-item">
                <div class="schedule-date">${date}</div>
                <div class="schedule-status ${statusCls}">${statusLabel}</div>
                ${timeStr ? `<div style="font-size:12px;color:var(--gray-500)">${timeStr}</div>` : ''}
            </div>`;
        }).join('');

        container.innerHTML = items;
    }

    function formatTeamLastSeen(value, isOnline) {
        if (isOnline) return 'онлайн зараз';
        if (!value) return 'активність невідома';
        const seen = new Date(value);
        if (Number.isNaN(seen.getTime())) return 'активність невідома';
        const now = new Date();
        const diffMs = now.getTime() - seen.getTime();
        if (diffMs >= 0 && diffMs < 60 * 60 * 1000) {
            const minutes = Math.max(1, Math.floor(diffMs / 60000));
            return `був ${minutes} хв тому`;
        }
        const time = seen.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
        const today = now.toLocaleDateString('uk-UA');
        const yesterday = new Date(now);
        yesterday.setDate(now.getDate() - 1);
        if (seen.toLocaleDateString('uk-UA') === today) return `сьогодні о ${time}`;
        if (seen.toLocaleDateString('uk-UA') === yesterday.toLocaleDateString('uk-UA')) return `вчора о ${time}`;
        return `${seen.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit' })} о ${time}`;
    }

    function renderTeamOnline(data, container) {
        const users = Array.isArray(data.users) ? data.users : (Array.isArray(data.online) ? data.online : []);
        const historyEnabled = isTeamOnlineHistoryEnabled();
        const meta = data.meta || {};
        const summary = `
            <div class="team-presence-toolbar">
                <div class="team-presence-summary">${escapeHtml(`Онлайн: ${meta.onlineCount || 0}${historyEnabled ? '; історія: ' + (meta.returned || 0) : ''}`)}</div>
                <label class="team-presence-history-toggle" title="Показати останню активність людей, які не онлайн зараз">
                    <input type="checkbox" ${historyEnabled ? 'checked' : ''} onchange="DashboardPage.setTeamOnlineHistory(this.checked)">
                    <span>історія</span>
                </label>
            </div>
        `;
        if (users.length === 0) {
            container.innerHTML = `${summary}<div class="widget-empty">Зараз нікого онлайн. Увімкни «історію», щоб побачити останню активність.</div>`;
            return;
        }

        const items = users.map(m => {
            const name = m.name || m.username || 'User';
            const initial = name.charAt(0).toUpperCase();
            const isOnline = m.isOnline === true || m.is_online === true || m.status === 'online';
            const isRecent = !isOnline && (m.recentlyActive === true || m.status === 'recently_active');
            const lastSeen = m.lastSeenAt || m.lastSeen || m.last_seen || null;
            const statusText = formatTeamLastSeen(lastSeen, isOnline);
            const profileUserId = Number(m.id || m.user_id || m.userId || 0);
            const profileArg = String(profileUserId);
            const profileLink = profileUserId > 0 ? ` onclick="openStaffProfile(${profileArg})" style="cursor:pointer" title="Профіль: ${escapeHtml(m.username || name)}"` : '';
            return `<div class="team-member team-presence-member ${isOnline ? 'is-online' : isRecent ? 'is-recent' : 'is-offline'}"${profileLink}>
                <div class="team-avatar">${escapeHtml(initial)}</div>
                <div class="team-presence-copy">
                    <div class="team-presence-name">${escapeHtml(name)}</div>
                    <div class="team-presence-last-seen">${escapeHtml(statusText)}</div>
                </div>
                ${m.username ? `<span class="staff-crm-badge staff-crm-badge--profile has-account" style="margin-left:2px;padding:0 4px;font-size:9px">${typeof staffAccountBadgeIconSvg === 'function' ? staffAccountBadgeIconSvg() : ''}</span>` : ''}
                <div class="team-online-dot" aria-label="${isOnline ? 'онлайн зараз' : isRecent ? 'був нещодавно' : 'офлайн'}"></div>
            </div>`;
        }).join('');

        container.innerHTML = `${summary}<div class="team-grid team-presence-grid">${items}</div>`;
    }

    function renderWeather(data, container) {
        if (data.error) {
            container.innerHTML = `<div class="widget-empty">${escapeHtml(data.error)}</div>`;
            return;
        }

        const weatherIcons = {
            0: '☀️', 1: '🌤', 2: '⛅', 3: '☁️', 45: '🌫', 48: '🌫',
            51: '🌦', 53: '🌧', 55: '🌧', 61: '🌧', 63: '🌧', 65: '🌧',
            71: '🌨', 73: '🌨', 75: '❄️', 80: '🌦', 81: '🌧', 82: '⛈',
            95: '⛈', 96: '⛈', 99: '⛈'
        };
        const icon = weatherIcons[data.weatherCode] || '🌡';

        container.innerHTML = `
            <div class="weather-display">
                <div class="weather-icon">${icon}</div>
                <div>
                    <div class="weather-temp">${Math.round(data.temperature || 0)}°</div>
                    <div class="weather-details">${data.city || 'Київ'} · Вітер ${data.windSpeed || 0} км/г</div>
                </div>
            </div>
        `;
    }

    function renderCurrency(data, container) {
        if (data.error) {
            container.innerHTML = `<div class="widget-empty">${escapeHtml(data.error)}</div>`;
            return;
        }

        container.innerHTML = `
            <div class="currency-rates">
                <div class="currency-item">
                    <div class="currency-code">USD</div>
                    <div class="currency-value">${data.usd ? data.usd.toFixed(2) : '—'}</div>
                    <div class="currency-unit">₴</div>
                </div>
                <div class="currency-item">
                    <div class="currency-code">EUR</div>
                    <div class="currency-value">${data.eur ? data.eur.toFixed(2) : '—'}</div>
                    <div class="currency-unit">₴</div>
                </div>
            </div>
        `;
    }

    function renderAnnouncements(data, container) {
        if (!data.announcements || data.announcements.length === 0) {
            container.innerHTML = '<div class="widget-empty">Немає оголошень</div>';
            return;
        }

        const items = data.announcements.map(a => {
            const priorityCls = a.priority === 'high' ? 'high' : '';
            const date = new Date(a.created_at).toLocaleDateString('uk-UA', { day: 'numeric', month: 'short' });
            return `<div class="announcement-item ${priorityCls}">
                <div class="announcement-title">${escapeHtml(a.title || '')}</div>
                <div class="announcement-content">${escapeHtml(a.content || '')}</div>
                <div class="announcement-meta">${date} · ${escapeHtml(a.author_name || '')}</div>
            </div>`;
        }).join('');

        container.innerHTML = items;
    }

    function renderAlerts(data, container) {
        if (!data.alerts || data.alerts.length === 0) {
            container.innerHTML = '<div class="widget-empty">✅ Все в порядку</div>';
            return;
        }
        const DEFAULT_LINKS = { warning: '/tasks', info: '/', critical: '/finance' };
        const items = data.alerts.map(a => {
            const typeCls = a.level === 'critical' ? 'alert-critical' : a.level === 'warning' ? 'alert-warning' : 'alert-info';
            const link = a.link || DEFAULT_LINKS[a.level] || '/dashboard';
            return `<a href="${link}" class="dash-alert-item ${typeCls}" title="Перейти →">
                <span class="dash-alert-icon">${a.icon || '🔔'}</span>
                <span class="dash-alert-text">${escapeHtml(a.title)}</span>
                <span class="dash-alert-arrow">›</span>
            </a>`;
        }).join('');
        container.innerHTML = items;
    }

    function renderExceptions(data, container) {
        if (!data.exceptions || data.exceptions.length === 0) {
            container.innerHTML = '<div class="widget-empty">У доступних перевірках винятків немає</div>';
            return;
        }
        const catLabels = {
            conflicts: '💥 Конфлікти', noAnimator: '🎭 Без аніматора',
            overduePrep: '⏰ Підготовка', detractors: '😞 NPS',
            cleaningSLA: '🧹 Прибирання', unconfirmedLate: '🔴 Не підтверджено'
        };
        // Category summary bar
        const cats = data.categories || {};
        const summaryParts = Object.entries(cats)
            .filter(([, v]) => v > 0)
            .map(([k, v]) => `<span class="exc-cat-badge" title="${catLabels[k] || k}">${(catLabels[k] || k).split(' ')[0]} ${v}</span>`)
            .join('');
        const summary = summaryParts ? `<div class="exc-summary">${summaryParts}</div>` : '';

        const items = data.exceptions.slice(0, 4).map(e => {
            const lvlCls = e.level === 'critical' ? 'alert-critical' : e.level === 'warning' ? 'alert-warning' : 'alert-info';
            const link = e.link || '/';
            return `<a href="${link}" class="dash-alert-item ${lvlCls}" title="${escapeHtml(e.action?.prompt || '')}">
                <span class="dash-alert-icon">${e.icon || '⚠️'}</span>
                <span class="dash-alert-text">${escapeHtml(e.title)}</span>
                <span class="dash-alert-arrow">›</span>
            </a>`;
        }).join('');
        container.innerHTML = summary + items;
    }

    function renderLeadsNew(data, container) {
        if (!data.leads || data.leads.length === 0) {
            container.innerHTML = '<div class="widget-empty">На етапі «Нові» немає лідів</div>';
            return;
        }
        const sourceColors = { telegram: '#0088cc', facebook: '#1877F2', instagram: '#E4405F', viber: '#7360F2', website: '#38A169', phone: '#DD6B20' };
        const items = data.leads.slice(0, 3).map(l => {
            const color = sourceColors[l.source] || '#718096';
            const date = new Date(l.created_at).toLocaleDateString('uk-UA', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
            const leadId = l.id || l.lead_id || l.leadId;
            const href = dashboardScopedApiUrl(leadId ? `/sales-funnel?lead=${encodeURIComponent(leadId)}` : '/sales-funnel');
            const name = l.name || 'Без імені';
            return `<a class="widget-lead-item" href="${escapeHtml(href)}" aria-label="Відкрити лід ${escapeHtml(name)}">
                <div class="lead-source-dot" style="background:${color}" title="${escapeHtml(l.source || '')}"></div>
                <div class="lead-info">
                    <div class="lead-name">${escapeHtml(name)}</div>
                    <div class="lead-meta">${escapeHtml(l.phone || '')} · ${date}</div>
                </div>
            </a>`;
        }).join('');
        container.innerHTML = `<div class="widget-lead-list">${items}</div><div class="widget-footer"><a href="${escapeHtml(dashboardFunnelHref('new'))}">Усі на етапі «Нові»${data.total != null ? ' · ' + Number(data.total) : ''} →</a></div>`;
    }

    function renderFinanceToday(data, container) {
        if (!canViewDashboardRevenue()) { container.innerHTML = ''; return; }
        const amount = data.bookingValue ?? data.revenue;
        container.innerHTML = '<div class="stats-grid"><div class="stat-item"><div class="stat-value">' + formatCurrency(amount)
            + '</div><div class="stat-label">Вартість підтверджених бронювань · ₴</div></div>'
            + '<div class="stat-item"><div class="stat-value">' + (data.bookings ?? '—')
            + '</div><div class="stat-label">Бронювань сьогодні</div></div></div>'
            + '<p class="dashboard-widget-footnote">Сума цін бронювань. Фактичні оплати та прибуток тут не обчислюються.</p>';
    }

    function renderReportsToday(data, container) {
        if (!canViewDashboardRevenue()) {
            container.innerHTML = '';
            return;
        }
        const fmt = (v) => {
            if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
            return Math.round(v) + '';
        };
        container.innerHTML = `
            <div class="finance-today-grid">
                <div class="finance-stat revenue">
                    <div class="finance-stat-value">${fmt(data.income || 0)} ₴</div>
                    <div class="finance-stat-label">Доходи</div>
                </div>
                <div class="finance-stat expenses">
                    <div class="finance-stat-value">${fmt(data.expense || 0)} ₴</div>
                    <div class="finance-stat-label">Витрати</div>
                </div>
                <div class="finance-stat bookings">
                    <div class="finance-stat-value">${data.newCount || 0}</div>
                    <div class="finance-stat-label">Нових звітів</div>
                </div>
            </div>
            <a href="/reports" style="display:block;text-align:center;margin-top:8px;font-size:12px;color:var(--primary);font-weight:700;text-decoration:none">
                Відкрити звіти →
            </a>
        `;
    }

    // v39.10: Staff on shift today
    function renderStaffToday(data, container) {
        if (!data.onShift?.length && !data.absent?.length) {
            container.innerHTML = '<div class="widget-empty">Немає даних про зміни</div>';
            return;
        }
        const deptGroups = {};
        (data.onShift || []).forEach(s => {
            const dept = s.department || 'інше';
            if (!deptGroups[dept]) deptGroups[dept] = [];
            deptGroups[dept].push(s);
        });
        const DEPT_LABELS = { animators: '🎭 Аніматори', admin: '📋 Адмін', cafe: '☕ Кафе', cleaning: '🧹 Господарчі', security: '🔒 Охорона', trampoline: '🤸 Батути' };
        let html = `<div style="font-size:12px;color:var(--gray-500);margin-bottom:8px">На зміні: <b>${data.onShift?.length || 0}</b></div>`;
        for (const [dept, staff] of Object.entries(deptGroups)) {
            html += `<div style="font-size:11px;font-weight:700;color:var(--gray-400);margin:6px 0 2px">${DEPT_LABELS[dept] || dept}</div>`;
            staff.slice(0, 5).forEach(s => {
                const initials = (s.name || '?').split(' ').map(w => w[0]).join('').slice(0, 2);
                html += `<div style="display:flex;align-items:center;gap:8px;padding:3px 0;font-size:12px">
                    <div style="width:24px;height:24px;border-radius:50%;background:${s.color || '#6366f1'}30;color:${s.color || '#6366f1'};display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;flex-shrink:0">${initials}</div>
                    <span style="flex:1;${s.is_online ? 'font-weight:600' : ''}">${escapeHtml(s.name)}</span>
                    <span style="color:var(--gray-400);font-size:11px">${s.shift_start || ''}–${s.shift_end || ''}</span>
                    ${s.is_online ? '<span style="width:6px;height:6px;border-radius:50%;background:#22c55e;flex-shrink:0" title="Онлайн"></span>' : ''}
                </div>`;
            });
        }
        if (data.absent?.length) {
            html += `<div style="font-size:11px;font-weight:700;color:#ef4444;margin:8px 0 2px">🏥 Відсутні (${data.absent.length})</div>`;
            data.absent.forEach(s => {
                const labels = { sick: '🏥 Лікарняний', vacation: '🌴 Відпустка' };
                html += `<div style="font-size:12px;color:var(--gray-500);padding:2px 0">${escapeHtml(s.name)} — ${labels[s.status] || s.status}</div>`;
            });
        }
        html += `<div style="text-align:center;margin-top:8px"><a href="/staff" style="font-size:12px;color:var(--primary);font-weight:700;text-decoration:none">Графік →</a></div>`;
        container.innerHTML = html;
    }

    // v39.10: Team tasks
    function renderTeamTasks(data, container) {
        const s = data.stats || {};
        let html = `<div class="stats-grid" style="margin-bottom:8px">
            <div class="stat-item"><div class="stat-value">${s.todo || 0}</div><div class="stat-label">Очікують</div></div>
            <div class="stat-item"><div class="stat-value" style="color:var(--primary)">${s.in_progress || 0}</div><div class="stat-label">В роботі</div></div>
            <div class="stat-item"><div class="stat-value" style="color:${s.overdue > 0 ? 'var(--dash-danger)' : 'var(--dash-text)'}">${s.overdue || 0}</div><div class="stat-label">Прострочено</div></div>
        </div>`;
        if (data.tasks?.length) {
            html += '<div class="team-task-widget-list">';
            data.tasks.slice(0, 3).forEach(t => {
                const overdue = t.is_overdue ? ' is-overdue' : '';
                const pIcon = t.priority === 'high' ? '🔴 ' : '';
                html += `<a class="team-task-widget-row${overdue}" href="${escapeHtml(TaskLinks.taskUrl(t.id, { businessContext: t.business_context }))}">
                    <div class="team-task-widget-title">${pIcon}${escapeHtml(t.title?.slice(0, 50) || '')}</div>
                    <div class="team-task-widget-meta">
                        ${t.assigned_to ? '👤 ' + escapeHtml(t.assigned_to) : '— нікому'}
                        · ${escapeHtml(dashboardTaskDueLabel(t))}
                    </div>
                    ${renderDashboardTaskSubstitution(t)}
                </a>`;
            });
            html += '</div>';
        }
        html += `<div style="text-align:center;margin-top:8px"><a href="/tasks" style="font-size:12px;color:var(--primary);font-weight:700;text-decoration:none">Всі задачі →</a></div>`;
        container.innerHTML = html;
    }

    // v39.10: HR overview
    function renderHrOverview(data, container) {
        let html = '';
        if (data.absent?.length) {
            html += `<div style="margin-bottom:8px"><div style="font-size:11px;font-weight:700;color:#ef4444;margin-bottom:4px">🏥 Відсутні сьогодні (${data.absent.length})</div>`;
            data.absent.forEach(s => {
                const label = s.status === 'sick' ? '🏥' : '🌴';
                html += `<div style="font-size:12px;padding:2px 0">${label} ${escapeHtml(s.name)}</div>`;
            });
            html += '</div>';
        }
        if (data.pendingLeaves?.length) {
            html += `<div style="margin-bottom:8px"><div style="font-size:11px;font-weight:700;color:#f59e0b;margin-bottom:4px">📋 Заявки на затвердження (${data.pendingLeaves.length})</div>`;
            data.pendingLeaves.forEach(l => {
                html += `<div style="font-size:12px;padding:2px 0">${escapeHtml(l.name)} — ${l.type} (${l.date_from?.slice(5)} → ${l.date_to?.slice(5)})</div>`;
            });
            html += '</div>';
        }
        if (data.birthdays?.length) {
            html += `<div style="margin-bottom:8px"><div style="font-size:11px;font-weight:700;color:var(--primary);margin-bottom:4px">🎂 Дні народження цього тижня</div>`;
            data.birthdays.forEach(b => {
                const day = b.birth_date ? new Date(b.birth_date).toLocaleDateString('uk-UA', { day: 'numeric', month: 'short' }) : '';
                html += `<div style="font-size:12px;padding:2px 0">🎂 ${escapeHtml(b.name)} ${day}</div>`;
            });
            html += '</div>';
        }
        if (!html) html = '<div class="widget-empty">Немає доступних заявок та кадрових подій</div>';
        html += `<div style="text-align:center;margin-top:8px"><a href="/hr" style="font-size:12px;color:var(--primary);font-weight:700;text-decoration:none">HR →</a></div>`;
        container.innerHTML = html;
    }

    // v39.10: Director P&L
    function renderDirectorPnl(data, container) {
        if (!canViewDashboardRevenue()) { container.innerHTML = ''; return; }
        const period = (label, value) => '<div class="stat-item"><div class="stat-value">' + formatCurrency(value) + '</div><div class="stat-label">' + label + '</div></div>';
        container.innerHTML = '<p class="dashboard-widget-footnote">Вартість підтверджених бронювань · ₴</p><div class="stats-grid">'
            + period('Цей тиждень', data.week?.bookingValue ?? data.week?.revenue)
            + period('Цей місяць', data.month?.bookingValue ?? data.month?.revenue)
            + '</div><p class="dashboard-widget-footnote">За цінами бронювань. Фактичні оплати та прибуток тут не обчислюються.</p><div class="widget-footer"><a href="/finance">Фінанси →</a></div>';
    }

    function getSettingsOverlayState() {
        const widgets = Array.from(document.querySelectorAll('#settingsWidgetList .settings-widget-item.active'))
            .map(el => el.dataset.widget || '')
            .join('|');
        return widgets;
    }

    function isSettingsOverlayDirty() {
        return getSettingsOverlayState() !== _settingsOverlayInitialState;
    }

    async function closeSettingsOverlay(force = false) {
        const overlay = document.getElementById('settingsOverlay');
        if (!overlay) return true;

        const closeNow = () => {
            if (typeof closeModal === 'function') closeModal(overlay);
            overlay.remove();
            _settingsOverlayInitialState = '';
            _settingsRecommendedPending = false;
        };

        if (window.UnsafeDismissGuard) {
            return window.UnsafeDismissGuard.attemptCloseEditableSurface(overlay, closeNow, {
                force,
                isDirty: isSettingsOverlayDirty,
                message: 'Є незбережені зміни в налаштуваннях дашборду. Закрити без збереження?',
                okText: 'Закрити без збереження',
                cancelText: 'Повернутись'
            });
        }

        if (!force && isSettingsOverlayDirty() && typeof confirmModal === 'function') {
            const confirmed = await confirmModal('Є незбережені зміни в налаштуваннях дашборду. Закрити без збереження?', {
                type: 'warning',
                okText: 'Закрити без збереження',
                cancelText: 'Повернутись'
            });
            if (!confirmed) return false;
        }

        closeNow();
        return true;
    }

    function openWidgetManager() {
        return openSettings();
    }

    function isWidgetConfigReady() {
        if (_dashboardConfigState === 'ready') return true;
        notifyDashboardIssue(_dashboardConfigState === 'loading'
            ? 'Зачекайте, завантажуємо налаштування дашборду.'
            : 'Спочатку завантажте налаштування дашборду — натисніть «Повторити».');
        return false;
    }

    // Settings modal with drag & drop reordering
    function openSettings() {
        if (!isWidgetConfigReady()) return;
        if (_widgetLayoutSaving) {
            setWidgetLayoutStatus('Зачекайте, зберігаємо порядок…', 'saving');
            return;
        }
        const effectiveRole = getEffectiveDashboardRole();
        const availableWidgets = Object.entries(WIDGET_DEFS)
            .filter(([key]) => canUseWidgetForRole(key, effectiveRole));

        const activeWidgets = _config ? (_config.widgets || []) : [];

        // Sort: active first (in order), then inactive
        const sortedWidgets = [
            ...activeWidgets.filter(k => availableWidgets.some(([wk]) => wk === k)).map(k => [k, WIDGET_DEFS[k]]),
            ...availableWidgets.filter(([k]) => !activeWidgets.includes(k)),
        ];

        const activeWidgetCount = activeWidgets.filter(k => availableWidgets.some(([wk]) => wk === k)).length;
        const widgetItems = sortedWidgets.map(([key, def]) => {
            const isActive = activeWidgets.includes(key);
            const order = isActive ? activeWidgets.indexOf(key) + 1 : '';
            const accessLabel = DASHBOARD_WIDGET_CAPABILITIES[key] ? 'Доступ за правом' : 'Доступно всім ролям';
            return `<div class="settings-widget-item ${isActive ? 'active' : ''}" data-widget="${escapeHtml(key)}" data-widget-state="${isActive ? 'active' : 'inactive'}" data-widget-title="${escapeHtml(String(def.title || key).toLowerCase())}" data-widget-access="${escapeHtml(accessLabel)}" draggable="true">
                <span class="settings-drag-handle" title="Перетягнути">⠿</span>
                <span class="settings-widget-icon">${dashboardWidgetIcon(key)}</span>
                <span class="settings-widget-main">
                    <span class="settings-widget-name">${escapeHtml(def.title || key)}</span>
                    <span class="settings-widget-meta">${isActive ? 'Показується на дашборді' : 'Приховано'} · ${escapeHtml(accessLabel)}</span>
                </span>
                <span class="settings-widget-order" ${order ? '' : 'hidden'}>${order}</span>
                <label class="settings-toggle">
                    <input type="checkbox" aria-label="Показувати: ${escapeHtml(def.title || key)}" ${isActive ? 'checked' : ''} onchange="DashboardPage.toggleSettingsWidget(this)">
                    <span class="settings-toggle-slider"></span>
                </label>
            </div>`;
        }).join('');
        // Remove previous settings modal if open
        const prev = document.getElementById('settingsOverlay');
        if (prev) {
            closeSettingsOverlay(false);
            return;
        }

        const overlay = document.createElement('div');
        overlay.className = 'onboarding-overlay dashboard-settings-overlay';
        overlay.id = 'settingsOverlay';
        overlay.innerHTML = `
            <div class="settings-modal">
                <div class="settings-modal-header">
                    <h2>Налаштування дашборду</h2>
                    <p>Оберіть потрібні віджети та їхній порядок на робочому екрані.</p>
                </div>
                <div class="settings-widget-list" id="settingsWidgetList">${widgetItems}</div>
                <div class="settings-modal-footer">
                    <button class="dashboard-btn" onclick="DashboardPage.closeSettingsOverlay(false)">Скасувати</button>
                    <button class="dashboard-btn primary" onclick="DashboardPage.saveSettings()">Зберегти</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);
        hydrateSettingsOverlayLayout(overlay, {
            activeWidgetCount,
            availableWidgetCount: availableWidgets.length
        });
        _settingsOverlayInitialState = getSettingsOverlayState();
        if (window.UnsafeDismissGuard) window.UnsafeDismissGuard.remember(overlay, {
            isDirty: isSettingsOverlayDirty
        });
        _initDragAndDrop();
        _initSettingsWidgetFilters(overlay);
        updateSettingsWidgetSummary();
        if (typeof openModal === 'function') openModal(overlay, document.activeElement, {
            initialFocus: '#settingsWidgetSearch',
            onRequestClose: () => closeSettingsOverlay(false)
        });
    }

    function hydrateSettingsOverlayLayout(overlay, counts = {}) {
        const modal = overlay?.querySelector?.('.settings-modal');
        if (!modal || modal.dataset.settingsLayoutReady === '1') return;
        modal.dataset.settingsLayoutReady = '1';
        modal.setAttribute('role', 'dialog');
        modal.setAttribute('aria-modal', 'true');
        modal.setAttribute('aria-labelledby', 'settingsModalTitle');

        const header = modal.querySelector('.settings-modal-header');
        if (header) {
            header.innerHTML = `
                <div class="settings-modal-title">
                    <span>Конструктор дашборду</span>
                    <h2 id="settingsModalTitle">Налаштування дашборду</h2>
                    <p>Увімкніть потрібні віджети. Порядок можна змінити тут або перетягуванням карток на дашборді.</p>
                </div>
                <button type="button" class="settings-modal-close" onclick="DashboardPage.closeSettingsOverlay(false)" aria-label="Закрити">×</button>
            `;
        }

        const cards = Array.from(modal.children).filter(child => child.classList?.contains('dashboard-settings-scene-card'));
        const widgetList = modal.querySelector('#settingsWidgetList');
        const footer = modal.querySelector('.settings-modal-footer');
        if (!widgetList || !footer) return;

        const body = document.createElement('div');
        body.className = 'settings-modal-body';

        const configColumn = document.createElement('section');
        configColumn.className = 'settings-config-column';
        configColumn.setAttribute('aria-label', 'Параметри дашборду');
        cards.forEach(card => configColumn.appendChild(card));

        const widgetPanel = document.createElement('section');
        widgetPanel.className = 'settings-widget-panel';
        widgetPanel.setAttribute('aria-labelledby', 'settingsWidgetTitle');
        widgetPanel.innerHTML = `
            <div class="settings-widget-panel-head">
                <div>
                    <span>Каталог віджетів</span>
                    <h3 id="settingsWidgetTitle">Віджети на дашборді</h3>
                </div>
                <strong id="settingsWidgetActiveCount">${Number(counts.activeWidgetCount || 0)}/${Number(counts.availableWidgetCount || 0)}</strong>
            </div>
            <div class="settings-widget-toolbar">
                <label class="settings-widget-search">
                    <span>Пошук</span>
                    <input type="search" id="settingsWidgetSearch" placeholder="Назва віджета..." autocomplete="off">
                </label>
                <div class="settings-widget-filters" role="group" aria-label="Фільтр віджетів">
                    <button type="button" class="settings-widget-filter active" data-settings-widget-filter="all">Усі</button>
                    <button type="button" class="settings-widget-filter" data-settings-widget-filter="active">Увімкнені</button>
                    <button type="button" class="settings-widget-filter" data-settings-widget-filter="inactive">Приховані</button>
                </div>
            </div>
            <div class="settings-recommend-card" id="settingsRecommendedLayoutCard">
                <div>
                    <span>Рекомендований вигляд</span>
                    <strong>Сьогодні для ролі «${escapeHtml(roleDisplayName(getEffectiveDashboardRole()))}»</strong>
                    <p>Покаже орієнтир, фокус, найближчу подію, продажі та роботу команди з уже доступних віджетів.</p>
                </div>
                <button type="button" class="dashboard-btn" onclick="DashboardPage.previewRecommendedDashboardLayout()">Показати зміни</button>
            </div>
            <div class="settings-recommend-preview" id="settingsRecommendedLayoutPreview" hidden></div>
            <div class="settings-widget-empty-state" id="settingsWidgetEmptyState" hidden>Нічого не знайдено</div>
        `;
        widgetPanel.insertBefore(widgetList, widgetPanel.querySelector('#settingsWidgetEmptyState'));

        if (cards.length) body.appendChild(configColumn);
        else body.style.gridTemplateColumns = 'minmax(0, 1fr)';
        body.appendChild(widgetPanel);
        modal.insertBefore(body, footer);
    }

    function _initSettingsWidgetFilters(overlay = document.getElementById('settingsOverlay')) {
        const search = overlay?.querySelector?.('#settingsWidgetSearch');
        if (search && search.dataset.settingsSearchBound !== '1') {
            search.dataset.settingsSearchBound = '1';
            search.addEventListener('input', filterSettingsWidgets);
        }

        overlay?.querySelectorAll?.('[data-settings-widget-filter]').forEach(button => {
            if (button.dataset.settingsFilterBound === '1') return;
            button.dataset.settingsFilterBound = '1';
            button.addEventListener('click', () => {
                overlay.querySelectorAll('[data-settings-widget-filter]').forEach(item => item.classList.remove('active'));
                button.classList.add('active');
                filterSettingsWidgets();
            });
        });
    }

    function collectSettingsActiveWidgets(list = document.getElementById('settingsWidgetList')) {
        if (!list) return [];
        return Array.from(list.querySelectorAll('.settings-widget-item'))
            .filter(item => item.classList.contains('active') || item.querySelector('input[type="checkbox"]')?.checked)
            .map(item => item.dataset.widget)
            .filter(Boolean);
    }

    function dashboardWidgetTitle(widgetKey) {
        return WIDGET_DEFS[widgetKey]?.title || widgetKey;
    }

    function settingsWidgetDiffSummary(current, recommended) {
        const currentSet = new Set(current);
        const recommendedSet = new Set(recommended);
        const added = recommended.filter(key => !currentSet.has(key));
        const removed = current.filter(key => !recommendedSet.has(key));
        const reordered = recommended.filter(key => currentSet.has(key) && current.indexOf(key) !== recommended.indexOf(key));
        const line = (label, keys) => keys.length
            ? `<li><strong>${escapeHtml(label)}:</strong> ${keys.map(key => escapeHtml(dashboardWidgetTitle(key))).join(', ')}</li>`
            : '';
        return `
            <ul>
                ${line('Додасть', added)}
                ${line('Приховає', removed)}
                ${line('Переставить вище', reordered.slice(0, 6))}
                ${!added.length && !removed.length && !reordered.length ? '<li>Поточний порядок уже відповідає рекомендованому вигляду.</li>' : ''}
            </ul>
        `;
    }

    function previewRecommendedDashboardLayout() {
        const overlay = document.getElementById('settingsOverlay');
        const list = document.getElementById('settingsWidgetList');
        const preview = document.getElementById('settingsRecommendedLayoutPreview');
        if (!overlay || !list || !preview) return;
        const role = getEffectiveDashboardRole();
        const recommended = getRecommendedDashboardWidgets(role);
        const current = collectSettingsActiveWidgets(list);
        preview.hidden = false;
        preview.innerHTML = `
            <div>
                <strong>Що зміниться перед збереженням</strong>
                <p>Рекомендований набір застосовується тільки після натискання кнопки нижче, а на сервер піде лише після «Зберегти».</p>
                ${settingsWidgetDiffSummary(current, recommended)}
            </div>
            <button type="button" class="dashboard-btn primary" onclick="DashboardPage.applyRecommendedDashboardLayout()">Застосувати рекомендований вигляд</button>
        `;
    }

    function applyRecommendedDashboardLayout() {
        const list = document.getElementById('settingsWidgetList');
        const preview = document.getElementById('settingsRecommendedLayoutPreview');
        if (!list) return;
        const role = getEffectiveDashboardRole();
        const recommended = getRecommendedDashboardWidgets(role);
        _settingsRecommendedPending = true;
        const recommendedSet = new Set(recommended);
        const items = Array.from(list.querySelectorAll('.settings-widget-item'));
        const byKey = new Map(items.map(item => [item.dataset.widget, item]));
        recommended.forEach(key => {
            const item = byKey.get(key);
            if (item) list.appendChild(item);
        });
        items
            .filter(item => !recommendedSet.has(item.dataset.widget))
            .forEach(item => list.appendChild(item));
        items.forEach(item => {
            const active = recommendedSet.has(item.dataset.widget);
            item.classList.toggle('active', active);
            item.dataset.widgetState = active ? 'active' : 'inactive';
            const checkbox = item.querySelector('input[type="checkbox"]');
            if (checkbox) checkbox.checked = active;
            const meta = item.querySelector('.settings-widget-meta');
            if (meta) {
                const access = item.dataset.widgetAccess || '';
                meta.textContent = `${active ? 'Показується на дашборді' : 'Приховано'}${access ? ` · ${access}` : ''}`;
            }
        });
        updateSettingsWidgetSummary();
        if (preview) {
            preview.hidden = false;
            preview.innerHTML = '<strong>Рекомендований вигляд підготовлено.</strong><p>Перевірте порядок вище й натисніть «Зберегти», щоб застосувати його до свого дашборду.</p>';
        }
        list.querySelector('.settings-widget-item.active')?.focus?.({ preventScroll: true });
    }

    function filterSettingsWidgets() {
        const overlay = document.getElementById('settingsOverlay');
        const list = document.getElementById('settingsWidgetList');
        if (!overlay || !list) return;

        const term = String(overlay.querySelector('#settingsWidgetSearch')?.value || '').trim().toLowerCase();
        const filter = overlay.querySelector('[data-settings-widget-filter].active')?.dataset.settingsWidgetFilter || 'all';
        let visible = 0;

        list.querySelectorAll('.settings-widget-item').forEach(item => {
            const title = String(item.dataset.widgetTitle || item.textContent || '').toLowerCase();
            const state = item.classList.contains('active') ? 'active' : 'inactive';
            const matchesSearch = !term || title.includes(term);
            const matchesFilter = filter === 'all' || filter === state;
            const show = matchesSearch && matchesFilter;
            item.hidden = !show;
            if (show) visible += 1;
        });

        const empty = document.getElementById('settingsWidgetEmptyState');
        if (empty) empty.hidden = visible > 0;
    }

    function updateSettingsWidgetSummary() {
        const list = document.getElementById('settingsWidgetList');
        if (!list) return;
        const items = Array.from(list.querySelectorAll('.settings-widget-item'));
        const activeItems = items.filter(item => item.classList.contains('active'));
        const count = document.getElementById('settingsWidgetActiveCount');
        if (count) count.textContent = `${activeItems.length}/${items.length}`;

        activeItems.forEach((item, index) => {
            const badge = item.querySelector('.settings-widget-order');
            if (!badge) return;
            badge.hidden = false;
            badge.textContent = String(index + 1);
        });
        items.filter(item => !item.classList.contains('active')).forEach(item => {
            const badge = item.querySelector('.settings-widget-order');
            if (badge) badge.hidden = true;
        });

        filterSettingsWidgets();
    }

    function toggleSettingsWidget(checkbox) {
        const item = checkbox.closest('.settings-widget-item');
        if (checkbox.checked) {
            item.classList.add('active');
            item.dataset.widgetState = 'active';
        } else {
            item.classList.remove('active');
            item.dataset.widgetState = 'inactive';
        }
        const meta = item.querySelector('.settings-widget-meta');
        if (meta) {
            const access = item.dataset.widgetAccess || '';
            meta.textContent = `${checkbox.checked ? 'Показується на дашборді' : 'Приховано'}${access ? ` · ${access}` : ''}`;
        }
        updateSettingsWidgetSummary();
    }

    function _initDragAndDrop() {
        const list = document.getElementById('settingsWidgetList');
        if (!list) return;

        let dragEl = null;

        list.addEventListener('dragstart', (e) => {
            dragEl = e.target.closest('.settings-widget-item');
            if (!dragEl) return;
            dragEl.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
        });

        list.addEventListener('dragend', () => {
            if (dragEl) dragEl.classList.remove('dragging');
            dragEl = null;
            list.querySelectorAll('.settings-widget-item').forEach(el => el.classList.remove('drag-over'));
            updateSettingsWidgetSummary();
        });

        list.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const target = e.target.closest('.settings-widget-item');
            if (!target || target === dragEl) return;

            list.querySelectorAll('.settings-widget-item').forEach(el => el.classList.remove('drag-over'));
            target.classList.add('drag-over');

            const rect = target.getBoundingClientRect();
            const midY = rect.top + rect.height / 2;
            if (e.clientY < midY) {
                list.insertBefore(dragEl, target);
            } else {
                list.insertBefore(dragEl, target.nextSibling);
            }
        });

        list.addEventListener('drop', (e) => {
            e.preventDefault();
            updateSettingsWidgetSummary();
        });
    }

    async function saveSettings() {
        const list = document.getElementById('settingsWidgetList');
        if (!list) return;
        if (!isWidgetConfigReady()) return;

        const selected = [];
        list.querySelectorAll('.settings-widget-item').forEach(el => {
            const cb = el.querySelector('input[type="checkbox"]');
            if (cb && cb.checked) {
                selected.push(el.dataset.widget);
            }
        });

        if (_widgetLayoutSaving) return;
        _widgetLayoutSaving = true;
        const selectedKeys = new Set(selected);
        const hiddenWidgets = (_config?.widgets || []).filter(key => !canUseWidget(key));
        const widgets = [...selectedKeys, ...hiddenWidgets.filter(key => !selectedKeys.has(key))];
        const result = await saveDashboardConfig({ widgets, layout: _settingsRecommendedPending ? recommendedLayoutMetadata(widgets) : {}, widgetsOnly: true });
        _widgetLayoutSaving = false;
        if (!result?.success) {
            notifyDashboardIssue(result?.error || 'Не вдалося зберегти налаштування dashboard');
            return;
        }

        const overlay = document.getElementById('settingsOverlay');
        if (window.UnsafeDismissGuard && overlay) window.UnsafeDismissGuard.markClean(overlay);
        await closeSettingsOverlay(true);

        _config.widgets = widgets;
        _settingsRecommendedPending = false;
        renderWidgets();
        setWidgetLayoutStatus('Віджети збережено');
    }

    let dashboardTaskOpenSeq = 0;
    let dashboardTaskContextGeneration = 0;

    function invalidateDashboardTaskDetails() {
        dashboardTaskOpenSeq++;
        dashboardTaskContextGeneration++;
        document.getElementById('dashTaskModal')?.remove();
    }

    function dashboardTaskFetch(path, options = {}) {
        if (typeof apiFetchWithAuthRetry !== 'function') throw new Error('API-клієнт ще не готовий. Оновіть сторінку.');
        return apiFetchWithAuthRetry(dashboardScopedApiUrl(path), options);
    }

    function dashboardTaskContext() {
        if (typeof ensureApiAuthSessionGeneration === 'function') ensureApiAuthSessionGeneration();
        return JSON.stringify([dashboardContextFingerprint(), dashboardTaskContextGeneration]);
    }

    async function openTask(taskId) {
        const id = Number(taskId);
        if (!Number.isSafeInteger(id) || id <= 0) return;
        const seq = ++dashboardTaskOpenSeq;
        const context = dashboardTaskContext();
        const isCurrent = () => seq === dashboardTaskOpenSeq && context === dashboardTaskContext();
        try {
            const resp = await dashboardTaskFetch(`/api/tasks/${id}`);
            if (!isCurrent()) return;
            if (!resp) return;
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const task = await resp.json();
            if (!isCurrent()) return;
            if (!task || !task.id) throw new Error('Task not found');

            showTaskModal(task);
        } catch (err) {
            if (!isCurrent()) return;
            console.error('Open task error:', err);
            window.location.href = dashboardScopedApiUrl(dashboardHrefWithParams('/tasks', { open: id }));
        }
    }

    function showTaskModal(t) {
        // Remove previous if open
        const prev = document.getElementById('dashTaskModal');
        if (prev) prev.remove();

        const priorityLabels = { critical: 'Критичний', high: 'Високий', medium: 'Середній', low: 'Низький' };
        const statusLabels = { todo: 'До виконання', in_progress: 'В роботі', done: 'Виконано', cancelled: 'Скасовано' };
        const catLabels = { event: '🎉 Івент', purchase: '🛒 Закупівлі', admin: '📎 Адмін', trampoline: '🤸 Батути', personal: '👤 Особисті', improvement: '⚡ Покращення' };

        const priorityCls = t.priority === 'high' || t.priority === 'critical' ? 'high' : t.priority === 'low' ? 'low' : 'medium';

        let deadlineHtml = '';
        if (t.deadline) {
            const dl = new Date(t.deadline);
            const now = new Date();
            const isOverdue = dl < now;
            const dlStr = dl.toLocaleDateString('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
            deadlineHtml = `<div class="task-modal-row"><span class="task-modal-label">Дедлайн:</span> <span class="${isOverdue ? 'text-danger' : ''}">${dlStr}${isOverdue ? ' (протерміновано!)' : ''}</span></div>`;
        }

        const modal = document.createElement('div');
        modal.id = 'dashTaskModal';
        modal.className = 'modal';
        modal.setAttribute('role', 'dialog');
        modal.innerHTML = `
            <div class="modal-content">
                <span class="modal-close" onclick="document.getElementById('dashTaskModal')?.remove()">&times;</span>
                <div class="task-modal-header">
                    <span class="task-modal-priority ${priorityCls}"></span>
                    <h3>${escapeHtml(t.title)}</h3>
                </div>
                <div class="task-modal-body">
                    <div class="task-modal-row"><span class="task-modal-label">Статус:</span> ${statusLabels[t.status] || t.status}</div>
                    <div class="task-modal-row"><span class="task-modal-label">Пріоритет:</span> ${priorityLabels[t.priority] || t.priority}</div>
                    <div class="task-modal-row"><span class="task-modal-label">Категорія:</span> ${catLabels[t.category] || t.category || '—'}</div>
                    ${t.assigned_to ? `<div class="task-modal-row"><span class="task-modal-label">Відповідальний:</span> ${escapeHtml(t.assigned_to)}</div>` : ''}
                    ${t.owner ? `<div class="task-modal-row"><span class="task-modal-label">Власник:</span> ${escapeHtml(t.owner)}</div>` : ''}
                    ${deadlineHtml}
                    ${t.date ? `<div class="task-modal-row"><span class="task-modal-label">Дата:</span> ${new Date(t.date).toLocaleDateString('uk-UA')}</div>` : ''}
                    ${t.description ? `<div class="task-modal-description"><span class="task-modal-label">Опис:</span><p>${escapeHtml(t.description)}</p></div>` : ''}
                    ${t.notes ? `<div class="task-modal-description"><span class="task-modal-label">Нотатки:</span><p>${escapeHtml(t.notes)}</p></div>` : ''}
                </div>
                <div class="task-modal-footer">
                    <a href="/tasks" class="dashboard-btn primary">Відкрити на сторінці задач</a>
                    <button class="dashboard-btn" onclick="document.getElementById('dashTaskModal')?.remove()">Закрити</button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        // Close on overlay click
        modal.addEventListener('click', (e) => {
            if (e.target === modal) modal.remove();
        });
    }

    function setFocusTaskCompletionBusy(taskId, busy) {
        const id = Number(taskId || 0);
        if (!id) return;
        document.querySelectorAll(`[data-dashboard-task-complete="${id}"]`).forEach(button => {
            button.disabled = Boolean(busy);
            button.toggleAttribute('aria-busy', Boolean(busy));
            button.textContent = busy ? 'Виконується…' : (dashboardTaskActionError(id) ? 'Повторити' : 'Виконати');
        });
    }

    function renderFocusTaskCompletionError(taskId, message) {
        const id = Number(taskId || 0);
        const focusData = _widgetData.my_focus;
        if (!id || !focusData) return;
        renderWidgetDataAcrossContainers('my_focus', focusData, null, { fetchedAt: _widgetDataMeta.my_focus?.fetchedAt });
    }

    function setDashboardTaskActionBusy(taskId, action, busy, label = '') {
        const id = Number(taskId || 0);
        if (!id || !action) return;
        document.querySelectorAll(`[data-dashboard-task-id="${id}"]`).forEach(button => {
            button.disabled = Boolean(busy);
            button.toggleAttribute('aria-busy', Boolean(busy));
            if (label && button.dataset.dashboardTaskAction === action) button.textContent = label;
        });
        if (action === 'complete') setFocusTaskCompletionBusy(id, busy);
    }

    function restoreDashboardActionViewport(snapshot = {}) {
        window.scrollTo?.(snapshot.x || 0, snapshot.y || 0);
        if (!snapshot.focusSelector) return;
        window.setTimeout(() => {
            const target = document.querySelector(snapshot.focusSelector)
                || document.querySelector('#widget-my_focus [data-dashboard-task-action="complete"]')
                || document.querySelector('[data-widget="my_focus"] .widget-title');
            if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
        }, 0);
    }

    async function runDashboardTaskAction(taskId, action, request, options = {}) {
        options.event?.preventDefault?.();
        options.event?.stopPropagation?.();
        const id = Number(taskId || 0);
        const key = dashboardTaskActionKey(id, action);
        if (!id || !action || ['complete', 'focus', 'snooze'].some(kind => _dashboardTaskActionPending.has(dashboardTaskActionKey(id, kind)))) return;
        const mutationContextKey = dashboardWidgetRequestContext('my_focus').key;
        const focusSelector = options.button?.dataset?.dashboardTaskAction
            ? `[data-dashboard-task-action="${escapeJsString(options.button.dataset.dashboardTaskAction)}"][data-dashboard-task-id="${id}"]`
            : '';
        const scrollSnapshot = { x: window.scrollX || 0, y: window.scrollY || 0, focusSelector };

        _dashboardTaskActionPending.add(key);
        if (action === 'complete') _dashboardTaskCompletionPending.add(id);
        _dashboardTaskCompletionErrors.delete(id);
        _dashboardTaskActionErrors.delete(key);
        setDashboardTaskActionBusy(id, action, true, options.busyLabel || 'Працюю…');

        try {
            const result = await request(id);
            if (!result?.success) throw new Error(result?.error || options.errorMessage || 'Не вдалося виконати дію');
            if (typeof options.verify === 'function') options.verify(result);
            if (!isCurrentWidgetRequest('my_focus', mutationContextKey)) return { ...result, stale: true };
            if (typeof options.acknowledge === 'function') options.acknowledge(result, id);
            if (options.successMessage && typeof showNotification === 'function') {
                showNotification(options.successMessage, 'success');
            }
            await refreshTaskRelatedWidgets();
            window.dispatchEvent(new CustomEvent('crm:tasks-updated', {
                detail: {
                    source: 'dashboard_my_focus',
                    action: options.eventAction || action,
                    taskId: id,
                    status: options.status || result.task?.status || null,
                    dashboardAlreadyRefreshed: true
                }
            }));
            restoreDashboardActionViewport(scrollSnapshot);
            return result;
        } catch (err) {
            if (!isCurrentWidgetRequest('my_focus', mutationContextKey)) return { success: false, stale: true };
            const message = err?.message || options.errorMessage || 'Не вдалося виконати дію';
            console.error(`Dashboard task action ${action} error:`, err);
            _dashboardTaskActionErrors.set(key, message);
            if (action === 'complete') _dashboardTaskCompletionErrors.set(id, message);
            notifyDashboardIssue(message);
            renderFocusTaskCompletionError(id, message);
            restoreDashboardActionViewport(scrollSnapshot);
            return { success: false, error: message };
        } finally {
            _dashboardTaskActionPending.delete(key);
            if (action === 'complete') _dashboardTaskCompletionPending.delete(id);
            setDashboardTaskActionBusy(id, action, false, options.idleLabel || '');
        }
    }

    async function completeFocusTask(taskId, button, event) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        const id = Number(taskId || 0);
        if (!id || _dashboardTaskCompletionPending.has(id) || _dashboardTaskActionPending.has(dashboardTaskActionKey(id, 'complete'))) return;
        return runDashboardTaskAction(id, 'complete', async currentTaskId => {
            const resp = await fetch(dashboardScopedApiUrl(`/api/tasks/${encodeURIComponent(currentTaskId)}/status`), {
                method: 'PATCH',
                headers: {
                    'Authorization': 'Bearer ' + localStorage.getItem('pzp_token'),
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    status: 'done',
                    sourceSurface: 'manager_queue_task_execution_v2'
                })
            });
            return dashboardMutationJson(resp, 'Не вдалося виконати задачу');
        }, {
            button,
            event,
            busyLabel: 'Виконується…',
            idleLabel: dashboardTaskActionError(id) ? 'Повторити' : 'Виконати',
            errorMessage: 'Не вдалося виконати задачу',
            successMessage: 'Задачу виконано. Оновлюю Dashboard…',
            eventAction: 'task_status',
            status: 'done',
            verify(result) {
                if (String(result.task?.status || '').trim().toLowerCase() !== 'done') {
                    throw new Error('Сервер не підтвердив виконання задачі');
                }
            },
            acknowledge(result) {
                for (const type of ['my_focus', 'tasks']) {
                    const task = _widgetData[type]?.tasks?.find(item => Number(item.id) === id);
                    if (task) task.status = result.task.status;
                }
            }
        });
    }

    async function focusDashboardTask(taskId, button, event) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        const id = Number(taskId || 0);
        if (!id) return;
        return runDashboardTaskAction(id, 'focus', async currentTaskId => {
            const resp = await fetch(dashboardScopedApiUrl(`/api/tasks/${encodeURIComponent(currentTaskId)}/focus`), {
                method: 'POST',
                headers: {
                    'Authorization': 'Bearer ' + localStorage.getItem('pzp_token'),
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    enabled: true,
                    rank: 1,
                    sourceSurface: 'dashboard_my_focus'
                })
            });
            return dashboardMutationJson(resp, 'Не вдалося додати задачу у фокус');
        }, {
            button,
            event,
            busyLabel: 'Додаю…',
            idleLabel: 'У фокус',
            errorMessage: 'Не вдалося додати задачу у фокус',
            successMessage: 'Задачу додано у фокус. Оновлюю Dashboard…',
            eventAction: 'task_focus',
            verify(result) {
                if (!result.task) throw new Error('Сервер не повернув оновлену задачу');
            }
        });
    }

    async function snoozeDashboardTask(taskId, button, event) {
        event?.preventDefault?.();
        event?.stopPropagation?.();
        const id = Number(taskId || 0);
        if (!id) return;
        return runDashboardTaskAction(id, 'snooze', async currentTaskId => {
            const resp = await fetch(dashboardScopedApiUrl(`/api/tasks/${encodeURIComponent(currentTaskId)}/snooze`), {
                method: 'POST',
                headers: {
                    'Authorization': 'Bearer ' + localStorage.getItem('pzp_token'),
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    hours: 24,
                    sourceSurface: 'dashboard_my_focus'
                })
            });
            return dashboardMutationJson(resp, 'Не вдалося відкласти задачу');
        }, {
            button,
            event,
            busyLabel: 'Відкладаю…',
            idleLabel: 'Відкласти',
            errorMessage: 'Не вдалося відкласти задачу',
            successMessage: 'Задачу відкладено на 24 години. Оновлюю Dashboard…',
            eventAction: 'task_snooze',
            verify(result) {
                if (!result.task) throw new Error('Сервер не повернув оновлену задачу');
            }
        });
    }

    function dashboardWidgetContainers(type) {
        const container = document.getElementById(`widget-${type}`);
        return container ? [container] : [];
    }

    function visibleDashboardWidgetTypes() {
        const types = new Set();
        document.querySelectorAll('[data-widget]').forEach(element => {
            const type = element.dataset?.widget;
            if (!type || !WIDGET_DEFS[type]) return;
            if (element.closest('.hidden, [hidden], [aria-hidden="true"]')) return;
            types.add(type);
        });
        return [...types];
    }

    function invalidateWidgetData(types) {
        const list = types === 'all'
            ? [...new Set([...Object.keys(WIDGET_DEFS), ...Object.keys(_widgetData)])]
            : (Array.isArray(types) ? types : [types]);
        list.filter(Boolean).forEach(type => {
            bumpWidgetInvalidation(type);
            delete _widgetData[type];
            delete _widgetDataMeta[type];
            _widgetDataContextKeys.delete(type);
        });
    }

    function refreshWidget(type, options = {}) {
        if (!type || !WIDGET_DEFS[type]) return Promise.resolve([]);
        if (options.invalidate !== false) bumpWidgetInvalidation(type);
        const containers = dashboardWidgetContainers(type);
        if (!containers.length) return Promise.resolve([]);
        return Promise.allSettled(
            containers.map(container => loadWidgetData(type, container, { force: true }))
        );
    }

    const TASK_RELATED_WIDGET_TYPES = ['tasks', 'my_focus', 'team_tasks', 'nearest_event', 'quick_stats'];
    const ALERT_RELATED_WIDGET_TYPES = ['alerts', 'exceptions', 'event_risk_summary'];

    function refreshTaskRelatedWidgets() {
        const orientationContainer = document.getElementById('dashboardDayOrientation');
        const orientationSources = orientationContainer
            ? DAY_ORIENTATION_SOURCE_TYPES.filter(type => WIDGET_DEFS[type] && canUseWidget(type))
            : [];
        orientationSources.forEach(type => bumpWidgetInvalidation(type));
        const orientationSourceSet = new Set(orientationSources);
        const refreshes = TASK_RELATED_WIDGET_TYPES.map(type => refreshWidget(type, {
            invalidate: !orientationSourceSet.has(type)
        }));
        if (orientationSources.length) {
            refreshes.push(loadDayOrientationSources({ missingOnly: false, force: false }));
        }
        return Promise.allSettled(refreshes);
    }

    function refreshAlertRelatedWidgets() {
        return Promise.allSettled(ALERT_RELATED_WIDGET_TYPES.map(type => refreshWidget(type)));
    }

    function refreshStaleVisibleWidgets() {
        if (document.hidden) return Promise.resolve([]);
        const staleTypes = visibleDashboardWidgetTypes()
            .filter(type => !isWidgetDataFresh(type, dashboardWidgetRequestContext(type).key));
        return Promise.allSettled(staleTypes.map(type => {
            const container = dashboardWidgetContainers(type)[0];
            if (container === _deferredWeather?.container) return Promise.resolve();
            return container ? loadWidgetData(type, container) : Promise.resolve();
        }));
    }

    function dashboardConfigOwnerKey() {
        return JSON.stringify([currentDashboardUserIdentity(), localStorage.getItem('pzp_auth_session_generation') || '']);
    }

    function dashboardContextFingerprint() {
        const context = dashboardWidgetRequestContext('my_focus');
        const identity = JSON.parse(context.key);
        delete identity.invalidationVersion;
        const user = AppState.currentUser || {};
        identity.permissions = Object.keys(WIDGET_DEFS).filter(key => canUseWidget(key)).sort();
        identity.accountRole = user.role || '';
        identity.configOwner = dashboardConfigOwnerKey();
        return JSON.stringify(identity);
    }

    function handleDashboardContextChanged() {
        const fingerprint = dashboardContextFingerprint();
        if (_dashboardContextFingerprint === fingerprint) return Promise.resolve([]);
        invalidateDashboardTaskDetails();
        const previous = _dashboardContextFingerprint ? JSON.parse(_dashboardContextFingerprint) : null;
        const previousOwner = previous?.configOwner;
        _dashboardContextFingerprint = fingerprint;
        invalidateWidgetData('all');
        renderGreeting();
        if (previousOwner && previousOwner !== dashboardConfigOwnerKey()) {
            _widgetDragCleanup?.();
            return loadConfig();
        }
        // The shared user setter also fires during bootstrap, before permissions/config hydrate.
        if (_dashboardConfigState === 'loading') return Promise.resolve([]);
        if (_dashboardConfigState !== 'ready') return refreshStaleVisibleWidgets();
        const current = JSON.parse(fingerprint);
        if (previous && (previous.role !== current.role || JSON.stringify(previous.permissions) !== JSON.stringify(current.permissions))) renderWidgets();
        renderDayOrientation();
        return Promise.allSettled([refreshStaleVisibleWidgets(), loadDayOrientationSources()]);
    }

    function handleDashboardLegacyContextChanged() {
        invalidateDashboardTaskDetails();
        return handleDashboardContextChanged();
    }

    // Helpers
    function formatCurrency(amount) {
        if (amount == null || !Number.isFinite(Number(amount))) return '—';
        return new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 }).format(Number(amount));
    }

    function escapeHtml(str) {
        const div = document.createElement('div');
        div.textContent = str;
        return div.innerHTML;
    }

    function escapeJsString(str) {
        return String(str || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '');
    }

    window.addEventListener('rolePreviewChanged', () => {
        handleDashboardLegacyContextChanged();
        if (!_config) return;
        updateDashboardRolePreviewControl();
        announceDashboardContextToAssistant();
    });
    window.addEventListener('workingRoleChanged', () => {
        handleDashboardLegacyContextChanged();
        if (!_config) return;
        updateDashboardRolePreviewControl();
        announceDashboardContextToAssistant();
    });
    window.addEventListener('crm:tasks-updated', event => {
        if (event?.detail?.dashboardAlreadyRefreshed === true) {
            renderDayOrientation();
            return;
        }
        refreshTaskRelatedWidgets().finally(renderDayOrientation);
    });
    window.addEventListener('crm:alerts-updated', () => {
        refreshAlertRelatedWidgets();
    });
    window.addEventListener('app:user-changed', () => {
        invalidateDashboardTaskDetails();
        handleDashboardContextChanged();
    });
    window.addEventListener('timeline:business-context-changed', () => {
        handleDashboardContextChanged();
    });
    for (const contextEvent of ['crmBusinessContextChanged', 'crmBusinessScopeChanged', 'crmBusinessContextHydrated', 'crmBusinessProfileChanged', 'permissions:lifecycle']) {
        window.addEventListener(contextEvent, handleDashboardLegacyContextChanged);
    }
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            checkDashboardDayBoundary();
            refreshStaleVisibleWidgets().finally(renderDayOrientation);
        }
    });
    window.addEventListener('pageshow', event => {
        if (event.persisted) {
            checkDashboardDayBoundary();
            refreshStaleVisibleWidgets().finally(renderDayOrientation);
        }
    });

    return {
        init,
        toggleLayoutEditing, moveLayoutWidget, resizeLayoutWidget, hideLayoutWidget,
        completeFocusTask,
        focusDashboardTask,
        snoozeDashboardTask,
        refreshDayOrientation,
        refreshWidget,
        refreshTaskRelatedWidgets,
        setTeamOnlineHistory,
        setDashboardRolePreview,
        toggleRolePreviewMenu,
        handleRolePreviewMenuClick,
        retryConfigLoad,
        openTask,
        retryDashboard: loadConfig,
        openWidgetManager,
        openSettings,
        closeSettingsOverlay,
        toggleSettingsWidget,
        previewRecommendedDashboardLayout,
        applyRecommendedDashboardLayout,
        saveSettings,
        getAssistantContext,
    };
})();

window.DashboardPage = DashboardPage;

// Auto-init on DOM ready
document.addEventListener('DOMContentLoaded', () => {
    DashboardPage.init();
});
