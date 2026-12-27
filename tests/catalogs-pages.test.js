'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function catalog(query) {
    const endpoints = new Map();
    const router = { use() {} };
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        router[method] = (url, ...handlers) => endpoints.set(method + ' ' + url, handlers.at(-1));
    }
    const modules = {
        express: { Router: () => router },
        '../db': { pool: { query, connect: async () => ({ query, release() {} }) } },
        '../middleware/auth': { requireAction() {} },
        '../services/legacyBusinessSurface': { requireLegacyBusinessSurface() {} },
        '../utils/logger': { createLogger: () => ({ error() {} }) }
    };
    const source = fs.readFileSync(path.join(__dirname, '../routes/catalogs.js'), 'utf8');
    vm.runInNewContext(source, { require: name => modules[name] || {}, process: { env: {} }, module: {} });
    return async (endpoint, body, pageNumber = '1') => {
        const res = { code: 200, status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
        await endpoints.get(endpoint)({ params: { catalogId: 'qa', pageNumber }, body }, res);
        return res;
    };
}

const create = 'post /:catalogId/pages';
const update = 'put /:catalogId/pages/:pageNumber';
const reorder = 'post /:catalogId/reorder';

test('catalog page money preserves zero vs blank and rejects invalid integer amounts before writing', async () => {
    const values = [];
    const call = catalog(async (sql, args) => {
        if (sql.includes('MAX(page_number)')) return { rows: [{ max: 0 }] };
        values.push(sql.includes('INSERT INTO catalog_pages') ? args[5] : args[2]);
        return { rowCount: 1, rows: [{}] };
    });
    for (const price of [0, '0', null, '', 325]) {
        assert.equal((await call(create, { title: 'QA', price })).code, 200);
        assert.equal((await call(update, { price, version: 1, pageId: 8 })).code, 200);
    }
    for (const price of [-1, '-50', '12abc', 1.5, 2147483648, true, [], {}]) {
        for (const op of [create, update]) {
            const response = await call(op, { title: 'QA', version: 1, pageId: 8, price });
            assert.equal(response.code, 400);
            assert.equal(response.body.field, 'price');
        }
    }
    assert.deepEqual(values, [0, 0, 0, 0, null, null, null, null, 325, 325]);
});

test('catalog edits require a revision and return the current page on a stale write', async () => {
    const queries = [];
    const current = { id: 8, page_number: 1, version: 5, title: 'New title' };
    const call = catalog(async (sql, args) => {
        queries.push({ sql, args });
        return sql.includes('UPDATE catalog_pages') ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [current] };
    });
    assert.equal((await call(update, { title: 'old' })).code, 400);
    assert.equal((await call(update, { title: 'old', version: 0, pageId: 8 })).code, 400);
    assert.equal((await call(update, { title: 'old', version: 1 })).code, 400);
    assert.equal((await call(update, { title: 'old', version: 1, pageId: 0 })).code, 400);
    assert.equal(queries.length, 0);
    const conflict = await call(update, { title: 'old', version: 4, pageId: 8 });
    assert.equal(conflict.code, 409);
    assert.equal(conflict.body.page.title, 'New title');
    assert.equal(queries.length, 2);
    assert.match(queries[0].sql, /INSERT INTO catalog_page_history/);
    assert.deepEqual([...queries[0].args].slice(3, 5), [4, 8]);
});

test('a moved page with the same revision cannot overwrite its former neighbor', async () => {
    const moved = { id: 7, page_number: 2, version: 1 };
    const calls = [];
    const call = catalog(async (sql, args) => {
        calls.push([sql, [...args]]);
        if (sql.includes('UPDATE catalog_pages')) return { rowCount: 0, rows: [] };
        return { rowCount: 1, rows: [moved] };
    });
    const result = await call(update, { version: 1, pageId: 7, title: 'Draft' }, '1');
    assert.equal(result.code, 409);
    assert.equal(result.body.page.page_number, 2);
    assert.match(calls[0][0], /AND id=\$5/);
    assert.deepEqual(calls[0][1].slice(0, 5), ['qa', 1, 'Draft', 1, 7]);
    assert.deepEqual(calls[1][1], ['qa', 7]);
});

test('page swaps reject missing, disabled, identical and stale positions without writing', async () => {
    const statements = [];
    const rows = [0, 1, 2].map(i => ({ id: i + 10, page_number: i, is_active: i !== 2 }));
    const call = catalog(async (sql, args) => { statements.push([sql, args]); return { rows }; });
    for (const to of [0, 2, 99, -1, '1x', 0.5, null]) {
        assert.equal((await call(reorder, { from: 0, to })).code, 400);
    }
    assert.equal((await call(reorder, { from: 0, to: 1, order: [11, 10] })).code, 409);
    assert.equal(statements.filter(([sql]) => sql.startsWith('UPDATE')).length, 0);
    statements.length = 0;
    assert.equal((await call(reorder, { from: 0, to: 1, order: [10, 11] })).code, 200);
    assert.equal(statements[0][0], 'BEGIN');
    assert.match(statements[1][0], /ORDER BY id FOR UPDATE/);
    assert.deepEqual(statements.slice(2, 5).map(([, args]) => [...args]), [[10], [0, 11], [1, 10]]);
    assert.equal(statements.at(-1)[0], 'COMMIT');
});
