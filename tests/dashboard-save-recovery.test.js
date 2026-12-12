'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { runDashboardWidgetScripts } = require('./helpers/dashboard-widget-scripts');

const ROOT = path.resolve(__dirname, '..');
const DASHBOARD_SOURCE = fs.readFileSync(path.join(ROOT, 'js', 'dashboard-page.js'), 'utf8');

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
}

function response(payload = {}, options = {}) {
    return {
        ok: options.ok !== false,
        status: options.status || 200,
        json: async () => payload
    };
}

async function flushAsyncTurns(count = 8) {
    for (let index = 0; index < count; index += 1) await Promise.resolve();
}

function legacyBoardState(label) {
    return {
        schemaVersion: 2,
        viewport: { x: 0, y: 0, zoom: 1 },
        items: [{ id: `note-${label}`, type: 'note', text: label, content: label, x: 120, y: 120, width: 200, height: 120 }],
        drawings: [],
        connectors: [],
        activeTool: 'select',
        preferences: { futureFlag: 'kept' }
    };
}

function defaultConfig(label = 'server', widgets = ['tasks']) {
    return {
        widgets,
        layout: { widgetSizes: { tasks: 'wide' }, boardState: legacyBoardState(label), boardMeta: { version: 2, lastSavedAt: '2026-09-12T00:00:00.000Z' } },
        theme: 'default',
        serverRevision: `revision-${label}`,
        mode: 'workspace',
        presentationMode: 'mixed-scene',
        sceneOptions: { writingLane: true, controlledChaos: true },
        boardState: legacyBoardState(label)
    };
}

function injectDashboardTestHooks(source) {
    const marker = '    return {\r\n        init,';
    const normalizedMarker = '    return {\n        init,';
    const hook = `    window.__dashboardSaveTest = {
        setConfig(config) {
            applyDashboardConfig(config);
        },
        getConfig() {
            return deepClone(_config);
        },
        getServerRevision() {
            return _dashboardServerRevision;
        },
        setWidgets(widgets) {
            _config.widgets = [...widgets];
        },
        loadConfig,
        saveDashboardConfig,
        bindSession() {
            setDashboardSessionKey();
        },
        getConfigWritable() {
            return _dashboardConfigWritable;
        }
    };

`;
    if (source.includes(marker)) return source.replace(marker, hook + marker);
    assert.ok(source.includes(normalizedMarker), 'DashboardPage return marker not found');
    return source.replace(normalizedMarker, hook + normalizedMarker);
}

function createHarness(options = {}) {
    const dom = new JSDOM(`<!doctype html><html><body>
        <div id="dashboardGrid"></div>
    </body></html>`, {
        url: 'http://localhost/dashboard',
        runScripts: 'outside-only',
        pretendToBeVisual: true
    });
    const user = options.user || { id: 77, username: 'dashboard.user', name: 'Dashboard User', role: 'manager' };
    const store = dom.window.localStorage;
    store.setItem('pzp_token', 'token-1');
    store.setItem('pzp_auth_session_generation', 'generation-1');
    store.setItem('pzp_current_user', JSON.stringify(user));
    dom.window.console = {
        ...console,
        error: () => {},
        warn: () => {}
    };

    const fetchCalls = [];
    dom.window.AppState = { currentUser: user };
    dom.window.getUserRole = () => 'manager';
    dom.window.hasMinRole = role => role === 'manager';
    dom.window.canAccessPage = () => true;
    dom.window.resolveCapability = () => ({ allowed: false });
    dom.window.CrmBusinessContext = {
        current: () => 'event_genix',
        scope: () => ({ mode: 'single', activeContext: 'event_genix', selectedContexts: ['event_genix'] }),
        apiUrl: url => url
    };
    dom.window.captureApiAuthSessionSnapshot = () => ({ generation: store.getItem('pzp_auth_session_generation'), userId: user.id });
    dom.window.isApiAuthSessionSnapshotCurrent = snapshot => snapshot?.generation === store.getItem('pzp_auth_session_generation');
    dom.window.showNotification = () => {};
    dom.window.confirmModal = async () => options.confirmResult !== false;
    dom.window.fetch = async (url, init = {}) => {
        fetchCalls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null });
        if (options.fetch) return options.fetch(url, init, fetchCalls);
        return response({ success: true, config: defaultConfig('server') });
    };
    dom.window.setTimeout = () => 0;
    dom.window.clearTimeout = () => {};

    const nativeAddEventListener = dom.window.document.addEventListener.bind(dom.window.document);
    dom.window.document.addEventListener = (type, listener, listenerOptions) => {
        if (type === 'DOMContentLoaded') return;
        nativeAddEventListener(type, listener, listenerOptions);
    };

    runDashboardWidgetScripts(dom.getInternalVMContext());
    vm.runInContext(injectDashboardTestHooks(DASHBOARD_SOURCE), dom.getInternalVMContext(), {
        filename: 'js/dashboard-page.js'
    });

    return {
        dom,
        fetchCalls,
        testApi: dom.window.__dashboardSaveTest,
        DashboardPage: vm.runInContext('DashboardPage', dom.getInternalVMContext())
    };
}

function currentConfig(api) {
    // Copy into this realm: the dashboard runs inside a JSDOM VM context.
    return JSON.parse(JSON.stringify(api.getConfig()));
}

function widgetSave(api, widgets, layout = {}) {
    return api.saveDashboardConfig({ widgets, layout, widgetsOnly: true });
}

test('stale dashboard save response does not overwrite newer local widget edits', async () => {
    const firstPut = deferred();
    const payloads = [];
    const harness = createHarness({
        fetch: async (_url, init) => {
            const payload = JSON.parse(init.body);
            payloads.push(payload);
            if (payloads.length === 1) await firstPut.promise;
            return response({ success: true, config: { ...payload, serverRevision: `revision-${payloads.length}` } });
        }
    });
    const api = harness.testApi;
    api.bindSession();
    api.setConfig(defaultConfig('initial'));

    const firstSave = widgetSave(api, ['tasks', 'weather']);
    await flushAsyncTurns();
    api.setWidgets(['weather']);
    const secondSave = widgetSave(api, ['weather']);

    firstPut.resolve();
    const firstResult = await firstSave;
    assert.equal(firstResult.staleLocalChanges, true);
    assert.equal(firstResult.appliedConfig, false);
    assert.deepEqual(currentConfig(api).widgets, ['weather'], 'older response must not restore the earlier widget list');

    const secondResult = await secondSave;
    assert.equal(secondResult.success, true);
    assert.equal(secondResult.appliedConfig, true);
    assert.deepEqual(currentConfig(api).widgets, ['weather']);
    assert.equal(api.getServerRevision(), 'revision-2');
});

test('dashboard config saves are serialized instead of concurrent PUT requests', async () => {
    const firstPut = deferred();
    let putCount = 0;
    const harness = createHarness({
        fetch: async (_url, init) => {
            putCount += 1;
            const payload = JSON.parse(init.body);
            if (putCount === 1) await firstPut.promise;
            return response({ success: true, config: payload });
        }
    });
    const api = harness.testApi;
    api.bindSession();
    api.setConfig(defaultConfig('initial'));

    const firstSave = widgetSave(api, ['tasks']);
    await flushAsyncTurns();
    assert.equal(putCount, 1);

    const secondSave = widgetSave(api, ['tasks', 'weather']);
    await flushAsyncTurns();
    assert.equal(putCount, 1, 'second PUT started before first PUT completed');

    firstPut.resolve();
    await firstSave;
    await flushAsyncTurns();
    assert.equal(putCount, 2);
    await secondSave;
});

test('failed initial config load blocks default-state writes until retry succeeds', async () => {
    let putCount = 0;
    let configAvailable = false;
    const harness = createHarness({
        fetch: async (_url, init = {}) => {
            if (init.method === 'PUT') {
                putCount += 1;
                return response({ success: true, config: JSON.parse(init.body) });
            }
            return configAvailable
                ? response({ success: true, config: defaultConfig('server') })
                : response({ success: false, error: 'config unavailable' });
        }
    });
    const api = harness.testApi;

    await api.loadConfig();
    assert.equal(api.getConfigWritable(), false);
    assert.match(harness.dom.window.document.getElementById('dashboardGrid').textContent, /Повторити/);

    const result = await widgetSave(api, ['weather']);
    assert.equal(result.success, false);
    assert.equal(result.blockedWrite, true);
    assert.equal(putCount, 0);

    configAvailable = true;
    await api.loadConfig();
    assert.equal(api.getConfigWritable(), true);
    const retried = await widgetSave(api, ['weather']);
    assert.equal(retried.success, true);
    assert.equal(putCount, 1);
});

test('failed save keeps the local config and does not adopt a server revision', async () => {
    const harness = createHarness({
        fetch: async () => response({ success: false, error: 'temporary write failure' }, { ok: false, status: 500 })
    });
    const api = harness.testApi;
    api.bindSession();
    api.setConfig(defaultConfig('initial'));
    api.setWidgets(['tasks', 'weather']);

    const result = await widgetSave(api, ['tasks', 'weather']);

    assert.equal(result.success, false);
    assert.deepEqual(currentConfig(api).widgets, ['tasks', 'weather']);
    assert.equal(api.getServerRevision(), 'revision-initial');
});

test('successful dashboard save sends base revision and adopts returned server revision', async () => {
    let capturedPayload = null;
    const harness = createHarness({
        fetch: async (_url, init) => {
            capturedPayload = JSON.parse(init.body);
            return response({ success: true, config: { ...defaultConfig('initial'), ...capturedPayload, serverRevision: 'revision-after-save' } });
        }
    });
    const api = harness.testApi;
    api.bindSession();
    api.setConfig(defaultConfig('initial'));

    const result = await widgetSave(api, ['tasks', 'weather'], { widgetSizes: { weather: 'standard' } });

    assert.equal(result.success, true);
    assert.equal(capturedPayload.baseRevision, 'revision-initial');
    assert.deepEqual(capturedPayload.widgets, ['tasks', 'weather']);
    assert.equal(capturedPayload.layout.presentationMode, 'flat-grid');
    assert.equal(capturedPayload.layout.widgetGridVersion, 1);
    assert.deepEqual(capturedPayload.layout.widgetSizes, { weather: 'standard' });
    assert.equal(api.getServerRevision(), 'revision-after-save');
});

test('widget saves never send legacy board state and the loaded board state round-trips untouched', async () => {
    let capturedPayload = null;
    const serverConfig = defaultConfig('legacy');
    const harness = createHarness({
        fetch: async (_url, init = {}) => {
            if (init.method === 'PUT') {
                capturedPayload = JSON.parse(init.body);
                return response({ success: true, config: { ...serverConfig, widgets: capturedPayload.widgets, serverRevision: 'revision-next' } });
            }
            return response({ success: true, config: serverConfig });
        }
    });
    const api = harness.testApi;

    await api.loadConfig();
    assert.deepEqual(currentConfig(api).boardState, legacyBoardState('legacy'));
    assert.deepEqual(currentConfig(api).layout.boardState, legacyBoardState('legacy'));

    await widgetSave(api, ['weather']);

    assert.equal(Object.prototype.hasOwnProperty.call(capturedPayload, 'boardState'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(capturedPayload.layout, 'boardState'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(capturedPayload.layout, 'boardMeta'), false);
    assert.deepEqual(currentConfig(api).layout.boardState, legacyBoardState('legacy'));
    assert.deepEqual(currentConfig(api).boardState.preferences, { futureFlag: 'kept' });
});

test('two-tab server revision conflict keeps local config instead of silently overwriting', async () => {
    let capturedPayload = null;
    const harness = createHarness({
        fetch: async (_url, init) => {
            capturedPayload = JSON.parse(init.body);
            return response({
                success: false,
                conflict: true,
                conflictType: 'dashboard_config_revision',
                currentRevision: 'revision-other-tab',
                currentConfig: defaultConfig('other-tab', ['weather']),
                error: 'Dashboard config was changed in another tab.'
            }, { ok: false, status: 409 });
        }
    });
    const api = harness.testApi;
    api.bindSession();
    api.setConfig(defaultConfig('initial'));
    api.setWidgets(['tasks', 'currency']);

    const result = await widgetSave(api, ['tasks', 'currency']);

    assert.equal(capturedPayload.baseRevision, 'revision-initial');
    assert.equal(result.success, false);
    assert.equal(result.conflict, true);
    assert.equal(result.appliedConfig, false);
    assert.deepEqual(currentConfig(api).widgets, ['tasks', 'currency']);
    assert.equal(api.getServerRevision(), 'revision-initial');
});

test('queued save is not sent after account and session change', async () => {
    const firstPut = deferred();
    let putCount = 0;
    const harness = createHarness({
        fetch: async (_url, init) => {
            putCount += 1;
            const payload = JSON.parse(init.body);
            if (putCount === 1) await firstPut.promise;
            return response({ success: true, config: payload });
        }
    });
    const api = harness.testApi;
    api.bindSession();
    api.setConfig(defaultConfig('initial'));

    const firstSave = widgetSave(api, ['tasks']);
    await flushAsyncTurns();
    assert.equal(putCount, 1);

    const queuedSave = widgetSave(api, ['tasks', 'weather']);
    harness.dom.window.AppState.currentUser = { id: 88, username: 'other.user', name: 'Other User', role: 'manager' };
    harness.dom.window.localStorage.setItem('pzp_token', 'token-2');
    harness.dom.window.localStorage.setItem('pzp_auth_session_generation', 'generation-2');

    firstPut.resolve();
    await firstSave.catch(() => {});
    const queuedResult = await queuedSave;

    assert.equal(putCount, 1, 'queued old-account PUT was sent after session changed');
    assert.equal(queuedResult.success, false);
    assert.equal(queuedResult.staleSession, true);
});
