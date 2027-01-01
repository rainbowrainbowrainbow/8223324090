/**
 * Scheduled price changes for banquet rules against real PostgreSQL. These rules have
 * no linked product, so the price in force must survive in the rule itself until the
 * effective date. Bookings read it by the event date, like program prices.
 *
 * Run only through:
 *   npm run test:integration:admission-tickets:isolated
 */
'use strict';

const { after, before, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { applyBookingPackage, applyBookingPackageEntryCharge } = require('../../services/bookingPackage');
const { snapshotBanquetTermsForBooking } = require('../../services/banquetTerms');

const ENTRY_CODES = ['banquet_entry_weekday_child', 'banquet_entry_weekend_child'];
const OLD = {
    banquet_entry_weekday_child: 300,
    banquet_entry_weekend_child: 300,
    banquet_menu_minimum_room: 4000,
    banquet_recommended_deposit: 2000,
    banquet_cork_fee: 500,
    second_host: 700
};
const CODES = Object.keys(OLD);
let pool;
let token;
let savedRules;

function kyivDay(offset) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' })
        .format(new Date(Date.now() + offset * 24 * 60 * 60 * 1000));
}

async function request(method, pathname, body) {
    const response = await fetch(`${process.env.TEST_URL}${pathname}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000)
    });
    return { status: response.status, json: await response.json().catch(() => ({})) };
}

async function api(method, pathname, body) {
    const { status, json } = await request(method, pathname, body);
    assert.equal(status, 200, `${method} ${pathname}: ${JSON.stringify(json)}`);
    return json;
}

const setPrice = (code, body) => api('PUT', `/api/center/prices/${code}`, body);

// The prices a new booking for the event date gets from the booking services and form endpoints.
async function pricesOn(date) {
    const booking = await applyBookingPackageEntryCharge(pool, applyBookingPackage({
        date,
        category: 'kitchen',
        price: 1200,
        programBasePrice: 0,
        banquetGuests: 10,
        menuPositions: [{ productId: 'menu_test', title: 'Test', quantity: 2, unitPrice: 600, subtotal: 1200 }]
    }));
    const terms = { date, banquetGuests: 10, extraData: {} };
    await snapshotBanquetTermsForBooking(pool, terms);
    const menu = (await api('GET', `/api/bookings/banquet-menu-rules?date=${date}`)).rules;
    const host = await api('GET', `/api/bookings/extra-host-rate?date=${date}`);
    return {
        entry: booking.extraData.bookingPackage.entryCharge.unitPrice,
        cork: Number(terms.extraData.banquetTerms.join(' ').match(/Cork Fee - (\d+)/)[1]),
        minimum: menu.menuMinimums.room.requiredMenuMinimum,
        deposit: menu.recommendedDeposit.amount,
        host: host.hourlyRate
    };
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
    savedRules = (await pool.query('SELECT code, value FROM price_rules WHERE code = ANY($1::text[])', [CODES])).rows;
    assert.equal(savedRules.length, CODES.length, 'all rules are seeded by migrations');
});

beforeEach(async () => {
    for (const code of CODES) await setPrice(code, { value: OLD[code], effectiveFrom: null });
});

after(async () => {
    if (savedRules) {
        for (const { code, value } of savedRules) await setPrice(code, { value: Number(value), effectiveFrom: null });
    }
    await pool?.end();
});

const before5 = { entry: 300, cork: 500, minimum: 4000, deposit: 2000, host: 700 };
const from5 = { entry: 350, cork: 600, minimum: 4500, deposit: 2500, host: 800 };

async function scheduleAll() {
    const next = {
        banquet_entry_weekday_child: 350,
        banquet_entry_weekend_child: 350,
        banquet_menu_minimum_room: 4500,
        banquet_recommended_deposit: 2500,
        banquet_cork_fee: 600,
        second_host: 800
    };
    for (const code of CODES) await setPrice(code, { value: next[code], effectiveFrom: kyivDay(5) });
}

test('scheduled banquet prices apply only to events from the chosen date', async () => {
    await scheduleAll();
    assert.deepEqual(await pricesOn(kyivDay(1)), before5, 'event before the date');
    assert.deepEqual(await pricesOn(kyivDay(4)), before5, 'the last day of the old price');
    assert.deepEqual(await pricesOn(kyivDay(5)), from5, 'the first day of the new price');
    assert.deepEqual(await pricesOn(kyivDay(30)), from5, 'event after the date');

    const withoutDate = await api('GET', '/api/bookings/extra-host-rate');
    assert.equal(withoutDate.hourlyRate, 700, 'without an event date the price of today is used');
});

test('changing a pending price or its date keeps the price in force', async () => {
    await scheduleAll();
    for (const code of ENTRY_CODES) await setPrice(code, { value: 380, effectiveFrom: kyivDay(7) });
    assert.equal((await pricesOn(kyivDay(6))).entry, 300);
    assert.equal((await pricesOn(kyivDay(7))).entry, 380);

    for (const code of ENTRY_CODES) await setPrice(code, { effectiveFrom: kyivDay(9) });
    assert.equal((await pricesOn(kyivDay(8))).entry, 300);
    assert.equal((await pricesOn(kyivDay(9))).entry, 380);

    for (const code of ENTRY_CODES) await setPrice(code, { name: 'Renamed entry' });
    assert.equal((await pricesOn(kyivDay(8))).entry, 300, 'an edit without a price leaves the plan alone');
});

test('an immediate change replaces the pending one', async () => {
    await scheduleAll();
    for (const code of ENTRY_CODES) await setPrice(code, { value: 320 });
    assert.equal((await pricesOn(kyivDay(0))).entry, 320);
    assert.equal((await pricesOn(kyivDay(30))).entry, 320);
});

test('a new change after the planned one took effect keeps the latest price', async () => {
    await scheduleAll();
    // Time passes: the planned date arrives.
    await pool.query('UPDATE price_rules SET effective_from = $1::date WHERE code = ANY($2::text[])', [kyivDay(0), ENTRY_CODES]);
    assert.equal((await pricesOn(kyivDay(1))).entry, 350);
    for (const code of ENTRY_CODES) await setPrice(code, { value: 400, effectiveFrom: kyivDay(3) });
    assert.equal((await pricesOn(kyivDay(2))).entry, 350);
    assert.equal((await pricesOn(kyivDay(3))).entry, 400);
});

test('an hour later today is refused instead of changing the price at once', async t => {
    // Prices change by calendar day. Skip only the last Kyiv minute, when no later time exists.
    const now = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit' }).format(new Date());
    if (now === '23:59') return t.skip('no later minute today');
    for (const code of ['second_host', 'banquet_entry_weekday_child']) {
        const { status, json } = await request('PUT', `/api/center/prices/${code}`, { value: 999, effectiveFrom: `${kyivDay(0)}T23:59` });
        assert.equal(status, 400, JSON.stringify(json));
        assert.match(json.error, /з початку дня/);
    }
    const { rows } = await pool.query(`SELECT value FROM price_rules WHERE code = 'second_host'`);
    assert.equal(Number(rows[0].value), 700);
});

test('dates in the past and broken dates are refused', async () => {
    for (const effectiveFrom of [kyivDay(-1), `${kyivDay(-1)}T23:59`, '2099-02-31', 'завтра']) {
        const { status } = await request('PUT', '/api/center/prices/second_host', { value: 999, effectiveFrom });
        assert.equal(status, 400, effectiveFrom);
    }
    await setPrice('second_host', { value: 720, effectiveFrom: kyivDay(0) });
    assert.equal((await api('GET', '/api/bookings/extra-host-rate')).hourlyRate, 720, 'today means now');
});
