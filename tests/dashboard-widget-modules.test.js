'use strict';

// Contract of the extracted dashboard widget layer (D-36) and the server-owned catalog (D-18).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const {
    DASHBOARD_WIDGET_SCRIPTS,
    evalDashboardWidgetScripts
} = require('./helpers/dashboard-widget-scripts');

const ROOT = path.join(__dirname, '..');

function createWindow({ fetchImpl, role = 'manager' } = {}) {
    const dom = new JSDOM('<!doctype html><body><div id="w"></div></body>', {
        url: 'https://crm.test/dashboard',
        runScripts: 'outside-only'
    });
    const win = dom.window;
    win.AppState = { currentUser: { id: 7, role } };
    win.getRealUserRole = user => user.role;
    win.getUserRole = () => win.AppState.currentUser.role;
    win.resolveCapability = () => ({ allowed: true, source: 'role' });
    win.fetch = fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: {} }) }));
    return win;
}

const CATALOG = {
    registry: [
        { type: 'quick_stats', title: 'Показники', defaultSize: 'wide', available: true },
        { type: 'alerts', title: 'Сигнали', defaultSize: 'standard', available: true },
        { type: 'weather', title: 'Погода', defaultSize: 'standard', available: false },
        { type: 'currency', title: 'Курс', retired: true }
    ],
    roleDefaults: { manager: ['quick_stats', 'alerts', 'weather', 'currency'], animator: ['alerts'] },
    defaults: ['alerts', 'quick_stats'],
    retired: ['currency']
};

test('dashboard.html loads the widget modules in helper order, before the page module', () => {
    const html = fs.readFileSync(path.join(ROOT, 'dashboard.html'), 'utf8');
    const positions = DASHBOARD_WIDGET_SCRIPTS.map(src => html.indexOf(`<script src="${src}?v=`));
    positions.forEach((position, index) => assert.ok(position > 0, `${DASHBOARD_WIDGET_SCRIPTS[index]} is loaded`));
    assert.deepEqual([...positions].sort((a, b) => a - b), positions);
    assert.ok(positions.at(-1) < html.indexOf('<script src="js/dashboard-page.js?v='));
});

test('the widget layer adds exactly one global: window.DashboardWidgets', () => {
    const win = createWindow();
    const before = new Set(Object.keys(win));
    evalDashboardWidgetScripts(win);
    const added = Object.keys(win).filter(key => !before.has(key));
    assert.deepEqual(added, ['DashboardWidgets']);
    const DW = win.DashboardWidgets;
    ['registry', 'access', 'util', 'data', 'tasks', 'people', 'bookings', 'signals', 'money', 'ambient']
        .forEach(name => assert.equal(typeof DW[name], 'object', `DW.${name}`));
});

test('registry reads titles, sizes, availability and role defaults from the server catalog', () => {
    const win = createWindow();
    evalDashboardWidgetScripts(win);
    const { registry } = win.DashboardWidgets;
    assert.equal(registry.hasCatalog(), false);
    assert.equal(registry.isAvailable('weather'), true, 'without a catalog the server stays authoritative');

    registry.setCatalog(CATALOG);
    assert.equal(registry.title('quick_stats'), 'Показники');
    assert.equal(registry.defaultSize('quick_stats'), 'wide');
    assert.equal(registry.isKnown('currency'), false, 'retired types are unknown');
    assert.equal(registry.isAvailable('weather'), false, 'server availability is respected');
    assert.equal(registry.isAvailable('alerts'), true);
    assert.deepEqual(JSON.parse(JSON.stringify(registry.roleDefaults('manager'))), ['quick_stats', 'alerts', 'weather']);
    assert.deepEqual(JSON.parse(JSON.stringify(registry.defaults())), ['alerts', 'quick_stats']);
});

test('registry follows server widget rights and resolves capabilities during a role preview (AC-24)', () => {
    const win = createWindow();
    evalDashboardWidgetScripts(win);
    const { registry } = win.DashboardWidgets;
    assert.equal(registry.isAvailable('quick_stats'), true, 'without a client capability map the server decides');
    // The dashboard page registers its DASHBOARD_WIDGET_CAPABILITIES mirror of services/dashboardWidgetAccess.js.
    const { DASHBOARD_WIDGET_CAPABILITIES } = require('../services/dashboardWidgetAccess');
    registry.setCapabilities(DASHBOARD_WIDGET_CAPABILITIES);
    assert.equal(registry.capability('quick_stats'), 'dashboard.widget.operations_overview');
    assert.equal(registry.capability('alerts'), null);
    assert.equal(registry.capability('not_a_widget'), undefined);

    registry.setWidgetAccess(['alerts', 'tasks']);
    assert.equal(registry.isAvailable('alerts'), true);
    assert.equal(registry.isAvailable('quick_stats'), false, 'the server answer removes widgets without the right');
    registry.setWidgetAccess(null);
    assert.equal(registry.isAvailable('quick_stats'), true);

    registry.setCatalog(CATALOG);
    const asked = [];
    win.RolePreview = { getPreviewRole: () => 'animator' };
    win.resolveCapability = (_user, key, options) => {
        asked.push([key, options.type, options.previewRole]);
        return { allowed: !options.previewRole };
    };
    assert.equal(registry.isAvailable('quick_stats'), false, 'the previewed role lacks the capability');
    assert.equal(registry.isAvailable('alerts'), true, 'public widgets stay open');
    assert.deepEqual(JSON.parse(JSON.stringify(asked.at(-1))), ['dashboard.widget.operations_overview', 'action', 'animator']);
});

test('render applies the density contract and the actions prefix', () => {
    const win = createWindow();
    evalDashboardWidgetScripts(win);
    const { registry } = win.DashboardWidgets;
    const container = win.document.getElementById('w');
    const seen = [];
    registry.register('probe_widget', (el, data, options) => {
        seen.push(options);
        el.textContent = data.text;
    });

    registry.render('probe_widget', container, { text: 'ok' }, { density: 'compact', actions: 'DayDrawer' });
    assert.equal(container.textContent, 'ok');
    assert.ok(container.classList.contains('live-compact'));
    assert.equal(seen[0].density, 'compact');
    assert.equal(seen[0].actions, 'DayDrawer');

    registry.render('probe_widget', container, { text: 'ok' }, { density: 'bogus' });
    assert.equal(seen[1].density, 'full');
    assert.equal(seen[1].actions, 'DashboardPage');

    registry.render('missing_widget', container, {});
    assert.match(container.innerHTML, /Невідомий віджет/);
});

test('loadWidget dedupes concurrent loads, caches within TTL and refetches on force', async () => {
    const calls = [];
    const win = createWindow({
        fetchImpl: async url => {
            calls.push(String(url));
            return { ok: true, status: 200, json: async () => ({ success: true, data: { n: calls.length } }) };
        }
    });
    evalDashboardWidgetScripts(win);
    const { data } = win.DashboardWidgets;

    const [first, second] = await Promise.all([data.loadWidget('alerts'), data.loadWidget('alerts')]);
    assert.equal(calls.length, 1, 'concurrent loads share one request');
    assert.equal(first.success, true);
    assert.equal(second.success, true);
    assert.equal(calls[0], '/api/dashboard/widgets/alerts');

    const cached = await data.loadWidget('alerts');
    assert.equal(cached.cached, true);
    assert.equal(calls.length, 1);

    const forced = await data.loadWidget('alerts', { force: true });
    assert.equal(forced.success, true);
    assert.equal(calls.length, 2);
    assert.equal(data.get('alerts').n, 2);

    assert.deepEqual(JSON.parse(JSON.stringify(await data.loadWidget('not_a_widget'))), { skipped: true });
    assert.equal(calls.length, 2);
});

test('loadWidget reports denied and error states without touching the DOM', async () => {
    let status = 403;
    const win = createWindow({
        fetchImpl: async () => ({ ok: status < 400, status, json: async () => ({ success: true, data: {} }) })
    });
    evalDashboardWidgetScripts(win);
    const { data } = win.DashboardWidgets;
    const container = win.document.getElementById('w');

    assert.equal((await data.loadWidget('alerts')).denied, true);
    assert.equal(data.getMeta('alerts').error, 'Джерело недоступне з поточними правами');
    status = 500;
    assert.equal((await data.loadWidget('alerts', { force: true })).error, 'HTTP 500');
    assert.equal(container.innerHTML, '');
});
