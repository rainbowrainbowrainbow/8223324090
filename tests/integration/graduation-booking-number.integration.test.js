'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

// A quote used to number its booking as "how many bookings there are + 1", past the common counter. The counter then
// gave out the same number next, was rolled back with the refused booking and repeated it: every ordinary booking got 500.
test('a graduation takes its booking number from the common counter', { skip: !enabled }, async t => {
    const app = await createParkWorkFixture(['manager']);
    const { db, suffix } = app;
    t.after(() => db.end());
    await db.query("UPDATE businesses SET modules = modules || '[\"graduation\"]'::jsonb WHERE id = $1", [app.park.id]);
    const [manager] = app.actors;
    const context = 'event_genix';
    const year = new Date().getFullYear();
    const number = value => `BK-${year}-${String(value).padStart(4, '0')}`;
    const productId = 'qa-number-' + suffix;
    await db.query(
        `INSERT INTO products (id, business_context, code, timeline_code, label, name, category, duration, price, hosts, is_active)
         VALUES ($1, $2, 'QA-N', 'QA-N', 'QA-N', 'Тестова програма', 'quest', 60, 0, 1, true)`, [productId, context]);
    const { rows: [service] } = await db.query("SELECT id, name FROM graduation_services WHERE name = 'Анімація' AND business_context = $1", [context]);

    let day = 0;
    /** A free day with its own host and room, so that only the number can get in the way. */
    async function freePlace() {
        day += 1;
        const place = `qa-number-${suffix}-${day}`;
        const date = `2099-0${5 + Math.floor(day / 28)}-${String(day % 28 + 1).padStart(2, '0')}`;
        await db.query(`INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
            VALUES ($1, $2, $3, 'Ведучий QA', '#008060', false)`, [context, date, place]);
        await db.query(`INSERT INTO timeline_resources (business_context, resource_id, type, name, is_active)
            VALUES ($1, $2, 'room', $2, true)`, [context, place]);
        return { date, time: '14:00', lineId: place, room: place, roomResourceId: place };
    }
    async function ordinary() {
        const answer = await app.api(manager, 'POST', '/api/bookings', {
            ...await freePlace(), programId: productId, programCode: 'QA-N', programName: 'Звичайне свято', label: 'QA-N',
            duration: 60, price: 0, category: 'quest', status: 'confirmed'
        });
        assert.equal(answer.status, 200, 'an ordinary booking is accepted: ' + JSON.stringify(answer.data));
        return answer.data.booking.id;
    }
    async function quote() {
        const created = await app.api(manager, 'POST', '/api/graduation/quotes', {
            kidsCount: 20, discountPercent: 0, totalPerChild: 300, totalAll: 6000, totalCost: 2000, totalProfit: 4000, profitMargin: 66,
            selectedServices: [{ serviceId: service.id, name: service.name, price: 300 }]
        });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const approved = await app.api(manager, 'PATCH', `/api/graduation/quotes/${created.data.id}/status`, { status: 'approved' });
        assert.equal(approved.status, 200, JSON.stringify(approved.data));
        return created.data.id;
    }
    const convert = async (quoteId, fields = {}) => app.api(manager, 'POST', `/api/graduation/quotes/${quoteId}/booking`,
        { ...await freePlace(), endTime: '16:00', ...fields });
    async function graduation() {
        const answer = await convert(await quote());
        assert.equal(answer.status, 201, 'a graduation is booked: ' + JSON.stringify(answer.data));
        return answer.data.bookingId;
    }
    const counters = async () => Object.fromEntries((await db.query('SELECT year, counter FROM booking_counter')).rows
        .map(row => [row.year, row.counter]));
    /** Every case starts from a counter that matches the bookings, so that one failure does not cause the others. */
    async function numbersFromHere() {
        const { rows: [{ last }] } = await db.query(
            'SELECT COALESCE(MAX(SUBSTRING(id FROM 9)::int), 0) AS last FROM bookings WHERE id LIKE $1', [`BK-${year}-%`]);
        await db.query(`INSERT INTO booking_counter (year, counter) VALUES ($1, $2)
            ON CONFLICT (year) DO UPDATE SET counter = EXCLUDED.counter`, [year, last]);
        return step => number(last + step);
    }

    await t.test('the first booking of a new year may be a graduation', async () => {
        assert.deepEqual((await db.query('SELECT id FROM bookings')).rows, [], 'nothing is booked yet');
        await db.query('INSERT INTO booking_counter (year, counter) VALUES ($1, 57)', [year - 1]);
        assert.equal(await graduation(), number(1));
        assert.deepEqual([await ordinary(), await ordinary(), await ordinary()], [number(2), number(3), number(4)]);
        assert.deepEqual(await counters(), { [year - 1]: 57, [year]: 4 }, 'the last year keeps its own numbering');
    });

    await t.test('a graduation between ordinary bookings takes the next number', async () => {
        const next = await numbersFromHere();
        assert.deepEqual([await ordinary(), await graduation(), await ordinary(), await graduation()], [1, 2, 3, 4].map(next));
    });

    await t.test('the number of a removed booking is not given again', async () => {
        const next = await numbersFromHere();
        const removed = await ordinary();
        const answer = await app.api(app.root, 'DELETE', `/api/bookings/${removed}?permanent=true`);
        assert.equal(answer.status, 200, JSON.stringify(answer.data));
        assert.equal((await db.query('SELECT 1 FROM bookings WHERE id = $1', [removed])).rowCount, 0, 'the booking is gone');
        assert.deepEqual([await graduation(), await ordinary()], [next(2), next(3)]);
    });

    await t.test('graduations and ordinary bookings at the same moment get different numbers', async () => {
        const next = await numbersFromHere();
        const quotes = [await quote(), await quote(), await quote()];
        const answers = await Promise.all([...quotes.map(id => convert(id)), ordinary(), ordinary()]);
        assert.deepEqual(answers.slice(0, 3).map(answer => answer.status), [201, 201, 201], JSON.stringify(answers));
        const taken = [...answers.slice(0, 3).map(answer => answer.data.bookingId), ...answers.slice(3)].sort();
        assert.deepEqual(taken, [1, 2, 3, 4, 5].map(next));
    });

    await t.test('a graduation that was not saved gives its number back and holds nobody', async () => {
        const next = await numbersFromHere();
        const id = await quote();
        // The booking itself is refused by the database: this host cannot be stored.
        const [refused, other] = await Promise.all([convert(id, { lineId: 'x'.repeat(300) }), ordinary()]);
        assert.notEqual(refused.status, 201);
        assert.equal(other, next(1));
        const { rows: [row] } = await db.query('SELECT status, booking_id FROM graduation_quotes WHERE id = $1', [id]);
        assert.deepEqual(row, { status: 'approved', booking_id: null }, 'the quote stays as it was');
        const again = await convert(id);
        assert.deepEqual([again.status, again.data.bookingId, await ordinary()], [201, next(2), next(3)]);
    });

    await t.test('no booking is ahead of the counter', async () => {
        const { rows: [{ last }] } = await db.query('SELECT MAX(SUBSTRING(id FROM 9)::int) AS last FROM bookings WHERE id LIKE $1', [`BK-${year}-%`]);
        assert.deepEqual(await counters(), { [year - 1]: 57, [year]: last });
    });
});
