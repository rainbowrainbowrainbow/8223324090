'use strict';

// «Мої віджети» drawer (D-37, П-1 = A, D-32, П-8): request budget, session cache, keyboard, the
// #bookingPanel rule and the «Змінити» editor, checked on three different CRM pages.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, requestInterceptor } = require('jsdom');
const { DASHBOARD_WIDGET_SCRIPTS } = require('./helpers/dashboard-widget-scripts');

const ROOT = path.resolve(__dirname, '..');
const PANEL_SOURCE = fs.readFileSync(path.join(ROOT, 'js', 'crm-day-panel.js'), 'utf8');
const ORIGIN = 'https://crm.test';

// Serves repo files to dynamically inserted <script>/<link> tags and records every static load.
function repoResources(log) {
    return {
        interceptors: [
            requestInterceptor(request => {
                const { pathname } = new URL(request.url);
                log.push(pathname);
                const file = path.join(ROOT, pathname.replace(/^\/+/, ''));
                const body = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
                const type = pathname.endsWith('.css') ? 'text/css' : 'application/javascript';
                return new Response(body, { headers: { 'Content-Type': type } });
            })
        ]
    };
}

const WIDGET_PAYLOADS = {
    my_focus: { tasks: [{ id: 7, title: 'Підготувати залу', status: 'todo', focus_rank: 1 }], selectedCount: 1, actionableCount: 1 },
    team_tasks: { stats: { todo: 1, in_progress: 0, overdue: 0 }, tasks: [] },
    nearest_event: {},
    weather: { temperature: 3, description: 'Хмарно' },
    currency: { usd: 41.2 },
    funnel: {}
};

// The fifth one checks the limit of four.
const PANEL_WIDGETS = ['my_focus', 'team_tasks', 'nearest_event', 'weather', 'currency'];
const DASHBOARD_WIDGETS = ['funnel', 'currency', 'my_focus'];

function configPayload(overrides = {}) {
    const registry = Object.keys(WIDGET_PAYLOADS).map(type => ({ type, title: `Віджет ${type}`, available: true }));
    registry.find(entry => entry.type === 'my_focus').title = 'Мої задачі';
    return {
        success: true,
        config: {
            widgets: DASHBOARD_WIDGETS,
            layout: overrides.panelWidgets === null ? {} : { panelWidgets: overrides.panelWidgets || PANEL_WIDGETS },
            ...(overrides.serverRevision === null ? {} : { serverRevision: overrides.serverRevision || 'rev-1' })
        },
        isDefault: overrides.isDefault === true,
        panelRoleDefaults: { _default: ['weather'], manager: ['my_focus', 'funnel', 'unknown_widget'], animator: ['nearest_event'] },
        widgetCatalog: { registry, roleDefaults: { _default: ['my_focus', 'weather'] }, defaults: ['my_focus'], retired: [] },
        widgetAccess: overrides.widgetAccess || Object.keys(WIDGET_PAYLOADS)
    };
}

function pageHtml(page) {
    const bookingPanel = page.timeline ? '<aside id="bookingPanel" class="booking-panel hidden"></aside>' : '';
    return `<!DOCTYPE html><html><head></head><body data-page-group="crm" data-crm-page="${page.crmPage}">
        <main id="mainApp"><button id="pageButton">Кнопка сторінки</button></main>${bookingPanel}</body></html>`;
}

function jsonResponse(status, body) {
    return { ok: status < 400, status, json: async () => body };
}

function saveConfig(body) {
    const layout = body.layout.panelWidgets ? { panelWidgets: body.layout.panelWidgets } : {};
    return jsonResponse(200, { success: true, config: { widgets: DASHBOARD_WIDGETS, layout, serverRevision: 'rev-2' } });
}

async function createPage(page, options = {}) {
    const staticLoads = [];
    const dom = new JSDOM(pageHtml(page), {
        url: `${ORIGIN}${page.path}`,
        runScripts: 'dangerously',
        resources: repoResources(staticLoads),
        pretendToBeVisual: true
    });
    const win = dom.window;
    const apiCalls = [];
    win.localStorage.setItem('pzp_token', 'test-token');
    win.localStorage.setItem('pzp_auth_session_generation', options.generation || 'gen-1');
    if (options.session) {
        Object.entries(options.session).forEach(([key, value]) => win.sessionStorage.setItem(key, value));
    }
    win.AppState = { currentUser: { id: options.userId || 11, username: 'qa_user', role: 'manager' } };
    win.getUserRole = () => 'manager';
    win.showNotification = () => {};
    win.fetch = async (url, init = {}) => {
        const href = String(url);
        apiCalls.push({ url: href, method: init.method || 'GET', body: init.body || null });
        if (href === '/api/dashboard/config' && init.method === 'PUT') {
            return (options.onSave || saveConfig)(JSON.parse(init.body));
        }
        if (href === '/api/dashboard/config') {
            return { ok: true, status: 200, json: async () => configPayload(options.config) };
        }
        const widgetMatch = href.match(/^\/api\/dashboard\/widgets\/([a-z_]+)/);
        if (widgetMatch) {
            return { ok: true, status: 200, json: async () => ({ success: true, data: WIDGET_PAYLOADS[widgetMatch[1]] || {} }) };
        }
        const statusMatch = href.match(/^\/api\/tasks\/(\d+)\/status$/);
        if (statusMatch) {
            return { ok: true, status: 200, json: async () => ({ success: true, task: { id: Number(statusMatch[1]), status: 'done' } }) };
        }
        return { ok: false, status: 404, json: async () => ({ success: false }) };
    };
    win.eval(PANEL_SOURCE);
    const mounted = win.CrmDayPanel.init();
    return { dom, win, doc: win.document, apiCalls, staticLoads, mounted };
}

async function settle(win, predicate, label) {
    for (let i = 0; i < 200; i += 1) {
        if (predicate()) return;
        await new Promise(resolve => win.setTimeout(resolve, 5));
    }
    assert.fail(`timed out waiting for ${label}`);
}

function widgetBodies(doc) {
    return [...doc.querySelectorAll('[data-crm-day-widget-body]')];
}

async function openAndSettle(ctx) {
    ctx.doc.querySelector('.crm-day-panel__tab').click();
    await settle(ctx.win, () => {
        const bodies = widgetBodies(ctx.doc);
        return bodies.length > 0 && bodies.every(body => !body.querySelector('.widget-state-loading'));
    }, 'panel widgets');
}

function snapshotSession(win) {
    const out = {};
    for (let i = 0; i < win.sessionStorage.length; i += 1) {
        const key = win.sessionStorage.key(i);
        out[key] = win.sessionStorage.getItem(key);
    }
    return out;
}

const PAGES = [
    { name: 'tasks', path: '/tasks', crmPage: 'tasks' },
    { name: 'timeline', path: '/', crmPage: 'timeline', timeline: true },
    { name: 'leads', path: '/leads', crmPage: 'leads' }
];

for (const page of PAGES) {
    test(`D-37 ${page.name}: closed panel makes no API request and loads no widget code`, async () => {
        const ctx = await createPage(page);
        assert.equal(ctx.mounted, true);
        const tab = ctx.doc.querySelector('.crm-day-panel__tab');
        assert.ok(tab, 'edge tab is rendered');
        assert.equal(tab.getAttribute('aria-expanded'), 'false');
        assert.equal(ctx.doc.getElementById('crmDayPanelDrawer').hidden, true);
        // Events that make an open panel refresh must not wake a closed one.
        ctx.win.dispatchEvent(new ctx.win.CustomEvent('crm:tasks-updated', { detail: { source: 'tasks_page' } }));
        ctx.win.dispatchEvent(new ctx.win.CustomEvent('crmBusinessContextChanged'));
        await new Promise(resolve => ctx.win.setTimeout(resolve, 30));
        assert.deepEqual(ctx.apiCalls, []);
        assert.equal(ctx.staticLoads.some(item => item.includes('dashboard-widgets')), false, 'no widget script or style while closed');
        assert.equal(ctx.win.DashboardWidgets, undefined);
        ctx.dom.window.close();
    });

    test(`D-37 ${page.name}: first open = config + one request per shown widget, cache on reopen and navigation`, async () => {
        const ctx = await createPage(page);
        await openAndSettle(ctx);
        const urls = ctx.apiCalls.map(call => call.url);
        assert.deepEqual(urls, [
            '/api/dashboard/config',
            '/api/dashboard/widgets/my_focus',
            '/api/dashboard/widgets/team_tasks',
            '/api/dashboard/widgets/nearest_event',
            '/api/dashboard/widgets/weather'
        ], 'first four widgets of the saved panel set, each once');
        assert.equal(new Set(urls).size, urls.length, 'no duplicate request');
        assert.deepEqual(widgetBodies(ctx.doc).map(body => body.dataset.crmDayWidgetBody), ['my_focus', 'team_tasks', 'nearest_event', 'weather']);
        widgetBodies(ctx.doc).forEach(body => {
            assert.ok(body.classList.contains('live-compact'), 'compact density');
            assert.equal(body.querySelector('.widget-state-error, .widget-state-denied'), null, `${body.dataset.crmDayWidgetBody} rendered without an error state`);
        });
        assert.match(ctx.doc.querySelector('[data-crm-day-widget-body="my_focus"]').textContent, /Підготувати залу/);
        assert.ok(ctx.doc.querySelector('.crm-day-panel__primary[href="/dashboard"]'), '«Відкрити дашборд»');
        assert.ok(ctx.doc.querySelector('.crm-day-panel__secondary[href="/profile#myday"]'), 'link to profile «Мій день» (П-8)');
        for (const file of DASHBOARD_WIDGET_SCRIPTS) {
            assert.ok(ctx.staticLoads.includes(`/${file}`), `${file} loaded on first open`);
        }
        assert.ok(ctx.staticLoads.includes('/css/dashboard-widgets-primitives.css'));

        // Close and reopen on the same page: the shared data layer keeps the payloads (TTL).
        ctx.win.CrmDayPanel.close();
        await openAndSettle(ctx);
        assert.equal(ctx.apiCalls.length, 5, 'reopen within the TTL makes no request');

        // Navigation: the next page in the same tab reuses the session cache.
        const session = snapshotSession(ctx.win);
        ctx.dom.window.close();
        const next = await createPage(PAGES.find(item => item.name !== page.name), { session });
        await openAndSettle(next);
        assert.deepEqual(next.apiCalls, [], 'next page within 90 s opens from the session cache');
        next.dom.window.close();
    });
}

test('D-37: the session cache is keyed by user, business and session generation and expires after 90 s', async () => {
    const first = await createPage(PAGES[0]);
    await openAndSettle(first);
    const session = snapshotSession(first.win);
    first.dom.window.close();

    const otherUser = await createPage(PAGES[2], { session, userId: 99 });
    await openAndSettle(otherUser);
    assert.equal(otherUser.apiCalls.length, 5, 'another user never sees cached data');
    otherUser.dom.window.close();

    const newSession = await createPage(PAGES[2], { session, generation: 'gen-2' });
    await openAndSettle(newSession);
    assert.equal(newSession.apiCalls.length, 5, 'a new auth session refetches');
    newSession.dom.window.close();

    const stale = JSON.parse(session.eg_crm_day_panel_v2);
    stale.config.fetchedAt -= 91 * 1000;
    Object.values(stale.widgets).forEach(entry => { entry.fetchedAt -= 91 * 1000; });
    const expired = await createPage(PAGES[2], { session: { eg_crm_day_panel_v2: JSON.stringify(stale) } });
    await openAndSettle(expired);
    assert.equal(expired.apiCalls.length, 5, 'entries older than 90 s are refetched');
    expired.dom.window.close();
});

test('D-37: Esc closes the drawer and returns focus to the edge tab', async () => {
    const ctx = await createPage(PAGES[0]);
    const tab = ctx.doc.querySelector('.crm-day-panel__tab');
    tab.focus();
    await openAndSettle(ctx);
    const drawer = ctx.doc.getElementById('crmDayPanelDrawer');
    assert.equal(drawer.hidden, false);
    assert.equal(drawer.getAttribute('role'), 'dialog');
    assert.equal(tab.getAttribute('aria-expanded'), 'true');
    assert.ok(drawer.contains(ctx.doc.activeElement), 'focus moves into the drawer');
    ctx.doc.dispatchEvent(new ctx.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(drawer.hidden, true);
    assert.equal(tab.getAttribute('aria-expanded'), 'false');
    assert.equal(ctx.doc.activeElement, tab, 'focus returns to the tab');

    await openAndSettle(ctx);
    ctx.doc.querySelector('.crm-day-panel__close').click();
    assert.equal(drawer.hidden, true);
    assert.equal(ctx.doc.activeElement, tab);
    ctx.dom.window.close();
});

test('D-37: never on top of the timeline #bookingPanel', async () => {
    const ctx = await createPage(PAGES[1]);
    const host = ctx.doc.getElementById('crmDayPanel');
    const bookingPanel = ctx.doc.getElementById('bookingPanel');
    await openAndSettle(ctx);
    assert.equal(ctx.win.CrmDayPanel.isOpen(), true);
    bookingPanel.classList.remove('hidden');
    await new Promise(resolve => ctx.win.setTimeout(resolve, 0));
    assert.equal(ctx.win.CrmDayPanel.isOpen(), false, 'opening a booking closes the drawer');
    assert.ok(host.classList.contains('is-suppressed'), 'the tab hides while the booking panel is open');
    ctx.win.CrmDayPanel.open();
    assert.equal(ctx.win.CrmDayPanel.isOpen(), false, 'the drawer cannot open over a booking');
    bookingPanel.classList.add('hidden');
    await new Promise(resolve => ctx.win.setTimeout(resolve, 0));
    assert.equal(host.classList.contains('is-suppressed'), false);
    ctx.dom.window.close();
});

test('D-37: hidden on /dashboard (no tab, no script work)', async () => {
    const ctx = await createPage({ path: '/dashboard', crmPage: 'dashboard' });
    assert.equal(ctx.mounted, false);
    assert.equal(ctx.doc.getElementById('crmDayPanel'), null);
    assert.deepEqual(ctx.apiCalls, []);
    ctx.dom.window.close();
});

test('D-37: no edge tab over chat/omni composers or on the profile «Мій день»', async () => {
    for (const path of ['/chat', '/chat-settings', '/chat-settings.html', '/omni', '/profile', '/profile.html']) {
        const ctx = await createPage({ path, crmPage: path.replace(/^\/|\.html$/g, '') });
        assert.equal(ctx.mounted, false, path);
        assert.equal(ctx.doc.getElementById('crmDayPanel'), null, path);
        assert.deepEqual(ctx.apiCalls, [], path);
        ctx.dom.window.close();
    }
    const ctx = await createPage(PAGES[0]);
    const tab = ctx.doc.querySelector('.crm-day-panel__tab');
    assert.equal(tab.getAttribute('aria-label'), 'Панель «Мої віджети»', 'name differs from the profile «Мій день» tab');
    ctx.dom.window.close();
});

test('D-32/П-8: «Виконати» uses the my_focus endpoint; focus and snooze stay in profile «Мій день»', async () => {
    const ctx = await createPage(PAGES[0]);
    await openAndSettle(ctx);
    const before = ctx.apiCalls.length;
    const complete = ctx.doc.querySelector('[data-crm-day-widget-body="my_focus"] [data-dashboard-task-action="complete"]');
    assert.ok(complete, 'complete button is rendered');
    assert.match(complete.getAttribute('onclick'), /^CrmDayPanelActions\.completeFocusTask\(7,/);
    const snooze = ctx.doc.querySelector('[data-crm-day-widget-body="my_focus"] [data-dashboard-task-action="snooze"]');
    assert.match(snooze.getAttribute('onclick'), /^CrmDayPanelActions\.snoozeDashboardTask/);

    let updated = null;
    ctx.win.addEventListener('crm:tasks-updated', event => { updated = event.detail; });
    await ctx.win.CrmDayPanelActions.completeFocusTask(7, complete, null);
    const patch = ctx.apiCalls[before];
    assert.equal(patch.url, '/api/tasks/7/status');
    assert.equal(patch.method, 'PATCH');
    assert.deepEqual(JSON.parse(patch.body), { status: 'done', sourceSurface: 'manager_queue_task_execution_v2' });
    assert.equal(updated?.source, 'crm_day_panel');
    const refetched = ctx.apiCalls.slice(before + 1).map(call => call.url);
    assert.deepEqual(refetched.sort(), ['/api/dashboard/widgets/my_focus', '/api/dashboard/widgets/nearest_event', '/api/dashboard/widgets/team_tasks'],
        'only task-related widgets reload, each once');
    ctx.dom.window.close();

    const css = fs.readFileSync(path.join(ROOT, 'css', 'crm-day-panel.css'), 'utf8');
    assert.match(css, /\[data-dashboard-task-action="focus"\],\s*\.crm-day-panel \[data-dashboard-task-action="snooze"\] \{ display: none; \}/);
    assert.equal((PANEL_SOURCE.match(/method: '/g) || []).length, 2, 'two mutations only: the task status PATCH and the panel set PUT');
    assert.doesNotMatch(PANEL_SOURCE, /\/(focus|snooze)`|\/api\/[a-z-]*timer/i, 'no focus/snooze/timer endpoint in the panel');
});

const shownWidgets = ctx => widgetBodies(ctx.doc).map(body => body.dataset.crmDayWidgetBody);
const editorRows = (ctx, checked) => [...ctx.doc.querySelectorAll(`[data-crm-day-panel-switch][aria-checked="${checked}"]`)].map(item => item.dataset.type);
const press = (ctx, selector) => {
    const element = ctx.doc.querySelector(selector);
    assert.ok(element, selector);
    assert.equal(element.disabled, false, `${selector} is enabled`);
    element.click();
};
const savedBodies = ctx => ctx.apiCalls.filter(call => call.method === 'PUT').map(call => JSON.parse(call.body));

test('card 41: a person without an own set sees the set of the role, not the dashboard widgets', async () => {
    const ctx = await createPage(PAGES[2], { config: { panelWidgets: null } });
    await openAndSettle(ctx);
    assert.deepEqual(shownWidgets(ctx), ['my_focus', 'funnel'], 'unknown widgets are skipped');
    assert.equal(ctx.doc.querySelector('.crm-day-panel__tab-label').textContent, 'Мої віджети');
    assert.equal(ctx.doc.getElementById('crmDayPanelTitle').textContent, 'Мої віджети');
    ctx.dom.window.close();
});

test('card 41: «Змінити» turns widgets on and off, reorders them and saves only the panel set', async () => {
    const ctx = await createPage(PAGES[0]);
    await openAndSettle(ctx);
    press(ctx, '[data-crm-day-panel-edit]');
    assert.deepEqual(editorRows(ctx, true), ['my_focus', 'team_tasks', 'nearest_event', 'weather']);
    assert.deepEqual(editorRows(ctx, false), ['currency', 'funnel']);
    assert.match(ctx.doc.querySelector('.crm-day-panel__date').textContent, /4 з 4/);
    assert.equal(ctx.doc.activeElement.dataset.type, 'my_focus', 'the keyboard moves to the first switch');
    ctx.doc.querySelectorAll('[data-crm-day-panel-switch][aria-checked="false"]').forEach(item => {
        assert.equal(item.disabled, true, 'a fifth widget cannot be added');
    });

    press(ctx, '[data-crm-day-panel-switch][data-type="team_tasks"]');
    assert.equal(ctx.doc.activeElement.dataset.type, 'team_tasks', 'focus follows the widget to the other list');
    press(ctx, '[data-crm-day-panel-switch][data-type="funnel"]');
    press(ctx, '[data-crm-day-panel-move="up"][data-type="funnel"]');
    assert.equal(ctx.doc.activeElement.dataset.crmDayPanelMove, 'up', 'focus stays on the arrow');
    assert.deepEqual(editorRows(ctx, true), ['my_focus', 'nearest_event', 'funnel', 'weather']);
    assert.equal(ctx.doc.querySelector('[data-crm-day-panel-move="up"][data-type="my_focus"]').disabled, true);
    assert.equal(ctx.doc.querySelector('[data-crm-day-panel-move="down"][data-type="weather"]').disabled, true);
    assert.deepEqual(savedBodies(ctx), [], 'nothing is saved before «Готово»');

    ctx.doc.querySelector('.crm-day-panel__content').scrollTop = 300;
    press(ctx, '[data-crm-day-panel-done]');
    await settle(ctx.win, () => shownWidgets(ctx).includes('funnel'), 'the saved set');
    assert.equal(ctx.doc.querySelector('.crm-day-panel__content').scrollTop, 0, 'the widgets are shown from the top');
    assert.deepEqual(savedBodies(ctx), [{ baseRevision: 'rev-1', layout: { panelWidgets: ['my_focus', 'nearest_event', 'funnel', 'weather'] } }]);
    assert.deepEqual(shownWidgets(ctx), ['my_focus', 'nearest_event', 'funnel', 'weather']);

    // The next page of the same tab opens with the new set from the session cache.
    const session = snapshotSession(ctx.win);
    ctx.dom.window.close();
    const next = await createPage(PAGES[2], { session });
    await openAndSettle(next);
    assert.deepEqual(shownWidgets(next), ['my_focus', 'nearest_event', 'funnel', 'weather']);
    assert.equal(next.apiCalls.some(call => call.url === '/api/dashboard/config'), false);
    next.dom.window.close();
});

test('card 41: «Повернути набір моєї ролі» saves null and is disabled while the role set is shown', async () => {
    const ctx = await createPage(PAGES[0]);
    await openAndSettle(ctx);
    press(ctx, '[data-crm-day-panel-edit]');
    press(ctx, '[data-crm-day-panel-restore]');
    assert.deepEqual(editorRows(ctx, true), ['my_focus', 'funnel']);
    assert.equal(ctx.doc.querySelector('[data-crm-day-panel-restore]').disabled, true);
    press(ctx, '[data-crm-day-panel-done]');
    await settle(ctx.win, () => shownWidgets(ctx).length === 2, 'the role set');
    assert.deepEqual(savedBodies(ctx)[0].layout, { panelWidgets: null });
    ctx.dom.window.close();
});

test('card 41: every widget can be turned off; the empty panel still offers «Змінити»', async () => {
    const ctx = await createPage(PAGES[0], { config: { panelWidgets: ['weather'] } });
    await openAndSettle(ctx);
    press(ctx, '[data-crm-day-panel-edit]');
    press(ctx, '[data-crm-day-panel-switch][data-type="weather"]');
    press(ctx, '[data-crm-day-panel-done]');
    await settle(ctx.win, () => /У панелі немає віджетів/.test(ctx.doc.querySelector('.crm-day-panel__content').textContent), 'the empty state');
    assert.deepEqual(savedBodies(ctx)[0].layout, { panelWidgets: [] });
    assert.equal(ctx.doc.querySelector('[data-crm-day-panel-edit]').hidden, false);
    ctx.dom.window.close();
});

test('card 41: a dashboard saved in another tab does not lose the panel set (one repeat on the current revision)', async () => {
    let attempts = 0;
    const ctx = await createPage(PAGES[0], {
        onSave: body => {
            attempts += 1;
            return attempts === 1 ? jsonResponse(409, { success: false, conflict: true, currentRevision: 'rev-7' }) : saveConfig(body);
        }
    });
    await openAndSettle(ctx);
    press(ctx, '[data-crm-day-panel-edit]');
    press(ctx, '[data-crm-day-panel-switch][data-type="weather"]');
    press(ctx, '[data-crm-day-panel-done]');
    await settle(ctx.win, () => shownWidgets(ctx).length === 3, 'the saved set');
    assert.deepEqual(savedBodies(ctx).map(body => body.baseRevision), ['rev-1', 'rev-7']);
    ctx.dom.window.close();
});

test('card 41: a failed save keeps the editor open with the changes; Esc drops them and returns to the widgets', async () => {
    const ctx = await createPage(PAGES[0], { onSave: () => jsonResponse(500, { success: false, error: 'db' }) });
    ctx.win.console.warn = () => {};
    await openAndSettle(ctx);
    press(ctx, '[data-crm-day-panel-edit]');
    press(ctx, '[data-crm-day-panel-switch][data-type="weather"]');
    press(ctx, '[data-crm-day-panel-done]');
    await settle(ctx.win, () => ctx.doc.querySelector('.crm-day-panel__error'), 'the error');
    assert.deepEqual(editorRows(ctx, true), ['my_focus', 'team_tasks', 'nearest_event']);
    ctx.doc.dispatchEvent(new ctx.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle(ctx.win, () => shownWidgets(ctx).length === 4, 'the widgets');
    assert.equal(ctx.win.CrmDayPanel.isOpen(), true, 'the first Esc closes only the editor');
    assert.equal(ctx.doc.activeElement, ctx.doc.querySelector('[data-crm-day-panel-edit]'));
    assert.equal(savedBodies(ctx).length, 1);
    ctx.dom.window.close();
});

test('card 41: closing the panel with ✕ keeps the changes', async () => {
    const ctx = await createPage(PAGES[0]);
    await openAndSettle(ctx);
    press(ctx, '[data-crm-day-panel-edit]');
    press(ctx, '[data-crm-day-panel-switch][data-type="weather"]');
    press(ctx, '.crm-day-panel__close');
    await settle(ctx.win, () => savedBodies(ctx).length === 1, 'the save');
    assert.deepEqual(savedBodies(ctx)[0].layout.panelWidgets, ['my_focus', 'team_tasks', 'nearest_event']);
    ctx.dom.window.close();
});

test('card 41: a role preview shows the set of the previewed role without «Змінити»', async () => {
    const ctx = await createPage(PAGES[0]);
    ctx.win.RolePreview = { getPreviewRole: () => 'animator' };
    ctx.win.getUserRole = () => 'animator';
    await openAndSettle(ctx);
    assert.deepEqual(shownWidgets(ctx), ['nearest_event']);
    assert.equal(ctx.doc.querySelector('[data-crm-day-panel-edit]').hidden, true);
    ctx.dom.window.close();
});

test('card 41: the phone menu opens the panel with CrmDayPanel.open() and gets the focus back', async () => {
    const ctx = await createPage(PAGES[0]);
    const menuRow = ctx.doc.getElementById('pageButton');
    menuRow.focus();
    assert.equal(ctx.win.CrmDayPanel.open(), true);
    await settle(ctx.win, () => shownWidgets(ctx).length === 4, 'the widgets');
    ctx.doc.dispatchEvent(new ctx.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(ctx.doc.activeElement, menuRow);
    ctx.dom.window.close();

    // Pages without the edge tab get the drawer alone; the dashboard has the widgets itself.
    const profile = await createPage({ path: '/profile', crmPage: 'profile' });
    assert.equal(profile.mounted, false);
    assert.equal(profile.win.CrmDayPanel.open(), true);
    assert.ok(profile.doc.getElementById('crmDayPanel').classList.contains('is-tabless'));
    profile.dom.window.close();
    const dashboard = await createPage({ path: '/dashboard', crmPage: 'dashboard' });
    assert.equal(dashboard.win.CrmDayPanel.open(), false);
    dashboard.dom.window.close();
});

test('card 41: the edge tab is a 20 px strip, 120 px high', () => {
    const css = fs.readFileSync(path.join(ROOT, 'css', 'crm-day-panel.css'), 'utf8');
    const tab = css.match(/\n\.crm-day-panel__tab \{[^}]*\}/)[0];
    assert.match(tab, /\n\s+width: 20px;/);
    assert.match(tab, /\n\s+height: 120px;/);
    assert.match(css, /\.crm-day-panel\.is-tabless \.crm-day-panel__tab,/);
});

test('D-37: one mount hook in js/auth.js, the widget script list mirrors dashboard.html', () => {
    const auth = fs.readFileSync(path.join(ROOT, 'js', 'auth.js'), 'utf8');
    assert.match(auth, /function initCrmDayPanel\(\)/);
    assert.match(auth, /initCrmPresenceBeacon\(\);\s*initCrmDayPanel\(\);/);
    assert.equal((auth.match(/initCrmDayPanel\(\);/g) || []).length, 1, 'mounted from one place');
    const block = auth.slice(auth.indexOf('function initCrmDayPanel()'), auth.indexOf('function showAuthenticatedPageShell'));
    assert.doesNotMatch(block, /role|redirect|logout|clearAuth/i, 'the hook has no session or role logic');

    const win = new JSDOM('<!DOCTYPE html><body></body>', { url: `${ORIGIN}/tasks`, runScripts: 'outside-only' }).window;
    win.eval(PANEL_SOURCE);
    assert.deepEqual([...win.CrmDayPanel.WIDGET_SCRIPTS], [...DASHBOARD_WIDGET_SCRIPTS]);
    assert.equal(win.CrmDayPanel.MAX_WIDGETS, 4);
    assert.equal(win.CrmDayPanel.CACHE_TTL_MS, 90 * 1000);
    win.close();
});
