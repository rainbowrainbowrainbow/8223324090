'use strict';

// "Черга видачі": the creator reads the queue; only the manager moves a serving (owner's decision of 2026-12-24).

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const db = require('../db');
const { ROLE_HIERARCHY } = require('../config/permissionRegistry');
const { resolveCapability } = require('../services/accountAccessPolicy');

const allowedRoles = (key, type) => ROLE_HIERARCHY.filter((role) => resolveCapability({ role }, key, { type }).allowed);

const BOOKING = {
    id: 'BK-1', room: 'Рок', version: 'v1',
    extra_data: { bookingPackage: { menuPositions: [{ id: 'm1', title: 'Піца', quantity: 1, servingTime: '13:15' }] } }
};

async function call(t, role, path, options) {
    const queries = [];
    t.mock.method(db.pool, 'query', async (sql) => { queries.push(sql); return { rows: [BOOKING] }; });
    t.mock.method(db.pool, 'connect', async () => { throw new Error('no write is expected'); });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 1, role, businessContexts: ['event_genix'] }; next(); });
    app.use('/api/kitchen-queue', require('../routes/kitchen-queue'));
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/kitchen-queue${path}businessContext=event_genix`, options);
        return { status: response.status, data: await response.json(), queries };
    } finally { await new Promise((resolve) => server.close(resolve)); }
}

test('only the creator joins the roles that open the queue', () => {
    assert.deepEqual(allowedRoles('/kitchen-queue', 'page').sort(), ['cook', 'creator', 'head_chef', 'manager']);
    assert.deepEqual(allowedRoles('kitchen.queue.reschedule', 'action'), ['manager']);
});

test('the creator sees servings without booking identifiers and without the editor', async (t) => {
    const { status, data } = await call(t, 'creator', '?date=2027-06-20&');
    assert.equal(status, 200);
    assert.equal(data.canEdit, false);
    assert.equal(data.servings.length, 1);
    assert.equal(data.servings[0].time, '13:15');
    assert.ok(!('bookingId' in data.servings[0]) && !('version' in data.servings[0]));
});

test('the creator cannot move a serving; the director still has no queue', async (t) => {
    const patch = await call(t, 'creator', '/BK-1?', {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ from: '13:15', to: '13:45', version: 'v1' })
    });
    assert.equal(patch.status, 403);
    assert.deepEqual(patch.queries, []);
    const director = await call(t, 'director', '?date=2027-06-20&');
    assert.equal(director.status, 403);
    assert.deepEqual(director.queries, []);
});
