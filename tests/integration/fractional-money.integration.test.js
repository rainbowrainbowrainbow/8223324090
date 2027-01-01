'use strict';

/*
 * Whole-hryvnia database -> draft kopeck schema -> bookings priced, paid, refunded and reported to the kopeck.
 * Real migrated PostgreSQL, real HTTP server, invented data. The four SQL drafts live in tests/fixtures on purpose:
 * they change existing money columns and need the owner's approval before they may enter db/migrations.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { shiftCalendarDate } = require('../../utils/financeReporting');
const { uahDecimalToMinorUnits } = require('../../services/payments/money');
const { BASE_URL, getToken } = require('../helpers');

const DRAFTS = ['545_fractional_promo_percent.sql', '546_booking_money_numeric.sql',
    '547_booking_payment_receipts.sql', '548_exact_discount_switch.sql'];
const draft = name => fs.readFileSync(path.join(__dirname, '../fixtures/fractional-money', name), 'utf8');
const POLICY = 'net-half-up-v1';
const minor = value => Number(uahDecimalToMinorUnits(String(value ?? 0)));

test('a price with kopecks stays the same number in the booking, debt, payments, refunds and reports', {
    skip: process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER !== 'true', timeout: 300000
}, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, { ...process.env, DATABASE_URL: '' });
    assert.equal(target.isLocal, true, 'this test changes the schema and needs a disposable loopback database');
    const pool = new Pool({ connectionString: target.url.toString(), ssl: false, max: 4 });
    t.after(() => pool.end());
    const rows = async (sql, params) => (await pool.query(sql, params)).rows;
    const one = async (sql, params) => (await rows(sql, params))[0];
    const token = await getToken();

    async function call(method, route, body, status = 200, context = 'event_genix') {
        const response = await fetch(BASE_URL + route, { method, signal: AbortSignal.timeout(30000),
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'X-Business-Context': context },
            body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await response.text();
        assert.ok([status].flat().includes(response.status), `${method} ${route}: ${response.status} ${text.slice(0, 600)}`);
        try { return JSON.parse(text); } catch { return text; }
    }
    const { today } = await one(`SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text AS today`);

    // Catalogue items with the prices of the agreed control sums.
    const products = { P101: 101, P4320: 4320, P2200: 2200 };
    for (const [id, price] of Object.entries(products)) {
        await pool.query(`INSERT INTO products(id, code, timeline_code, label, name, category, duration, price)
            VALUES ($1::varchar, $1::varchar, $1::varchar, $1 || '(60)', 'Fixture ' || $1, 'quest', 60, $2)`, [id, price]);
    }
    const customerId = await call('POST', '/api/customers', { name: 'Клієнт Тестовий', phone: '+380500000001', source: 'instagram' }, [200, 201])
        .then(body => (body.customer || body).id);

    let line = 0;
    async function book(productId, fields = {}, status = 200) {
        const id = 'fractional_line_' + (++line);
        const future = shiftCalendarDate(today, 40 + line);
        await pool.query(`INSERT INTO lines_by_date(business_context, date, line_id, name, color, from_sheet)
            VALUES ('event_genix', $1, $2, $3, '#2563EB', false)`, [future, id, 'Ведучий ' + line]);
        await pool.query(`INSERT INTO timeline_resources(business_context, resource_id, type, name, is_active)
            VALUES ('event_genix', $1, 'room', $2, true)`, [id, 'Кімната ' + line]);
        const price = products[productId];
        const body = await call('POST', '/api/bookings', { date: future, time: '12:00', lineId: id, room: 'Кімната ' + line, roomResourceId: id,
            programId: productId, programCode: productId, label: productId + '(60)', programName: 'Fixture ' + productId, category: 'quest',
            duration: 60, price, programBasePrice: price, hosts: 1, kidsCount: 10, customerId, status: 'confirmed',
            groupName: 'Свято ' + line, notes: 'fixture', ...fields }, status);
        return body.booking?.id || body;
    }
    // Bookings are made for a free future day, then moved: debts and shift reports look at today.
    async function moveToToday(id) {
        await pool.query('UPDATE bookings SET date = $2 WHERE id = $1', [id, today]);
        await pool.query(`UPDATE finance_transactions SET date = $2 WHERE booking_id = $1 AND type = 'income'`, [id, today]);
    }
    const stored = id => one(`SELECT price::text, original_price::text, discount_amount::text, paid_amount::text, payment_status, status,
        extra_data->'promotion' AS promotion FROM bookings WHERE id = $1`, [id]);
    const debtOf = async id => {
        const list = await call('GET', '/api/finance/debts');
        return { debt: list.debts.find(row => row.bookingId === id)?.debtAmount ?? 0, total: list.totalDebt };
    };
    const payment = (amount, expectedDebt) => ({ amount, expectedDebt, date: today, currency: 'UAH', paymentMethod: 'cash', requestId: randomUUID() });
    const pay = (id, body, status) => call('POST', `/api/finance/debts/${id}/mark-paid`, body, status);
    const payments = id => rows(`SELECT id, amount::text FROM finance_transactions WHERE booking_id = $1 AND type = 'payment' ORDER BY id`, [id]);
    // Holds the booking until every request waits for it, so the payments really meet and timing decides nothing.
    async function payTogether(id, bodies) {
        const holder = await pool.connect();
        let answers;
        try {
            await holder.query('BEGIN');
            await holder.query('SELECT 1 FROM bookings WHERE id = $1 FOR UPDATE', [id]);
            answers = Promise.all(bodies.map(body => pay(id, body, [200, 409])));
            const deadline = Date.now() + 10000;
            for (let waiting = 0; waiting < bodies.length;) {
                assert.ok(Date.now() < deadline, 'every payment must reach the booking');
                await new Promise(resolve => setTimeout(resolve, 10));
                ({ waiting } = await one(`SELECT COUNT(*)::int AS waiting FROM pg_stat_activity
                    WHERE datname = current_database() AND wait_event_type = 'Lock'`));
            }
        } finally {
            await holder.query('COMMIT');
            holder.release();
        }
        return answers;
    }

    const createCode = (code, value, status = [200, 201]) => call('POST', '/api/loyalty/discounts',
        { code, name: 'Fixture ' + code, type: 'percent', value, category: 'all', min_order: 0 }, status);
    await createCode('TEN', 10);

    const old = {};
    const legacyRows = async () => JSON.stringify(await rows(`
        SELECT 'booking' AS kind, id, price::numeric, original_price::numeric, discount_amount::numeric, paid_amount::numeric,
            payment_status, status, extra_data::text AS extra FROM bookings WHERE id = ANY($1::text[])
        UNION ALL SELECT 'money', id::text, amount::numeric, NULL, NULL, NULL, type, payment_method, booking_id
            FROM finance_transactions WHERE booking_id = ANY($1::text[]) OR booking_id IS NULL
        UNION ALL SELECT 'use', reference, NULL, NULL, NULL, NULL, state, kind, NULL
            FROM promotion_uses WHERE reference = ANY($1::text[]) ORDER BY 1, 2`, [Object.values(old)]));
    let before;

    await t.test('whole hryvnias before the schema change: 101 with 10% is 91, as today', async () => {
        old.discount = await book('P101', { promoCode: 'TEN' });
        old.plain = await book('P2200');
        old.partial = await book('P2200');
        for (const id of Object.values(old)) await moveToToday(id);
        const saved = await stored(old.discount);
        assert.deepEqual([saved.price, saved.original_price, saved.discount_amount], ['91', '101', '10']);
        assert.equal(saved.promotion.roundingPolicy, undefined);
        await pay(old.discount, { amount: 91, expectedDebt: 91, date: today, paymentMethod: 'cash' });
        await pay(old.partial, { amount: 700, expectedDebt: 2200, date: today, paymentMethod: 'card' });
        await call('POST', '/api/finance/transactions', { type: 'expense', amount: 420, date: today, payment_method: 'cash', description: 'fixture' }, 201);
        await pay(old.partial, { amount: 0.5, expectedDebt: 1500, date: today, paymentMethod: 'cash' }, 400);
        before = await legacyRows();
    });

    const reportRoutes = [`/api/finance/dashboard?from=${today}&to=${today}`, '/api/finance/debts', '/api/finance/forecast?days=30',
        `/api/finance/report/pnl?year=${today.slice(0, 4)}&month=${Number(today.slice(5, 7))}`, '/api/finance/advanced-dashboard',
        `/api/finance/transactions?from=${today}&to=${today}`];
    const reports = async () => JSON.stringify(await Promise.all(reportRoutes.map(route => call('GET', route))),
        (key, value) => /generated|updated_?at|requestId/i.test(key) ? undefined : value);
    let reportsBefore;

    await t.test('the drafts change types under the running server and leave every stored amount and report as it was', async () => {
        reportsBefore = await reports();
        const client = await pool.connect();
        try {
            for (const name of DRAFTS) {
                await client.query('BEGIN');
                await client.query(draft(name));
                await client.query('COMMIT');
            }
            // A second run finds nothing to do.
            for (const name of DRAFTS) {
                await client.query('BEGIN');
                await client.query(draft(name));
                await client.query('COMMIT');
            }
        } finally { client.release(); }
        const { rows: types } = await pool.query(`SELECT DISTINCT data_type FROM information_schema.columns WHERE table_schema = 'public'
            AND (table_name, column_name) IN (('bookings','price'),('bookings','original_price'),('bookings','discount_amount'),
                ('bookings','paid_amount'),('finance_transactions','amount'),('customers','total_spent'))`);
        assert.deepEqual(types, [{ data_type: 'numeric' }]);
        assert.equal(await legacyRows(), before);
        assert.equal(await reports(), reportsBefore);
    });

    const made = {};
    await t.test('the switch is off after the migration: the same code still gives whole hryvnias', async () => {
        // Another company may already count to the kopeck. It changes nothing here.
        await call('PUT', '/api/loyalty/promos/exact', { enabled: true }, 200, 'dar');
        const switches = await Promise.all(['dar', 'event_genix'].map(context => call('GET', '/api/loyalty/promos', undefined, 200, context)));
        assert.deepEqual(switches.map(settings => settings.exactDiscounts), [true, false]);
        await createCode('OFF125', 12.5, 422);
        made.off = await book('P101', { promoCode: 'TEN' });
        assert.equal((await stored(made.off)).price, '91');
        await call('PUT', '/api/loyalty/promos/exact', { enabled: true });
    });

    await t.test('control sums are stored to the kopeck together with the rule they were calculated by', async () => {
        for (const [code, value] of [['HALF125', 12.5], ['P1255', 12.55], ['ALL', 100], ['ZERO', 0]]) await createCode(code, value);
        await createCode('THREE', 12.555, 422);
        await createCode('OVER', 101, 422);
        const expected = [['ten', 'P101', 'TEN', '90.9', '10.1'], ['main', 'P101', 'HALF125', '88.38', '12.62'],
            ['big', 'P4320', 'P1255', '3777.84', '542.16'], ['limit', 'P101', 'ALL', '1.01', '99.99']];
        // The company limit is 1-99% by an existing database rule, so a 100% code gives the limit, not a free booking.
        await call('PUT', '/api/loyalty/promos/cap', { capPercent: 99 });
        for (const [key, product, code, price, saving] of expected) {
            made[key] = await book(product, { promoCode: code, promoExpectedPrice: Number(price) });
            const saved = await stored(made[key]);
            assert.deepEqual([saved.price, saved.original_price, saved.discount_amount], [price, String(products[product]), saving], code);
            assert.equal(saved.promotion.roundingPolicy, POLICY);
            assert.equal(minor(saved.promotion.finalPrice) + minor(saved.promotion.discountAmount), minor(saved.promotion.originalPrice));
            const income = await rows(`SELECT amount::text FROM finance_transactions WHERE booking_id = $1 AND type = 'income'`, [made[key]]);
            assert.deepEqual(income.map(row => row.amount), [price], 'the ledger holds the same price');
        }
        // Without a customer, because a loyalty level may be better than 0%.
        made.zero = await book('P101', { promoCode: 'ZERO', promoExpectedPrice: 101, customerId: null });
        assert.deepEqual(await stored(made.zero).then(row => [row.price, row.discount_amount, row.promotion]), ['101', '0', null]);
        // A price seen before the code changed is refused, a missing price is not a zero.
        await book('P101', { promoCode: 'HALF125', promoExpectedPrice: 88.37 }, 409);
    });

    await t.test('the debt list names the price before the discount only while the parts add up', async () => {
        const parts = async id => {
            const { debts } = await call('GET', '/api/finance/debts');
            const debt = debts.find(row => row.bookingId === id);
            return [debt.originalPrice, debt.discountAmount, debt.price, debt.amountScale];
        };
        await moveToToday(made.off);
        await moveToToday(made.ten);
        assert.deepEqual(await parts(made.ten), [101, 10.1, 90.9, 2]);
        assert.deepEqual(await parts(made.off), [101, 10, 91, undefined]);
        await pool.query('UPDATE bookings SET price = 95 WHERE id = $1', [made.off]);
        assert.deepEqual(await parts(made.off), [undefined, undefined, 95, undefined]);
        await pool.query('UPDATE bookings SET price = 91 WHERE id = $1', [made.off]);
    });

    await t.test('88,38 is paid as 50,00 and 38,37, then the last kopeck closes the debt', async () => {
        const id = made.main;
        await moveToToday(id);
        const others = (await debtOf(id)).total - 88.38;
        const debt = async expected => {
            const state = await debtOf(id);
            assert.equal(state.debt, expected);
            assert.equal(minor(state.total.toFixed(2)), Math.round((others + expected) * 100));
        };
        await debt(88.38);
        for (const amount of ['12.555', '-1', null, '', 0, true, '1e2', '0.0001', 1.005, '0.00', 'NaN', '2147483648']) {
            await pay(id, payment(amount, 88.38), 400);
        }
        for (const wrong of [{ requestId: undefined }, { requestId: 'X' }, { currency: 'EUR' }, { expectedDebt: null }, { date: '2026-02-30' }]) {
            await pay(id, { ...payment(1, 88.38), ...wrong }, 400);
        }
        await pay(id, payment(1, 88.37), 409);
        await pay(id, payment('88,39', '88,38'), 400);
        assert.deepEqual(await payments(id), []);

        // The connection breaks after COMMIT: the money is recorded, the answer never arrives.
        const first = payment('50,00', '88,38');
        await new Promise((resolve, reject) => {
            const url = new URL(`${BASE_URL}/api/finance/debts/${id}/mark-paid`);
            const body = JSON.stringify(first);
            const request = http.request(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body), 'X-Business-Context': 'event_genix' } }, response => response.destroy());
            request.on('error', () => {});
            request.end(body);
            const deadline = Date.now() + 10000;
            (async function wait() {
                if ((await payments(id)).length) { request.destroy(); return resolve(); }
                if (Date.now() > deadline) return reject(new Error('the payment was not recorded'));
                setTimeout(wait, 20);
            })().catch(reject);
        });
        const [recorded] = await payments(id);
        const replay = await pay(id, first);
        assert.equal(replay.transactionId, recorded.id, 'the retry returns the payment that is already there');
        assert.equal(replay.debtAmount, 38.38);
        assert.deepEqual(await pay(id, { ...first, amount: '50.00' }), replay, 'the same sum written with a dot is the same request');
        await pay(id, { ...first, amount: 49.99 }, 409);
        assert.equal((await payments(id)).length, 1);
        await debt(38.38);

        const second = payment('38,37', 38.38);
        const [clickOne, clickTwo] = await payTogether(id, [second, second]);
        assert.deepEqual(clickOne, clickTwo, 'a double click is one payment');
        assert.equal((await payments(id)).length, 2);
        await debt(0.01);
        assert.equal((await stored(id)).payment_status, 'partial');

        const lastKopeck = [payment(0.01, 0.01), payment('0,01', '0,01')];
        const race = await payTogether(id, lastKopeck);
        assert.equal(race.filter(answer => answer.success).length, 1, 'two tabs cannot take the same kopeck twice');
        assert.equal((await payments(id)).length, 3);
        await debt(0);
        assert.deepEqual(await stored(id).then(row => [row.price, row.paid_amount, row.payment_status]), ['88.38', '88.38', 'paid']);
        made.lastPayment = { body: lastKopeck[race.findIndex(answer => answer.success)], id: race.find(answer => answer.success).transactionId };
    });

    await t.test('a cancelled kopeck returns to the debt and its old request cannot post it again', async () => {
        const id = made.main;
        await call('DELETE', '/api/finance/transactions/' + made.lastPayment.id);
        await call('DELETE', '/api/finance/transactions/' + made.lastPayment.id, undefined, 404);
        assert.equal((await debtOf(id)).debt, 0.01);
        assert.equal((await stored(id)).payment_status, 'partial');
        await pay(id, made.lastPayment.body, 409);
        assert.equal((await debtOf(id)).debt, 0.01);
        await pay(id, payment('0,01', '0,01'));
        assert.equal((await debtOf(id)).debt, 0);
        assert.deepEqual((await payments(id)).map(row => row.amount), ['50', '38.37', '0.01']);
    });

    await t.test('two register sales and a refund of the one-kopeck sale bring back exactly one kopeck', async () => {
        // Synthetic register rows: no provider is called and nothing is fiscalised.
        const id = made.register = await book('P101', { promoCode: 'HALF125', promoExpectedPrice: 88.38, customerId: null });
        await moveToToday(id);
        const { id: profile } = await one(`INSERT INTO fiscal_profiles(crm_profile_key, legal_entity_key, legal_entity_name)
            VALUES ('event_genix', 'fractional_fixture', 'Fixture') RETURNING id`);
        const { id: location } = await one(`INSERT INTO fiscal_locations(fiscal_profile_id, crm_profile_key, location_alias, display_name)
            VALUES ($1, 'event_genix', 'fractional_fixture', 'Fixture') RETURNING id`, [profile]);
        const { id: register } = await one(`INSERT INTO fiscal_registers(fiscal_profile_id, fiscal_location_id, crm_profile_key, register_alias, display_name)
            VALUES ($1, $2, 'event_genix', 'fractional_fixture', 'Fixture') RETURNING id`, [profile, location]);
        const sale = async (amount, method) => (await one(`INSERT INTO payment_orders(fiscal_profile_id, fiscal_register_id, source_type, source_id,
                order_key, idempotency_key, payment_method, total_amount_minor, payment_status, status, confirmed_at)
            VALUES ($1, $2, 'booking', $3, $4, $4, $5, $6, 'confirmed', 'payment_recorded', NOW()) RETURNING id`,
        [profile, register, id, randomUUID(), method, amount])).id;
        await sale(8837, 'card_terminal');
        assert.equal((await debtOf(id)).debt, 0.01);
        const kopeck = await sale(1, 'cash');
        assert.equal((await debtOf(id)).debt, 0);
        // The register leaves paid_amount alone, yet a whole-hryvnia price could not hold its kopecks: the code stays.
        const current = await call('GET', '/api/bookings/detail/' + id).then(body => body.booking || body);
        const save = (fields, status) => call('PUT', '/api/bookings/' + id, { ...current, programBasePrice: 101, price: 101,
            promoCode: 'HALF125', promoExpectedPrice: 88.38, ...fields }, status);
        for (const change of [{ promoCode: '', promoExpectedPrice: 101 }, { promoCode: 'TEN', promoExpectedPrice: 90.9 }]) {
            assert.equal((await save(change, 409)).code, 'promo_paid');
        }
        await save({ notes: 'після каси' });
        assert.deepEqual(await stored(id).then(row => [row.price, row.paid_amount]), ['88.38', '0']);
        assert.equal((await debtOf(id)).debt, 0);
        // The balance cached in the booking may stay above the register after a refund.
        await pool.query(`UPDATE bookings SET paid_amount = 88.38, payment_status = 'paid' WHERE id = $1`, [id]);
        await pool.query(`INSERT INTO payment_refunds(fiscal_profile_id, payment_order_id, amount_minor, refund_method, money_refund_status,
            completed_at, idempotency_key, reason) VALUES ($1, $2, 1, 'cash', 'refunded', NOW(), $3, 'Fixture')`, [profile, kopeck, randomUUID()]);
        assert.equal((await debtOf(id)).debt, 0.01, 'the refund is recorded');
        await pool.query(`UPDATE payment_orders SET payment_status = 'refunded', status = 'refunded' WHERE id = $1`, [kopeck]);
        assert.equal((await debtOf(id)).debt, 0.01, 'the sale is closed as refunded, the kopeck is not counted twice');
        const paid = await pay(id, payment(0.01, 0.01));
        assert.deepEqual([paid.debtAmount, paid.paymentStatus, (await stored(id)).paid_amount], [0, 'paid', '88.38']);
    });

    await t.test('saving a booking keeps its price: notes, a changed base price, a removed code and a cancellation', async () => {
        const id = made.edit = await book('P101', { promoCode: 'HALF125', promoExpectedPrice: 88.38, customerId: null });
        const save = async (fields, status) => {
            const current = await call('GET', '/api/bookings/detail/' + id);
            return call('PUT', '/api/bookings/' + id, { ...(current.booking || current), programBasePrice: 101, price: 101,
                promoCode: 'HALF125', ...fields }, status);
        };
        const money = async () => { const row = await stored(id); return [row.price, row.original_price, row.discount_amount, row.promotion?.roundingPolicy ?? null]; };
        await save({ notes: 'змінено лише нотатку', promoExpectedPrice: 88.38 });
        assert.deepEqual(await money(), ['88.38', '101', '12.62', POLICY]);
        // The discount setting changes later. The saved booking keeps the rule of rounding, not the old percent.
        await call('PUT', '/api/loyalty/promos/exact', { enabled: false });
        await save({ notes: 'після вимкнення', promoExpectedPrice: 88.38 });
        assert.deepEqual(await money(), ['88.38', '101', '12.62', POLICY]);
        await call('PUT', '/api/loyalty/promos/exact', { enabled: true });
        await save({ promoCode: '', promoExpectedPrice: 101 });
        assert.deepEqual(await money(), ['101', null, '0', null]);
        await save({ promoCode: 'TEN', promoExpectedPrice: 90.9 });
        assert.deepEqual(await money(), ['90.9', '101', '10.1', POLICY]);
        const ledger = () => rows(`SELECT amount::text FROM finance_transactions WHERE booking_id = $1 AND type = 'income'`, [id]);
        assert.deepEqual(await ledger(), [{ amount: '90.9' }]);
        await call('DELETE', '/api/bookings/' + id);
        assert.deepEqual(await ledger(), []);
        assert.deepEqual(await rows(`SELECT DISTINCT state FROM promotion_uses WHERE reference = $1`, [id]), [{ state: 'cancelled' }]);
    });

    await t.test('an exact discount that was given stays when its code ends, also in an offer that kept only the amount', async () => {
        const id = await book('P101', { promoCode: 'HALF125', promoExpectedPrice: 88.38, customerId: null });
        const rule = change => pool.query(`UPDATE discount_codes SET ${change} WHERE code = 'HALF125'`);
        await rule('value = 5, valid_until = CURRENT_DATE - 1');
        await pool.query("UPDATE products SET price = 120 WHERE id = 'P101'");
        for (const offer of ["extra_data->'promotion'", "(extra_data->'promotion') - 'terms'"]) {
            await pool.query(`UPDATE bookings SET extra_data = jsonb_set(extra_data, '{promotion}', ${offer}) WHERE id = $1`, [id]);
            await call('PUT', '/api/bookings/' + id, { notes: 'Лише нотатка' });
            const saved = await stored(id);
            assert.deepEqual([saved.price, saved.original_price, saved.discount_amount, saved.promotion.roundingPolicy], ['88.38', '101', '12.62', POLICY]);
        }
        await rule('value = 12.5, valid_until = NULL');
        await pool.query("UPDATE products SET price = 101 WHERE id = 'P101'");
    });

    const halfPrice = { promoCode: 'HALF125', promoExpectedPrice: 88.38 };
    const bookToday = async (fields = halfPrice) => { const id = await book('P101', fields); await moveToToday(id); return id; };

    await t.test('two different payments at the same moment: one is taken, the other must look at the new debt', async () => {
        const id = await bookToday();
        const both = await payTogether(id, [payment('40,00', '88,38'), payment('30,38', '88,38')]);
        assert.equal(both.filter(answer => answer.success).length, 1);
        const [taken, ...more] = await payments(id);
        assert.deepEqual(more, []);
        assert.equal(minor(taken.amount) + minor((await debtOf(id)).debt), 8838);
    });

    await t.test('the discount of a partly paid booking cannot be changed', async () => {
        const id = await book('P101', { ...halfPrice, customerId: null });
        await pay(id, payment('50,50', '88,38'));
        const current = await call('GET', '/api/bookings/detail/' + id).then(body => body.booking || body);
        for (const change of [{ promoCode: '', promoExpectedPrice: 101 }, { promoCode: 'TEN', promoExpectedPrice: 90.9 }]) {
            const refused = await call('PUT', '/api/bookings/' + id, { ...current, programBasePrice: 101, price: 101, ...change }, 409);
            assert.equal(refused.code, 'promo_paid');
        }
        assert.deepEqual(await stored(id).then(row => [row.price, row.paid_amount, row.payment_status]), ['88.38', '50.5', 'partial']);
    });

    await t.test('a confirmed deposit lowers the debt, a withdrawn one returns it', async () => {
        const id = await bookToday({ ...halfPrice, customerId: null });
        const { id: deposit } = await one(`INSERT INTO banquet_deposits(business_context, primary_booking_id, amount, status, accounting_status)
            VALUES ('event_genix', $1, 50, 'manager_reported', 'Не перевірено') RETURNING id`, [id]);
        const decide = (body, status) => call('PATCH', `/api/banquet-deposits/${deposit}/accounting`, body, status);
        assert.equal((await debtOf(id)).debt, 88.38, 'a reported deposit is not money yet');
        await decide({ accountingStatus: 'Підтверджено', paidAmount: 50.5, paymentMethod: 'cash' }, [400, 422]);
        await decide({ accountingStatus: 'Підтверджено', paidAmount: 50, paymentMethod: 'cash' });
        assert.equal((await debtOf(id)).debt, 38.38);
        // A deposit is whole hryvnias, so the code may still change, as before the package.
        for (const [promoCode, promoExpectedPrice, debt] of [['', 101, 51], ['TEN', 90.9, 40.9], ['HALF125', 88.38, 38.38]]) {
            const current = await call('GET', '/api/bookings/detail/' + id).then(body => body.booking || body);
            await call('PUT', '/api/bookings/' + id, { ...current, programBasePrice: 101, price: 101, promoCode, promoExpectedPrice });
            assert.equal((await debtOf(id)).debt, debt, promoCode);
        }
        await pay(id, payment('38,39', '38,38'), 400);
        assert.equal((await pay(id, payment('38,38', '38,38'))).paymentStatus, 'paid');
        assert.equal((await debtOf(id)).debt, 0);
        await decide({ accountingStatus: 'Оплату не знайдено' });
        assert.equal((await debtOf(id)).debt, 50);
    });

    await t.test('the old cash shift counts kopecks while it is open and keeps a whole sum when it is closed', async () => {
        await call('POST', '/api/finance/shift/open', { openingCash: 100 }, 201);
        await pay(await bookToday(), payment('50,38', '88,38'));
        const { shift } = await call('GET', '/api/finance/shift/current');
        assert.deepEqual([shift.cashIncome, shift.expectedCash], [50.38, 150.38]);
        await call('POST', '/api/finance/shift/close', { closingCash: 150.38 }, 400);
        const { summary } = await call('POST', '/api/finance/shift/close', { closingCash: 150 });
        assert.deepEqual([summary.cashIncome, summary.expectedCash, summary.difference], [50.38, 150, 0]);
    });

    await t.test('the manual ledger takes the same price and then owns the payments of the booking', async () => {
        const service = require('../../services/financeMoneyMovements').createFinanceMoneyService(pool);
        const actor = await one('SELECT id, username FROM users WHERE username = $1', [process.env.TEST_USER]);
        const run = (command, fields) => service.execute({ businessContext: 'event_genix', actor }, { command, idempotencyKey: randomUUID(), ...fields });
        const { id: accountId } = await one(`INSERT INTO finance_accounts(name, type, business_context, is_active, created_by)
            VALUES ('Fixture bank', 'bank', 'event_genix', true, 'fixture') RETURNING id`);
        await run('enroll', { accountId, openingMinor: '0', reason: 'Fixture' });
        const bookingId = await bookToday();
        const receipts = [];
        for (const amountMinor of ['5000', '3837', '1']) receipts.push(await run('booking_receipt', { accountId, bookingId, amountMinor }));
        await assert.rejects(run('booking_receipt', { accountId, bookingId, amountMinor: '1' }), { status: 409 });
        assert.equal((await debtOf(bookingId)).debt, 0);
        // Like the register, the ledger leaves paid_amount alone and still holds the code.
        const current = await call('GET', '/api/bookings/detail/' + bookingId).then(body => body.booking || body);
        const removed = await call('PUT', '/api/bookings/' + bookingId, { ...current, programBasePrice: 101, price: 101, promoCode: '', promoExpectedPrice: 101 }, 409);
        assert.deepEqual([removed.code, (await stored(bookingId)).paid_amount], ['promo_paid', '0']);
        await run('refund', { originalId: receipts[2].operationId, amountMinor: '1', reason: 'Fixture' });
        assert.equal((await debtOf(bookingId)).debt, 0.01);
        await pay(bookingId, payment(0.01, 0.01), 409);
    });

    await t.test('the income of a booking keeps its kopecks when its category and note change', async () => {
        const id = await bookToday();
        const income = () => one(`SELECT id, amount::text, description FROM finance_transactions WHERE booking_id = $1 AND type = 'income'`, [id]);
        const route = '/api/finance/transactions/' + (await income()).id;
        await call('PUT', route, { type: 'income', date: today, description: 'Новий коментар', categoryId: null });
        assert.deepEqual(await income().then(row => [row.amount, row.description]), ['88.38', 'Новий коментар']);
        await call('PUT', route, { amount: 88.39 }, 400);
    });

    // PostgreSQL returns numeric as text. One line of the protected booking block turns it into a number again.
    await t.test('a booking price reaches the browser as a number', { todo: 'RED-EG-MAPPER-02 waits for the owner' }, async () => {
        const list = await call('GET', '/api/bookings/' + today);
        const detail = await call('GET', '/api/bookings/detail/' + made.main);
        for (const booking of [(list.bookings || list).find(row => row.id === made.main), detail.booking || detail]) {
            assert.equal(Number(booking.price), 88.38);
            assert.equal(typeof booking.price, 'number');
        }
    });

    await t.test('a failed ledger write leaves no booking, no reserved discount and no money row', async () => {
        const counts = () => one(`SELECT (SELECT COUNT(*) FROM bookings) AS bookings, (SELECT COUNT(*) FROM promotion_uses) AS uses,
            (SELECT COUNT(*) FROM finance_transactions) AS money`);
        const state = await counts();
        await pool.query(`ALTER TABLE finance_transactions ADD CONSTRAINT fixture_failure CHECK (amount <> 88.38) NOT VALID`);
        try {
            await book('P101', { promoCode: 'HALF125', promoExpectedPrice: 88.38 }, [400, 409, 422, 500, 503]);
        } finally {
            await pool.query('ALTER TABLE finance_transactions DROP CONSTRAINT fixture_failure');
        }
        assert.deepEqual(await counts(), state);
    });

    await t.test('kopecks cannot reach the rest of the ledger', async () => {
        await call('POST', '/api/finance/transactions', { type: 'income', amount: 10.5, date: today, payment_method: 'cash' }, 400);
        for (const [sql, params] of [
            [`INSERT INTO finance_transactions(type, amount, date, business_context) VALUES ('expense', 10.88, $1, 'event_genix')`, [today]],
            [`INSERT INTO finance_transactions(type, amount, date, business_context, booking_id) VALUES ('income', 10.88, $1, 'event_genix', $2)`, [today, old.plain]],
            ...['certificate_id', 'account_id', 'staff_id'].map(owner => [`INSERT INTO finance_transactions(type, amount, date, business_context, booking_id, ${owner})
                VALUES ('income', 10.88, $1, 'event_genix', $2, 1)`, [today, made.main]]),
            [`UPDATE bookings SET price = 91.5 WHERE id = $1`, [old.discount]],
            [`UPDATE bookings SET price = 88.375 WHERE id = $1`, [made.main]],
            [`UPDATE bookings SET price = 88.375, discount_amount = 12.625, extra_data = jsonb_set(extra_data, '{promotion}',
                extra_data->'promotion' || '{"finalPrice":88.375,"discountAmount":12.625}') WHERE id = $1`, [made.main]],
            [`UPDATE bookings SET price = 88 WHERE id = $1`, [made.main]],
            [`UPDATE bookings SET price = 'NaN' WHERE id = $1`, [made.main]]
        ]) await assert.rejects(pool.query(sql, params), { code: '23514' }, sql);
    });

    await t.test('every report counts the same kopecks as the stored rows', async () => {
        await moveToToday(made.big);
        await pay(made.big, { ...payment('1000,55', '3777,84'), paymentMethod: 'card' });
        const { held } = await one(`SELECT SUM(price) AS held FROM bookings WHERE date = $1 AND status = 'confirmed' AND linked_to IS NULL`, [today]);
        const { received } = await one(`SELECT (SELECT SUM(amount) FROM finance_transactions WHERE type = 'payment' AND date = $1)
            + (SELECT SUM(total_amount_minor) / 100 FROM payment_orders) - (SELECT SUM(amount_minor) / 100 FROM payment_refunds) AS received`, [today]);
        const dashboard = await call('GET', reportRoutes[0]);
        assert.equal(dashboard.totals.held, Number(held));
        assert.equal(dashboard.totals.received, Number(received));
        // The day chart draws numbers only: a sum that arrives as text would read as "no data".
        const { expense } = await one(`SELECT SUM(amount)::float8 AS expense FROM finance_transactions WHERE type = 'expense' AND date = $1`, [today]);
        const { dailyFinance: [day] } = await call('GET', `/api/analytics/charts?from=${today}&to=${today}`);
        assert.deepEqual([day.income, day.received, day.expense], [Number(held), Number(received), expense]);
        const pnl = await call('GET', reportRoutes[3]);
        assert.equal(minor(pnl.summary.totalIncome) % 100, minor(held) % 100, 'the monthly result keeps the kopecks');
        const csv = await call('GET', `/api/finance/export?from=${today}&to=${today}`);
        assert.match(csv, /;1000,55;/);
        assert.match(csv, /;0,01;/);
        const total = await one(`SELECT c.total_spent::text AS kept, SUM(b.price)::text AS counted FROM customers c JOIN bookings b ON b.customer_id = c.id
            WHERE c.id = $1 AND b.status = 'confirmed' GROUP BY c.id`, [customerId]);
        assert.equal(total.kept, total.counted);
    });

    await t.test('90,90 and 90,10 are 90,50 on average in every report, whole prices keep a whole average', async () => {
        await createCode('P1079', 10.79);
        const withCode = (promoCode, promoExpectedPrice) => ['P101', { promoCode, promoExpectedPrice, customerId: null, createdBy: 'fixture' }];
        const averages = [];
        const days = [];
        for (const [month, bookings] of [['2099-05', [withCode('TEN', 90.9), withCode('P1079', 90.1)]], ['2099-06', [['P101', { createdBy: 'fixture' }], ['P2200', { createdBy: 'fixture' }]]]]) {
            for (const booking of bookings) await pool.query('UPDATE bookings SET date = $2 WHERE id = $1', [await book(...booking), month + '-04']);
            const range = `from=${month}-04&to=${month}-04`;
            const [overview, list, conversion, sales, revenue] = await Promise.all([`analytics/overview?${range}`, `analytics/bookings?${range}`,
                `analytics/conversion?year=2099&month=${Number(month.slice(5))}`, `analytics/product-sales?month=${month}`, `stats/revenue?${range}`]
                .map(route => call('GET', '/api/' + route)));
            averages.push([overview.bookings.avgCheck, list.totals.avg_check, conversion.managers[0].avg_check, sales.totals.avgPrice, revenue.totals.average]);
            // The centre adds whole days up itself: 90.90 + 90.10 is 181, so the day says whether a price in it has kopecks.
            days.push(...revenue.daily.map(day => [day.confirmedRevenue, day.confirmedCount, day.confirmedHasKopecks]));
        }
        assert.deepEqual(averages, [Array(5).fill(90.5), Array(5).fill(1151)]);
        assert.deepEqual(days, [[181, 2, true], [2301, 2, undefined]]);
        // Its card counts confirmed bookings, so a preliminary price with kopecks does not mark the day.
        const [whole, preliminary] = [await book('P101', { createdBy: 'fixture' }), await book(...withCode('TEN', 90.9))];
        await pool.query(`UPDATE bookings SET date = '2099-07-04', status = CASE id WHEN $1 THEN 'preliminary' ELSE status END WHERE id IN ($1, $2)`, [preliminary, whole]);
        const { daily: [day] } = await call('GET', '/api/stats/revenue?from=2099-07-04&to=2099-07-04');
        assert.deepEqual([day.revenue, day.confirmedRevenue, day.confirmedCount, day.confirmedHasKopecks], [191.9, 101, 1, undefined]);
        const { programs } = await call('GET', '/api/center/program-performance?from=2099-05-04&to=2099-05-04');
        assert.equal(programs[0].avg_price, 90.5);
        // The first screen of the centre and the trends count today.
        const { average } = await one(`SELECT ROUND(AVG(price), 2)::float8 AS average FROM bookings
            WHERE date = $1 AND status = 'confirmed' AND linked_to IS NULL`, [today]);
        assert.equal((await call('GET', '/api/center/overview')).kpi.today.avgCheck, average);
        const { incidents } = await call('GET', '/api/center/operations/today');
        const debts = incidents.filter(issue => issue.type === 'payment_pending').map(issue => issue.detail);
        assert.ok(debts.some(text => text.includes(',')) && debts.every(text => /^Борг \d+(,\d{2})? грн$/.test(text)), debts.join(' | '));
        assert.equal((await call('GET', '/api/stats/trends?period=day')).current.average, average);
    });

    await t.test('rows written before the schema change are still the same', async () => {
        const after = JSON.parse(await legacyRows());
        const kept = new Set(after.map(row => JSON.stringify(row)));
        for (const row of JSON.parse(before)) assert.ok(kept.has(JSON.stringify(row)), JSON.stringify(row));
        assert.equal((await stored(old.discount)).price, '91');
    });

    await t.test('a booking half paid before the change is paid off in whole hryvnias, as before', async () => {
        await pay(old.partial, { amount: 0.5, expectedDebt: 1500, date: today, paymentMethod: 'cash' }, 400);
        const last = await pay(old.partial, { amount: 1500, expectedDebt: 1500, date: today, paymentMethod: 'cash' });
        assert.deepEqual([last.debtAmount, last.paymentStatus], [0, 'paid']);
        assert.equal((await debtOf(old.partial)).debt, 0);
    });
});
