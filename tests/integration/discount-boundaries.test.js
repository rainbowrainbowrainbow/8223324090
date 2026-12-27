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
        CREATE TABLE bookings (id TEXT PRIMARY KEY, payment_status TEXT, status TEXT, extra_data JSONB);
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
    auth.authenticateToken = (req, res, next) => {
        req.user = { id: 1, username: 'fixture', role: 'director', businessContext: 'event_genix' };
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
