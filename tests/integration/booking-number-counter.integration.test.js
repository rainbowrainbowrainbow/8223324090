'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

// A number taken past booking_counter used to stop every next booking: the counter offered it, was rolled back
// together with the refused booking and offered it again.
test('a counter that fell behind the bookings recovers with the next booking', { skip: !enabled }, async t => {
    const app = await createParkWorkFixture(['manager']);
    const { db, suffix } = app;
    t.after(() => db.end());
    const [manager] = app.actors;
    const context = 'event_genix';
    const year = new Date().getFullYear();
    const number = value => `BK-${year}-${String(value).padStart(4, '0')}`;
    const productId = 'qa-counter-' + suffix;
    await db.query(
        `INSERT INTO products (id, business_context, code, timeline_code, label, name, category, duration, price, hosts, is_active)
         VALUES ($1, $2, 'QA-N', 'QA-N', 'QA-N', 'Тестова програма', 'quest', 60, 0, 1, true)`, [productId, context]);

    let day = 0;
    async function book() {
        day += 1;
        const place = `qa-counter-${suffix}-${day}`;
        const date = `2099-05-${String(day).padStart(2, '0')}`;
        await db.query(`INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet)
            VALUES ($1, $2, $3, 'Ведучий QA', '#008060', false)`, [context, date, place]);
        await db.query(`INSERT INTO timeline_resources (business_context, resource_id, type, name, is_active)
            VALUES ($1, $2, 'room', $2, true)`, [context, place]);
        const answer = await app.api(manager, 'POST', '/api/bookings', {
            date, time: '14:00', lineId: place, room: place, roomResourceId: place, programId: productId, programCode: 'QA-N',
            programName: 'Свято', label: 'QA-N', duration: 60, price: 0, category: 'quest', status: 'confirmed'
        });
        assert.equal(answer.status, 200, 'the booking is accepted: ' + JSON.stringify(answer.data));
        return answer.data.booking.id;
    }
    const counter = async () => (await db.query('SELECT counter FROM booking_counter WHERE year = $1', [year])).rows[0]?.counter;

    assert.deepEqual([await book(), await book(), await book()], [1, 2, 3].map(number));

    await t.test('the counter is behind', async () => {
        await db.query('UPDATE booking_counter SET counter = 1 WHERE year = $1', [year]);
        assert.deepEqual([await book(), await book()], [4, 5].map(number));
        assert.equal(await counter(), 5);
    });

    await t.test('this year has bookings and no counter yet', async () => {
        await db.query('DELETE FROM booking_counter WHERE year = $1', [year]);
        assert.equal(await book(), number(6));
        assert.equal(await counter(), 6);
    });

    await t.test('several bookings at the same moment', async () => {
        await db.query('UPDATE booking_counter SET counter = 0 WHERE year = $1', [year]);
        const taken = await Promise.all([book(), book(), book(), book()]);
        assert.deepEqual(taken.sort(), [7, 8, 9, 10].map(number));
        assert.equal(await counter(), 10);
    });
});
