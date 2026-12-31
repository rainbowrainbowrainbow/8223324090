/**
 * js/dashboard-page.js — Dashboard page logic.
 * Tiered dashboard (D-22): «Орієнтир дня» + KPI strip, «Зараз» cards, role cards (capped, collapsible),
 * weather/currency as header chips; one «Налаштувати» panel (D-28).
 * Widget renderers, the widget registry and the data layer are shared modules in js/dashboard-widgets/*
 * (loaded before this file); this file owns the page: config, layout, orientation, settings, task actions.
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

    const DAY_ORIENTATION_SOURCE_TYPES = ['nearest_event', 'my_focus', 'funnel'];
    const DAY_ORIENTATION_SOURCE_LABELS = {
        nearest_event: 'найближча подія',
        my_focus: 'мій фокус',
        funnel: 'воронка'
    };

    // Widget registry, renderers and the data/fetch layer live in js/dashboard-widgets/* (D-36).
    // The widget catalog and role defaults come from GET /api/dashboard/config (D-18).
    const DW = window.DashboardWidgets;
    const WidgetRegistry = DW.registry;
    const WidgetData = DW.data;
    const WIDGET_DATA_TTL_MS = WidgetData.TTL_MS;
    const REVENUE_WIDGET_TYPES = new Set(WidgetRegistry.REVENUE_TYPES);
    const { escapeHtml, escapeJsString, formatUkrainianCount, hrefWithParams: dashboardHrefWithParams } = DW.util;
    const {
        getKyivDateKey: getKyivDashboardDateKey,
        scopedApiUrl: dashboardScopedApiUrl,
        businessScopeKey: dashboardBusinessScopeKey,
        formatBusinessScopeLabel: formatDashboardBusinessScopeLabel,
        iconSvg: dashboardWidgetIcon
    } = DW.util;
    const { normalizeEventTime: normalizeDashboardEventTime, eventHref: dashboardEventHref, nearestEventDayText: dashboardNearestEventDayText, nearestEventStatusLabel } = DW.bookings;
    const { funnelHref: dashboardFunnelHref, funnelStageLabel: dashboardFunnelStageLabel } = DW.signals;
    const {
        requestContext: dashboardWidgetRequestContext,
        request: requestWidgetData,
        hasCurrent: hasCurrentWidgetData,
        isFresh: isWidgetDataFresh,
        isCurrentRequest: isCurrentWidgetRequest,
        bumpInvalidation: bumpWidgetInvalidation
    } = WidgetData;
    const { actionKey: dashboardTaskActionKey, actionError: dashboardTaskActionError, isTaskClosed: isDashboardTaskClosed } = DW.tasks;

    let _config = createDefaultDashboardConfig();
    // Shared data-layer state (never reassigned, see js/dashboard-widgets/data.js).
    const _widgetData = WidgetData.state.data;
    const _widgetDataMeta = WidgetData.state.meta;
    const _widgetDataRequests = WidgetData.state.requests;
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
    const _dashboardTaskCompletionPending = DW.tasks.actionState.completionPending;
    const _dashboardTaskCompletionErrors = DW.tasks.actionState.completionErrors;
    const _dashboardTaskActionPending = DW.tasks.actionState.actionPending;
    const _dashboardTaskActionErrors = DW.tasks.actionState.actionErrors;
    let _dashboardDayOrientationDateKey = '';
    let _dashboardDayOrientationClock = null;
    let _dashboardDayOrientationLoading = false;

    function createDefaultDashboardConfig() {
        return {
            widgets: WidgetRegistry.defaults(),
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

    // Capability resolution lives in DW.access; this name stays the page's enforcing consumer
    // listed in config/permissionRegistry.js.
    function canUseDashboardAction(action, type = 'action') {
        return DW.access.canUseAction(action, type);
    }

    function canViewDashboardRevenue() {
        return canUseDashboardAction('view_revenue');
    }

    function getEffectiveDashboardRole() {
        return DW.access.effectiveRole();
    }

    // Role defaults are server data (widgetCatalog.roleDefaults); the client keeps no copy.
    function getRecommendedDashboardWidgets(role = getEffectiveDashboardRole()) {
        return capDefaultDashboardWidgets(normalizeDashboardWidgets(WidgetRegistry.roleDefaults(role)).filter(key => canUseWidgetForRole(key, role)));
    }

    function getWidgetPresentationSize(widgetKey) {
        const value = _config?.layout?.widgetSizes?.[widgetKey] || WidgetRegistry.defaultSize(widgetKey);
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
        hr_overview: 'hr.staff.view',
        attendance_today: 'hr.today.view',
        day_timeline: '/',
        afisha_today: '/afisha'
    });
    // The shared widget registry gates every surface with the same map (retired types have no renderer).
    WidgetRegistry.setCapabilities(DASHBOARD_WIDGET_CAPABILITIES);

    // Server answer from GET /api/dashboard/config (widgetAccess); null until it is loaded.
    function setDashboardWidgetAccess(list) {
        WidgetRegistry.setWidgetAccess(list);
    }

    // Server rights first (widgetAccess, widgetCatalog.available), then the widget's registry
    // capability on the client when there is no server answer or a role preview is active.
    function canAccessDashboardWidget(widgetKey) {
        return WidgetRegistry.isAvailable(widgetKey);
    }

    function canUseWidgetForRole(widgetKey, role) {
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

        // Decision Screen runs next to the widgets; it no longer blocks them (D-30).
        if (typeof DecisionScreen !== 'undefined') {
            Promise.resolve()
                .then(() => DecisionScreen.init())
                .catch(e => console.error('[Dashboard] DecisionScreen.init failed:', e));
        }

        // A person who has chosen «Пазл» gets it at once; the old dashboard then loads only when they return to it.
        if (!window.DashboardPuzzle?.start({ openClassic })) await openClassic();
        revealDashboardShell();
    }

    async function openClassic() {
        // Load config
        await loadConfig();

        // Render greeting
        renderGreeting();
        initDashboardDayOrientationClock();
        renderDayOrientation();
    }

    const isClassicClosed = () => window.DashboardPuzzle?.isShown() === true;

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
        if (_dashboardConfigWritable === false) {
            renderDashboardConfigLoadError(_dashboardConfigLoadError || error || new Error('Dashboard config не завантажився'));
            return;
        }
        revealDashboardShell();
        const grid = document.getElementById('dashboardGrid');
        if (grid) {
            grid.className = 'dashboard-tiers';
            grid.removeAttribute('aria-hidden');
            grid.innerHTML = `
                <div class="dashboard-grid dashboard-widget-grid">
                    <div class="widget-empty" role="alert" data-dashboard-open-fallback="${escapeHtml(source)}">
                        <strong>Не вдалося відкрити віджети</strong>
                        <p>Спробуйте завантажити дашборд ще раз.</p>
                        <button type="button" class="dashboard-btn" onclick="DashboardPage.retryDashboard()">Повторити</button>
                    </div>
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
        const grid = document.getElementById('dashboardGrid');
        if (grid) {
            grid.className = 'dashboard-tiers';
            grid.innerHTML = `
                <section class="widget-card dashboard-config-retry" role="alert" data-dashboard-open-fallback="config">
                    <div class="widget-header">
                        <div class="widget-title">
                            Налаштування дашборду не завантажились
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
            // Widget registry + role defaults are served with the config (D-18).
            WidgetRegistry.setCatalog(data.widgetCatalog);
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


    function roleDisplayName(role) {
        return (typeof ROLE_NAMES !== 'undefined' && ROLE_NAMES[role]) || (role === 'employee' ? 'Співробітник' : role);
    }

    // ── Page layout (D-22) ─────────────────────────────────────────────────
    // Tier 1: «Орієнтир дня» + KPI strip (quick_stats feeds the strip, it is never a card).
    // Tier 2: act-now cards («Зараз»). Tier 3: role cards, capped with «Ще N →» and collapsible.
    // Tier 4: weather/currency as header chips. One «Налаштувати» panel edits all of it (D-28).
    const KPI_WIDGET_TYPES = new Set(['quick_stats']);
    const AMBIENT_WIDGET_TYPES = new Set(['weather', 'currency']);
    const ACT_NOW_WIDGET_TYPES = new Set(['my_focus', 'tasks', 'alerts', 'exceptions', 'event_risk_summary', 'day_timeline', 'nearest_event', 'afisha_today']);
    // Phone order: Орієнтир → KPI → Мої задачі → День → Увага → the rest (FINDINGS §4).
    const MOBILE_NOW_PRIORITY = ['my_focus', 'tasks', 'day_timeline', 'alerts', 'exceptions', 'event_risk_summary', 'nearest_event', 'afisha_today'];
    const DEFAULT_CARD_LIMIT = 8;
    const ROLE_TIER_CAP = { desktop: 6, mobile: 0 };
    const MOBILE_LAYOUT_QUERY = '(max-width: 767px)';
    const TIER_LABELS = {
        kpi: 'Смуга ключових чисел',
        ambient: 'Чип у шапці',
        now: 'Блок «Зараз»',
        role: 'Блок «Для вашої ролі»'
    };

    let _widgetLayoutSaving = false;
    let _settingsRecommendedPending = false;
    let _settingsOrderTouched = false;
    let _expiredNearestEventKey = '';
    const _kpiRetrying = new Set();
    let _dashboardContextFingerprint = '';
    let _widgetLayoutStatusTimer = null;
    let _lastAnnouncedOrientation = '';
    let _pageAlertShown = false;
    let _dashboardRefreshing = false;
    let _lastLayoutViewport = '';

    function dashboardWidgetTier(widgetKey) {
        if (KPI_WIDGET_TYPES.has(widgetKey)) return 'kpi';
        if (AMBIENT_WIDGET_TYPES.has(widgetKey)) return 'ambient';
        if (ACT_NOW_WIDGET_TYPES.has(widgetKey)) return 'now';
        return 'role';
    }

    function isCardWidget(widgetKey) {
        const tier = dashboardWidgetTier(widgetKey);
        return tier === 'now' || tier === 'role';
    }

    // Out-of-the-box sets stay short: at most DEFAULT_CARD_LIMIT cards (strip and chips do not count).
    function capDefaultDashboardWidgets(widgets) {
        let cards = 0;
        return widgets.filter(key => {
            if (!isCardWidget(key)) return true;
            cards += 1;
            return cards <= DEFAULT_CARD_LIMIT;
        });
    }

    function isMobileDashboardViewport() {
        return Boolean(window.matchMedia?.(MOBILE_LAYOUT_QUERY).matches);
    }

    function renderSceneWidgetCard(widgetKey) {
        if (!WidgetRegistry.isKnown(widgetKey)) return '';
        const title = WidgetRegistry.title(widgetKey);
        const safeKey = escapeHtml(widgetKey);
        const size = getWidgetPresentationSize(widgetKey);
        return `
            <section class="widget-card" data-widget="${safeKey}" data-widget-size="${escapeHtml(size)}" data-widget-tier="${escapeHtml(dashboardWidgetTier(widgetKey))}" aria-labelledby="widget-title-${safeKey}">
                <div class="widget-header">
                    <h3 class="widget-title" id="widget-title-${safeKey}" tabindex="-1">
                        <span class="widget-title-icon" aria-hidden="true">${dashboardWidgetIcon(widgetKey)}</span>
                        ${escapeHtml(title)}
                    </h3>
                </div>
                <div class="widget-body" id="widget-${safeKey}">
                    <div class="widget-loading">Завантаження...</div>
                </div>
            </section>
        `;
    }

    function recommendedLayoutMetadata(widgets) {
        return {
            widgetSizes: Object.fromEntries(widgets.map(key => [key, WidgetRegistry.defaultSize(key)])),
            mobileOrder: [...MOBILE_NOW_PRIORITY.filter(key => widgets.includes(key)), ...widgets.filter(key => !MOBILE_NOW_PRIORITY.includes(key))]
        };
    }

    // Saved phone order (layout.mobileOrder) applies only on phones; desktop keeps the widget order.
    function dashboardDisplayOrder(widgets) {
        const mobileOrder = Array.isArray(_config?.layout?.mobileOrder) ? _config.layout.mobileOrder : null;
        if (!mobileOrder || !isMobileDashboardViewport()) return widgets;
        return [...mobileOrder.filter(key => widgets.includes(key)), ...widgets.filter(key => !mobileOrder.includes(key))];
    }

    function roleTierStorageKey() {
        return `${_dashboardSessionKey}:role-tier-expanded`;
    }

    function isRoleTierExpanded() {
        try {
            return localStorage.getItem(roleTierStorageKey()) === '1';
        } catch {
            return false;
        }
    }

    function setRoleTierExpanded(expanded) {
        try {
            if (expanded) localStorage.setItem(roleTierStorageKey(), '1');
            else localStorage.removeItem(roleTierStorageKey());
        } catch { /* Private mode: the choice lasts until reload. */ }
    }

    function toggleRoleTier() {
        const expanded = !isRoleTierExpanded();
        const before = new Set(Array.from(document.querySelectorAll('#dashboardGrid [data-tier-grid="role"] > .widget-card[data-widget]')).map(card => card.dataset.widget));
        setRoleTierExpanded(expanded);
        renderWidgets();
        if (expanded) {
            const firstNew = Array.from(document.querySelectorAll('#dashboardGrid [data-tier-grid="role"] > .widget-card[data-widget]'))
                .find(card => !before.has(card.dataset.widget));
            (firstNew?.querySelector('.widget-title') || document.getElementById('dashboardRoleTierToggle'))?.focus({ preventScroll: false });
        } else {
            document.getElementById('dashboardRoleTierToggle')?.focus({ preventScroll: true });
        }
    }

    function renderTierSection(tier, cards, options = {}) {
        const titles = { now: 'Зараз', role: 'Для вашої ролі' };
        const titleId = `dashboardTier${tier === 'now' ? 'Now' : 'Role'}Title`;
        const gridId = `dashboardTier${tier === 'now' ? 'Now' : 'Role'}Grid`;
        const toggle = tier === 'role' && options.toggleLabel
            ? `<button type="button" class="dashboard-tier-more" id="dashboardRoleTierToggle" aria-expanded="${options.expanded ? 'true' : 'false'}" aria-controls="${gridId}" onclick="DashboardPage.toggleRoleTier()">${escapeHtml(options.toggleLabel)}</button>`
            : '';
        return `
            <section class="dashboard-tier dashboard-tier-${tier}" data-tier="${tier}" aria-labelledby="${titleId}">
                <div class="dashboard-tier-head">
                    <h2 class="dashboard-tier-title" id="${titleId}">${titles[tier]}</h2>
                    ${options.count ? `<span class="dashboard-tier-count">${escapeHtml(formatUkrainianCount(options.count, ['віджет', 'віджети', 'віджетів']))}</span>` : ''}
                </div>
                <div class="dashboard-grid dashboard-widget-grid" id="${gridId}" data-tier-grid="${tier}"${cards.length ? '' : ' hidden'}>
                    ${cards.map(key => renderSceneWidgetCard(key)).join('')}
                </div>
                ${toggle}
            </section>
        `;
    }

    function renderTieredWidgets(root, options = {}) {
        root.className = 'dashboard-tiers';
        _lastLayoutViewport = isMobileDashboardViewport() ? 'mobile' : 'desktop';
        const widgets = (Array.isArray(options.widgetKeys)
            ? normalizeDashboardWidgets(options.widgetKeys)
            : normalizeDashboardWidgets(_config.widgets || [])).filter(key => canUseWidget(key));
        const chips = normalizeDashboardWidgets([...widgets, 'currency']).filter(key => canUseWidget(key));
        const ordered = dashboardDisplayOrder(widgets);
        const nowCards = ordered.filter(key => dashboardWidgetTier(key) === 'now');
        const roleCards = ordered.filter(key => dashboardWidgetTier(key) === 'role');
        const hydrate = options.hydrateData !== false;

        renderAmbientChips(chips.filter(key => dashboardWidgetTier(key) === 'ambient'), { hydrate });
        if (hydrate) headlessDashboardWidgetTypes().forEach(type => loadHeadlessWidget(type));

        if (!nowCards.length && !roleCards.length) {
            root.innerHTML = `
                <div class="dashboard-grid dashboard-widget-grid">
                    <div class="widget-empty">Оберіть потрібні віджети для свого робочого дня.<br><button type="button" class="dashboard-btn primary" onclick="DashboardPage.openWidgetManager()">Налаштувати</button></div>
                </div>`;
            return;
        }

        const expanded = isRoleTierExpanded();
        const cap = ROLE_TIER_CAP[_lastLayoutViewport];
        const visibleRole = expanded ? roleCards : roleCards.slice(0, cap);
        const hiddenCount = roleCards.length - visibleRole.length;
        let toggleLabel = '';
        if (hiddenCount > 0) toggleLabel = `Ще ${formatUkrainianCount(hiddenCount, ['віджет', 'віджети', 'віджетів'])} →`;
        else if (expanded && roleCards.length > cap) toggleLabel = 'Згорнути';

        root.innerHTML = [
            nowCards.length ? renderTierSection('now', nowCards) : '',
            roleCards.length ? renderTierSection('role', visibleRole, { count: roleCards.length, expanded, toggleLabel }) : ''
        ].join('');

        if (!hydrate) return;
        [...nowCards, ...visibleRole].forEach(widgetKey => loadWidgetData(widgetKey));
    }

    function onDashboardViewportChange() {
        const viewport = isMobileDashboardViewport() ? 'mobile' : 'desktop';
        if (viewport === _lastLayoutViewport || _widgetLayoutSaving || _dashboardConfigState !== 'ready') return;
        renderWidgets();
    }

    window.matchMedia?.(MOBILE_LAYOUT_QUERY).addEventListener?.('change', onDashboardViewportChange);

    // ── Headless widgets: KPI strip source and header chips ───────────────
    function headlessDashboardWidgetTypes() {
        // The exchange rate moved here from the sidebar profile, so its chip does not depend on the saved layout.
        const widgets = normalizeDashboardWidgets([...(_config?.widgets || []), 'currency']);
        return widgets.filter(key => !isCardWidget(key) && canUseWidget(key));
    }

    function isHeadlessDashboardWidget(type) {
        return headlessDashboardWidgetTypes().includes(type);
    }

    async function loadHeadlessWidget(type, options = {}) {
        if (!isHeadlessDashboardWidget(type)) return { skipped: true };
        const pending = WidgetData.loadWidget(type, { force: options.force === true });
        if (dashboardWidgetTier(type) === 'ambient') renderAmbientChips();
        const result = await pending;
        if (dashboardWidgetTier(type) === 'ambient') renderAmbientChips();
        else renderKpiStrip();
        return result;
    }

    function ambientChipMarkup(type) {
        const data = _widgetData[type];
        const meta = _widgetDataMeta[type] || {};
        const icon = `<span class="dashboard-ambient-icon" aria-hidden="true">${dashboardWidgetIcon(type)}</span>`;
        if (!data || data.error) {
            const failed = Boolean(meta.error || data?.error);
            const label = type === 'weather' ? 'Погода' : 'Курс';
            return `<li class="dashboard-ambient-chip" data-ambient="${escapeHtml(type)}" data-state="${failed ? 'error' : 'loading'}" title="${escapeHtml(failed ? `${label}: дані недоступні` : `${label}: завантаження`)}">${icon}<span>${escapeHtml(label)} ${failed ? '—' : '…'}</span></li>`;
        }
        if (type === 'weather') {
            const temp = Number.isFinite(Number(data.temperature)) ? `${Math.round(Number(data.temperature))}°` : '—';
            const details = `${data.city || 'Київ'} · вітер ${Number(data.windSpeed || 0)} км/г`;
            return `<li class="dashboard-ambient-chip" data-ambient="weather" title="${escapeHtml(`Погода: ${details}`)}">${icon}<span><strong>${escapeHtml(temp)}</strong> <span class="dashboard-ambient-detail">${escapeHtml(data.city || 'Київ')}</span></span></li>`;
        }
        const rate = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value).toFixed(2) : '—');
        return `<li class="dashboard-ambient-chip" data-ambient="currency" title="Курс НБУ, ₴">${icon}<span>USD <strong>${escapeHtml(rate(data.usd))}</strong> · EUR <strong>${escapeHtml(rate(data.eur))}</strong></span></li>`;
    }

    function renderAmbientChips(types = null) {
        const list = document.getElementById('dashboardAmbientChips');
        if (!list) return;
        const ambient = Array.isArray(types) ? types : headlessDashboardWidgetTypes().filter(key => dashboardWidgetTier(key) === 'ambient');
        list.hidden = ambient.length === 0;
        list.innerHTML = ambient.map(ambientChipMarkup).join('');
    }

    function kpiFunnelInsights() {
        const funnel = _widgetData.funnel || {};
        return funnel.funnelInsights || funnel.meta?.funnelInsights || null;
    }

    // A tile without a number says why: still loading, failed (retry) or no data in the answer.
    function dashboardKpiState(source) {
        if (_kpiRetrying.has(source)) return 'loading';
        if (_widgetDataMeta[source]?.error || _widgetData[source]?.error) return 'error';
        return _widgetData[source] ? 'empty' : 'loading';
    }

    function dashboardKpiMarkup(item) {
        const value = item.value !== null ? String(item.value) : (item.state === 'loading' ? '…' : '—');
        const stateText = { loading: 'завантаження', error: 'не вдалося завантажити, повторити', empty: 'немає даних' };
        const label = `${item.label}: ${stateText[item.state] || value}`;
        const attrs = `class="dashboard-kpi" data-kpi="${escapeHtml(item.key)}"${item.state ? ` data-state="${item.state}"` : ''}${item.tone ? ` data-tone="${escapeHtml(item.tone)}"` : ''} aria-label="${escapeHtml(label)}"`;
        const text = item.state === 'error' ? `${item.label} · повторити` : item.label;
        const body = `<strong>${escapeHtml(value)}</strong><span>${escapeHtml(text)}</span>`;
        const retrying = item.state === 'loading' && _kpiRetrying.has(item.source);
        if (item.state === 'error' || retrying) {
            return `<li><button type="button" ${attrs}${retrying ? ' aria-busy="true"' : ''} onclick="DashboardPage.retryKpiSource('${escapeJsString(item.source)}')">${body}</button></li>`;
        }
        if (!item.href) return `<li><span ${attrs}>${body}</span></li>`;
        return `<li><a ${attrs} href="${escapeHtml(item.href)}">${body}</a></li>`;
    }

    async function retryKpiSource(type) {
        if (_kpiRetrying.has(type) || !dashboardKpiItems().some(item => item.source === type)) return;
        _kpiRetrying.add(type);
        renderKpiStrip();
        try {
            if (isHeadlessDashboardWidget(type)) await loadHeadlessWidget(type, { force: true });
            else await loadDayOrientationWidgetData(type, { force: true });
        } finally {
            _kpiRetrying.delete(type);
            renderKpiStrip();
        }
    }

    function staleLeadKpiHref(stage = null) {
        const href = dashboardFunnelHref(stage, { attention: 'stale_contact_48h' });
        return dashboardHrefWithParams(href, { dashboardFilter: 'stale_contact_48h' });
    }

    function dashboardKpiItems() {
        const items = [];
        const businessContext = dashboardBusinessScopeKey().activeContext;
        const quick = isHeadlessDashboardWidget('quick_stats') ? { data: _widgetData.quick_stats, enabled: true } : { enabled: false };
        const focus = canUseWidget('my_focus') ? _widgetData.my_focus : undefined;
        const add = (source, key, label, value, href, tone = '') => items.push({ source, key, label, value, href, tone, state: value === null ? dashboardKpiState(source) : '' });
        const number = value => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : null);
        if (quick.enabled) {
            const stats = quick.data || {};
            const links = stats.links || {};
            add('quick_stats', 'bookings', 'Події сьогодні', number(stats.bookingsToday), links.bookingsToday || '/');
            const unconfirmed = number(stats.unconfirmedBookings);
            add('quick_stats', 'unconfirmed', 'Непідтверджені', unconfirmed, links.unconfirmedBookings || '/', unconfirmed > 0 ? 'warning' : '');
        }
        if (canUseWidget('my_focus')) {
            add('my_focus', 'my_tasks', 'Мої задачі', number(focus?.actionableCount), '/profile#myday');
            const overdue = number(focus?.overdueCount);
            add('my_focus', 'overdue', 'Прострочені', overdue, dashboardHrefWithParams('/tasks', { dashboardFilter: 'my-overdue', businessContext }), overdue > 0 ? 'danger' : '');
        }
        if (canUseWidget('funnel')) {
            const insights = kpiFunnelInsights();
            add('funnel', 'leads_waiting', 'Ліди чекають дії', number(insights?.waitingAction), staleLeadKpiHref());
        } else if (quick.enabled) {
            const stats = quick.data || {};
            add('quick_stats', 'cold_leads', 'Без контакту 48 год', number(stats.coldLeads),
                canUseDashboardAction('/sales-funnel', 'page') ? staleLeadKpiHref('new') : null);
        }
        return items;
    }

    function renderKpiStrip() {
        const strip = document.getElementById('dashboardKpiStrip');
        if (!strip) return;
        const items = dashboardKpiItems();
        strip.hidden = items.length === 0;
        // The strip is redrawn on every refresh; keep the keyboard position.
        const focusedKey = strip.contains(document.activeElement) ? document.activeElement.dataset?.kpi : '';
        strip.innerHTML = items.map(dashboardKpiMarkup).join('');
        if (focusedKey) strip.querySelector(`[data-kpi="${focusedKey}"]`)?.focus({ preventScroll: true });
    }

    // ── Page-level status (D-25) ──────────────────────────────────────────
    function updateDashboardPageAlert() {
        const alert = document.getElementById('dashboardPageAlert');
        if (!alert) return;
        const bodies = Array.from(document.querySelectorAll('#dashboardGrid .widget-card[data-widget] > .widget-body'));
        const failed = bodies.filter(body => body.querySelector(':scope > .widget-state-error'));
        const totalFailure = bodies.length > 0 && failed.length === bodies.length;
        if (totalFailure && !_pageAlertShown) {
            alert.innerHTML = 'Не вдалося оновити жоден віджет. Перевірте з’єднання і натисніть <button type="button" class="dashboard-btn" onclick="DashboardPage.refreshDashboard()">Оновити</button>';
        }
        if (!totalFailure) alert.textContent = '';
        alert.hidden = !totalFailure;
        _pageAlertShown = totalFailure;
    }

    function announceDayOrientation(orientation = {}) {
        const announcer = document.getElementById('dashboardOrientationAnnouncer');
        if (!announcer || orientation.tone === 'loading') return;
        const text = String(orientation.title || '').trim();
        if (!text || text === _lastAnnouncedOrientation) return;
        _lastAnnouncedOrientation = text;
        announcer.textContent = `Орієнтир дня: ${text}`;
    }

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
        updateDashboardRolePreviewControl();
        renderTieredWidgets(grid);
        renderDayOrientation();
        loadDayOrientationSources({ missingOnly: true });
        grid.removeAttribute('aria-hidden');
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
            ? widgets.filter(Boolean).filter(widgetKey => WidgetRegistry.isKnown(widgetKey))
            : [];
        return [...new Set(list)];
    }


    function setTeamOnlineHistory(enabled) {
        WidgetData.setTeamOnlineHistory(enabled);
        refreshWidget('team_online');
    }

    function widgetContainersForRender(type, targetContainer = null) {
        const containers = dashboardWidgetContainers(type);
        if (targetContainer && !containers.includes(targetContainer)) containers.push(targetContainer);
        return containers.filter(Boolean);
    }

    function renderWidgetData(type, data, container, options = {}) {
        WidgetData.renderData(type, data, container, options);
    }

    function renderWidgetDataAcrossContainers(type, data, targetContainer = null, options = {}) {
        const containers = widgetContainersForRender(type, targetContainer);
        containers.forEach(container => renderWidgetData(type, data, container, options));
    }

    function renderWidgetState(type, state, targetContainer = null, options = {}) {
        widgetContainersForRender(type, targetContainer).forEach(container => {
            container.innerHTML = WidgetData.stateMarkup(type, state, options);
        });
    }

    function updateWidgetSuccess(type, data, requestKey, targetContainer = null) {
        const meta = WidgetData.storeSuccess(type, data, requestKey);
        renderWidgetDataAcrossContainers(type, _widgetData[type], targetContainer, { fetchedAt: meta.fetchedAt });
        renderDayOrientation();
    }

    function renderWidgetFailure(type, targetContainer, requestKey, error, options = {}) {
        const message = options.message || error?.message || 'Не вдалося отримати дані.';
        const { hasLastData } = WidgetData.storeFailure(type, message, { denied: options.denied });
        if (hasLastData) {
            renderWidgetDataAcrossContainers(type, _widgetData[type], targetContainer, {
                fetchedAt: _widgetDataMeta[type]?.fetchedAt,
                stale: true,
                message
            });
            renderDayOrientation();
            return { staleData: true };
        }
        renderWidgetState(type, options.state || (options.denied ? 'denied' : 'error'), targetContainer, { message });
        renderDayOrientation();
        return { staleData: false };
    }

    async function loadDayOrientationWidgetData(type, options = {}) {
        if (!type || !WidgetRegistry.isKnown(type) || !canUseWidget(type)) return { skipped: true };
        if (options.force === true) bumpWidgetInvalidation(type);
        const requestContext = dashboardWidgetRequestContext(type);
        if (options.force !== true && isWidgetDataFresh(type, requestContext.key)) return { cached: true };
        const visibleContainer = dashboardWidgetContainers(type)[0];
        if (visibleContainer) return loadWidgetData(type, visibleContainer, options);
        // No card on the page: load through the shared data layer (already invalidated above).
        const result = await WidgetData.loadWidget(type, { force: false });
        if (result.success || result.denied || result.error) renderDayOrientation();
        return result;
    }

    function loadDayOrientationSources(options = {}) {
        const container = document.getElementById('dashboardDayOrientation');
        if (!container) return Promise.resolve([]);
        const types = DAY_ORIENTATION_SOURCE_TYPES
            .filter(type => canUseWidget(type))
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
        if (REVENUE_WIDGET_TYPES.has(type) && !canViewDashboardRevenue()) {
            WidgetData.clear(type);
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
            if (response.refusal === 'unavailable') {
                return renderWidgetFailure(type, container, response.requestKey, null, { denied: true, state: 'unavailable', message: 'Цей бізнес ще не веде ці дані в CRM.' });
            }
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

    // Data older than the refresh interval is still the last good answer; only a failed refresh
    // or a changed context makes it unusable.
    function isDayOrientationDataUsable(type) {
        return hasCurrentWidgetData(type, dashboardWidgetRequestContext(type).key) && !_widgetDataMeta[type]?.error;
    }

    function isDayOrientationSourceReady(type) {
        if (!canUseWidget(type) || !isDayOrientationDataUsable(type)) return false;
        const data = _widgetData[type];
        if (data?.meta?.partial || Object.values(data?.meta?.sourceStates || {}).some(state => !['ready', 'ok'].includes(state))) return false;
        if (type === 'nearest_event') return data.event === null || Boolean(data.event && data.preparation && Number.isFinite(data.preparation.totalCount));
        if (type === 'my_focus') return Array.isArray(data.tasks) && Number.isFinite(data.overdueCount) && Number.isFinite(data.waitingCount);
        if (type === 'funnel') return !data.meta?.partial && Number.isFinite(data.meta?.funnelInsights?.waitingAction);
        return false;
    }

    function dayOrientationSourceIssueText() {
        const availableTypes = DAY_ORIENTATION_SOURCE_TYPES.filter(type => canUseWidget(type));
        const notReady = availableTypes.filter(type => !isDayOrientationSourceReady(type));
        const isWaiting = type => !_widgetDataMeta[type]?.error && !isDayOrientationDataUsable(type);
        const labels = types => types.map(type => DAY_ORIENTATION_SOURCE_LABELS[type] || type).join(', ');
        const failed = notReady.filter(type => !isWaiting(type));
        const waiting = notReady.filter(isWaiting);
        return [
            failed.length ? `Не вдалося оновити: ${labels(failed)}.` : '',
            waiting.length ? `Ще не завантажено: ${labels(waiting)}.` : ''
        ].filter(Boolean).join(' ');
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


    function dashboardDayCandidates() {
        const candidates = isDayOrientationSourceReady('my_focus') ? DW.tasks.focusCandidates(_widgetData.my_focus || {}) : [];
        const nearest = buildNearestEventOrientationSignal();
        if (nearest) candidates.push(nearest);
        const funnel = _widgetData.funnel || {};
        const followUps = Array.isArray(funnel.meta?.followUps) ? funnel.meta.followUps : [];
        if (canUseWidget('funnel') && isDayOrientationDataUsable('funnel') && funnel.meta?.sourceStates?.followUps === 'ready') {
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
        // Source disclaimers sit behind an info tooltip instead of a permanent line (D-26).
        const note = orientation.note ? `<span class="dashboard-info-tip"><button type="button" class="dashboard-info-tip-btn" aria-label="Чому так" aria-describedby="dashboardOrientationNote">i</button><span class="dashboard-info-tip-text" role="tooltip" id="dashboardOrientationNote">${escapeHtml(orientation.note)}</span></span>` : '';
        container.innerHTML = `
            <div class="dashboard-day-orientation-badge" aria-hidden="true">${escapeHtml(dashboardOrientationIcon(orientation))}</div>
            <div class="dashboard-day-orientation-main">
                <div class="dashboard-day-orientation-meta">
                    <span class="dashboard-day-orientation-kicker">Орієнтир дня${orientation.source && orientation.source !== 'Орієнтир дня' ? ` · ${escapeHtml(orientation.source)}` : ''}</span>
                    <span class="dashboard-day-orientation-status" data-tone="${escapeHtml(orientation.tone || 'neutral')}">${escapeHtml(dashboardOrientationStatusLabel(orientation))}</span>
                </div>
                <strong>${escapeHtml(orientation.title || '')}</strong>
                <span>${escapeHtml(orientation.reason || '')}${note}</span>
            </div>
            ${action}
        `;
        if (window.EmptyStart) {
            const metrics = dashboardKpiItems();
            window.EmptyStart.render(container.closest('.dashboard-tier-orient'),
                orientation.tone === 'calm' && metrics.length > 0 && metrics.every(item => item.value === 0));
        }
        announceDayOrientation(orientation);
        renderKpiStrip();
        updateDashboardPageAlert();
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
            const eventTime = normalizeDashboardEventTime(event?.time || event?.startTime);
            const started = event && (event.date < nextKey || (event.date === nextKey && eventTime < time));
            const eventKey = started ? JSON.stringify([event.id, event.date, eventTime]) : '';
            // One extra request per started event: the server may keep returning it while it runs.
            if (started && eventKey !== _expiredNearestEventKey) {
                _expiredNearestEventKey = eventKey;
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

    function getSettingsOverlayState() {
        const widgets = Array.from(document.querySelectorAll('#settingsWidgetList .settings-widget-item.active'))
            .map(el => el.dataset.widget || '')
            .join('|');
        const sizes = Array.from(document.querySelectorAll('#settingsWidgetList [data-settings-size]'))
            .map(select => `${select.closest('.settings-widget-item')?.dataset.widget || ''}=${select.value}`)
            .join('|');
        return `${widgets}#${sizes}`;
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
            _settingsOrderTouched = false;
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
        const availableWidgets = WidgetRegistry.types()
            .filter(key => key !== 'currency' && canUseWidgetForRole(key, effectiveRole))
            .map(key => [key, { title: WidgetRegistry.title(key) }]);

        const activeWidgets = _config ? (_config.widgets || []) : [];

        // Sort: active first (in order), then inactive
        const sortedWidgets = [
            ...activeWidgets.filter(k => availableWidgets.some(([wk]) => wk === k)).map(k => availableWidgets.find(([wk]) => wk === k)),
            ...availableWidgets.filter(([k]) => !activeWidgets.includes(k)),
        ];

        const activeWidgetCount = activeWidgets.filter(k => availableWidgets.some(([wk]) => wk === k)).length;
        const widgetItems = sortedWidgets.map(([key, def]) => {
            const isActive = activeWidgets.includes(key);
            const order = isActive ? activeWidgets.indexOf(key) + 1 : '';
            // Availability is decided by the server catalog (D-18); the panel shows where the widget lands.
            const placeLabel = TIER_LABELS[dashboardWidgetTier(key)];
            const title = escapeHtml(def.title || key);
            const size = getWidgetPresentationSize(key);
            const sizeControl = isCardWidget(key)
                ? `<label class="settings-widget-size"><span class="dashboard-sr-only">Розмір: ${title}</span><select data-settings-size onchange="DashboardPage.resizeSettingsWidget(this)">${[['standard', 'Звичайний'], ['wide', 'Широкий'], ['full', 'На всю ширину']].map(([value, label]) => `<option value="${value}"${size === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label>`
                : '';
            return `<div class="settings-widget-item ${isActive ? 'active' : ''}" data-widget="${escapeHtml(key)}" data-widget-state="${isActive ? 'active' : 'inactive'}" data-widget-title="${escapeHtml(String(def.title || key).toLowerCase())}" data-widget-access="${escapeHtml(placeLabel)}" draggable="true">
                <span class="settings-drag-handle" aria-hidden="true" title="Перетягнути">⠿</span>
                <span class="settings-widget-icon" aria-hidden="true">${dashboardWidgetIcon(key)}</span>
                <span class="settings-widget-main">
                    <span class="settings-widget-name">${title}</span>
                    <span class="settings-widget-meta">${isActive ? 'Показується на дашборді' : 'Приховано'} · ${escapeHtml(placeLabel)}</span>
                </span>
                <span class="settings-widget-order" ${order ? '' : 'hidden'}>${order}</span>
                <span class="settings-widget-move">
                    <button type="button" class="settings-move-btn" onclick="DashboardPage.moveSettingsWidget(this, -1)" aria-label="Вище: ${title}">↑</button>
                    <button type="button" class="settings-move-btn" onclick="DashboardPage.moveSettingsWidget(this, 1)" aria-label="Нижче: ${title}">↓</button>
                </span>
                ${sizeControl}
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
                    <h2>Налаштувати дашборд</h2>
                    <p>Оберіть віджети, їхній порядок і розмір.</p>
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
                    <span>Мій дашборд</span>
                    <h2 id="settingsModalTitle">Налаштувати дашборд</h2>
                    <p>Увімкніть потрібні віджети, змініть порядок кнопками ↑ ↓ або перетягуванням і оберіть розмір картки. Порядок діє в межах блоку.</p>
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
                <strong id="settingsWidgetActiveCount" role="status" aria-live="polite" aria-atomic="true">${Number(counts.activeWidgetCount || 0)}/${Number(counts.availableWidgetCount || 0)}</strong>
            </div>
            <div class="settings-widget-toolbar">
                <label class="settings-widget-search">
                    <span>Пошук</span>
                    <input type="search" id="settingsWidgetSearch" placeholder="Назва віджета..." autocomplete="off">
                </label>
                <div class="settings-widget-filters" role="group" aria-label="Фільтр віджетів">
                    <button type="button" class="settings-widget-filter active" data-settings-widget-filter="all" aria-pressed="true" aria-controls="settingsWidgetList">Усі</button>
                    <button type="button" class="settings-widget-filter" data-settings-widget-filter="active" aria-pressed="false" aria-controls="settingsWidgetList">Увімкнені</button>
                    <button type="button" class="settings-widget-filter" data-settings-widget-filter="inactive" aria-pressed="false" aria-controls="settingsWidgetList">Приховані</button>
                </div>
            </div>
            <div class="settings-recommend-card" id="settingsRecommendedLayoutCard">
                <div>
                    <span>Рекомендований вигляд</span>
                    <strong>Сьогодні для ролі «${escapeHtml(roleDisplayName(getEffectiveDashboardRole()))}»</strong>
                    <p>Набір вашої ролі з коробки: до ${DEFAULT_CARD_LIMIT} карток, ключові числа і чипи в шапці.</p>
                </div>
                <button type="button" class="dashboard-btn" onclick="DashboardPage.previewRecommendedDashboardLayout()">Показати зміни</button>
            </div>
            <div class="settings-recommend-preview" id="settingsRecommendedLayoutPreview" hidden></div>
            <div class="settings-widget-empty-state" id="settingsWidgetEmptyState" hidden>Нічого не знайдено</div>
            <p class="dashboard-sr-only" id="settingsWidgetMoveStatus" role="status" aria-live="polite"></p>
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
                overlay.querySelectorAll('[data-settings-widget-filter]').forEach(item => {
                    item.classList.toggle('active', item === button);
                    item.setAttribute('aria-pressed', String(item === button));
                });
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


    function settingsWidgetDiffSummary(current, recommended) {
        const currentSet = new Set(current);
        const recommendedSet = new Set(recommended);
        const added = recommended.filter(key => !currentSet.has(key));
        const removed = current.filter(key => !recommendedSet.has(key));
        const reordered = recommended.filter(key => currentSet.has(key) && current.indexOf(key) !== recommended.indexOf(key));
        const line = (label, keys) => keys.length
            ? `<li><strong>${escapeHtml(label)}:</strong> ${keys.map(key => escapeHtml(WidgetRegistry.title(key))).join(', ')}</li>`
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
        _settingsOrderTouched = false;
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
            const size = item.querySelector('[data-settings-size]');
            if (size && active) size.value = WidgetRegistry.defaultSize(item.dataset.widget);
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

    function moveSettingsWidget(button, offset) {
        const item = button?.closest?.('.settings-widget-item');
        const list = item?.parentElement;
        if (!item || !list) return;
        const items = Array.from(list.querySelectorAll('.settings-widget-item'));
        const target = items[items.indexOf(item) + (offset < 0 ? -1 : 1)];
        if (!target) return;
        list.insertBefore(item, offset < 0 ? target : target.nextSibling);
        _settingsOrderTouched = true;
        updateSettingsWidgetSummary();
        button.focus({ preventScroll: true });
        const name = item.querySelector('.settings-widget-name')?.textContent || '';
        const position = Array.from(list.querySelectorAll('.settings-widget-item')).indexOf(item) + 1;
        const status = document.getElementById('settingsWidgetMoveStatus');
        if (status) status.textContent = `${name}: позиція ${position}`;
    }

    function resizeSettingsWidget(select) {
        if (!select || !['standard', 'wide', 'full'].includes(select.value)) return;
        updateSettingsWidgetSummary();
    }

    function filterSettingsWidgets() {
        const overlay = document.getElementById('settingsOverlay');
        const list = document.getElementById('settingsWidgetList');
        if (!overlay || !list) return;

        const term = String(overlay.querySelector('#settingsWidgetSearch')?.value || '').trim().toLowerCase();
        const filter = overlay.querySelector('[data-settings-widget-filter].active')?.dataset.settingsWidgetFilter || 'all';
        const items = list.querySelectorAll('.settings-widget-item');
        let visible = 0;

        items.forEach(item => {
            const title = String(item.dataset.widgetTitle || item.textContent || '').toLowerCase();
            const state = item.classList.contains('active') ? 'active' : 'inactive';
            const matchesSearch = !term || title.includes(term);
            const matchesFilter = filter === 'all' || filter === state;
            const show = matchesSearch && matchesFilter;
            item.hidden = !show;
            if (show) visible += 1;
        });

        const count = document.getElementById('settingsWidgetActiveCount');
        if (count) {
            count.textContent = `${visible}/${items.length}`;
            count.setAttribute('aria-label', `Показано віджетів: ${visible} з ${items.length}`);
        }
        const empty = document.getElementById('settingsWidgetEmptyState');
        if (empty) empty.hidden = visible > 0;
    }

    function updateSettingsWidgetSummary() {
        const list = document.getElementById('settingsWidgetList');
        if (!list) return;
        const items = Array.from(list.querySelectorAll('.settings-widget-item'));
        const activeItems = items.filter(item => item.classList.contains('active'));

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
            _settingsOrderTouched = true;
            updateSettingsWidgetSummary();
        });
    }

    function settingsLayoutPatch(list, widgets) {
        const recommended = _settingsRecommendedPending ? recommendedLayoutMetadata(widgets) : null;
        // The size selects always win, so a change made after «Рекомендований вигляд» is saved too.
        const widgetSizes = { ...(recommended?.widgetSizes || safeObject(_config?.layout?.widgetSizes, {})) };
        list.querySelectorAll('[data-settings-size]').forEach(select => {
            const key = select.closest('.settings-widget-item')?.dataset.widget;
            if (key && ['standard', 'wide', 'full'].includes(select.value)) widgetSizes[key] = select.value;
        });
        const patch = { widgetSizes };
        const mobileOrder = recommended?.mobileOrder
            || (Array.isArray(_config?.layout?.mobileOrder) ? _config.layout.mobileOrder : null);
        // A deliberate reorder in the panel applies to phones too; a plain toggle keeps the phone order.
        if (_settingsOrderTouched || !mobileOrder) patch.mobileOrder = [...widgets];
        else patch.mobileOrder = [...mobileOrder.filter(key => widgets.includes(key)), ...widgets.filter(key => !mobileOrder.includes(key))];
        return patch;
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
        const layoutPatch = settingsLayoutPatch(list, widgets);
        const result = await saveDashboardConfig({ widgets, layout: layoutPatch, widgetsOnly: true });
        _widgetLayoutSaving = false;
        if (!result?.success) {
            notifyDashboardIssue(result?.error || 'Не вдалося зберегти налаштування dashboard');
            return;
        }

        const overlay = document.getElementById('settingsOverlay');
        if (window.UnsafeDismissGuard && overlay) window.UnsafeDismissGuard.markClean(overlay);
        await closeSettingsOverlay(true);

        _config.widgets = widgets;
        if (!result.appliedConfig) _config.layout = { ...safeObject(_config.layout, {}), ...layoutPatch };
        _settingsRecommendedPending = false;
        _settingsOrderTouched = false;
        renderWidgets();
        setWidgetLayoutStatus('Віджети збережено');
    }

    let dashboardTaskContextGeneration = 0;

    function invalidateDashboardTaskDetails() {
        dashboardTaskContextGeneration++;
    }

    function dashboardTaskFetch(path, options = {}) {
        if (typeof apiFetchWithAuthRetry !== 'function') throw new Error('API-клієнт ще не готовий. Оновіть сторінку.');
        return apiFetchWithAuthRetry(dashboardScopedApiUrl(path), options);
    }

    function dashboardTaskContext() {
        if (typeof ensureApiAuthSessionGeneration === 'function') ensureApiAuthSessionGeneration();
        return JSON.stringify([dashboardContextFingerprint(), dashboardTaskContextGeneration]);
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
            if (!type || !WidgetRegistry.isKnown(type)) return;
            if (element.closest('.hidden, [hidden], [aria-hidden="true"]')) return;
            types.add(type);
        });
        return [...types];
    }

    function invalidateWidgetData(types) {
        WidgetData.invalidate(types);
    }

    function refreshWidget(type, options = {}) {
        if (!type || !WidgetRegistry.isKnown(type)) return Promise.resolve([]);
        if (isHeadlessDashboardWidget(type)) {
            if (options.invalidate === false) return loadHeadlessWidget(type).then(result => [result]);
            return loadHeadlessWidget(type, { force: true }).then(result => [result]);
        }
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
        if (isClassicClosed()) return Promise.resolve([]);
        const orientationContainer = document.getElementById('dashboardDayOrientation');
        const orientationSources = orientationContainer
            ? DAY_ORIENTATION_SOURCE_TYPES.filter(type => canUseWidget(type))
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
        if (isClassicClosed()) return Promise.resolve([]);
        return Promise.allSettled(ALERT_RELATED_WIDGET_TYPES.map(type => refreshWidget(type)));
    }

    function refreshStaleVisibleWidgets() {
        if (document.hidden || isClassicClosed()) return Promise.resolve([]);
        const staleTypes = visibleDashboardWidgetTypes()
            .filter(type => !isWidgetDataFresh(type, dashboardWidgetRequestContext(type).key));
        const staleHeadless = headlessDashboardWidgetTypes()
            .filter(type => !isWidgetDataFresh(type, dashboardWidgetRequestContext(type).key));
        return Promise.allSettled([
            ...staleTypes.map(type => {
                const container = dashboardWidgetContainers(type)[0];
                return container ? loadWidgetData(type, container) : Promise.resolve();
            }),
            ...staleHeadless.map(type => loadHeadlessWidget(type))
        ]);
    }

    // One page-level refresh instead of a ↻ on every card (D-26).
    async function refreshDashboard() {
        if (_dashboardRefreshing || _dashboardConfigState !== 'ready') return;
        const button = document.getElementById('dashboardRefreshButton');
        _dashboardRefreshing = true;
        if (button) {
            // aria-disabled keeps keyboard focus on the button (disabled would drop it).
            button.setAttribute('aria-disabled', 'true');
            button.setAttribute('aria-busy', 'true');
            button.textContent = 'Оновлюю…';
        }
        try {
            const orientationSources = document.getElementById('dashboardDayOrientation')
                ? DAY_ORIENTATION_SOURCE_TYPES.filter(type => canUseWidget(type))
                : [];
            orientationSources.forEach(type => bumpWidgetInvalidation(type));
            const orientationSourceSet = new Set(orientationSources);
            const cardTypes = visibleDashboardWidgetTypes().filter(type => !isHeadlessDashboardWidget(type));
            await Promise.allSettled([
                ...cardTypes.map(type => refreshWidget(type, { invalidate: !orientationSourceSet.has(type) })),
                ...headlessDashboardWidgetTypes().map(type => loadHeadlessWidget(type, { force: true })),
                orientationSources.length ? loadDayOrientationSources({ missingOnly: false, force: false }) : Promise.resolve()
            ]);
            setWidgetLayoutStatus('Дані оновлено');
        } finally {
            _dashboardRefreshing = false;
            if (button) {
                button.removeAttribute('aria-disabled');
                button.removeAttribute('aria-busy');
                button.textContent = 'Оновити';
            }
            renderDayOrientation();
        }
    }

    function dashboardConfigOwnerKey() {
        return JSON.stringify([currentDashboardUserIdentity(), localStorage.getItem('pzp_auth_session_generation') || '']);
    }

    function dashboardContextFingerprint() {
        const context = dashboardWidgetRequestContext('my_focus');
        const identity = JSON.parse(context.key);
        delete identity.invalidationVersion;
        const user = AppState.currentUser || {};
        identity.permissions = WidgetRegistry.types().filter(key => canUseWidget(key)).sort();
        identity.accountRole = user.role || '';
        identity.configOwner = dashboardConfigOwnerKey();
        return JSON.stringify(identity);
    }

    function handleDashboardContextChanged() {
        if (isClassicClosed()) return Promise.resolve([]);
        const fingerprint = dashboardContextFingerprint();
        if (_dashboardContextFingerprint === fingerprint) return Promise.resolve([]);
        invalidateDashboardTaskDetails();
        const previous = _dashboardContextFingerprint ? JSON.parse(_dashboardContextFingerprint) : null;
        const previousOwner = previous?.configOwner;
        _dashboardContextFingerprint = fingerprint;
        invalidateWidgetData('all');
        renderGreeting();
        if (previousOwner && previousOwner !== dashboardConfigOwnerKey()) {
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
        refreshDashboard,
        toggleRoleTier,
        moveSettingsWidget,
        resizeSettingsWidget,
        completeFocusTask,
        focusDashboardTask,
        snoozeDashboardTask,
        refreshDayOrientation,
        refreshWidget,
        retryKpiSource,
        refreshTaskRelatedWidgets,
        setTeamOnlineHistory,
        setDashboardRolePreview,
        toggleRolePreviewMenu,
        handleRolePreviewMenuClick,
        retryConfigLoad,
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
