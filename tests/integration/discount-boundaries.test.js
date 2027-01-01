'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { Client } = require('pg');
const express = require('express');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');

test('discount edits, price validation and loyalty tiers keep their boundaries', {
    skip: !process.env.TEST_DATABASE_URL
}, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    const client = new Client({ connectionString: target.url.toString(), ssl: false });
    await client.connect();
    t.after(async () => {
        try { await client.query('ROLLBACK'); } finally { await client.end(); }
    });
    await client.query(`
        BEGIN;
        CREATE SCHEMA discount_boundary_test;
        SET LOCAL search_path TO discount_boundary_test;
        CREATE TABLE customers (id SERIAL PRIMARY KEY);
        CREATE TABLE bookings (id TEXT PRIMARY KEY, price INT, payment_status TEXT, status TEXT, extra_data JSONB);
        CREATE TABLE payment_orders (id BIGINT PRIMARY KEY, payment_status TEXT, status TEXT, source_snapshot JSONB);
        CREATE TABLE payment_refunds (id BIGINT, money_refund_status TEXT, fiscal_refund_status TEXT);
        CREATE TABLE sales_discount_rules (business_context TEXT, code TEXT, name TEXT,
            rate_bps INT, is_active BOOLEAN, eligibility_mode TEXT);
    `);
    for (const file of ['017_loyalty_discounts.sql', '514_promotion_rules.sql']) {
        await client.query(fs.readFileSync(path.join(__dirname, '../../db/migrations', file), 'utf8'));
    }

    // Interleave the second HTTP request after validation and before the first UPDATE.
    let interleave;
    const pool = {
        async query(sql, args) {
            if (interleave && /UPDATE discount_codes SET/i.test(sql)) {
                const other = interleave;
                interleave = null;
                await other();
            }
            return client.query(sql, args);
        }
    };
    const dbPath = require.resolve('../../db');
    const oldDb = require.cache[dbPath];
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool } };
    t.after(() => {
        if (oldDb) require.cache[dbPath] = oldDb;
        else delete require.cache[dbPath];
    });
    const auth = require('../../middleware/auth');
    const authenticate = auth.authenticateToken;
    let role = 'director';
    auth.authenticateToken = (req, res, next) => {
        req.user = { id: 1, username: 'fixture', role, businessContext: 'event_genix' };
        next();
    };
    const app = express();
    const routePath = require.resolve('../../routes/loyalty');
    try {
        app.use('/api/loyalty', express.json(), require(routePath));
    } finally {
        auth.authenticateToken = authenticate;
        delete require.cache[routePath];
    }
    const server = await new Promise(resolve => {
        const value = app.listen(0, '127.0.0.1', () => resolve(value));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    async function call(method, endpoint, body, status) {
        const result = await fetch(`http://127.0.0.1:${server.address().port}/api/loyalty/${endpoint}`, {
            method, headers: { 'Content-Type': 'application/json', 'X-Business-Context': 'event_genix' },
            body: JSON.stringify(body)
        });
        const data = await result.json();
        assert.equal(result.status, status, `${method} ${endpoint} ${JSON.stringify(data)}`);
        return data;
    }

    const rule = { name: 'Fixture', code: 'CHECK', type: 'fixed', value: 150 };
    for (const invalid of [{ value: -20 }, { type: 'percent', value: 12.5 }, { type: 'percent', value: 150 }]) {
        await call('POST', 'discounts', { ...rule, ...invalid }, 422);
    }
    const { id } = await call('POST', 'discounts', rule, 201);
    const endpoint = 'discounts/' + id;
    await call('PUT', endpoint, { type: 'percent' }, 422);
    await call('PUT', endpoint, { value: -1 }, 422);
    await call('PUT', endpoint, { value: 20 }, 200);
    interleave = () => call('PUT', endpoint, { type: 'percent' }, 200);
    await call('PUT', endpoint, { value: 150 }, 409);
    await call('PUT', endpoint, { value: 150 }, 422);
    const stored = (await call('GET', 'discounts', undefined, 200)).find(item => item.id === id);
    assert.equal(stored.type, 'percent');
    assert.equal(stored.value, 20);

    for (const price of [-100, -0.001, 'abc', '', ' ', true, [100], {}, '0x64']) {
        const result = await call('POST', 'discounts/validate', { code: rule.code, price }, 400);
        assert.equal(result.valid, false);
        await call('POST', 'promos/quote', { code: rule.code, originalPrice: price }, 422);
    }
    const quote = await call('POST', 'promos/quote', { code: rule.code, originalPrice: '101.00' }, 200);
    assert.equal(quote.finalPrice, 81);
    assert.equal(quote.discountAmount, 20);
    // Whole hryvnias stay the only choice until the database can hold kopecks.
    assert.equal((await call('GET', 'promos', undefined, 200)).exactDiscounts, null);
    await call('PUT', 'promos/exact', { enabled: true }, 409);

    // Drafts, applied to this transaction only. They are not in db/migrations before the owner approves them.
    const draft = name => fs.readFileSync(path.join(__dirname, '../fixtures/fractional-money', name), 'utf8');
    await client.query('SAVEPOINT whole_money');
    await assert.rejects(client.query(draft('548_exact_discount_switch.sql')), /kopecks/);
    await client.query('ROLLBACK TO whole_money');
    await client.query('ALTER TABLE bookings ALTER COLUMN price TYPE numeric');
    for (const name of ['545_fractional_promo_percent.sql', '548_exact_discount_switch.sql']) await client.query(draft(name));

    // The new columns alone change nothing: the same code, the same whole-hryvnia sum, the same refusals.
    assert.equal((await call('GET', 'promos', undefined, 200)).exactDiscounts, false);
    assert.deepEqual(await call('POST', 'promos/quote', { code: rule.code, originalPrice: '101.00' }, 200), quote);
    const fractional = { name: 'Fraction', code: 'FRACTION', type: 'percent', value: '12,5' };
    await call('POST', 'discounts', fractional, 422);
    await call('POST', 'discounts', { ...fractional, value: 12.5 }, 422);
    await call('PUT', 'promos/exact', { enabled: 'yes' }, 422);
    // All four edit codes, but only the owner and the director may change how money is rounded.
    for (const [who, status] of [['senior_manager', 403], ['vice_director', 403], ['director', 200], ['creator', 200]]) {
        role = who;
        const settings = await call('GET', 'promos', undefined, 200);
        assert.deepEqual([settings.canManage, settings.canSwitchExact], [true, status === 200], who);
        await call('PUT', 'promos/exact', { enabled: true }, status);
        assert.equal((await call('GET', 'promos', undefined, 200)).exactDiscounts, status === 200, who);
    }
    role = 'director';

    for (const value of [12.555, '12,555', 150, -20, '1e1', null, '', false]) {
        await call('POST', 'discounts', { ...fractional, value }, 422);
    }
    const created = await call('POST', 'discounts', fractional, 201);
    assert.equal(created.value, 12.5);
    const fractionEndpoint = 'discounts/' + created.id;
    const readBack = async () => (await call('GET', 'discounts', undefined, 200)).find(item => item.id === created.id);
    assert.equal((await readBack()).value, 12.5);
    await call('PUT', fractionEndpoint, { type: 'fixed' }, 422);
    await call('PUT', fractionEndpoint, { value: 12.555 }, 422);
    interleave = () => call('PUT', fractionEndpoint, { value: 12.55 }, 200);
    await call('PUT', fractionEndpoint, { name: 'Stale' }, 409);
    assert.equal((await readBack()).name, fractional.name);
    const pay = async originalPrice => {
        const { finalPrice, discountAmount, source } = await call('POST', 'promos/quote', { code: fractional.code, originalPrice }, 200);
        return [finalPrice, discountAmount, source];
    };
    assert.deepEqual(await pay(4320), [3777.84, 542.16, 'code']);
    await call('PUT', fractionEndpoint, { value: '12.50' }, 200);
    assert.deepEqual(await pay(101), [88.38, 12.62, 'code']);
    assert.deepEqual(await pay('101.02'), [88.39, 12.63, 'code']);
    await call('PUT', fractionEndpoint, { value: 10 }, 200);
    assert.deepEqual(await pay(101), [90.90, 10.10, 'code']);
    await call('PUT', fractionEndpoint, { value: 0 }, 200);
    assert.deepEqual(await pay(101), [101, 0, 'none']);
    await call('PUT', fractionEndpoint, { value: 100 }, 200);
    assert.deepEqual(await pay(101), [80.80, 20.20, 'code']);
    await call('PUT', fractionEndpoint, { value: '0,01' }, 200);
    assert.equal((await readBack()).value, 0.01);
    assert.deepEqual(await pay(101), [100.99, 0.01, 'code']);
    for (const value of ['12.555', '-0.1', '100.01']) {
        await client.query('SAVEPOINT invalid_rate');
        await assert.rejects(client.query('UPDATE discount_codes SET value=$1 WHERE id=$2', [value, created.id]), { code: '23514' });
        await client.query('ROLLBACK TO invalid_rate');
    }

    // The change of the switch is in the same journal as the change of the limit.
    const { history } = await call('GET', 'promos', undefined, 200);
    assert.equal(history[0].current_value.exact_discounts, true);
    assert.equal(history[0].actor, 'fixture');
    await call('PUT', fractionEndpoint, { value: 12.5 }, 200);
    await call('PUT', 'promos/exact', { enabled: false }, 200);
    assert.deepEqual(await pay(101), [88, 13, 'code']);
    assert.equal((await call('PUT', fractionEndpoint, { name: 'Renamed' }, 200)).value, 12.5);
    await call('PUT', fractionEndpoint, { value: 12.25 }, 422);

    const tier = await call('POST', 'tiers', { name: 'Fixture' }, 201);
    assert.equal(tier.discount_percent, 0);
    for (const discount_percent of [0, 100, '20']) {
        const row = await call('PUT', 'tiers/' + tier.id, { discount_percent }, 200);
        assert.equal(row.discount_percent, Number(discount_percent));
    }
    for (const discount_percent of [-1, 101, 150, 12.5, true, [], '']) {
        await call('POST', 'tiers', { name: 'Invalid', discount_percent }, 400);
        await call('PUT', 'tiers/' + tier.id, { discount_percent }, 400);
    }
    const tiers = await call('GET', 'tiers', undefined, 200);
    assert.equal(tiers.find(item => item.id === tier.id).discount_percent, 20);
    assert.equal(tiers.some(item => item.name === 'Invalid'), false);
});
