'use strict';

/*
 * A party stays at the price for which it was booked, whatever happens to the catalogue later.
 * Real HTTP server, migrated PostgreSQL, invented data.
 *
 * The cases marked `todo` describe the owner's decision of 2026-12-31 and fail today: every save takes the current
 * catalogue price. The change needs the owner's approval RED-EG-AGREED-PRICE-01; it removes the marks.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { getToken, BASE_URL } = require('../helpers');
const { createBanquetParties, CONTEXT, KITCHEN } = require('../helpers/banquet-party-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';
const todo = 'waits for RED-EG-AGREED-PRICE-01';

test('a booked party keeps its agreed price', { skip: !enabled, timeout: 300000 }, async t => {
    const target = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL);
    assert.equal(target.isLocal, true);
    const db = new Pool({ connectionString: target.url.toString() });
    t.after(() => db.end());
    const actor = { token: await getToken() };
    const app = {
        db,
        suffix: randomUUID().slice(0, 8),
        api: async (user, method, path, body, context = CONTEXT) => {
            const response = await fetch(BASE_URL + path, {
                method,
                headers: { authorization: 'Bearer ' + user.token, 'x-business-context': context, 'content-type': 'application/json' },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
            return { status: response.status, data: await response.json().catch(() => null) };
        }
    };
    const { api, ok, freshDay, programme, party, detail, banquetOf, packageOf } = await createBanquetParties(app, actor);
    const one = async (sql, params) => (await db.query(sql, params)).rows[0];
    const { today } = await one("SELECT (NOW() AT TIME ZONE 'Europe/Kyiv')::date::text AS today");
    const price = async id => Number((await one('SELECT price FROM bookings WHERE id = $1', [id])).price);
    const put = async (id, body) => ok(await api('PUT', `/api/bookings/${id}`, body));

    let products = 0;
    async function product(amount, perChild = false) {
        const id = 'AGR' + (++products);
        return one(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price, is_per_child)
            VALUES ($1::varchar, $1::varchar, $1::varchar, $1 || '(60)', 'Програма ' || $1, $2, 60, $3, $4) RETURNING *`,
        [id, perChild ? 'masterclass' : 'quest', amount, perChild]);
    }
    const reprice = (item, amount) => db.query('UPDATE products SET price = $2 WHERE id = $1', [item.id, amount]);
    // A client of their own for every party, so that no loyalty discount grows between the cases.
    let clients = 0;
    const client = async () => (await one("INSERT INTO customers (business_context, name, phone) VALUES ($1, 'Тестовий Клієнт', $2) RETURNING id",
        [CONTEXT, '+38000000' + (1000 + ++clients)])).id;
    async function book(item, fields = {}) {
        const place = await freshDay();
        const body = programme(place, item, place.hosts[0], '12:00', { customerId: await client(), ...fields });
        return { place, id: ok(await api('POST', '/api/bookings', body)).booking.id };
    }

    await t.test('a note in a fully paid party changes neither the sum nor the debt', { todo }, async () => {
        const quest = await product(1000);
        const { id } = await book(quest);
        await db.query('UPDATE bookings SET date = $2 WHERE id = $1', [id, today]);
        await db.query("UPDATE finance_transactions SET date = $2 WHERE booking_id = $1 AND type = 'income'", [id, today]);
        ok(await api('POST', `/api/finance/debts/${id}/mark-paid`,
            { amount: 1000, expectedDebt: 1000, date: today, currency: 'UAH', paymentMethod: 'cash', requestId: randomUUID() }));
        await reprice(quest, 1200);
        await put(id, { notes: 'Гості приїдуть раніше' });
        const { debts } = ok(await api('GET', '/api/finance/debts'));
        assert.deepEqual({ sum: await price(id), debt: debts.find(row => row.bookingId === id)?.debtAmount ?? 0 }, { sum: 1000, debt: 0 });
    });

    await t.test('children added later pay the agreed price', { todo }, async () => {
        const workshop = await product(100, true);
        const { id } = await book(workshop);
        await reprice(workshop, 120);
        await put(id, { kidsCount: 17 });
        assert.equal(await price(id), 1700);
        await put(id, { kidsCount: 14 });
        assert.equal(await price(id), 1400);
    });

    await t.test('another animator or another day does not change the sum', { todo }, async () => {
        const quest = await product(1000);
        const { id, place } = await book(quest);
        const next = await freshDay();
        await db.query("INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet) VALUES ($1, $2, $3, $4, '#008060', false)",
            [CONTEXT, next.date, place.hosts[1].id, place.hosts[1].name]);
        await reprice(quest, 1200);
        // The «switch the line» button of the timeline sends the whole booking back, as it was read.
        await put(id, { ...await detail(id), lineId: place.hosts[1].id });
        assert.equal(await price(id), 1000);
        await put(id, { date: next.date });
        assert.equal(await price(id), 1000);
    });

    await t.test('a comment in the card of a banquet keeps the price of every programme', { todo }, async () => {
        const { ids } = await party({ first: 'programme', second: true });
        const before = [await price(ids.programme), await price(ids.second), await price(ids.kitchen)];
        await db.query("UPDATE price_rules SET value = value + 100 WHERE product_id IN ('anim60', 'mk_slime')");
        await db.query("UPDATE products SET price = price + 100 WHERE id IN ('anim60', 'mk_slime')");
        const { group } = await banquetOf(ids.programme);
        const [primary, second] = [await detail(ids.programme), await detail(ids.second)];
        ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
            shownParts: { programme: true, kitchen: false, comment: 'activity' }, removedActivityIds: [],
            primaryPatch: { date: primary.date, time: primary.time, room: primary.room, roomResourceId: primary.roomResourceId, status: primary.status,
                programId: primary.programId, lineId: primary.lineId, extraData: {} },
            activities: [{ bookingId: ids.second, programId: second.programId, time: second.time, extraData: {} }]
        }));
        assert.deepEqual([await price(ids.programme), await price(ids.second), await price(ids.kitchen)], before);
    });

    await t.test('guests added later keep the ticket tariff of the booking', { todo }, async () => {
        const { ids } = await party({ first: 'programme' }, { kitchenFields: { ticketQuantities: [] } });
        const tickets = async () => (await one('SELECT extra_data FROM bookings WHERE id = $1', [ids.kitchen])).extra_data.bookingPackage.ticketLines;
        const [child] = await tickets();
        assert.equal(child.ticketTypeCode, 'regular_child');
        await db.query(`INSERT INTO admission_ticket_tariff_versions
                (ticket_type_id, admission_context, day_type, availability, amount_uah, effective_from, revision, created_by)
            SELECT ticket_type_id, admission_context, day_type, availability, amount_uah + 50, CURRENT_DATE, revision + 1, 'fixture'
              FROM admission_ticket_tariff_versions WHERE id = $1`, [child.tariffVersionId]);
        const { group } = await banquetOf(ids.programme);
        const [primary, kitchen] = [await detail(ids.programme), await detail(ids.kitchen)];
        const counts = { banquetGuests: 22, kidsCount: 22, banquetAdults: 6, ticketQuantities: [] };
        const place = { date: kitchen.date, roomResourceId: kitchen.roomResourceId };
        const preview = ok(await api('POST', '/api/bookings/ticket-quote', { bookingId: ids.kitchen, ...place, ...counts }));
        ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
            shownParts: { programme: false, kitchen: true, comment: 'kitchen' }, removedActivityIds: [], activities: [],
            primaryPatch: { date: primary.date, room: primary.room, roomResourceId: primary.roomResourceId, status: primary.status, extraData: {} },
            packageOwnerBookingId: ids.kitchen,
            packageOwnerPatch: { ...place, room: kitchen.room, time: kitchen.time, programBasePrice: 0, ...KITCHEN, ...counts,
                ticketQuote: preview.quote || preview, extraData: { bookingPackage: packageOf(KITCHEN) } }
        }));
        const saved = (await tickets()).find(line => line.ticketTypeCode === 'regular_child');
        assert.deepEqual([saved.quantity, saved.unitPriceUah], [22, child.unitPriceUah]);
    });

    await t.test('a discount that was given stays when its code ends or changes', { todo }, async () => {
        ok(await api('POST', '/api/loyalty/discounts', { code: 'AGREED', name: 'Fixture', type: 'percent', value: 10, category: 'all', min_order: 0 }));
        const quest = await product(1000);
        const { id } = await book(quest, { promoCode: 'AGREED' });
        assert.equal(await price(id), 900);
        const rule = change => db.query(`UPDATE discount_codes SET ${change} WHERE code = 'AGREED'`);
        await rule('value = 5');
        await put(id, { notes: 'Код тепер на 5 %' });
        assert.equal(await price(id), 900);
        await rule('valid_until = CURRENT_DATE - 1');
        await put(id, { notes: 'Строк коду минув' });
        assert.equal(await price(id), 900);
    });

    // True today, and it has to stay true.
    await t.test('a new booking and another programme take the current price', async () => {
        const [quest, other] = [await product(1000), await product(700)];
        const { id } = await book(quest);
        await reprice(quest, 1200);
        await reprice(other, 800);
        assert.equal(await price((await book({ ...quest, price: 1 })).id), 1200);
        await put(id, { programId: other.id, programCode: other.code, programName: other.name, label: other.label });
        assert.equal(await price(id), 800);
    });
});
