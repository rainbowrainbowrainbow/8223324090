'use strict';

// «Мої віджети» side panel (month card 41): role sets in config/roles.js and `layout.panelWidgets`
// of the dashboard config.

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { DEFAULT_WIDGETS, DEFAULT_PANEL_WIDGETS } = require('../config/roles');
const { ROLE_HIERARCHY } = require('../services/accountAccessPolicy');
const { canAccessDashboardWidget } = require('../services/dashboardWidgetAccess');
const dashboardSignals = require('../services/dashboardSignals');

const MODULES = ['../db', '../middleware/auth', '../services/websocket', '../routes/dashboard'];

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

// One in-memory dashboard_configs row behind the real router.
async function startApp(t, user = { id: 20, username: 'manager-user', name: 'manager user', role: 'manager' }) {
    const cached = MODULES.map(modulePath => {
        const id = require.resolve(modulePath);
        return [id, require.cache[id]];
    });
    const store = { row: null, revision: 0 };
    const save = params => {
        store.revision += 1;
        store.row = {
            layout: JSON.parse(params[1]),
            widgets: JSON.parse(params[2]),
            theme: params[3],
            updated_at: `2026-12-24T10:00:0${store.revision}.000Z`,
            server_revision: `2026-12-24T10:00:0${store.revision}.000Z`
        };
        return { rows: [store.row], rowCount: 1 };
    };
    const query = async (sql, params = []) => {
        const text = String(sql).replace(/\s+/g, ' ').trim();
        if (/^SELECT layout, widgets, theme, updated_at/i.test(text)) return { rows: store.row ? [store.row] : [] };
        if (/^(UPDATE|INSERT INTO) dashboard_configs/i.test(text)) return save(params);
        throw new Error(`Unexpected query: ${text}`);
    };
    installMock('../db', { pool: { query }, query });
    installMock('../services/websocket', { getOnlineUserIds: () => new Set() });
    installMock('../middleware/auth', {
        authenticateToken: (req, res, next) => { req.user = user; next(); },
        canUseAction: () => true,
        ROLE_LEVEL: Object.fromEntries(ROLE_HIERARCHY.map((role, index) => [role, index]))
    });
    delete require.cache[require.resolve('../routes/dashboard')];
    const app = express();
    app.use(express.json());
    app.use('/api/dashboard', require('../routes/dashboard'));
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        for (const [id, entry] of cached) {
            if (entry) require.cache[id] = entry;
            else delete require.cache[id];
        }
    });
    const url = `http://127.0.0.1:${server.address().port}/api/dashboard/config`;
    return {
        store,
        get: async () => (await fetch(url)).json(),
        put: async body => {
            const response = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            return { status: response.status, body: await response.json() };
        }
    };
}

test('every role has a panel set of up to four widgets it may open', () => {
    assert.deepEqual(Object.keys(DEFAULT_PANEL_WIDGETS).sort(), Object.keys(DEFAULT_WIDGETS).sort());
    for (const role of ROLE_HIERARCHY) assert.ok(DEFAULT_PANEL_WIDGETS[role], `${role} has a set`);
    for (const [role, types] of Object.entries(DEFAULT_PANEL_WIDGETS)) {
        assert.ok(types.length >= 1 && types.length <= 4, `${role}: ${types.length} widgets`);
        assert.equal(new Set(types).size, types.length, `${role}: no repeats`);
        assert.equal(types[0], 'my_focus', `${role}: «Мої задачі» goes first`);
        assert.equal(types.includes('tasks'), false, `${role}: the second task list is not a default`);
        for (const type of types) {
            assert.equal(dashboardSignals.isRetiredDashboardWidget(type), false, `${role}: ${type} is active`);
            if (role !== '_default') assert.equal(canAccessDashboardWidget({ id: 1, role }, type), true, `${role} may open ${type}`);
        }
    }
});

test('GET /config gives the panel sets of the roles; without a saved set there is no panelWidgets', async t => {
    const app = await startApp(t);
    const result = await app.get();
    assert.equal(result.isDefault, true);
    assert.deepEqual(result.panelRoleDefaults, JSON.parse(JSON.stringify(DEFAULT_PANEL_WIDGETS)));
    assert.equal(result.config.layout?.panelWidgets, undefined);
});

test('a panel set saved first keeps the dashboard on the set of the role', async t => {
    const app = await startApp(t);
    const before = await app.get();
    const saved = await app.put({ baseRevision: null, layout: { panelWidgets: ['weather', 'my_focus'] } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.config.layout.panelWidgets, ['weather', 'my_focus']);

    const after = await app.get();
    assert.equal(after.isDefault, true);
    assert.deepEqual(after.config.widgets, before.widgetCatalog.defaults);
    assert.deepEqual(after.config.layout.panelWidgets, ['weather', 'my_focus']);

    // The dashboard page saves its own widgets: the row becomes personal, the panel set stays.
    const dashboard = await app.put({ baseRevision: after.config.serverRevision, widgets: ['currency'], layout: { style: 'command' } });
    assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
    const own = await app.get();
    assert.notEqual(own.isDefault, true);
    assert.deepEqual(own.config.widgets, ['currency']);
    assert.deepEqual(own.config.layout.panelWidgets, ['weather', 'my_focus']);
    assert.equal(own.config.layout.widgetsFollowRole, undefined);
});

test('the server keeps at most four known, permitted widgets; null returns the set of the role', async t => {
    const app = await startApp(t, { id: 21, username: 'cook-user', name: 'cook user', role: 'cook' });
    const put = async panelWidgets => {
        const current = await app.get();
        const saved = await app.put({ baseRevision: current.config?.serverRevision || null, layout: { panelWidgets } });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        return (await app.get()).config.layout.panelWidgets;
    };
    assert.equal(canAccessDashboardWidget({ id: 21, role: 'cook' }, 'finance_today'), false);
    assert.deepEqual(
        await put(['finance_today', 'nope', 7, 'my_focus', 'my_focus', 'my_schedule', 'nearest_event', 'announcements', 'weather']),
        ['my_focus', 'my_schedule', 'nearest_event', 'announcements']
    );
    assert.deepEqual(await put([]), [], 'an empty panel is a valid choice');
    assert.equal(await put(null), undefined);
});

test('a stale revision is rejected with the current one, so the panel can repeat its save', async t => {
    const app = await startApp(t);
    await app.put({ baseRevision: null, layout: { panelWidgets: ['weather'] } });
    const stale = await app.put({ baseRevision: '2026-12-01T00:00:00.000Z', layout: { panelWidgets: ['currency'] } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.conflict, true);
    assert.equal(stale.body.currentRevision, app.store.row.server_revision);
});
