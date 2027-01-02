'use strict';

/*
 * The server gives no sum to a person who may not see it: not when they read a booking and not when they save one.
 * Real HTTP server, migrated PostgreSQL, invented data.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { createBanquetParties, CONTEXT, KITCHEN } = require('../helpers/banquet-party-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';
const SUMS = new Set(['price', 'unitPrice', 'subtotal', 'finalTotal', 'entrySubtotal', 'positionsSubtotal', 'programBasePrice', 'menuChargedSubtotal',
    'originalPrice', 'discountAmount', 'paidAmount', 'expectedAmount', 'minimumAmount', 'clientPinataServicePrice']);

/** The path of every sum in an answer, `null` is not a sum. */
function sumsOf(value, path = '') {
    if (typeof value === 'string' && /^[[{]/.test(value)) { try { return sumsOf(JSON.parse(value), path); } catch { return []; } }
    if (!value || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, item]) => (SUMS.has(key) && item !== null && typeof item !== 'object' ? [`${path}${key}=${item}`] : sumsOf(item, `${path}${key}.`)));
}

test('a person who may not see sums gets none from any answer about a booking', { skip: !enabled, timeout: 300000 }, async t => {
    const app = await createParkWorkFixture(['manager', 'reception', 'admin']);
    t.after(() => app.db.end());
    const [manager, ...others] = app.actors;
    const { ok, animation, freshDay, programme, banquetOf, party } = await createBanquetParties(app, manager);

    for (const [index, actor] of others.entries()) {
        const role = ['reception', 'admin'][index];
        const api = (method, path, body) => app.api(actor, method, path, body, CONTEXT);
        const none = answer => assert.deepEqual(sumsOf(ok(answer)), []);
        const place = await freshDay();
        const { ids } = await party({ first: 'programme' }, { place, kitchenFields: { deposit: { expectedAmount: 2000, managerStatus: 'Очікуємо оплату' } } });
        const { ids: open } = await party({ first: 'programme' }, { kitchenFields: { menuWorkflow: { mode: 'actual' } } });
        const other = await freshDay();
        const alone = ok(await app.api(manager, 'POST', '/api/bookings', programme(other, animation, other.hosts[0], '12:00'), CONTEXT)).booking.id;

        await t.test(`${role}: reading`, async () => {
            for (const path of [`/api/bookings/${place.date}`, `/api/bookings/detail/${ids.kitchen}`, `/api/bookings/${ids.kitchen}/banquet-summary`,
                `/api/banquets/by-booking/${ids.kitchen}`]) none(await api('GET', path));
        });
        await t.test(`${role}: creating`, async () => {
            const day = await freshDay();
            none(await api('POST', '/api/bookings', programme(day, animation, day.hosts[0], '12:00')));
        });
        await t.test(`${role}: saving a booking and changing its status`, async () => {
            const detail = ok(await api('GET', `/api/bookings/detail/${alone}`));
            assert.deepEqual(sumsOf(detail), []);
            assert.ok(detail.booking.updatedAtVersion);
            none(await api('PUT', `/api/bookings/${alone}`, {
                notes: 'Гості приїдуть раніше', updatedAtVersion: detail.booking.updatedAtVersion
            }));
            none(await api('POST', `/api/bookings/${alone}/preliminary`, {}));
            none(await api('POST', `/api/bookings/${alone}/confirm`, {}));
        });
        await t.test(`${role}: saving a banquet and the hour of its guests`, async () => {
            const { group } = await banquetOf(ids.programme);
            const { booking } = ok(await api('GET', `/api/bookings/detail/${ids.programme}`));
            none(await api('PUT', `/api/banquets/${group.id}/booking-set`, { primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt,
                businessContext: CONTEXT, activities: [], removedActivityIds: [], shownParts: { programme: true, kitchen: false, comment: 'activity' },
                primaryPatch: { ...booking, notes: 'Гості приїдуть раніше' } }));
            none(await api('PATCH', `/api/banquets/${group.id}/arrival`, { guestArrivalTime: '11:45', updatedAt: (await banquetOf(ids.programme)).group.updatedAt }));
        });
        await t.test(`${role}: closing an actual menu`, async () => {
            none(await api('POST', `/api/bookings/${open.kitchen}/menu-workflow/finalize`, { actualMenuPositions: KITCHEN.menuPositions }));
        });
        await t.test(`${role}: a refusal shows the booking in the way without its sums`, async () => {
            const refused = async (code, ...request) => {
                const answer = await api(...request);
                assert.equal(answer.status, 409, JSON.stringify(answer.data));
                if (code) assert.equal(answer.data.code, code);
                assert.deepEqual(sumsOf(answer.data), []);
                assert.doesNotMatch(JSON.stringify(answer.data), /\d\s*(грн|₴)/);
                return answer.data;
            };
            const missing = await refused(null, 'PUT', `/api/bookings/${alone}`, { notes: 'x' });
            const old = await refused(null, 'PUT', `/api/bookings/${alone}`, { notes: 'x', updatedAt: '2026-01-01T00:00:00.000Z' });
            for (const answer of [missing, old]) {
                assert.deepEqual(answer, { success: false, error: 'Оновіть бронювання' });
            }
            const detail = ok(await api('GET', `/api/bookings/detail/${alone}`));
            assert.deepEqual(sumsOf(detail), []);
            assert.deepEqual([detail.booking.id, detail.booking.time, Boolean(detail.booking.updatedAtVersion)], [alone, '12:00', true]);
            if (role !== 'admin') return;
            const { group } = await banquetOf(ids.programme);
            const blocked = await refused('BANQUET_CANCELLATION_BLOCKED', 'POST', `/api/banquets/${group.id}/cancel`, {});
            assert.ok(blocked.details.primaryBooking.id, JSON.stringify(blocked));
        });
        await t.test(`${role}: the customer card shows a menu without its prices`, async () => {
            await app.db.query("UPDATE bookings SET banquet_menu = 'Піца × 2 × 420 грн' WHERE id = $1", [ids.kitchen]);
            const { rows: [{ customer_id: customerId }] } = await app.db.query('SELECT customer_id FROM bookings WHERE id = $1', [ids.kitchen]);
            await app.db.query("UPDATE businesses SET access_mode = 'compatibility' WHERE id = $1", [app.park.id]);
            const answer = await api('GET', `/api/customers/${customerId}`);
            await app.db.query("UPDATE businesses SET access_mode = 'membership' WHERE id = $1", [app.park.id]);
            assert.equal(answer.status, 200, JSON.stringify(answer.data));
            assert.match(JSON.stringify(answer.data.bookings), /Піца × /);
            assert.deepEqual([sumsOf(answer.data.bookings), /420/.test(JSON.stringify(answer.data.bookings))], [[], false]);
        });
        await t.test(`${role}: the count of tickets is still given to repeat the request with it`, async () => {
            const day = await freshDay();
            const quote = ok(await api('POST', '/api/bookings/ticket-quote', { date: day.date, businessContext: CONTEXT, banquetGuests: 5, banquetAdults: 2, ticketQuantities: [] })).quote;
            assert.ok(quote);
        });
    }
    await t.test('a deposit with kopecks is refused and the saved one stays', async () => {
        const { ids } = await party({ first: 'only kitchen' }, { kitchenFields: { banquetContext: undefined, deposit: { expectedAmount: 2000, managerStatus: 'Очікуємо оплату' } } });
        const saved = async () => (await app.db.query('SELECT expected_amount FROM banquet_deposits WHERE primary_booking_id = $1', [ids.kitchen])).rows.map(row => Number(row.expected_amount));
        for (const expectedAmount of [1999.5, '1999,50']) {
            const answer = await app.api(manager, 'PUT', `/api/bookings/${ids.kitchen}`, { deposit: { expectedAmount, managerStatus: 'Очікуємо оплату' } }, CONTEXT);
            assert.deepEqual([answer.status, answer.data.code], [400, 'VALIDATION_AMOUNT_WHOLE']);
            assert.match(answer.data.error, /цілих гривнях/);
            assert.deepEqual(await saved(), [2000]);
        }
        ok(await app.api(manager, 'PUT', `/api/bookings/${ids.kitchen}`, { deposit: { expectedAmount: 2500, managerStatus: 'Очікуємо оплату' } }, CONTEXT));
        assert.deepEqual(await saved(), [2500]);
    });
    await t.test('a manager gets the sums as before', async () => {
        const day = await freshDay();
        const made = ok(await app.api(manager, 'POST', '/api/bookings', programme(day, animation, day.hosts[0], '12:00'), CONTEXT)).booking;
        assert.equal(made.price, 1500);
        assert.equal(ok(await app.api(manager, 'PUT', `/api/bookings/${made.id}`, { notes: 'x' }, CONTEXT)).booking.price, 1500);
    });
});
