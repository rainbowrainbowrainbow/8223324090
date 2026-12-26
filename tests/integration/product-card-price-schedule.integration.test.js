/**
 * Saving a product card while a price change is scheduled, against real PostgreSQL
 * and the real product endpoints: the schedule must survive and must not start early.
 *
 * Run only through:
 *   npm run test:integration:admission-tickets:isolated
 */
'use strict';

const crypto = require('node:crypto');
const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { resolveProductEffectivePrice } = require('../../services/productPricing');

const CONTEXT = 'event_genix';
const TAG = crypto.randomBytes(4).toString('hex');
let pool;
let token;

function kyivDay(offset) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' })
        .format(new Date(Date.now() + offset * 24 * 60 * 60 * 1000));
}

async function api(method, pathname, body) {
    const response = await fetch(`${process.env.TEST_URL}${pathname}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000)
    });
    const json = await response.json().catch(() => ({}));
    assert.equal(response.status, 200, `${method} ${pathname}: ${JSON.stringify(json)}`);
    return json;
}

before(async () => {
    assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const testDb = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    pool = new Pool({
        connectionString: testDb.url.toString(),
        ssl: testDb.isLocal ? false : { rejectUnauthorized: false },
        max: 2
    });
    const login = await api('POST', '/api/auth/login', {
        username: process.env.TEST_USER,
        password: process.env.TEST_PASS
    });
    token = login.accessToken || login.token;
});

after(async () => {
    await pool?.end();
});

async function createItem(name, { scheduled = true } = {}) {
    const id = `card_price_${name}_${TAG}`;
    await pool.query(
        `INSERT INTO products (id, business_context, code, timeline_code, label, name, category, duration, price, is_active, availability_status)
         VALUES ($1, $2, $3, $3, $1, $1, 'quest', 60, 100, TRUE, 'active')`,
        [id, CONTEXT, name.slice(0, 6)]
    );
    await pool.query(
        `INSERT INTO price_rules (code, name, value, unit, category, product_id) VALUES ($1, $1, 100, 'грн', 'quest', $1)`,
        [id]
    );
    if (scheduled) {
        await api('PUT', `/api/center/prices/${id}`, { value: 150, effectiveFrom: `${kyivDay(5)}T08:00` });
    }
    return id;
}

// The catalogue page fills its form from this list, without a price date.
async function openCard(id) {
    const products = await api('GET', `/api/products?businessContext=${CONTEXT}`);
    return products.find(product => product.id === id);
}

const saveCard = (card, changes) => api('PUT', `/api/products/${card.id}`, {
    ...card, businessContext: CONTEXT, description: 'edited on the card', ...changes
});

async function prices(id) {
    const on = async day => {
        const resolved = await resolveProductEffectivePrice(pool, id, { priceDate: day, businessContext: CONTEXT });
        return Number(resolved.price);
    };
    const rule = (await pool.query(
        'SELECT value, effective_from::text AS starts FROM price_rules WHERE product_id = $1', [id]
    )).rows[0];
    return { today: await on(kyivDay(0)), onDate: await on(kyivDay(5)), rule: Number(rule.value), starts: rule.starts };
}

const pending = { today: 100, onDate: 150, rule: 150, starts: kyivDay(5) };

test('the card shows the price in force, not the scheduled one', async () => {
    const id = await createItem('show');
    const single = await api('GET', `/api/products/${id}?businessContext=${CONTEXT}`);
    assert.deepEqual({ list: (await openCard(id)).price, single: single.price }, { list: 100, single: 100 });
});

test('saving the card with the price in force keeps the schedule', async () => {
    const id = await createItem('keep');
    assert.deepEqual(await prices(id), pending, 'before the save');
    await saveCard(await openCard(id), { price: 100 });
    assert.deepEqual(await prices(id), pending, 'after the save');
});

test('saving the card exactly as it was opened keeps the price and the schedule', async () => {
    const id = await createItem('same');
    await saveCard(await openCard(id));
    assert.deepEqual(await prices(id), pending);
});

test('a new price on the card applies today and leaves the schedule alone', async () => {
    const id = await createItem('edit');
    const saved = await saveCard(await openCard(id), { price: 120 });
    assert.equal(saved.price, 120, 'the reply shows the price just entered');
    assert.deepEqual(await prices(id), { ...pending, today: 120 });
});

test('without a schedule the card changes the price at once', async () => {
    const id = await createItem('plain', { scheduled: false });
    await saveCard(await openCard(id), { price: 120 });
    assert.deepEqual(await prices(id), { today: 120, onDate: 120, rule: 120, starts: null });
});

test('after the date the card changes the price that took effect', async () => {
    const id = await createItem('past');
    await pool.query('UPDATE price_rules SET effective_from = $1 WHERE product_id = $2', [kyivDay(0), id]);
    const card = await openCard(id);
    assert.equal(card.price, 150);
    await saveCard(card, { price: 170 });
    assert.deepEqual(await prices(id), { today: 170, onDate: 170, rule: 170, starts: kyivDay(0) });
});
