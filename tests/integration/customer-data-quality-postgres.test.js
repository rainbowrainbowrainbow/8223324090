'use strict';

// S1 clients/leads audit: the SQL of phone search, duplicates, «Це не дубль»
// and 29 February birthdays runs on real PostgreSQL. Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { normalizePhone, normalizedPhoneSql, validPhoneSql } = require('../../services/phone');
const { customerPhoneSearchSql } = require('../../services/customerSearchQuery');
const {
    dismissCustomerDuplicate,
    findCustomerDuplicates,
    restoreCustomerDuplicate
} = require('../../services/customerDuplicates');
const { daysUntilBirthday, daysUntilBirthdaySql } = require('../../services/birthdayDates');

const MIGRATION = fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'migrations', '461_customer_duplicate_dismissals.sql'), 'utf8');

test('customer data quality SQL on real PostgreSQL', { timeout: 60000 }, async t => {
    const configuredUrl = process.env.CUSTOMER_DATA_TEST_DATABASE_URL;
    assert.ok(configuredUrl, 'CUSTOMER_DATA_TEST_DATABASE_URL required; no production fallback');
    const target = assertSafeTestDatabaseUrl(configuredUrl, process.env);
    assert.equal(target.isLocal, true, 'This fixture only runs on loopback PostgreSQL');
    const database = 'customer_data_test_' + randomUUID().replaceAll('-', '');
    assert.match(database, /^customer_data_test_[a-f0-9]{32}$/);
    const admin = new Pool({ connectionString: target.url.href, connectionTimeoutMillis: 5000 });
    let pool;
    let created = false;
    t.after(async () => {
        await pool?.end();
        try { if (created) await admin.query(`DROP DATABASE "${database}"`); }
        finally { await admin.end(); }
    });
    await admin.query(`CREATE DATABASE "${database}"`);
    created = true;
    const fixtureUrl = new URL(target.url.href);
    fixtureUrl.pathname = '/' + database;
    pool = new Pool({ connectionString: fixtureUrl.href, connectionTimeoutMillis: 5000 });
    await pool.query(`
        CREATE TABLE customers (id INT PRIMARY KEY, name TEXT, phone TEXT, instagram TEXT, business_context TEXT,
            total_bookings INT DEFAULT 0, total_spent INT DEFAULT 0, child_birthday DATE, archived_at TIMESTAMPTZ, archived_by INTEGER);
    `);
    await pool.query(MIGRATION);
    await pool.query(MIGRATION); // idempotent

    await pool.query(`INSERT INTO customers (id, name, phone, instagram, business_context) VALUES
        (1, 'Синтетика А', '+380671234567', NULL, 'event_genix'),
        (2, 'Синтетика Б', '067 123 45 67', NULL, 'event_genix'),
        (3, 'Синтетика В', '(067) 123-45-67', NULL, 'event_genix'),
        (4, 'Синтетика Г', 'Нема', NULL, 'event_genix'),
        (5, 'Синтетика Ґ', 'Нема', NULL, 'event_genix'),
        (6, 'Синтетика Д', '12345', '@Fixture.Mom', 'event_genix'),
        (7, 'Синтетика Е', '12345', 'fixture.mom', 'event_genix'),
        (8, 'Інший бізнес', '0671234567', NULL, 'dar'),
        (9, 'Без бізнесу', '380501112233', NULL, NULL),
        (10, 'Синтетика Є', '+48 600 700 800', NULL, 'event_genix'),
        (11, 'Синтетика Ж', '0048600700800', NULL, 'event_genix')`);

    await t.test('normalizedPhoneSql and validPhoneSql agree with normalizePhone', async () => {
        const rows = (await pool.query(`SELECT id, phone, ${normalizedPhoneSql('phone')} AS key, ${validPhoneSql('phone')} AS valid FROM customers ORDER BY id`)).rows;
        for (const row of rows) {
            const js = normalizePhone(row.phone);
            assert.equal(row.valid, js.valid, `valid ${row.id}`);
            if (js.valid) assert.equal(row.key, js.digits, `key ${row.id}`);
        }
    });

    await t.test('phone search finds 0…, +380… and spaced rows for every query form', async () => {
        for (const q of ['0671234567', '+380 67 123 45 67', '(067) 123-45', '067 12', '45 67']) {
            const params = ['event_genix'];
            const sql = customerPhoneSearchSql(q, params, 'c');
            const ids = (await pool.query(`SELECT c.id FROM customers c WHERE COALESCE(c.business_context, 'event_genix') = $1 AND (FALSE${sql}) ORDER BY c.id`, params)).rows.map(r => r.id);
            assert.deepEqual(ids, [1, 2, 3], q);
        }
    });

    await t.test('duplicates match canonical phones and Instagram, never junk phones, per business', async () => {
        const page = await findCustomerDuplicates(pool, { businessContext: 'event_genix' });
        const pairs = page.duplicates.map(r => `${r.id1}-${r.id2}:${r.match_type}`);
        assert.deepEqual(pairs, ['1-2:phone', '1-3:phone', '2-3:phone', '6-7:instagram', '10-11:phone']);
        assert.equal(page.hasMore, false);
        const dar = await findCustomerDuplicates(pool, { businessContext: 'dar' });
        assert.equal(dar.count, 0);
        const paged = await findCustomerDuplicates(pool, { businessContext: 'event_genix', limit: 2, offset: 1 });
        assert.deepEqual(paged.duplicates.map(r => `${r.id1}-${r.id2}`), ['1-3', '2-3']);
        assert.equal(paged.hasMore, true);
    });

    await t.test('«Це не дубль» hides a pair and can be undone; customers stay unchanged', async () => {
        const before = (await pool.query('SELECT * FROM customers ORDER BY id')).rows;
        await dismissCustomerDuplicate(pool, { businessContext: 'event_genix', body: { id1: 2, id2: 1 }, userId: 7 });
        await dismissCustomerDuplicate(pool, { businessContext: 'event_genix', body: { id1: 1, id2: 2 }, userId: 7 });
        let pairs = (await findCustomerDuplicates(pool, { businessContext: 'event_genix' })).duplicates.map(r => `${r.id1}-${r.id2}`);
        assert.ok(!pairs.includes('1-2'));
        assert.ok(pairs.includes('1-3'));
        await assert.rejects(
            dismissCustomerDuplicate(pool, { businessContext: 'event_genix', body: { id1: 1, id2: 8 } }),
            error => error.status === 404
        );
        await restoreCustomerDuplicate(pool, { businessContext: 'event_genix', body: { id1: 1, id2: 2 } });
        pairs = (await findCustomerDuplicates(pool, { businessContext: 'event_genix' })).duplicates.map(r => `${r.id1}-${r.id2}`);
        assert.ok(pairs.includes('1-2'));
        assert.deepEqual((await pool.query('SELECT * FROM customers ORDER BY id')).rows, before);
    });

    await t.test('29 February birthdays compute in leap and non-leap years', async () => {
        for (const today of ['2027-02-27', '2027-02-28', '2027-03-01', '2028-02-28', '2028-02-29', '2026-12-31']) {
            for (const birthday of ['2020-02-29', '2019-12-31', '2019-01-01', '2018-03-01']) {
                const row = (await pool.query(
                    `SELECT ${daysUntilBirthdaySql('$1::date', '$2::date')} AS days`, [birthday, today]
                )).rows[0];
                assert.equal(Number(row.days), daysUntilBirthday(birthday, today), `${birthday} @ ${today}`);
            }
        }
    });
});
