'use strict';

// Dashboard D-02 = B (presence by real interaction) and D-03 (active business only).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const presence = require('../services/presence');

const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-12T10:00:00Z');

function installMock(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}

function clearModules(paths) {
    paths.forEach(modulePath => {
        try { delete require.cache[require.resolve(modulePath)]; } catch {}
    });
}

function listen(app) {
    return new Promise(resolve => {
        const server = app.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
    });
}

function legacyActor(overrides = {}) {
    return { id: 1, role: 'manager', businessMembershipAccess: { configured: false, membershipEnabled: false }, ...overrides };
}

test.beforeEach(() => presence.resetPresenceForTest());

test('online window: an interaction counts for exactly five minutes', () => {
    presence.recordInteraction(7, { now: T0 });
    assert.equal(presence.isOnline(7, { now: T0 + 5 * MIN }), true);
    assert.equal(presence.isOnline(7, { now: T0 + 5 * MIN + 1 }), false);
    assert.deepEqual(presence.onlineUserIds({ now: T0 + 4 * MIN }), [7]);
    assert.deepEqual(presence.onlineUserIds({ now: T0 + 6 * MIN }), []);
});

test('online ids are newest first and ignore invalid user ids', () => {
    presence.recordInteraction(1, { now: T0 });
    presence.recordInteraction(2, { now: T0 + MIN });
    assert.equal(presence.recordInteraction('abc', { now: T0 }).accepted, false);
    assert.equal(presence.recordInteraction(0, { now: T0 }).accepted, false);
    assert.deepEqual(presence.onlineUserIds({ now: T0 + 2 * MIN }), [2, 1]);
});

test('last_seen_at is persisted at most once per minute per user', () => {
    assert.equal(presence.recordInteraction(3, { now: T0 }).persist, true);
    assert.equal(presence.recordInteraction(3, { now: T0 + 30 * 1000 }).persist, false);
    assert.equal(presence.recordInteraction(3, { now: T0 + 59 * 1000 }).persist, false);
    assert.equal(presence.recordInteraction(3, { now: T0 + MIN }).persist, true);
    assert.equal(presence.recordInteraction(4, { now: T0 + MIN }).persist, true, 'throttle is per user');
});

test('a late ping never moves the last interaction backwards', () => {
    presence.recordInteraction(5, { now: T0 + 2 * MIN });
    presence.recordInteraction(5, { now: T0 });
    assert.equal(presence.getLastInteractionAt(5), new Date(T0 + 2 * MIN).toISOString());
});

test('listOnline filters online users by membership of the active business (D-03)', async () => {
    presence.recordInteraction(10, { now: T0 });
    presence.recordInteraction(11, { now: T0 });
    const queries = [];
    const db = {
        query: async (sql, params) => {
            queries.push({ sql, params });
            return { rows: [{ id: 11 }] };
        }
    };
    const actor = legacyActor({ role: 'creator' });
    const online = await presence.listOnline({ db, actor, businessScope: { activeContext: 'dar' }, now: T0 + MIN });
    assert.deepEqual(online.map(item => item.userId), [11]);
    assert.match(queries[0].sql, /u\.id = ANY\(\$1::int\[\]\)/);
    assert.match(queries[0].sql, /= ANY\(COALESCE\(u\.business_contexts/);
    assert.deepEqual(queries[0].params, [[10, 11], 'dar']);
});

test('listOnline uses business memberships when the business is membership-driven', async () => {
    presence.recordInteraction(12, { now: T0 });
    const queries = [];
    const db = { query: async (sql, params) => { queries.push({ sql, params }); return { rows: [{ id: 12 }] }; } };
    const actor = {
        id: 1,
        role: 'manager',
        businessMembershipAccess: { configured: true, membershipEnabled: true },
        activeBusinessMembership: { businessContext: 'event_genix', businessId: 4, organizationId: 9 }
    };
    await presence.listOnline({ db, actor, businessScope: { activeContext: 'event_genix' }, now: T0 });
    assert.match(queries[0].sql, /FROM business_memberships candidate_bm/);
    assert.deepEqual(queries[0].params, [[12], 4, 9]);
});

test('listOnline denies everything for an invalid membership and skips SQL when nobody is online', async () => {
    let calls = 0;
    const db = { query: async () => { calls += 1; return { rows: [] }; } };
    assert.deepEqual(await presence.listOnline({ db, actor: legacyActor(), now: T0 }), []);
    assert.equal(calls, 0);
    presence.recordInteraction(13, { now: T0 });
    const queries = [];
    const denyDb = { query: async (sql, params) => { queries.push(sql); return { rows: [] }; } };
    await presence.listOnline({ db: denyDb, actor: legacyActor({ businessMembershipAccess: { invalid: true } }), now: T0 });
    assert.match(queries[0], /AND FALSE/);
});

const ROUTE_MODULES = ['../db', '../middleware/auth', '../routes/presence'];

async function withPresenceApp(fn, { user = { id: 21, role: 'animator' } } = {}) {
    clearModules(ROUTE_MODULES);
    const writes = [];
    installMock('../db', { pool: { query: async (sql, params) => { writes.push({ sql, params }); return { rows: [] }; } } });
    installMock('../middleware/auth', {
        authenticateToken: (req, res, next) => { req.user = user; next(); }
    });
    const app = express();
    app.use(express.json());
    app.use('/api/presence', require('../routes/presence'));
    const { server, baseUrl } = await listen(app);
    try {
        await fn(baseUrl, writes);
    } finally {
        await new Promise(resolve => server.close(resolve));
        clearModules(ROUTE_MODULES);
    }
}

test('POST /api/presence/ping records an interaction and writes last_seen_at once per minute', async () => {
    await withPresenceApp(async (baseUrl, writes) => {
        const first = await fetch(`${baseUrl}/api/presence/ping`, { method: 'POST' });
        const body = await first.json();
        assert.equal(first.status, 200);
        assert.equal(body.success, true);
        assert.equal(body.nextPingAfterMs, 60 * 1000);
        assert.equal(first.headers.get('cache-control'), 'no-store');
        await fetch(`${baseUrl}/api/presence/ping`, { method: 'POST' });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(presence.isOnline(21), true);
        assert.equal(writes.length, 1);
        assert.match(writes[0].sql, /UPDATE users SET last_seen_at = NOW\(\) WHERE id = \$1/);
        assert.deepEqual(writes[0].params, [21]);
    });
});

test('GET requests to the presence router do not count as interactions', async () => {
    await withPresenceApp(async baseUrl => {
        const res = await fetch(`${baseUrl}/api/presence/ping`);
        assert.equal(res.status, 404);
        assert.equal(presence.isOnline(21), false);
    });
});

const DASHBOARD_MODULES = ['../db', '../middleware/auth', '../services/workQueue', '../routes/dashboard'];

test('polling dashboard widgets never makes anyone online; team_online only shows pinged members', async () => {
    clearModules(DASHBOARD_MODULES);
    const queries = [];
    const fakePool = {
        query: async (sql, params = []) => {
            const text = String(sql).replace(/\s+/g, ' ');
            queries.push({ text, params });
            if (/SELECT u\.id FROM users u WHERE u\.id = ANY/.test(text)) return { rows: params[0].map(id => ({ id })) };
            if (/FROM users u/.test(text)) {
                return { rows: params[0].map(id => ({ id, username: `user${id}`, name: `User ${id}`, role: 'admin', user_last_seen_at: null, online_total: params[0].length })) };
            }
            throw new Error(`Unexpected query: ${text}`);
        }
    };
    installMock('../db', { pool: fakePool, query: fakePool.query.bind(fakePool) });
    const ROLE_LEVEL = Object.fromEntries(require('../services/accountAccessPolicy').ROLE_HIERARCHY.map((role, index) => [role, index]));
    installMock('../middleware/auth', {
        authenticateToken: (req, res, next) => {
            req.user = { id: 30, username: 'creator', name: 'Creator', role: 'creator' };
            next();
        },
        canUseAction: () => true,
        ROLE_LEVEL
    });
    const app = express();
    app.use(express.json());
    app.use('/api/dashboard', require('../routes/dashboard'));
    const { server, baseUrl } = await listen(app);
    try {
        for (let i = 0; i < 3; i += 1) {
            const res = await fetch(`${baseUrl}/api/dashboard/widgets/team_online`);
            const body = await res.json();
            assert.equal(res.status, 200, JSON.stringify(body));
            assert.equal(body.data.meta.onlineCount, 0);
            assert.equal(body.data.meta.onlineSource, 'presence_interactions');
            assert.equal(body.data.meta.refreshAfterMs, 60 * 1000);
        }
        assert.equal(queries.length, 0, 'nobody online: no user query at all');

        presence.recordInteraction(41);
        const res = await fetch(`${baseUrl}/api/dashboard/widgets/team_online`);
        const body = await res.json();
        assert.equal(body.data.meta.onlineCount, 1);
        assert.equal(body.data.users[0].id, 41);
        assert.equal(body.data.users[0].isOnline, true);
        assert.equal(body.data.users[0].recentlyActive, false);
        assert.ok(queries.every(query => !/last_activity_at/.test(query.text)), 'request-time activity is not presence');
        assert.ok(queries.some(query => /business_contexts/.test(query.text)), 'team list is scoped to the active business');
    } finally {
        await new Promise(resolve => server.close(resolve));
        clearModules(DASHBOARD_MODULES);
    }
});

test('dashboard no longer exposes the dead /today aggregate (D-33) or the websocket online map', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'dashboard.js'), 'utf8');
    assert.doesNotMatch(source, /router\.get\('\/today'/);
    assert.doesNotMatch(source, /getOnlineUserIds/);
});

test('the beacon is loaded once on authenticated pages and pings only on real interactions', () => {
    const auth = fs.readFileSync(path.join(__dirname, '..', 'js', 'auth.js'), 'utf8');
    assert.match(auth, /function initCrmPresenceBeacon\(\)/);
    assert.match(auth, /initCrmAssistantRail\(\);\s*initCrmPresenceBeacon\(\);/);
    const beacon = fs.readFileSync(path.join(__dirname, '..', 'js', 'presence-beacon.js'), 'utf8');
    assert.match(beacon, /'pointerdown'/);
    assert.match(beacon, /'keydown'/);
    assert.match(beacon, /'visibilitychange'/);
    assert.doesNotMatch(beacon, /setInterval/, 'no background polling ping');
});
