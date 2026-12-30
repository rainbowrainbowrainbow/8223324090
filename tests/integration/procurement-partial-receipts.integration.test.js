'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl, assertSafeIsolatedTestUrl } = require('../../scripts/test-db-safety');

test('procurement receipts, item edits and delivery agree on stock and actual totals', {
    skip: process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER !== 'true'
}, async t => {
    assert.equal(process.env.NODE_ENV, 'test');
    const db = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, process.env);
    assert.ok(db.isLocal);
    const base = assertSafeIsolatedTestUrl(process.env.TEST_URL);
    const { getToken } = require('../helpers');
    const token = await getToken();
    const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, ssl: false });
    t.after(() => pool.end());

    async function call(method, path, body, code = 200) {
        const response = await fetch(new URL('/api/procurement' + path, base), {
            method, redirect: 'error', body: JSON.stringify(body),
            headers: {
                Authorization: 'Bearer ' + token,
                'Content-Type': 'application/json',
                'X-Business-Context': 'event_genix'
            }
        });
        const result = await response.json();
        assert.equal(response.status, code, method + ' ' + path + ' returned ' + response.status);
        return result;
    }

    async function list() {
        const result = await call('POST', '', {
            title: 'QA ' + randomUUID(), department: 'animators', plannedDate: '2032-03-14'
        }, 201);
        // The purchases here are from before the rule of approval: they are still received and edited by the old rules.
        // The new ones are in procurement-orders.integration.test.js.
        await pool.query('UPDATE procurement_lists SET requires_approval = false WHERE id = $1', [result.list.id]);
        return '/' + result.list.id;
    }

    async function add(parent, quantity = 5, warehouseStockId) {
        const result = await call('POST', parent + '/items', {
            name: 'QA ' + randomUUID(), quantity, estimatedPrice: 10, warehouseStockId
        }, 201);
        return parent + '/items/' + result.item.id;
    }

    async function state(item) {
        const { rows: [row] } = await pool.query(`
            SELECT pl.status, pl.total_actual AS amount, pi.is_purchased AS checked,
                   pi.received_quantity::int AS received, ws.quantity AS stock, ws.id,
                   (SELECT COUNT(*)::int FROM warehouse_stock_movements
                    WHERE related_procurement_item_id = pi.id) AS moves,
                   (SELECT SUM(change)::int FROM warehouse_history WHERE stock_id = ws.id) AS history
            FROM procurement_items pi JOIN procurement_lists pl ON pl.id = pi.list_id
            LEFT JOIN warehouse_stock ws ON ws.id = pi.warehouse_stock_id WHERE pi.id = $1
        `, [item.split('/').pop()]);
        return row;
    }

    const receive = (item, receivedQty, operationId = randomUUID()) =>
        call('POST', item + '/receive', { receivedQty, operationId });
    const complete = (parent, status) => call('POST', parent + '/complete', {}, status);
    const check = item => call('PUT', item, { isPurchased: true });

    await t.test('buy all records manual purchases only once without creating stock', async () => {
        const parent = await list();
        const unlinked = await add(parent);
        const checked = await add(parent, 2);
        await check(checked);
        const before = await state(unlinked);
        const results = await Promise.all([complete(parent), complete(parent)]);
        assert.deepEqual(results.map(r => r.restockedCount), [0, 0]);
        assert.deepEqual(await state(unlinked), {
            ...before, status: 'delivered', amount: 70, checked: true
        });
        assert.deepEqual(await state(checked), await state(unlinked));
    });

    await t.test('explicit selection posts once to the chosen SKU, never to a different location', async () => {
        const seed = await add(await list(), 1);
        await receive(seed, 1);
        const id = (await state(seed)).id;
        const { rows: [stock] } = await pool.query('SELECT location_id FROM warehouse_stock WHERE id = $1', [id]);
        const parent = await list();
        const item = await add(parent);
        const manual = await add(parent, 2);
        const before = await state(item);
        const payload = {
            selectExistingStock: true, warehouseStockId: id, locationId: stock.location_id,
            expectedReceivedQuantity: 0, receivedQty: 5, operationId: randomUUID()
        };
        const path = item + '/receive';
        await call('POST', path, { ...payload, warehouseStockId: null }, 409);
        await call('POST', path, { ...payload, locationId: 2147483647 }, 409);
        await pool.query('UPDATE warehouse_stock SET is_active = false WHERE id = $1', [id]);
        await call('POST', path, payload, 409);
        await pool.query("UPDATE warehouse_stock SET is_active = true, unit = 'kg' WHERE id = $1", [id]);
        await call('POST', path, payload, 409);
        await pool.query("UPDATE warehouse_stock SET unit = 'шт', business_context = 'maysternya_doli' WHERE id = $1", [id]);
        await call('POST', path, payload, 409);
        await pool.query("UPDATE warehouse_stock SET business_context = 'event_genix' WHERE id = $1", [id]);
        assert.deepEqual(await state(item), before);
        await call('POST', path, payload);
        assert.equal((await call('POST', path, payload)).replayed, true);
        assert.equal((await complete(parent)).restockedCount, 0);
        assert.deepEqual(await state(item), {
            status: 'delivered', amount: 70, id, stock: 6, received: 5, checked: true, history: 6, moves: 1
        });
        assert.equal((await state(manual)).id, null);
    });

    await t.test('a partial receipt and a checkbox do not hide missing stock', async () => {
        const parent = await list();
        const item = await add(parent);
        const key = randomUUID();
        await receive(item, 2, key);
        await check(item);
        const partial = await state(item);
        assert.equal(partial.amount, 20);
        assert.notEqual(partial.status, 'delivered');
        await call('PUT', parent, { status: 'delivered' }, 409);
        assert.deepEqual(await state(item), partial);
        const results = await Promise.all([complete(parent), complete(parent)]);
        assert.equal(results[0].restockedCount + results[1].restockedCount, 1);
        assert.equal((await receive(item, 2, key)).replayed, true);
        assert.deepEqual(await state(item), {
            ...partial, stock: 5, received: 5, history: 5, moves: 2,
            checked: true, status: 'delivered', amount: 50
        });
    });

    await t.test('increasing a delivered order reopens only the difference', async () => {
        const parent = await list();
        const item = await add(parent, 3);
        await receive(item, 1);
        await receive(item, 2);
        await call('PUT', item, { quantity: 5 });
        const open = await state(item);
        assert.equal(open.status, 'in_progress');
        assert.equal(open.checked, false);
        assert.equal(open.amount, 30);
        assert.equal((await complete(parent)).restockedCount, 1);
        assert.deepEqual(await state(item), {
            ...open, status: 'delivered', checked: true, stock: 5, received: 5, amount: 50, history: 5, moves: 3
        });
    });

    await t.test('reducing to received quantity settles without another movement', async () => {
        const parent = await list();
        const item = await add(parent);
        await receive(item, 2);
        const partial = await state(item);
        await call('PUT', item, { quantity: 1 }, 409);
        assert.deepEqual(await state(item), partial);
        await call('PUT', item, { quantity: 2 });
        assert.equal((await complete(parent)).restockedCount, 0);
        assert.deepEqual(await state(item), { ...partial, status: 'delivered', checked: true, amount: 20 });
    });

    await t.test('another completed item cannot hide an outstanding linked line with zero receipts', async () => {
        const seed = await add(await list(), 1);
        await receive(seed, 1);
        const parent = await list();
        const linked = await add(parent, 5, (await state(seed)).id);
        await check(linked);
        const other = await add(parent, 2);
        await receive(other, 2);
        const before = await state(linked);
        assert.notEqual(before.status, 'delivered');
        assert.equal(before.amount, 20);
        await complete(parent);
        assert.deepEqual(await state(linked), {
            ...before, received: 5, stock: 6, moves: 1, history: 6, amount: 70, status: 'delivered'
        });
    });

    await t.test('a quantity edit racing completion never leaves a short delivery marked complete', async () => {
        const parent = await list();
        const item = await add(parent, 3);
        await receive(item, 1);
        await check(item);
        await Promise.all([complete(parent), call('PUT', item, { quantity: 5 })]);
        const row = await state(item);
        assert.ok([3, 5].includes(row.received));
        assert.equal(row.amount, row.received * 10);
        assert.equal(row.history, row.received);
        assert.equal(row.stock, row.received);
        assert.equal(row.status === 'delivered', row.received === 5);
        await complete(parent);
        const final = await state(item);
        assert.equal(final.amount, 50);
        assert.equal(final.stock, 5);
        assert.equal(final.history, 5);
        assert.equal(final.status, 'delivered');
    });

    await t.test('failure on the last receipt rolls back the checked first line', async () => {
        const parent = await list();
        const first = await add(parent);
        const last = await add(parent);
        await receive(first, 2);
        await check(first);
        await receive(last, 1);
        await pool.query('UPDATE warehouse_stock SET quantity = 2147483647 WHERE id = $1', [(await state(last)).id]);
        const before = [await state(first), await state(last)];
        await complete(parent, 409);
        assert.deepEqual([await state(first), await state(last)], before);
    });
});
