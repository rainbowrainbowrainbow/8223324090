'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { runDashboardWidgetScripts } = require('./helpers/dashboard-widget-scripts');

const ROOT = path.resolve(__dirname, '..');
const AUTH_SOURCE = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
const SIDEBAR_SOURCE = fs.readFileSync(path.join(ROOT, 'js', 'components', 'sidebar.js'), 'utf8');
const DASHBOARD_SOURCE = fs.readFileSync(path.join(ROOT, 'js', 'dashboard-page.js'), 'utf8');

function roleHydrationSource() {
    const storageStart = AUTH_SOURCE.indexOf('function readAuthBootstrapStoredUser(');
    const storageEnd = AUTH_SOURCE.indexOf('function captureAuthBootstrapSession(', storageStart);
    const start = AUTH_SOURCE.indexOf('function getWorkingRoleState(');
    const end = AUTH_SOURCE.indexOf('const RolePreview =', start);
    assert.ok(storageStart >= 0 && storageEnd > storageStart, 'business context storage helpers must exist');
    assert.ok(start >= 0 && end > start, 'working-role hydration source block must exist');
    return AUTH_SOURCE.slice(storageStart, storageEnd) + AUTH_SOURCE.slice(start, end);
}

function loadWorkingRoleHarness() {
    let activeRole = 'manager';
    const calls = [];
    const user = { id: 41, username: 'manager.one', role: 'manager' };
    const body = {
        classList: { toggle() {} },
        setAttribute() {},
        removeAttribute() {}
    };
    const context = {
        AppState: { currentUser: user },
        CONFIG: { STORAGE: { CURRENT_USER: 'pzp_current_user' } },
        ROLE_PREVIEW_SESSION_KEY: 'role-preview',
        ROLE_PREVIEW_STORAGE_KEY: 'role-preview-storage',
        ROLE_WORKING_STORAGE_KEY: 'working-role',
        ROLE_WORKING_OWNER_KEY: 'working-role-owner',
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        sessionStorage: { removeItem() {} },
        document: {
            body,
            querySelectorAll() { return []; }
        },
        window: {
            dispatchEvent(event) { calls.push(['event', event.type, event.detail]); }
        },
        CustomEvent: class CustomEvent {
            constructor(type, options = {}) {
                this.type = type;
                this.detail = options.detail;
            }
        },
        Sidebar: {
            render() { calls.push(['render']); },
            initUserCard() { calls.push(['user-card']); }
        },
        RoleShell: {
            getRoleLabel: role => role || 'CRM',
            getDashboardPreset: role => role || 'default',
            getQuickAccessHrefs: () => ['/dashboard']
        },
        getRoleStartPage: () => '/dashboard',
        getRealUserRole: candidate => candidate?.role || null,
        getGrantedExtraRoles: () => ['director'],
        getAvailableWorkingRoles: () => ['manager', 'director'],
        getActiveWorkingRole: () => activeRole,
        getStoredPreviewRole: () => null,
        getEffectiveUserRole: () => activeRole,
        describeWorkingRoleImpact: () => [],
        canAccessPage: () => true,
        _normalizePagePath: value => value,
        _isPageAllowedForRole: () => true,
        _normalizeRoleKey: role => String(role || '').trim(),
        clearStoredWorkingRole() {},
        _safeStorageSet() {},
        _workingRoleOwnerKey: () => '41'
    };
    vm.createContext(context);
    vm.runInContext(`${roleHydrationSource()}\nthis.WorkingRole = WorkingRole;`, context, { filename: 'js/auth.js' });
    return {
        context,
        calls,
        setActiveRole(role) { activeRole = role; }
    };
}

function instrumentSidebarSource() {
    const injection = /    return \{\r?\n        init,/;
    assert.match(SIDEBAR_SOURCE, injection, 'sidebar test injection point must exist');
    return SIDEBAR_SOURCE.replace(injection, `
    window.__sidebarRequestBudget = {
        fetchLiveBadges: _fetchLiveBadges,
        fetchBusinessLiveCounters: _fetchBusinessLiveCounters,
        refreshTaskMiniWidget: _refreshTaskMiniWidget,
        refreshOperationalWidgets: _refreshSidebarOperationalWidgets,
        refreshTimelineSummary: _refreshSidebarTimelineSummary
    };

    return {
        init,`);
}

function loadSidebarHarness() {
    const dom = new JSDOM(`<!doctype html><body>
        <a data-badge-type="alerts"></a>
        <a data-badge-type="leads_new"></a>
        <section id="focusChipAlerts"><span id="focusChipAlertsValue"></span><span id="focusChipAlertsMeta"></span></section>
        <section id="focusChipTasks"><span id="focusChipTasksDoneValue"></span><span id="focusChipTasksValue"></span><span id="focusChipTasksMeta"></span></section>
        <a id="focusChipFunnel"><span id="focusChipFunnelValue"></span><span id="focusChipFunnelMeta"></span></a>
    </body>`, { url: 'http://localhost/dashboard', runScripts: 'outside-only' });
    const requests = [];
    const permissionRequests = [];
    const favoriteRequests = [];
    let role = 'manager';
    let business = 'event_genix';
    const user = { id: 41, username: 'manager.one', role: 'manager' };
    dom.window.AppState = { currentUser: user };
    dom.window.isAuthenticatedRuntimeReady = () => true;
    dom.window.canAccessPage = () => true;
    dom.window.getUserRole = () => role;
    dom.window.getAuthHeaders = () => ({ Authorization: 'Bearer test-token' });
    dom.window.ChatState = { totalUnread: 0 };
    dom.window.CrmBusinessContext = {
        current: () => business,
        scope: () => ({ mode: 'single', activeContext: business, selectedContexts: [business] }),
        apiUrl: url => `${url}?businessContext=${business}`
    };
    dom.window.localStorage.setItem('pzp_token', 'test-token');
    dom.window.localStorage.setItem('pzp_auth_session_generation', 'session-41');
    let clock = Date.now();
    let nextTimer = 0;
    let visibility = 'visible';
    const timers = new Map();
    dom.window.Date.now = () => clock;
    Object.defineProperty(dom.window.document, 'visibilityState', { get: () => visibility });
    dom.window.setTimeout = (callback, delay) => {
        const id = ++nextTimer;
        timers.set(id, { callback, due: clock + delay });
        return id;
    };
    dom.window.clearTimeout = id => timers.delete(id);
    dom.window.fetch = async url => {
        const value = String(url);
        if (value.includes('/api/tasks/permissions')) {
            // Task-entry scope lookup is budgeted separately: once per user+role.
            permissionRequests.push(value);
            return { ok: true, json: async () => ({ success: true, permissions: { taskVisibility: 'all', canAssignAnyone: true } }) };
        }
        if (value.includes('/api/sidebar-favorites')) {
            // Favorites are budgeted separately: once per opened or resumed page, never by a poll.
            favoriteRequests.push(value);
            return { ok: true, json: async () => ({ success: true, favorites: null }) };
        }
        requests.push(value);
        if (value.includes('/api/dashboard/alerts')) {
            return { ok: true, json: async () => ({ success: true, count: 0, alerts: [] }) };
        }
        if (value.includes('/api/tasks/my-counters')) {
            return { ok: true, json: async () => ({ success: true, counters: { open: 4, overdue: 1 } }) };
        }
        if (value.includes('/api/tasks/my-cabinet')) {
            return {
                ok: true,
                json: async () => ({ success: true, sections: { today: [], overdue: [], completed: [] }, counts: {} })
            };
        }
        if (value.includes('/api/business/live-counters')) {
            return {
                ok: true,
                json: async () => ({
                    success: true,
                    scope: { mode: 'single', activeContext: business, selectedContexts: [business] },
                    counters: { total: { leads: { new: 0, hot: 0 }, tasks: { active: 0, overdue: 0 }, alerts: { active: 0 } } }
                })
            };
        }
        throw new Error(`Unexpected request: ${value}`);
    };
    const nativeAddEventListener = dom.window.document.addEventListener.bind(dom.window.document);
    dom.window.document.addEventListener = (type, listener, options) => {
        if (type === 'DOMContentLoaded') return;
        nativeAddEventListener(type, listener, options);
    };
    vm.runInContext(instrumentSidebarSource(), dom.getInternalVMContext(), { filename: 'js/components/sidebar.js' });
    return {
        dom,
        api: dom.window.__sidebarRequestBudget,
        requests,
        permissionRequests,
        favoriteRequests,
        async advancePoll() {
            clock += 5 * 60 * 1000;
            const due = [...timers].filter(([, timer]) => timer.due <= clock);
            for (const [id] of due) timers.delete(id);
            await Promise.all(due.map(([, timer]) => timer.callback()));
        },
        setVisibility(value) {
            visibility = value;
            dom.window.document.dispatchEvent(new dom.window.Event('visibilitychange'));
        },
        setRole(value) { role = value; },
        setBusiness(value) { business = value; }
    };
}

function instrumentDashboardSource() {
    const injection = /    return \{\r?\n        init,/;
    assert.match(DASHBOARD_SOURCE, injection, 'dashboard test injection point must exist');
    return DASHBOARD_SOURCE.replace(injection, `
    window.__dashboardRequestBudget = {
        setConfig(config) { _config = normalizeDashboardConfig(config); },
        renderWidgets,
        refreshWidget
    };

    return {
        init,`);
}

function loadDashboardRequestHarness() {
    const dom = new JSDOM(`<!doctype html><body>
        <div id="dashboardGrid"></div>
        <section id="dashboardBoardShell"><div id="dashboardBoardCanvas"></div></section>
        <div id="dashboardBoardToolbar"></div>
        <div id="boardEditControls"></div>
        <div id="boardToolOptions"></div>
        <button id="dashboardBoardModeBtn"></button>
        <span id="boardUnifiedModeLabel"></span>
        <button id="boardUndoBtn"></button><button id="boardRedoBtn"></button><span id="boardSaveStatus"></span>
    </body>`, { url: 'http://localhost/dashboard', runScripts: 'outside-only', pretendToBeVisual: true });
    const requests = [];
    dom.window.AppState = { currentUser: { id: 41, username: 'manager.one', role: 'manager' } };
    dom.window.getUserRole = () => 'manager';
    dom.window.hasMinRole = () => true;
    dom.window.canAccessPage = () => true;
    dom.window.CrmBusinessContext = { apiUrl: url => url };
    dom.window.localStorage.setItem('pzp_token', 'test-token');
    dom.window.setTimeout = () => 0;
    dom.window.clearTimeout = () => {};
    dom.window.fetch = async url => {
        requests.push(String(url));
        return { ok: true, status: 200, json: async () => ({ success: true, data: {} }) };
    };
    const nativeAddEventListener = dom.window.document.addEventListener.bind(dom.window.document);
    dom.window.document.addEventListener = (type, listener, options) => {
        if (type === 'DOMContentLoaded') return;
        nativeAddEventListener(type, listener, options);
    };
    runDashboardWidgetScripts(dom.getInternalVMContext());
    vm.runInContext(instrumentDashboardSource(), dom.getInternalVMContext(), { filename: 'js/dashboard-page.js' });
    return { dom, api: dom.window.__dashboardRequestBudget, requests };
}

test('unchanged working-role hydration renders the sidebar once and role changes force one refresh', async () => {
    const harness = loadWorkingRoleHarness();

    await Promise.all([
        harness.context.WorkingRole.hydrate(),
        harness.context.WorkingRole.hydrate(),
        harness.context.WorkingRole.hydrate()
    ]);
    assert.equal(harness.calls.filter(call => call[0] === 'render').length, 1);

    harness.setActiveRole('director');
    harness.context.WorkingRole.refreshShell({ mode: 'working-role' });
    assert.equal(harness.calls.filter(call => call[0] === 'render').length, 2);
    const roleEvent = harness.calls.findLast(call => call[0] === 'event' && call[1] === 'roleSwitched');
    assert.equal(roleEvent[2].shellApplied, true);
});

test('sidebar shared GETs coalesce in flight, reuse a short fulfilled result, and stay scope-bound', async () => {
    const harness = loadSidebarHarness();
    const { api, requests } = harness;

    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'alerts.js'), 'utf8'), harness.dom.getInternalVMContext());
    harness.dom.window.startAlertRuntime();
    await Promise.all([api.fetchLiveBadges(), api.fetchLiveBadges()]);
    await Promise.all([api.refreshTaskMiniWidget(), api.refreshTaskMiniWidget()]);
    await Promise.all([api.fetchBusinessLiveCounters(), api.fetchBusinessLiveCounters()]);
    await api.fetchLiveBadges();
    await api.refreshTaskMiniWidget();

    const count = fragment => requests.filter(url => url.includes(fragment)).length;
    assert.equal(count('/api/dashboard/alerts'), 1, 'alerts initial budget');
    assert.equal(count('/api/tasks/my-counters'), 1, 'task counters initial budget');
    assert.equal(count('/api/business/live-counters'), 1, 'live counters initial budget');

    harness.setRole('director');
    await Promise.all([api.fetchLiveBadges(), api.refreshTaskMiniWidget(), api.fetchBusinessLiveCounters()]);
    assert.equal(count('/api/dashboard/alerts'), 2, 'role scope must get fresh alerts');
    assert.equal(count('/api/tasks/my-counters'), 2, 'role scope must get fresh tasks');
    assert.equal(count('/api/business/live-counters'), 2, 'role scope must get fresh counters');

    harness.setBusiness('maysternya_doli');
    await Promise.all([api.fetchLiveBadges(), api.refreshTaskMiniWidget(), api.fetchBusinessLiveCounters()]);
    assert.equal(count('/api/dashboard/alerts'), 3, 'business scope must get fresh alerts');
    assert.equal(count('/api/tasks/my-counters'), 3, 'business scope must get fresh tasks');
    assert.equal(count('/api/business/live-counters'), 3, 'business scope must get fresh counters');

    await Promise.all([
        api.fetchLiveBadges({ force: true }),
        api.refreshTaskMiniWidget({ force: true }),
        api.fetchBusinessLiveCounters(null, { force: true })
    ]);
    assert.equal(count('/api/dashboard/alerts'), 4, 'manual alerts refresh bypasses fulfilled TTL');
    assert.equal(count('/api/tasks/my-counters'), 4, 'manual task refresh bypasses fulfilled TTL');
    assert.equal(count('/api/business/live-counters'), 4, 'manual counters refresh bypasses fulfilled TTL');
    assert.equal(count('/api/tasks/my-cabinet'), 0, 'the menu does not load the whole cabinet for two numbers');
    api.refreshTimelineSummary({ clearCache: true, force: true });
    assert.equal(count('/api/bookings/'), 0, 'the menu counters do not download the bookings of the day');
    harness.dom.window.close();
});

test('the communications number counts waiting conversations, never critical alerts', async t => {
    const h = loadSidebarHarness();
    t.after(() => h.dom.window.close());
    const { window } = h.dom;
    window.document.body.insertAdjacentHTML('beforeend', '<span id="omniStatus" data-sidebar-status-key="omni"></span>');
    const badge = window.document.getElementById('omniStatus');
    let answer = 0;
    let requests = 0;
    window.fetch = async url => {
        if (url.includes('/api/omni/stats')) {
            requests += 1;
            if (answer === null) return { ok: false, status: 503 };
            return { ok: true, json: async () => ({ success: true, data: { needsReply: answer } }) };
        }
        if (url.includes('/api/dashboard/alerts')) {
            return { ok: true, json: async () => ({ success: true, count: 1, alerts: [{ id: 'a1', severity: 'critical', title: 'Прострочена задача' }] }) };
        }
        return { ok: true, json: async () => ({ success: true, data: {} }) };
    };
    await h.api.fetchLiveBadges({ force: true });
    assert.equal(badge.hidden, true, 'a critical alert is not a waiting conversation');

    answer = 3;
    await h.api.fetchLiveBadges({ force: true });
    assert.equal(badge.textContent, '3');
    assert.match(badge.getAttribute('aria-label'), /чекають відповіді: 3 \(уся команда\)/);

    answer = null;
    await h.api.fetchLiveBadges({ force: true });
    assert.equal(badge.textContent, '3', 'a failed read keeps the last number');

    window.dispatchEvent(new window.CustomEvent('omni:needs-reply', { detail: { count: 0 } }));
    assert.equal(badge.hidden, true, 'the page reports its own number at once');

    const before = requests;
    window.canAccessPage = path => path !== '/omni';
    await h.api.fetchLiveBadges({ force: true });
    assert.equal(requests, before, 'no request without access to the page');
});

test('initial alert sharing keeps personal 403 fallback and skips stale session results', async t => {
    const h = loadSidebarHarness();
    t.after(() => h.dom.window.close());
    const { window } = h.dom;
    const seen = [];
    window.addEventListener('crm:alerts-updated', e => seen.push(e.detail.alerts.map(a => a.id).join(',')));
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'alerts.js'), 'utf8'), h.dom.getInternalVMContext());
    window.fetch = async url => {
        if (url.includes('/api/tasks/control-completions')) {
            return { ok: true, json: async () => ({ alerts: [{ id: 'mine', type: 'control_completion' }] }) };
        }
        return { ok: false, status: 403 };
    };
    await window.loadAlertBell({ initial: true });
    assert.deepEqual(seen, ['mine']);
    window.fetch = async () => {
        window.localStorage.setItem('pzp_auth_session_generation', 'session-42');
        return { ok: true, json: async () => ({ alerts: [{ id: 'stale' }] }) };
    };
    await window.loadAlertBell({ initial: true });
    assert.deepEqual(seen, ['mine']);
    window.fetch = async () => ({ ok: true, json: async () => ({ alerts: [{ id: 'new' }] }) });
    await window.loadAlertBell({ initial: true });
    assert.deepEqual(seen, ['mine', 'new']);
});

test('sidebar defers overdue polls in a hidden tab and refreshes once when visible', async () => {
    const harness = loadSidebarHarness();
    const { api, dom, requests } = harness;
    try {
        await api.refreshOperationalWidgets();
        assert.equal(requests.length, 4, 'initial requests are coalesced by endpoint');
        assert.equal(harness.permissionRequests.length, 1, 'task entry scope is read once per user and role');
        await harness.advancePoll();
        assert.equal(requests.length, 8, 'visible polling keeps its cadence');

        harness.setVisibility('hidden');
        for (let tick = 0; tick < 6; tick++) await harness.advancePoll();
        assert.equal(requests.length, 8, 'no scheduled GETs during 30 hidden minutes');
        assert.equal(harness.favoriteRequests.length, 1, 'polls never read the favorites');

        harness.setBusiness('maysternya_doli');
        harness.setVisibility('visible');
        dom.window.dispatchEvent(new dom.window.Event('pageshow'));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(requests.length, 12, 'resume makes one coalesced refresh');
        assert.equal(harness.favoriteRequests.length, 2, 'resume reads the favorites of the current business once');
        assert.ok(requests.slice(8).every(url => url.endsWith('businessContext=maysternya_doli')));
        await harness.advancePoll();
        assert.equal(requests.length, 16, 'normal polling resumes');

        harness.setVisibility('hidden');
        await harness.advancePoll();
        dom.window.dispatchEvent(new dom.window.Event('crm:tasks-updated'));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(requests.length, 17, 'explicit task invalidation still refreshes while hidden');
        harness.setVisibility('visible');
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(requests.length, 20, 'resume does not repeat the explicit task refresh');
    } finally {
        dom.window.close();
    }
});

test('dashboard initial render requests every widget endpoint once', async () => {
    const harness = loadDashboardRequestHarness();
    harness.api.setConfig({
        widgets: ['tasks', 'weather'],
        mode: 'board',
        layout: {},
        boardState: { items: [], drawings: [], connectors: [], preferences: { maxLiveWidgets: 4 } }
    });

    harness.api.renderWidgets();
    await new Promise(resolve => setImmediate(resolve));

    const widgetRequests = harness.requests.filter(url => url.includes('/api/dashboard/widgets/'));
    const counts = widgetRequests.reduce((result, url) => {
        result[url] = (result[url] || 0) + 1;
        return result;
    }, {});
    assert.deepEqual(counts, {
        '/api/dashboard/widgets/tasks': 1,
        '/api/dashboard/widgets/weather': 1
    });

    await harness.api.refreshWidget('tasks');
    assert.equal(
        harness.requests.filter(url => url === '/api/dashboard/widgets/tasks').length,
        2,
        'manual refresh updates compatibility and board containers through one shared request'
    );
    harness.dom.window.close();
});
