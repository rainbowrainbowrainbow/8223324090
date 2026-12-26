/**
 * Scheduled price changes against real PostgreSQL: the cashier must show and charge
 * the price in force, exactly like bookings, until the effective date arrives.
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
const sale = require('../../services/payments/catalogSaleService');
const { resolveProductEffectivePrice } = require('../../services/productPricing');

const CONTEXT = 'event_genix';
const TAG = crypto.randomBytes(4).toString('hex');
let pool;
let token;
let user;
let bindingId;
let mapping;

function kyivDay(offset) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' })
        .format(new Date(Date.now() + offset * 24 * 60 * 60 * 1000));
}

// The same value the price centre dialog sends for "from a certain date".
const scheduledFor = offset => `${kyivDay(offset)}T08:00`;

async function api(method, pathname, body) {
    const response = await fetch(`${process.env.TEST_URL}${pathname}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20_000)
    });
    const json = await response.json().catch(() => ({}));
    assert.equal(response.status, 200, `${method} ${pathname}: ${JSON.stringify(json)}`);
    return json;
}

const setPrice = (code, body) => api('PUT', `/api/center/prices/${code}`, body);

async function insertId(sql, params) {
    return (await pool.query(`${sql} RETURNING id`, params)).rows[0].id;
}

before(async () => {
    assert.equal(process.env.REQUIRE_ISOLATED_TEST_TARGET, 'true');
    assert.equal(process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER, 'true');
    const testDb = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    pool = new Pool({
        connectionString: testDb.url.toString(),
        ssl: testDb.isLocal ? false : { rejectUnauthorized: false },
        max: 4
    });
    const login = await api('POST', '/api/auth/login', {
        username: process.env.TEST_USER,
        password: process.env.TEST_PASS
    });
    token = login.accessToken || login.token;
    user = (await pool.query('SELECT id, username, role FROM users WHERE username = $1', [process.env.TEST_USER])).rows[0];

    const profileId = await insertId(
        `INSERT INTO fiscal_profiles (crm_profile_key, legal_entity_key, legal_entity_name, provider, provider_organization_id, currency, status)
         VALUES ($1, $2, 'Price dates', 'checkbox', $2, 'UAH', 'active')`,
        [CONTEXT, `price_dates_${TAG}`]
    );
    const locationId = await insertId(
        `INSERT INTO fiscal_locations (fiscal_profile_id, crm_profile_key, location_alias, display_name, status)
         VALUES ($1, $2, $3, 'Price dates', 'active')`,
        [profileId, CONTEXT, `price_dates_${TAG}`]
    );
    const registerId = await insertId(
        `INSERT INTO fiscal_registers (fiscal_profile_id, fiscal_location_id, crm_profile_key, register_alias, display_name, provider,
             provider_register_id, provider_license_ref, status, feature_enabled, acceptance_enabled, metadata)
         VALUES ($1, $2, $3, $4, 'Price dates', 'checkbox', $5, 'PRICE_DATES_REF', 'active', TRUE, TRUE, '{"expected_is_test":true}')`,
        [profileId, locationId, CONTEXT, `price_dates_${TAG}`, crypto.randomUUID()]
    );
    bindingId = await insertId(
        `INSERT INTO fiscal_cashier_bindings (fiscal_profile_id, fiscal_register_id, fiscal_location_id, crm_profile_key, user_id, provider,
             provider_cashier_id, provider_cashier_login_ref, status, capability_scope, cashier_name)
         VALUES ($1, $2, $3, $4, $5, 'checkbox', $6, 'PRICE_DATES_REF', 'active', ARRAY['payments.create'], 'Price dates')`,
        [profileId, registerId, locationId, CONTEXT, user.id, crypto.randomUUID()]
    );
    await pool.query(
        `INSERT INTO fiscal_sale_routes (route_option_id, business_context, fiscal_profile_id, fiscal_location_id, fiscal_register_id,
             mode, expected_is_test, status, feature_enabled, acceptance_enabled, shared_register_group, metadata)
         VALUES ('park_test', $1, $2, $3, $4, 'test', TRUE, 'active', TRUE, TRUE, 'shared_local_qa', '{}')`,
        [CONTEXT, profileId, locationId, registerId]
    );
    mapping = {
        fiscal_profile_id: profileId,
        fiscal_location_id: locationId,
        fiscal_register_id: registerId,
        crm_profile_key: CONTEXT
    };
});

after(async () => {
    await pool?.end();
});

async function createItem(name, price, { linked = true } = {}) {
    const id = `price_dates_${name}_${TAG}`;
    await pool.query(
        `INSERT INTO products (id, business_context, code, timeline_code, label, name, category, duration, price, is_active, availability_status)
         VALUES ($1, $2, $3, $3, $1, $1, 'price_dates', 0, $4, TRUE, 'active')`,
        [id, CONTEXT, name.slice(0, 5), price]
    );
    await pool.query(
        `INSERT INTO price_rules (code, name, value, unit, category, product_id) VALUES ($1, $1, $2, 'грн', 'price_dates', $3)`,
        [id, price, linked ? id : null]
    );
    await pool.query(
        `INSERT INTO fiscal_item_mappings (fiscal_profile_id, fiscal_register_id, crm_profile_key, source_type, item_type, item_code,
             fiscal_item_name, provider, tax_mode, status, business_context)
         VALUES ($1, $2, $3, 'catalog_sale', 'catalog_sale', $4, $4, 'checkbox', 'untaxed', 'active', $3)`,
        [mapping.fiscal_profile_id, mapping.fiscal_register_id, CONTEXT, id]
    );
    return id;
}

// Fiscal route lookup and rights have their own suites; everything about the price is real here.
const cashierStubs = {
    authorizer: async () => ({ ok: true }),
    routeResolver: async ({ businessContext, routeOptionId }) => ({
        routeOptionId, businessContext, mode: 'production', sharedTestRegister: false, mapping
    })
};

async function assertPriceEverywhere(id, expected, message) {
    const scope = { dbPool: pool, user, ...cashierStubs };
    const items = await sale.listCatalogItems({ ...scope, businessContext: CONTEXT, routeOptionId: 'park_test' });
    const { order } = await sale.createCatalogSalePaymentOrder({
        ...scope,
        idempotencyKey: `price-dates-${crypto.randomUUID()}`,
        body: {
            businessContext: CONTEXT,
            routeOptionId: 'park_test',
            cashierBindingId: Number(bindingId),
            tender: 'cash',
            items: [{ itemCode: id, quantityMillis: 1000 }]
        }
    });
    const stored = await pool.query('SELECT total_amount_minor FROM payment_orders WHERE id = $1', [order.id]);
    const booking = await resolveProductEffectivePrice(pool, id, { priceDate: kyivDay(0), businessContext: CONTEXT });
    assert.deepEqual({
        shown: Number(items.find(item => item.itemCode === id)?.priceMinor) / 100,
        charged: Number(stored.rows[0].total_amount_minor) / 100,
        booking: Number(booking.price)
    }, { shown: expected, charged: expected, booking: expected }, message);
}

const dateArrives = code => pool.query('UPDATE price_rules SET effective_from = $1 WHERE code = $2', [kyivDay(0), code]);

test('a scheduled price applies from its date and not before', async () => {
    const id = await createItem('sched', 100);
    await assertPriceEverywhere(id, 100, 'no schedule');
    await setPrice(id, { value: 150, effectiveFrom: scheduledFor(5) });
    await assertPriceEverywhere(id, 100, 'before the date');
    await dateArrives(id);
    await assertPriceEverywhere(id, 150, 'on the date');
});

test('the next schedule keeps the price that is already in force', async () => {
    const id = await createItem('again', 100);
    await setPrice(id, { value: 150, effectiveFrom: scheduledFor(5) });
    await dateArrives(id);
    await setPrice(id, { value: 200, effectiveFrom: scheduledFor(5) });
    await assertPriceEverywhere(id, 150, 'second schedule');
    await setPrice(id, { value: 120 });
    await assertPriceEverywhere(id, 120, 'changed right now');
});

test('editing a pending schedule never applies the pending price', async () => {
    const id = await createItem('pend', 100);
    await setPrice(id, { value: 150, effectiveFrom: scheduledFor(5) });
    await setPrice(id, { value: 170, effectiveFrom: scheduledFor(7) });
    await assertPriceEverywhere(id, 100, 'rescheduled');
});

test('moving only the date keeps the price in force', async () => {
    const id = await createItem('date', 100);
    await setPrice(id, { value: 150, effectiveFrom: scheduledFor(5) });
    await dateArrives(id);
    await setPrice(id, { effectiveFrom: scheduledFor(5) });
    await assertPriceEverywhere(id, 150, 'date only');
});

test('a newly linked product keeps its own price until the date', async () => {
    const id = await createItem('link', 100, { linked: false });
    await pool.query('UPDATE products SET price = 80 WHERE id = $1', [id]);
    await setPrice(id, { value: 150, effectiveFrom: scheduledFor(5), productId: id });
    await assertPriceEverywhere(id, 80, 'linked with a schedule');
});
