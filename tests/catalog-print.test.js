'use strict';

// Print memory of the auto catalogs without a database: who may print, what the service refuses, how the job behaves.
// The whole story on real PostgreSQL: tests/integration/catalog-print-postgres.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function fakeDatabase() {
    const log = [];
    const query = async (sql, params) => {
        log.push({ sql: String(sql), params });
        return { rows: [] };
    };
    return { log, query, connect: async () => ({ query, release() { log.push({ sql: 'RELEASE' }); } }) };
}

function withFakeDatabase(t, paths) {
    const db = fakeDatabase();
    const ids = ['../db', '../middleware/auth', '../services/legacyBusinessSurface', '../services/catalogPrint', '../routes/catalogs'].map(id => require.resolve(id));
    const auth = require('../middleware/auth');
    const saved = ids.map(id => require.cache[id]);
    const mock = (id, exports) => { require.cache[id] = { id, filename: id, loaded: true, exports }; };
    mock(ids[0], { pool: db });
    mock(ids[1], { ...auth, authenticateToken: (req, _res, next) => { req.user = { id: 1, username: 'u', role: req.headers['x-role'] }; next(); } });
    mock(ids[2], { requireLegacyBusinessSurface: () => (_req, _res, next) => next() });
    delete require.cache[ids[3]];
    delete require.cache[ids[4]];
    t.after(() => ids.forEach((id, index) => { if (saved[index]) require.cache[id] = saved[index]; else delete require.cache[id]; }));
    return { db, loaded: paths.map(id => require(id)) };
}

test('only holders of the catalog right hide, print and confirm; everybody sees the state', async t => {
    const { loaded: [routes] } = withFakeDatabase(t, ['../routes/catalogs']);
    const app = express();
    app.use(express.json());
    app.use('/api/catalogs', routes);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(async () => {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    });
    const call = async (role, method, url, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/catalogs/auto${url}`, {
            method, headers: { 'x-role': role, 'content-type': 'application/json' }, body: body && JSON.stringify(body)
        });
        return { status: response.status, ...await response.json() };
    };
    const shelf = await call('viewer', 'GET', '');
    assert.equal(shelf.status, 200);
    assert.deepEqual(shelf.catalogs.map(entry => entry.id), ['programs', 'pinata', 'costumes', 'cakes', 'menu']);
    const view = await call('viewer', 'GET', '/cakes');
    assert.deepEqual([view.status, view.canManage, view.print.status, view.sheets, view.task], [200, false, 'empty', [], null]);
    const writes = [['PUT', '/menu/hidden', { ids: [] }], ['POST', '/menu/print', { pages: ['1'] }], ['POST', '/menu/print/confirm', { places: ['Кафе'], sheetIds: [1] }]];
    for (const [method, url, body] of writes) assert.equal((await call('viewer', method, url, body)).status, 403, url);
    assert.equal((await call('admin', ...writes[0])).status, 200);
    assert.equal((await call('admin', 'PUT', '/menu/hidden', { ids: 'x' })).status, 400);
    assert.equal((await call('admin', 'POST', '/menu/print', { pages: [] })).status, 400);
    assert.deepEqual((({ status, code }) => [status, code])(await call('admin', ...writes[1])), [409, 'catalog_changed'], 'an empty catalog has no page 1');
    assert.equal((await call('admin', 'POST', '/programs/print/confirm', { places: ['Кафе'], sheetIds: [1] })).status, 400, 'programs do not lie in the cafe');
    assert.equal((await call('admin', 'GET', '/unknown')).status, 404);
});

test('the job stays silent about catalogs that nobody has printed', async t => {
    const { db, loaded: [service] } = withFakeDatabase(t, ['../services/catalogPrint']);
    await service.checkCatalogPrints({ now: Date.parse('2099-12-07T12:00:00+02:00') });
    assert.ok(db.log.length);
    assert.ok(db.log.every(({ sql }) => !/INSERT|UPDATE|DELETE/.test(sql)));
    assert.equal(db.log.filter(({ sql }) => sql === 'COMMIT').length, 5);
    assert.equal(db.log.filter(({ sql }) => sql === 'RELEASE').length, 5);
});

test('one broken catalog does not stop the others and the scheduler still learns about it', async t => {
    const { db, loaded: [service] } = withFakeDatabase(t, ['../services/catalogPrint']);
    const query = db.query;
    db.connect = async () => ({
        query: async (sql, params) => {
            if (/catalog_print_state/.test(sql) && params?.[0] === 'pinata') throw new Error('broken');
            return query(sql, params);
        },
        release() {}
    });
    await assert.rejects(service.checkCatalogPrints(), /failed for 1 catalog/);
    assert.equal(db.log.filter(({ sql }) => sql === 'COMMIT').length, 4);
    assert.equal(db.log.filter(({ sql }) => sql === 'ROLLBACK').length, 1);
});

test('the job is scheduled and the print memory only adds tables', () => {
    assert.match(read('server.js'), /guardScheduler\('checkCatalogPrints', checkCatalogPrints, \{ dedup: null \}\), 10 \* 60 \* 1000/);
    const sql = read('db/migrations/542_catalog_print_memory.sql').replace(/--.*$/gm, '');
    assert.equal((sql.match(/CREATE TABLE IF NOT EXISTS/g) || []).length, 3);
    assert.doesNotMatch(sql, /\b(DROP|UPDATE|INSERT|ALTER|TRUNCATE)\b|DELETE FROM/);
});
