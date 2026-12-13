const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');

function read(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function readCssWithImports(relPath, seen = new Set()) {
    const normalized = relPath.replace(/\\/g, '/');
    if (seen.has(normalized)) return '';
    seen.add(normalized);

    const css = read(normalized);
    const dir = path.posix.dirname(normalized);
    const imports = [];
    const importPattern = /@import\s+(?:url\()?["']?([^"')]+\.css(?:\?[^"')]+)?)["']?\)?\s*;?/g;
    let match;

    while ((match = importPattern.exec(css)) !== null) {
        const rawRef = match[1].split('?')[0].replace(/^\/+/, '');
        const imported = rawRef.startsWith('css/')
            ? rawRef
            : path.posix.normalize(path.posix.join(dir, rawRef));
        imports.push(readCssWithImports(imported, seen));
    }

    return [css, ...imports].filter(Boolean).join('\n');
}

function loadDashboardHarness() {
    let pageJs = read('js/dashboard-page.js');
    pageJs = pageJs.replace(
        /    return \{\r?\n        init,/,
        '    window.__dashboardInternals = { normalizeDashboardConfig, normalizeDashboardWidgets, canUseWidgetForRole, getRecommendedDashboardWidgets, renderQuickStats, loadWidgetData, WIDGET_DEFS };\n\n    return {\n        init,'
    );
    assert.ok(pageJs.includes('window.__dashboardInternals'), 'dashboard internals hook was not installed');
    const dom = new JSDOM('<!doctype html><main><div id="dashboardGrid"></div></main>', {
        url: 'http://localhost/dashboard',
        runScripts: 'outside-only',
        pretendToBeVisual: true
    });
    dom.window.AppState = { currentUser: { id: 1, role: 'creator', name: 'Creator' } };
    dom.window.getUserRole = () => 'creator';
    dom.window.hasMinRole = () => true;
    dom.window.fetch = async () => ({ ok: true, json: async () => ({}) });
    dom.window.setTimeout = () => 0;
    dom.window.clearTimeout = () => {};
    const addEventListener = dom.window.document.addEventListener.bind(dom.window.document);
    dom.window.document.addEventListener = (type, listener, options) => {
        if (type === 'DOMContentLoaded') return;
        addEventListener(type, listener, options);
    };
    vm.runInContext(pageJs, dom.getInternalVMContext());
    return {
        dom,
        internals: vm.runInContext('window.__dashboardInternals', dom.getInternalVMContext())
    };
}

function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

const RETIRED_WIDGETS = ['account_stats', 'catalogs', 'task_health', 'personal_tasker', 'operations', 'week_bookings', 'content_pipeline'];

test('dashboard opens with a widget workspace and no drawing canvas, catalog modal or promotional panels', () => {
    const html = read('dashboard.html');
    const dom = new JSDOM(html);
    const doc = dom.window.document;

    assert.ok(doc.getElementById('dashboardGrid'));
    assert.equal(doc.querySelector('#dashboardBoardCanvas, #dashboardBoardShell, #dashboardBoardToolbar, #boardEditControls, [data-board-tool], #workQueuePanel, #dashboardAssistantRail'), null);
    assert.equal(doc.querySelector('.dashboard-showcase-strip'), null);
    assert.equal(doc.getElementById('addCatalogModal'), null, 'catalog modal left the dashboard with the catalogs widget');
    assert.doesNotMatch(html, /js\/catalogs\.js/);
    assert.ok(doc.querySelector('[onclick="DashboardPage.openWidgetManager()"]'));
    dom.window.close();
});

test('dashboard stylesheet bundle imports only the live dashboard files', () => {
    const entry = read('css/dashboard.css');
    const imports = [...entry.matchAll(/@import url\("\.\/([^"]+)"\)/g)].map(match => match[1]);
    assert.deepEqual(imports, ['dashboard-shell.css', 'dashboard-widgets.css', 'dashboard-settings.css', 'dashboard-legacy.css']);
    for (const retired of ['dashboard-board.css', 'dashboard-work-queue.css', 'dashboard-scene.css']) {
        assert.equal(fs.existsSync(path.join(ROOT, 'css', retired)), false, `${retired} should be deleted`);
    }
    // dashboard-widgets.css still has old scene overrides; the widgets-ui stream owns that file.
    const cleaned = ['css/dashboard-shell.css', 'css/dashboard-settings.css', 'css/dashboard-legacy.css'].map(read).join('\n');
    assert.doesNotMatch(cleaned, /\.dashboard-board-shell|\.work-queue-panel|\.dashboard-scene\b|\.widget-devtools|\[data-board-tool|\.dashboard-showcase-strip/);
    assert.match(cleaned, /\.event-risk-card/, 'event-risk widget styles survived the work-queue file removal');
});

test('dashboard Android openability keeps guarded init, viewport, and pointer-capture fallbacks', () => {
    const pageJs = read('js/dashboard-page.js');
    const css = readCssWithImports('css/dashboard.css');

    assert.match(pageJs, /let _dashboardInitPromise = null/);
    assert.match(pageJs, /if \(_dashboardInitPromise\) return _dashboardInitPromise/);
    assert.match(pageJs, /function revealDashboardShell/);
    assert.match(pageJs, /function renderDashboardOpenFallback/);
    assert.match(pageJs, /function initDashboardViewportHeight/);
    assert.match(pageJs, /visualViewport\?\.addEventListener\?\.\('resize'/);
    assert.match(pageJs, /function captureBoardPointerSafely/);
    assert.doesNotMatch(pageJs, /setPointerCapture\?\.\(event\.pointerId\)/);
    assert.match(css, /--eg-viewport-height/);
});

test('dead board, work-queue, local assistant, dev-panel and onboarding code is gone from the page module', () => {
    const pageJs = read('js/dashboard-page.js');
    for (const removed of [
        /function renderBoard\b/, /function loadWorkQueue\b/, /function initTestPanel\b/, /function saveOnboarding\b/,
        /function setAssistantRailState\b/, /BOARD_PLANNING_ZONES/, /ROLE_DASHBOARD_SCENES/, /WRITING_ZONE_DEFS/,
        /DASHBOARD_RETIRED_WIDGETS/, /eg_dashboard_board_draft_/, /legacyCatalogWidgetGeneration/
    ]) {
        assert.doesNotMatch(pageJs, removed);
    }
    const exportsBlock = pageJs.slice(pageJs.lastIndexOf('    return {'));
    assert.doesNotMatch(exportsBlock, /Board|WorkQueue|Reply|Triage|AssistantRail|AssistantVoice|AssistantPrompt|demoAssistant|Onboarding|TestRole|TestUser|PersonalTasker/);
    assert.match(exportsBlock, /getAssistantContext/, 'global assistant rail still reads the dashboard context');
});

test('saved layouts with legacy board data and retired widgets load losslessly and skip unknown types', () => {
    const { dom, internals } = loadDashboardHarness();
    const boardState = {
        schemaVersion: 7,
        viewport: { x: '22', y: -12, zoom: '1.25' },
        items: [{ id: 'legacy-note', noteText: 'Legacy note body', x: 780, y: 80 }],
        connectors: [{ id: 'conn-orphan', from: { itemId: 'missing' }, to: { itemId: 'legacy-note' } }],
        preferences: { strokeWidth: 99, futureFlag: true }
    };
    const config = internals.normalizeDashboardConfig({
        widgets: ['my_focus', ...RETIRED_WIDGETS, 'not_a_widget', 'weather', 'my_focus'],
        layout: { boardState, widgetSizes: { my_focus: 'wide' }, futurePreferences: { density: 'comfortable' } },
        boardState,
        mode: 'board',
        server_revision: 'rev-1'
    });

    assert.deepEqual(plain(config.widgets), ['my_focus', 'weather']);
    assert.deepEqual(plain(config.layout.boardState), boardState, 'layout.boardState is a lossless pass-through');
    assert.deepEqual(plain(config.boardState), boardState);
    assert.deepEqual(plain(config.layout.futurePreferences), { density: 'comfortable' });
    assert.equal(config.serverRevision, 'rev-1');
    dom.window.close();
});

test('retired widgets are gone from the client registry and every recommended set', () => {
    const { dom, internals } = loadDashboardHarness();
    const registry = Object.keys(plain(internals.WIDGET_DEFS));
    for (const retired of RETIRED_WIDGETS) {
        assert.equal(registry.includes(retired), false, `${retired} must not be in WIDGET_DEFS`);
        assert.equal(internals.canUseWidgetForRole(retired, 'creator'), false);
    }
    assert.ok(registry.includes('announcements'), 'announcements stays registered for saved layouts until its rebuild');

    const pageJs = read('js/dashboard-page.js');
    const defaults = pageJs.slice(pageJs.indexOf('const DASHBOARD_TODAY_DEFAULT_WIDGETS'), pageJs.indexOf('const DASHBOARD_WIDGET_SIZES'));
    for (const retired of [...RETIRED_WIDGETS, 'announcements']) {
        assert.doesNotMatch(defaults, new RegExp(`'${retired}'`), `${retired} must not be in default or recommended sets`);
    }
    for (const role of ['creator', 'director', 'manager', 'admin', 'hr', 'art_director', 'animator']) {
        const recommended = plain(internals.getRecommendedDashboardWidgets(role));
        assert.equal(recommended.some(key => [...RETIRED_WIDGETS, 'announcements'].includes(key)), false, role);
    }
    dom.window.close();
});

test('dashboard layout partial saves preserve personal presentation and unknown layout fields', () => {
    const { normalizeDashboardConfig, buildPersistedDashboardConfig } = require(path.join(ROOT, 'routes/dashboard')).__boardTest;
    const original = {
        widgets: ['funnel', 'my_focus', 'nearest_event'],
        server_revision: '2026-09-14T12:00:00.000Z',
        layout: {
            presentationMode: 'flat-grid',
            widgetSizes: { my_focus: 'wide', funnel: 'compact', nearest_event: 'side' },
            mobileOrder: ['my_focus', 'nearest_event', 'funnel'],
            futurePreferences: { density: 'comfortable', userChoice: true }
        }
    };
    const normalized = normalizeDashboardConfig(original, 'creator');
    assert.deepEqual(normalized.layout.widgetSizes, { my_focus: 'wide', funnel: 'standard', nearest_event: 'standard' });
    assert.deepEqual(normalized.widgets, original.widgets, 'normalization must not recommend a replacement order');
    assert.equal(normalized.serverRevision, original.server_revision);

    const saved = buildPersistedDashboardConfig(original, {
        widgets: ['nearest_event', 'funnel', 'my_focus'],
        layout: { presentationMode: 'flat-grid', widgetGridVersion: 1 }
    }, 'creator');
    const reloaded = normalizeDashboardConfig({ ...saved, layout: JSON.stringify(saved.layout) }, 'creator');
    assert.deepEqual(reloaded.layout.futurePreferences, original.layout.futurePreferences);
    assert.deepEqual(reloaded.layout.widgetSizes, normalized.layout.widgetSizes);
    assert.deepEqual(reloaded.layout.mobileOrder, original.layout.mobileOrder);
    assert.deepEqual(reloaded.widgets, ['nearest_event', 'funnel', 'my_focus']);
    assert.deepEqual(original.layout.widgetSizes, { my_focus: 'wide', funnel: 'compact', nearest_event: 'side' }, 'save must not mutate the source object');
});

test('dashboard layout opt-in values normalize without populating absent preferences or resetting empty widgets', () => {
    const { normalizeDashboardConfig, buildPersistedDashboardConfig } = require(path.join(ROOT, 'routes/dashboard')).__boardTest;
    const existing = { widgets: ['my_focus'], layout: { unrelated: { keep: 1 } } };
    const unchanged = buildPersistedDashboardConfig(existing, { layout: { widgetGridVersion: 1 } }, 'creator');
    assert.equal(Object.hasOwn(unchanged.layout, 'widgetSizes'), false);
    assert.equal(Object.hasOwn(unchanged.layout, 'mobileOrder'), false);
    assert.deepEqual(unchanged.widgets, ['my_focus']);
    const saved = buildPersistedDashboardConfig(existing, {
        widgets: [],
        layout: {
            widgetSizes: { my_focus: 'full', funnel: 'wide', weather: 'standard', invalid: 'giant', '__bad': 'full', team_online: null },
            mobileOrder: ['my_focus', 'nearest_event', 'my_focus', null, '', '../bad']
        }
    }, 'creator');
    assert.deepEqual(saved.widgets, []);
    assert.deepEqual(saved.layout.widgetSizes, { my_focus: 'full', funnel: 'wide', weather: 'standard' });
    assert.deepEqual(saved.layout.mobileOrder, ['my_focus', 'nearest_event']);
    assert.deepEqual(saved.layout.unrelated, { keep: 1 });
    const cleared = buildPersistedDashboardConfig(saved, { layout: { widgetSizes: {}, mobileOrder: [] } }, 'creator');
    assert.deepEqual(cleared.layout.widgetSizes, {});
    assert.deepEqual(cleared.layout.mobileOrder, []);
    assert.deepEqual(normalizeDashboardConfig(cleared, 'creator').widgets, []);
});

test('dashboard config persistence path stays canonical Postgres, widget-only from the client, and excludes Supabase', () => {
    const routeJs = read('routes/dashboard.js');
    const pageJs = read('js/dashboard-page.js');
    const migration = read('db/migrations/038_dashboard_and_roles.sql');

    assert.match(routeJs, /const \{ pool \} = require\('\.\.\/db'\)/);
    assert.match(routeJs, /DASHBOARD_CONFIG_PERSISTENCE = Object\.freeze/);
    assert.match(routeJs, /source: 'postgres'/);
    assert.match(routeJs, /table: 'dashboard_configs'/);
    assert.match(routeJs, /boardStatePath: 'layout\.boardState'/);
    assert.match(migration, /CREATE TABLE IF NOT EXISTS dashboard_configs/);
    assert.match(pageJs, /fetch\('\/api\/dashboard\/config'/);
    assert.match(pageJs, /function buildDashboardConfigPayload/);
    const payloadBuilder = pageJs.slice(pageJs.indexOf('function buildDashboardConfigPayload'), pageJs.indexOf('function queueDashboardConfigSave'));
    assert.doesNotMatch(payloadBuilder, /boardState|boardMeta/, 'client never writes legacy board state; the server keeps it');
    assert.match(payloadBuilder, /widgetGridVersion: 1/);
    assert.match(pageJs, /queueDashboardConfigSave\(\{ payload, revision, context \}\)/);

    for (const source of [routeJs, pageJs]) {
        assert.doesNotMatch(source, /@supabase\/supabase-js/);
        assert.doesNotMatch(source, /require\(['"]\.\.\/db\/supabase['"]\)/);
        assert.doesNotMatch(source, /\bgetSupabase\b/);
        assert.doesNotMatch(source, /\bsupabase\b/i);
    }
});

test('dashboard revenue widgets require real capability and quick stats keep only operational counts', async () => {
    const { dom, internals } = loadDashboardHarness();
    let realAllowed = false;
    let previewAllowed = true;
    let previewRole = 'creator';
    let fetchCalls = 0;
    const decisions = [];

    dom.window.RolePreview = {
        getPreviewRole: () => previewRole,
        getEffectiveRole: () => previewRole || 'creator'
    };
    dom.window.resolveCapability = (_user, action, context = {}) => {
        decisions.push({ action, context: { ...context } });
        // Widget rights (AC-24) are granted here; the test is about the revenue right.
        if (action !== 'view_revenue') return { allowed: true };
        return { allowed: context.previewRole ? previewAllowed : realAllowed };
    };
    dom.window.fetch = async () => {
        fetchCalls += 1;
        return { ok: true, json: async () => ({ success: true, data: {} }) };
    };

    for (const widget of ['finance_today', 'reports_today', 'director_pnl']) {
        assert.equal(internals.canUseWidgetForRole(widget, 'creator'), false, `${widget} must respect the real deny`);
    }
    assert.ok(decisions.some(({ action, context }) => action === 'view_revenue' && context.previewRole === ''));
    assert.equal(internals.canUseWidgetForRole('quick_stats', 'creator'), true);

    const quickStats = dom.window.document.createElement('div');
    internals.renderQuickStats({ bookingsToday: 7, activeTasks: 3, revenueToday: 987654 }, quickStats);
    assert.deepEqual([...quickStats.querySelectorAll('.stat-value')].map(node => node.textContent), ['7', '3']);
    assert.doesNotMatch(quickStats.textContent, /987654|Виручка/);

    const deniedContainer = dom.window.document.createElement('div');
    deniedContainer.textContent = 'stale financial content';
    await internals.loadWidgetData('director_pnl', deniedContainer);
    assert.equal(fetchCalls, 0);
    assert.match(deniedContainer.textContent, /Недоступно для ролі/);
    assert.match(deniedContainer.textContent, /Фінансовий віджет недоступний/);

    realAllowed = true;
    previewAllowed = false;
    previewRole = 'manager';
    assert.equal(internals.canUseWidgetForRole('finance_today', 'creator'), false, 'preview may narrow real access');

    previewAllowed = true;
    previewRole = 'creator';
    assert.equal(internals.canUseWidgetForRole('director_pnl', 'creator'), true);

    delete dom.window.resolveCapability;
    assert.equal(internals.canUseWidgetForRole('director_pnl', 'creator'), false, 'missing canonical resolver must fail closed');
});
