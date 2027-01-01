'use strict';

/*
 * A party stays at the price for which it was booked, whatever happens to the catalogue later.
 * Real HTTP server, migrated PostgreSQL, invented data.
 *
 * The owner's decision of 2026-12-31, RED-EG-AGREED-PRICE-01.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { assertSafeTestDatabaseUrl } = require('../../scripts/test-db-safety');
const { redactRevenueFields } = require('../../services/revenueAccessPolicy');
const { getToken, BASE_URL } = require('../helpers');
const { createBanquetParties, CONTEXT, KITCHEN, SERVICE_LINE } = require('../helpers/banquet-party-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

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

    await t.test('a note in a fully paid party changes neither the sum nor the debt', async () => {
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

    await t.test('children added later pay the agreed price', async () => {
        const workshop = await product(100, true);
        const { id } = await book(workshop);
        await reprice(workshop, 120);
        await put(id, { kidsCount: 17 });
        assert.equal(await price(id), 1700);
        await put(id, { kidsCount: 14 });
        assert.equal(await price(id), 1400);
    });

    await t.test('another animator or another day does not change the sum', async () => {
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

    await t.test('a comment in the card of a banquet keeps the price of every programme', async () => {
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

    await t.test('guests added later keep the ticket tariff of the booking', async () => {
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

    await t.test('a discount that was given stays when its code ends or changes', async () => {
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

    await t.test('a cheaper programme does not make a booked party cheaper', async () => {
        const quest = await product(1000);
        const { id } = await book(quest);
        await reprice(quest, 800);
        await put(id, { notes: 'Програма подешевшала' });
        assert.equal(await price(id), 1000);
    });

    await t.test('a sum that an older version saved is not counted again', async () => {
        const workshop = await product(100, true);
        const { id } = await book(workshop);
        // Fifteen children, saved for 1450 without any note of how: the sum stays, a child added later pays its share.
        await db.query("UPDATE bookings SET price = 1450, extra_data = extra_data - 'priceSnapshot' - 'bookingPackage' WHERE id = $1", [id]);
        await reprice(workshop, 120);
        await put(id, { notes: 'Стара сума' });
        assert.equal(await price(id), 1450);
        await put(id, { kidsCount: 16 });
        assert.equal(await price(id), Math.round(1450 / 15 * 16));
    });

    await t.test('a request cannot bring an agreed price of its own', async () => {
        const workshop = await product(100, true);
        const { id } = await book(workshop);
        await put(id, { kidsCount: 20, extraData: { priceSnapshot: { productId: workshop.id, price: 1, perChild: false } } });
        assert.equal(await price(id), 2000);
    });

    await t.test('a programme that becomes the first of its banquet keeps its price', async () => {
        const { ids } = await party({ first: 'programme', second: true });
        const agreed = await price(ids.second);
        await db.query("UPDATE price_rules SET value = value + 100 WHERE product_id = 'mk_slime'");
        await db.query("UPDATE products SET price = price + 100 WHERE id = 'mk_slime'");
        const { group } = await banquetOf(ids.programme);
        const [primary, second] = [await detail(ids.programme), await detail(ids.second)];
        ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
            shownParts: { programme: true, kitchen: false, comment: 'activity' }, removedActivityIds: [ids.second], activities: [],
            primaryPatch: { date: primary.date, time: second.time, room: primary.room, roomResourceId: primary.roomResourceId, status: primary.status,
                lineId: second.lineId, programId: second.programId, programCode: second.programCode, programName: second.programName,
                label: second.label, category: second.category, duration: second.duration, extraData: {} }
        }));
        assert.equal(await price(ids.programme), agreed);
    });

    await t.test('the older automatic entry of a kitchen keeps its price for one guest', async () => {
        const { ids } = await party({ first: 'programme' });
        const entry = async () => (await one('SELECT extra_data FROM bookings WHERE id = $1', [ids.kitchen])).extra_data.bookingPackage.entryCharge;
        const before = await entry();
        assert.ok(before.unitPrice > 0);
        await db.query("UPDATE price_rules SET value = value + 50 WHERE code LIKE 'banquet_entry_%'");
        const save = async guests => {
            const { group } = await banquetOf(ids.programme);
            const [primary, kitchen] = [await detail(ids.programme), await detail(ids.kitchen)];
            ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
                primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
                shownParts: { programme: false, kitchen: true, comment: 'kitchen' }, removedActivityIds: [], activities: [],
                primaryPatch: { date: primary.date, room: primary.room, roomResourceId: primary.roomResourceId, status: primary.status, extraData: {} },
                packageOwnerBookingId: ids.kitchen,
                packageOwnerPatch: { date: kitchen.date, roomResourceId: kitchen.roomResourceId, room: kitchen.room, time: kitchen.time,
                    programBasePrice: 0, ...KITCHEN, banquetGuests: guests, kidsCount: guests, extraData: { bookingPackage: packageOf(KITCHEN) } }
            }));
        };
        await save(20);
        assert.deepEqual(await entry(), before);
        await save(22);
        assert.deepEqual([(await entry()).quantity, (await entry()).unitPrice], [22, before.unitPrice]);
    });

    await t.test('the percent that was given counts children added after the code has ended', async () => {
        ok(await api('POST', '/api/loyalty/discounts', { code: 'HELD', name: 'Fixture', type: 'percent', value: 10, category: 'all', min_order: 0 }));
        const workshop = await product(100, true);
        const { id } = await book(workshop, { promoCode: 'HELD' });
        const { promotion } = (await one('SELECT extra_data FROM bookings WHERE id = $1', [id])).extra_data;
        assert.deepEqual(promotion.terms, { type: 'percent', discount: 10, minAmount: 0 });
        assert.deepEqual(redactRevenueFields(promotion).terms, { type: 'percent' }, 'a person who does not see sums does not see the terms');
        const reserved = async () => (await db.query("SELECT original_minor::int AS sum, state FROM promotion_uses WHERE reference = $1 AND state = 'reserved'", [id])).rows;
        await db.query("UPDATE discount_codes SET value = 5, is_active = FALSE, valid_until = CURRENT_DATE - 1, min_order = 5000 WHERE code = 'HELD'");
        const { customerId } = await detail(id);
        const quote = ok(await api('POST', '/api/loyalty/promos/quote',
            { code: 'HELD', bookingId: id, customerId, originalPrice: 2000, eligiblePrice: 2000, category: 'workshop' }));
        assert.equal(quote.finalPrice, 1800);
        await put(id, { kidsCount: 20, promoCode: 'HELD', promoExpectedPrice: quote.finalPrice });
        assert.equal(await price(id), 1800);
        assert.deepEqual(await reserved(), [{ sum: 200000, state: 'reserved' }]);
        // An offer of an older version did not say its percent.
        await db.query("UPDATE bookings SET extra_data = extra_data #- '{promotion,terms}' WHERE id = $1", [id]);
        await put(id, { kidsCount: 30 });
        assert.equal(await price(id), 2700);
        // A person takes the code away: it does not come back.
        await put(id, { promoCode: '' });
        assert.equal(await price(id), 3000);
        assert.equal((await api('PUT', `/api/bookings/${id}`, { promoCode: 'HELD' })).status, 422);
    });

    await t.test('the choice for children added later', async () => {
        const url = '/api/settings/added-children-price';
        const mode = async (user, context) => ok(await app.api(user, 'GET', url, undefined, context)).mode;
        assert.equal(await mode(actor), 'agreed');
        const workshop = await product(100, true);
        const [first, untouched] = [await book(workshop), await book(workshop)];
        await reprice(workshop, 120);

        const people = {};
        for (const role of ['director', 'vice_director', 'manager']) {
            const username = `agreed-${role}`;
            await db.query("INSERT INTO users (username, password_hash, role, name) SELECT $1, password_hash, $2, 'Тест' FROM users WHERE username = $3",
                [username, role, process.env.TEST_USER]);
            const login = await app.api({ token: '' }, 'POST', '/api/auth/login', { username, password: process.env.TEST_PASS });
            people[role] = { token: login.data.token };
        }
        assert.equal((await app.api(people.manager, 'PUT', url, { mode: 'current' })).status, 403);
        assert.equal((await app.api(people.vice_director, 'PUT', url, { mode: 'current' })).status, 403);
        assert.equal(await mode(people.manager), 'agreed');
        assert.equal((await app.api(actor, 'PUT', url, { mode: 'free' })).status, 400);
        ok(await app.api(people.director, 'PUT', url, { mode: 'current' }));
        assert.equal(await mode(people.manager), 'current');
        assert.equal(await mode(actor, 'maysternya_doli'), 'agreed');

        await put(first.id, { notes: 'Лише нотатка' });
        assert.equal(await price(first.id), 1500);
        await put(first.id, { kidsCount: 17 });
        assert.equal(await price(first.id), 1500 + 2 * 120);
        await reprice(workshop, 150);
        await put(first.id, { kidsCount: 18 });
        assert.equal(await price(first.id), 1500 + 2 * 120 + 150);
        // The children who came last leave first.
        await put(first.id, { kidsCount: 16 });
        assert.equal(await price(first.id), 1500 + 120);
        ok(await app.api(actor, 'PUT', url, { mode: 'agreed' }));
        await put(first.id, { notes: 'Вибір змінили назад' });
        assert.equal(await price(first.id), 1620);
        await put(first.id, { kidsCount: 17 });
        assert.equal(await price(first.id), 1720);
        assert.equal(await price(untouched.id), 1500);
    });

    await t.test('a discount that a request brought is not a given one', async () => {
        const forged = { source: 'loyalty', code: '', loyaltyPercent: 99, capPercent: 99, customerId: null, eligiblePrice: 1000,
            originalPrice: 1000, discountAmount: 10, terms: { type: 'percent', discount: 99, minAmount: 0 } };
        const quest = await product(1000);
        const root = await book(quest);
        const { rows: [{ customer_id: customerId }] } = await db.query('SELECT customer_id FROM bookings WHERE id = $1', [root.id]);
        const member = programme(root.place, quest, root.place.hosts[1], '15:00',
            { customerId, extraData: { promotion: { ...forged, customerId }, priceSnapshot: { productId: quest.id, price: 1 } } });
        const data = ok(await api('POST', '/api/banquets/from-source/member-booking',
            { sourceBookingId: root.id, booking: member, role: 'manual', banquetContext: { mode: 'new', guestArrivalTime: '12:00' } }));
        const id = (data.booking || data.memberBooking).id;
        assert.equal((await detail(id)).extraData?.promotion, undefined);
        // A row that an older version let in is not trusted either.
        for (const promotion of [{ ...forged, customerId }, { ...forged, customerId, source: 'code', code: 'FORGED', ruleId: 1 }]) {
            const { id: old } = await book(quest);
            const client = (await one('SELECT customer_id FROM bookings WHERE id = $1', [old])).customer_id;
            await db.query("UPDATE bookings SET extra_data = extra_data || jsonb_build_object('promotion', $2::jsonb) WHERE id = $1",
                [old, JSON.stringify({ ...promotion, customerId: client })]);
            const saved = await api('PUT', `/api/bookings/${old}`, { notes: 'Лише нотатка' });
            assert.ok([200, 422].includes(saved.status), String(saved.status));
            assert.equal(await price(old), 1000);
        }
    });

    await t.test('the loyalty that was given stays with its client', async () => {
        const quest = await product(1000);
        await db.query("INSERT INTO loyalty_tiers (name, min_bookings, discount_percent) VALUES ('Fixture', 999999, 10)");
        const tier = await one("SELECT id FROM loyalty_tiers WHERE name = 'Fixture'");
        const loyal = await client();
        await db.query('UPDATE customers SET loyalty_tier_id = $2 WHERE id = $1', [loyal, tier.id]);
        const { id } = await book(quest, { customerId: loyal, promoCode: '' });
        assert.equal(await price(id), 900);
        await db.query('UPDATE loyalty_tiers SET discount_percent = 0 WHERE id = $1', [tier.id]);
        await put(id, { notes: 'Рівень змінився' });
        assert.equal(await price(id), 900);
    });

    await t.test('a price that was not the one of the programme is not agreed', async () => {
        const quest = await product(1000);
        const { id } = await book(quest);
        await put(id, { pinataMode: 'client', clientPinataServicePrice: 1, price: 1 });
        await put(id, { pinataMode: 'none' });
        assert.equal(await price(id), 1000);

        const root = await book(quest);
        const { customer_id: customerId } = await one('SELECT customer_id FROM bookings WHERE id = $1', [root.id]);
        const show = await product(700);
        const made = ok(await api('POST', '/api/banquets/from-source/activity-booking', { sourceBookingId: root.id,
            banquetContext: { mode: 'new', guestArrivalTime: '12:00' },
            booking: programme(root.place, show, root.place.hosts[1], '15:00', { customerId, price: 1 }) }));
        assert.equal(await price((made.booking || made.activityBooking).id), 700);
    });

    await t.test('children added later do not pay the whole price of a programme that is no longer sold per child', async () => {
        const url = '/api/settings/added-children-price';
        const workshop = await product(100, true);
        const { id } = await book(workshop);
        await db.query('UPDATE products SET price = 1300, is_per_child = FALSE WHERE id = $1', [workshop.id]);
        ok(await api('PUT', url, { mode: 'current' }));
        await put(id, { kidsCount: 17 });
        ok(await api('PUT', url, { mode: 'agreed' }));
        assert.equal(await price(id), 1700);
    });

    await t.test('children who left and came back pay the same uneven share', async () => {
        const workshop = await product(100, true);
        const { id } = await book(workshop);
        await db.query("UPDATE bookings SET price = 1450, extra_data = extra_data - 'priceSnapshot' - 'bookingPackage' WHERE id = $1", [id]);
        await reprice(workshop, 120);
        ok(await api('PUT', '/api/settings/added-children-price', { mode: 'current' }));
        const sums = [];
        for (const kidsCount of [17, 15, 1]) {
            await put(id, { kidsCount });
            sums.push(await price(id));
        }
        ok(await api('PUT', '/api/settings/added-children-price', { mode: 'agreed' }));
        await put(id, { kidsCount: 15 });
        assert.deepEqual([...sums, await price(id)], [1690, 1450, 97, 1450]);
    });

    await t.test('an entry price that came with a request is not agreed', async () => {
        const { ids } = await party({ first: 'programme' });
        const entry = async id => (await one('SELECT extra_data FROM bookings WHERE id = $1', [id])).extra_data.bookingPackage.entryCharge;
        const real = await entry(ids.kitchen);
        const forged = { ...real, unitPrice: 1, subtotal: real.quantity };
        const cheap = { bookingPackage: { ...packageOf(KITCHEN), entryCharge: forged, entrySubtotal: forged.subtotal } };

        const place = await freshDay();
        const { id, date, time, room, roomResourceId, ...kitchen } = await detail(ids.kitchen);
        const made = ok(await api('POST', '/api/bookings', { ...kitchen, ...KITCHEN, date: place.date, time: '12:00', room: place.room.name,
            roomResourceId: place.room.id, customerId: await client(), extraData: { bookingWorkspace: kitchen.extraData.bookingWorkspace, ...cheap } }));
        assert.ok((await entry(made.booking.id)).unitPrice > 1);

        await db.query("UPDATE bookings SET extra_data = extra_data #- '{bookingPackage,entryCharge}' WHERE id = $1", [made.booking.id]);
        await put(made.booking.id, { extraData: cheap });
        assert.notEqual((await entry(made.booking.id))?.unitPrice, 1);
    });

    // RED-EG-KITCHEN-PRICE-01: requests that no form of the site sends.
    const kitchenWith = async (root, fields) => {
        const { customer_id: customerId } = await one('SELECT customer_id FROM bookings WHERE id = $1', [root.id]);
        return { date: root.place.date, time: '14:00', ...SERVICE_LINE, room: root.place.room.name, roomResourceId: root.place.room.id,
            label: 'Кухня', category: 'custom', duration: 60, status: 'confirmed', customerId, kidsCount: 15, ...KITCHEN, ...fields };
    };
    const withProgramme = (root, item, base) => kitchenWith(root, { lineId: root.place.hosts[1].id, lineName: root.place.hosts[1].name,
        programId: item.id, programCode: item.code, programName: item.name, label: item.label, category: item.category,
        price: base + 1380, programBasePrice: base, extraData: { bookingPackage: packageOf(KITCHEN, base) } });
    const packageOfRow = async id => (await one('SELECT extra_data FROM bookings WHERE id = $1', [id])).extra_data.bookingPackage;
    const banquetContext = { mode: 'new', guestArrivalTime: '12:00' };
    const firstKitchen = async (root, booking, role = 'kitchen') => {
        const data = ok(await api('POST', '/api/banquets/from-source/member-booking', { sourceBookingId: root.id, role, banquetContext, booking }));
        return (data.booking || data.memberBooking).id;
    };

    await t.test('a new kitchen has no price by hand for a workshop or a quest with a pinata in its name', async () => {
        const quest = await one(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price)
            VALUES ('pinata_quest', 'PQ', 'PQ', 'PQ(60)', 'Квест «Піньята»', 'quest', 60, 1000) RETURNING *`);
        const root = await book(await product(500));
        const id = await firstKitchen(root, { ...await withProgramme(root, quest, 1),
            pinataMode: 'client', clientPinataServicePrice: 1 });
        assert.equal((await packageOfRow(id)).programBasePrice, 1000);
    });

    for (const [title, perChild, due] of [['one price', false, 1000], ['a price for a child', true, 1500]]) {
        await t.test(`a kitchen created together with a programme takes its price from the catalogue: ${title}`, async () => {
            const root = await book(await product(500));
            const item = await product(perChild ? 100 : 1000, perChild);
            const id = await firstKitchen(root, await withProgramme(root, item, 1));
            const saved = await packageOfRow(id);
            assert.equal(saved.programBasePrice, due);
            assert.equal(await price(id), due + saved.positionsSubtotal + saved.entrySubtotal);
        });
    }

    await t.test('no other mark of the request opens the same way', async () => {
        const item = await product(1000);
        for (const [fields, role] of [[{ pinataMode: 'client', clientPinataServicePrice: 1 }], [{ pinataMode: 'none', category: 'pinata' }],
            [{ pinata_mode: 'client', client_pinata_service_price: 1 }], [{ pinataMode: '', pinata_mode: 'client' }], [{ pinata_mode: 'none', category: 'pinata' }], [{}, 'manual'], [{}, 'service']]) {
            const root = await book(await product(500));
            const id = await firstKitchen(root, { ...await withProgramme(root, item, 1), ...fields }, role);
            const saved = await packageOfRow(id);
            assert.deepEqual([saved.programBasePrice, await price(id)], [1000, 1000 + saved.positionsSubtotal + saved.entrySubtotal], JSON.stringify(fields) + role);
            const { pinata_mode: mode, client_pinata_service_price: byHand } = await one('SELECT pinata_mode, client_pinata_service_price FROM bookings WHERE id = $1', [id]);
            assert.deepEqual([mode || 'none', byHand], ['none', null], 'nothing is left for the next save');
        }
    });

    await t.test('a banquet whose programme holds the kitchen keeps its price whatever marks a save brings', async () => {
        const marks = [{}, { pinataMode: 'client', clientPinataServicePrice: 1 }, { pinata_mode: 'client', client_pinata_service_price: 1 },
            { pinataMode: 'none', category: 'pinata' }, { pinata_mode: 'none', category: 'pinata' }];
        for (const programmeShown of [true, false]) {
            const { ids } = await party({ first: 'both', second: true });
            const sum = await price(ids.programme);
            for (const fields of marks) {
                const { group } = await banquetOf(ids.programme);
                const primary = await detail(ids.programme);
                ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
                    primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
                    shownParts: { programme: programmeShown, kitchen: true, comment: 'both' }, removedActivityIds: [], activities: [],
                    primaryPatch: { date: primary.date, time: primary.time, lineId: primary.lineId, room: primary.room, roomResourceId: primary.roomResourceId,
                        programId: primary.programId, status: primary.status, extraData: {}, price: 1, programBasePrice: 1, ...fields },
                    packageOwnerBookingId: ids.programme,
                    packageOwnerPatch: { ...KITCHEN, extraData: { bookingPackage: primary.extraData.bookingPackage } }
                }));
                assert.equal(await price(ids.programme), sum, JSON.stringify(fields) + programmeShown);
            }
        }
    });

    await t.test('a note keeps a price by hand that a saved programme with a kitchen already has', async () => {
        const named = async (id, name, amount) => one(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price)
            VALUES ($1::varchar, $1::varchar, $1::varchar, $1 || '(60)', $2, 'masterclass', 60, $3) RETURNING *`, [id, name, amount]);
        const saveWith = async (id, fields) => {
            const { group } = await banquetOf(id);
            const saved = await detail(id);
            ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
                primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
                shownParts: { programme: true, kitchen: true, comment: 'both' }, removedActivityIds: [], activities: [],
                primaryPatch: { date: saved.date, time: saved.time, lineId: saved.lineId, room: saved.room, roomResourceId: saved.roomResourceId,
                    programId: saved.programId, status: saved.status, extraData: {}, pinataMode: saved.pinataMode,
                    clientPinataServicePrice: saved.clientPinataServicePrice, clientPinataServiceNote: saved.clientPinataServiceNote, ...fields },
                packageOwnerBookingId: id, packageOwnerPatch: { ...KITCHEN, extraData: { bookingPackage: saved.extraData.bookingPackage } }
            }));
            const row = await one('SELECT pinata_mode, client_pinata_service_price, client_pinata_service_note FROM bookings WHERE id = $1', [id]);
            return [(await packageOfRow(id)).programBasePrice, row.pinata_mode, Number(row.client_pinata_service_price), row.client_pinata_service_note];
        };
        const byHand = async item => {
            const { id, place } = await book(item, { banquetContext, pinataMode: 'client', clientPinataServicePrice: 300, clientPinataServiceNote: 'Домовлено',
                price: 1680, programBasePrice: 300, ...KITCHEN, extraData: { bookingPackage: packageOf(KITCHEN, 300) } });
            const { customerId } = await kitchenWith({ id, place }, {});
            ok(await api('POST', '/api/banquets/from-source/activity-booking', { sourceBookingId: id, banquetContext,
                booking: programme(place, await product(500), place.hosts[1], '15:30', { customerId }) }));
            return id;
        };
        const kept = [300, 'client', 300, 'Домовлено'];
        // The form offers a price by hand for every programme with a pinata in its name.
        const painting = await byHand(await named('AGRM', 'Майстер-клас «Розпис піньяти»', 1000));
        assert.deepEqual(await saveWith(painting, { notes: 'Тестова нотатка' }), kept);
        assert.equal((await saveWith(painting, { pinataMode: 'client', clientPinataServicePrice: 350, programBasePrice: 350 }))[0], 350);
        // On any other programme the saved price stays, and a request cannot bring another one.
        // Older versions accepted such a price: the saved row is written as they left it.
        const quest = await byHand(await product(1000));
        await db.query(`UPDATE bookings SET price = 1680, pinata_mode = 'client', client_pinata_service_price = 300, client_pinata_service_note = 'Домовлено',
            extra_data = jsonb_set(extra_data, '{bookingPackage,programBasePrice}', '300') WHERE id = $1`, [quest]);
        for (const fields of [{ notes: 'Тестова нотатка' }, { clientPinataServicePrice: 1, programBasePrice: 1, price: 1 },
            { pinataMode: 'none', category: 'pinata', programBasePrice: 1 }]) assert.deepEqual(await saveWith(quest, fields), kept, JSON.stringify(fields));
        const pinata = await one(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price)
            VALUES ('AGRN', 'AGRN', 'AGRN', 'Піньята(15)', 'Тестова піньята', 'pinata', 15, 700) RETURNING *`);
        assert.equal((await saveWith(quest, { programId: pinata.id, programCode: pinata.code, programName: pinata.name, label: pinata.label,
            category: 'pinata', pinataMode: 'none', clientPinataServicePrice: null, programBasePrice: 1 }))[0], 0, 'a pinata that is left out');
    });

    await t.test('a pinata keeps its own rules in a new kitchen', async () => {
        const item = await one(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price)
            VALUES ('AGRP', 'AGRP', 'AGRP', 'Піньята(15)', 'Тестова піньята', 'pinata', 15, 700) RETURNING *`);
        for (const [fields, due] of [[{ pinataMode: 'none' }, 0], [{ pinata_mode: 'none' }, 0], [{ pinataMode: 'none', category: 'Pinata' }, 0], [{ pinataMode: 'park', pinataNumber: '12' }, 700],
            [{ pinataMode: 'client', clientPinataServicePrice: 300, programBasePrice: 300 }, 300]]) {
            const root = await book(await product(500));
            const id = await firstKitchen(root, { ...await withProgramme(root, item, 1), ...fields });
            assert.equal((await packageOfRow(id)).programBasePrice, due, JSON.stringify(fields));
        }
    });

    await t.test('the price taken from the catalogue is then the agreed one', async () => {
        const item = await product(1000);
        const root = await book(await product(500));
        const id = await firstKitchen(root, await withProgramme(root, item, 1000));
        const sum = await price(id);
        await reprice(item, 1200);
        const { group } = await banquetOf(root.id);
        const [primary, kitchen] = [await detail(root.id), await detail(id)];
        assert.equal(kitchen.extraData.priceSnapshot.finalPrice, sum);
        ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
            shownParts: { programme: true, kitchen: true, comment: 'kitchen' }, removedActivityIds: [], activities: [],
            primaryPatch: { date: primary.date, time: primary.time, programId: primary.programId, lineId: primary.lineId, room: primary.room,
                roomResourceId: primary.roomResourceId, status: primary.status, extraData: {} },
            packageOwnerBookingId: id,
            packageOwnerPatch: { date: kitchen.date, roomResourceId: kitchen.roomResourceId, room: kitchen.room, time: kitchen.time, lineId: kitchen.lineId,
                programId: item.id, notes: 'Тестова нотатка', ...KITCHEN, extraData: { bookingPackage: kitchen.extraData.bookingPackage } }
        }));
        assert.equal(await price(id), sum);
    });

    await t.test('a kitchen added to a banquet together with a programme takes its price from the catalogue', async () => {
        const root = await book(await product(500));
        const { customerId } = await kitchenWith(root, {});
        ok(await api('POST', '/api/banquets/from-source/activity-booking', { sourceBookingId: root.id, banquetContext,
            booking: programme(root.place, await product(700), root.place.hosts[1], '15:00', { customerId }) }));
        const { group } = await banquetOf(root.id);
        const data = ok(await api('POST', `/api/banquets/${group.id}/member-booking`, { sourceBookingId: group.primaryBookingId, role: 'kitchen',
            booking: { ...await withProgramme(root, await product(1000), 1), lineId: root.place.hosts[2].id, lineName: root.place.hosts[2].name } }));
        assert.equal((await packageOfRow((data.booking || data.memberBooking).id)).programBasePrice, 1000);
    });

    await t.test('the sum beside a saved entry charge is the saved one, whatever the request says', async () => {
        const { ids } = await party({ first: 'programme' });
        const before = await packageOfRow(ids.kitchen);
        const sum = await price(ids.kitchen);
        assert.ok(before.entrySubtotal > 1);
        const { group } = await banquetOf(ids.programme);
        const [primary, kitchen] = [await detail(ids.programme), await detail(ids.kitchen)];
        ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
            shownParts: { programme: false, kitchen: true, comment: 'kitchen' }, removedActivityIds: [], activities: [],
            primaryPatch: { date: primary.date, room: primary.room, roomResourceId: primary.roomResourceId, status: primary.status, extraData: {} },
            packageOwnerBookingId: ids.kitchen,
            packageOwnerPatch: { date: kitchen.date, roomResourceId: kitchen.roomResourceId, room: kitchen.room, time: kitchen.time, programBasePrice: 0,
                ...KITCHEN, extraData: { bookingPackage: { ...structuredClone(kitchen.extraData.bookingPackage), entrySubtotal: 1, finalTotal: 1381 } } }
        }));
        assert.deepEqual([(await packageOfRow(ids.kitchen)).entrySubtotal, await price(ids.kitchen)], [before.entrySubtotal, sum]);
    });

    await t.test('a sum agreed by hand stays where no programme of the catalogue is sold', async () => {
        const custom = { programId: 'custom', programCode: 'Інше', programName: 'Квест від батьків', label: 'Квест від батьків(60)' };
        for (const fields of [{ programCode: 'KITCHEN', programName: 'Кухонне замовлення' }, custom]) {
            const root = await book(await product(500));
            const id = await firstKitchen(root, await kitchenWith(root, { ...fields, price: 1880, programBasePrice: 500,
                extraData: { bookingPackage: packageOf(KITCHEN, 500) } }));
            const saved = await packageOfRow(id);
            assert.deepEqual([saved.programBasePrice, await price(id)], [500, 500 + 1380 + saved.entrySubtotal]);
        }
    });

    // RED-EG-PRICE-MARKS-01: requests that no form of the site sends. The marks of a pinata on another programme.
    const CHEAP = [{ pinataMode: 'client', clientPinataServicePrice: 1, price: 1 }, { pinataMode: 'none', category: 'pinata', price: 1 }];
    await t.test('a new ordinary booking keeps the catalogue price whatever pinata marks it brings', async () => {
        const sums = [];
        for (const marks of CHEAP) sums.push(await price((await book(await product(1000), marks)).id));
        assert.deepEqual(sums, [1000, 1000]);
    });
    await t.test('a saved ordinary booking keeps its price whatever pinata marks a save brings', async () => {
        const sums = [];
        for (const marks of CHEAP) {
            const { id } = await book(await product(1000));
            await put(id, marks);
            sums.push(await price(id));
        }
        assert.deepEqual(sums, [1000, 1000]);
    });
    await t.test('a programme added to a banquet keeps the catalogue price whatever pinata marks it brings', async () => {
        const sums = [];
        for (const marks of CHEAP) {
            const root = await book(await product(500));
            const { customerId } = await kitchenWith(root, {});
            const made = ok(await api('POST', '/api/banquets/from-source/activity-booking', { sourceBookingId: root.id, banquetContext,
                booking: programme(root.place, await product(1000), root.place.hosts[1], '15:00', { customerId, ...marks }) }));
            sums.push(await price((made.booking || made.activityBooking).id));
        }
        assert.deepEqual(sums, [1000, 1000]);
    });
    await t.test('a programme beside a separate kitchen keeps its price whatever pinata marks a save brings', async () => {
        const SHOWN = { programme: true, kitchen: true, comment: 'kitchen' };
        const save = async (ids, fields, shownParts) => {
            const { group } = await banquetOf(ids.programme);
            const [primary, kitchen] = [await detail(ids.programme), await detail(ids.kitchen)];
            ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
                primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
                shownParts, removedActivityIds: [], activities: [],
                primaryPatch: { date: primary.date, time: primary.time, programId: primary.programId, lineId: primary.lineId, room: primary.room,
                    roomResourceId: primary.roomResourceId, status: primary.status, extraData: {}, ...fields },
                packageOwnerBookingId: ids.kitchen,
                packageOwnerPatch: { date: kitchen.date, roomResourceId: kitchen.roomResourceId, room: kitchen.room, time: kitchen.time, programBasePrice: 0,
                    ...KITCHEN, extraData: { bookingPackage: kitchen.extraData.bookingPackage } }
            }));
            return price(ids.programme);
        };
        const sums = [];
        for (const marks of CHEAP) {
            for (const shown of [SHOWN, undefined]) {
                for (const more of [{}, { programBasePrice: 1 }, { kidsCount: 16 }, { kidsCount: 16, programBasePrice: 1 }]) {
                    const { ids } = await party({ first: 'programme' });
                    const before = await price(ids.programme);
                    sums.push([marks.pinataMode, shown ? 'form' : 'request', Object.keys(more).join(), before, await save(ids, { ...marks, ...more }, shown),
                        await save(ids, { kidsCount: 17 }, shown)]);
                }
            }
        }
        assert.deepEqual(sums.filter(([, , , before, ...after]) => after.some(sum => sum !== before)), []);
    });
    await t.test('the second programme of a banquet keeps its price whatever pinata marks a save brings', async () => {
        const sums = [];
        for (const marks of CHEAP) {
            const { ids } = await party({ first: 'programme', second: true });
            const before = await price(ids.second);
            const { group } = await banquetOf(ids.programme);
            const [primary, kitchen, second] = [await detail(ids.programme), await detail(ids.kitchen), await detail(ids.second)];
            ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
                primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
                shownParts: { programme: true, kitchen: true, comment: 'kitchen' }, removedActivityIds: [],
                activities: [{ bookingId: ids.second, date: second.date, time: second.time, lineId: second.lineId, room: second.room,
                    roomResourceId: second.roomResourceId, programId: second.programId, kidsCount: second.kidsCount, status: second.status,
                    extraData: {}, programBasePrice: 1, ...marks }],
                primaryPatch: { date: primary.date, time: primary.time, programId: primary.programId, lineId: primary.lineId, room: primary.room,
                    roomResourceId: primary.roomResourceId, status: primary.status, extraData: {} },
                packageOwnerBookingId: ids.kitchen,
                packageOwnerPatch: { date: kitchen.date, roomResourceId: kitchen.roomResourceId, room: kitchen.room, time: kitchen.time, programBasePrice: 0,
                    ...KITCHEN, extraData: { bookingPackage: kitchen.extraData.bookingPackage } }
            }));
            sums.push([before, await price(ids.second)]);
        }
        assert.deepEqual(sums.map(([, after]) => after), sums.map(([before]) => before));
    });
    await t.test('a party booked at once keeps the catalogue price of every programme', async () => {
        const sums = [];
        for (const marks of CHEAP) {
            const place = await freshDay();
            const customerId = await client();
            const made = ok(await api('POST', '/api/bookings/full', { linked: [], banquetContext,
                main: programme(place, await product(1000), place.hosts[0], '12:00', { customerId, ...marks }),
                banquetActivities: [programme(place, await product(700), place.hosts[1], '15:00', { customerId, ...marks })] }));
            const { rows } = await db.query('SELECT price::int AS price FROM bookings WHERE customer_id = $1 AND linked_to IS NULL ORDER BY time', [customerId]);
            assert.ok(made.mainBooking);
            sums.push(rows.map(row => row.price));
        }
        assert.deepEqual(sums, [[1000, 700], [1000, 700]]);
    });
    await t.test('a saved ordinary booking keeps the price by hand that an older version accepted', async () => {
        const { id } = await book(await product(1000));
        await db.query("UPDATE bookings SET price = 300, pinata_mode = 'client', client_pinata_service_price = 300, extra_data = NULL WHERE id = $1", [id]);
        for (const fields of [{ notes: 'Тестова нотатка' }, { clientPinataServicePrice: 1, price: 1 }, { pinataMode: 'none', category: 'pinata', price: 1 }]) {
            await put(id, fields);
            assert.equal(await price(id), 300, JSON.stringify(fields));
        }
    });
    await t.test('a programme with a pinata in its name takes a price by hand, as the form offers', async () => {
        const workshop = await one(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price)
            VALUES ('AGRW', 'AGRW', 'AGRW', 'AGRW(60)', 'Майстер-клас «Розпис піньяти»', 'masterclass', 60, 1000) RETURNING *`);
        const { id, place } = await book(workshop, { pinataMode: 'client', clientPinataServicePrice: 300, price: 300 });
        assert.equal(await price(id), 300);
        await put(id, { clientPinataServicePrice: 350 });
        assert.equal(await price(id), 350);
        const { customerId } = await kitchenWith({ id, place }, {});
        const made = ok(await api('POST', '/api/banquets/from-source/activity-booking', { sourceBookingId: id, banquetContext,
            booking: programme(place, workshop, place.hosts[1], '15:00', { customerId, pinataMode: 'client', clientPinataServicePrice: 400, price: 400 }) }));
        assert.equal(await price((made.booking || made.activityBooking).id), 400);
    });
    await t.test('an unknown kind of pinata is refused, not a failure of the server', async () => {
        const root = await book(await product(500));
        const answer = await api('POST', '/api/banquets/from-source/member-booking', { sourceBookingId: root.id, role: 'kitchen', banquetContext,
            booking: { ...await kitchenWith(root, {}), pinataMode: 'unknown' } });
        assert.equal(answer.status, 400, JSON.stringify(answer.data));
        const { customerId } = await kitchenWith(root, {});
        const activity = await api('POST', '/api/banquets/from-source/activity-booking', { sourceBookingId: root.id, banquetContext,
            booking: programme(root.place, await product(700), root.place.hosts[1], '15:00', { customerId, pinataMode: 'unknown' }) });
        assert.equal(activity.status, 400, JSON.stringify(activity.data));
    });
    await t.test('the price by hand of a real pinata of the client stays', async () => {
        const pinata = await one(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price)
            VALUES ('AGRC', 'AGRC', 'AGRC', 'Піньята(15)', 'Тестова піньята', 'pinata', 15, 700) RETURNING *`);
        const { id } = await book(pinata, { pinataMode: 'client', clientPinataServicePrice: 300, price: 300 });
        assert.equal(await price(id), 300);
        await put(id, { clientPinataServicePrice: 350 });
        assert.equal(await price(id), 350);
    });

    // The menu that is counted after the party has a minimum. Only the creator may waive it, with a reason, when it is closed.
    const actualMenu = async (workflow = {}, fields = {}) => {
        const root = await book(await product(500));
        const id = await firstKitchen(root, await kitchenWith(root, { price: 1380, programBasePrice: 0, menuWorkflow: { mode: 'actual' }, ...fields,
            extraData: { bookingPackage: { ...packageOf(KITCHEN), menuWorkflow: workflow } } }));
        return { root, id };
    };
    const WAIVED = { mode: 'actual', status: 'awaiting_actual', creatorException: { reason: 'Підкладена причина' } };
    const minimumOf = saved => saved.menuWorkflow.minimumSnapshot.minimumAmount;
    await t.test('a new kitchen cannot bring a waived minimum of its own', async () => {
        const honest = await packageOfRow((await actualMenu()).id);
        assert.ok(honest.menuChargedSubtotal > honest.positionsSubtotal, 'the minimum is above this menu');
        assert.equal(honest.menuChargedSubtotal, minimumOf(honest));
        const charged = [];
        for (const workflow of [WAIVED, { mode: 'actual', status: 'awaiting_actual', minimumSnapshot: { ...honest.menuWorkflow.minimumSnapshot, minimumAmount: 0 } },
            { ...WAIVED, status: 'finalized', finalizedAt: '2099-01-01T00:00:00.000Z' }]) {
            charged.push((await packageOfRow((await actualMenu(workflow)).id)).menuChargedSubtotal);
        }
        assert.deepEqual(charged, Array(3).fill(honest.menuChargedSubtotal));
    });
    const saveKitchen = async ({ root, id }, workflow = saved => ({ mode: saved.mode, status: saved.status }), fields = {}, place = {}) => {
        const { group } = await banquetOf(root.id);
        const [primary, kitchen] = [await detail(root.id), await detail(id)];
        ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
            shownParts: { programme: false, kitchen: true, comment: 'kitchen' }, removedActivityIds: [], activities: [],
            primaryPatch: { date: primary.date, room: primary.room, roomResourceId: primary.roomResourceId, status: primary.status, extraData: {}, ...place },
            packageOwnerBookingId: id,
            packageOwnerPatch: { date: kitchen.date, roomResourceId: kitchen.roomResourceId, room: kitchen.room, time: kitchen.time, programBasePrice: 0,
                ...KITCHEN, ...fields, extraData: { bookingPackage: { ...kitchen.extraData.bookingPackage, menuWorkflow: workflow(kitchen.extraData.bookingPackage.menuWorkflow) } } }
        }));
        return packageOfRow(id);
    };
    await t.test('a saved kitchen keeps its minimum whatever a save brings', async () => {
        const party = await actualMenu();
        const before = await packageOfRow(party.id);
        const charged = [];
        for (const workflow of [undefined, saved => saved, saved => ({ ...saved, creatorException: WAIVED.creatorException }),
            saved => ({ ...saved, minimumSnapshot: { ...saved.minimumSnapshot, minimumAmount: 0 } })]) {
            charged.push((await saveKitchen(party, workflow)).menuChargedSubtotal);
        }
        assert.deepEqual(charged, Array(4).fill(before.menuChargedSubtotal));
    });
    await t.test('the place in the request does not choose a lower minimum', async () => {
        const honest = (await packageOfRow((await actualMenu()).id)).menuWorkflow.minimumSnapshot;
        const other = honest.placeType === 'room' ? 'table' : 'room';
        const { id } = await actualMenu({ mode: 'actual' }, { banquetPlaceType: other });
        assert.deepEqual([(await packageOfRow(id)).menuWorkflow.minimumSnapshot.placeType, minimumOf(await packageOfRow(id))], [honest.placeType, honest.minimumAmount]);
    });
    await t.test('the creator still waives the minimum with a reason, for a menu that is not cheaper', async () => {
        const party = await actualMenu();
        const { id } = party;
        const minimum = minimumOf(await packageOfRow(id));
        const close = body => api('POST', `/api/bookings/${id}/menu-workflow/finalize`, { actualMenuPositions: KITCHEN.menuPositions, ...body });
        const { role } = await one('SELECT role FROM users WHERE username = $1', [process.env.TEST_USER]);
        const asCreator = async work => {
            await db.query("UPDATE users SET role = 'creator' WHERE username = $1", [process.env.TEST_USER]);
            try {
                return await work();
            } finally {
                await db.query('UPDATE users SET role = $2 WHERE username = $1', [process.env.TEST_USER, role]);
            }
        };
        const waive = { allowBelowMinimumException: true, exceptionReason: 'Домовились із клієнтом' };
        await asCreator(async () => {
            assert.equal((await close({ allowBelowMinimumException: true })).status, 422, 'no reason');
            ok(await close(waive));
        });
        assert.equal((await packageOfRow(id)).menuChargedSubtotal, 1380);
        assert.equal((await saveKitchen(party)).menuChargedSubtotal, 1380, 'a note');
        const [pizza, ...rest] = KITCHEN.menuPositions;
        const pizzas = quantity => ({ menuPositions: [{ ...pizza, quantity, subtotal: quantity * pizza.unitPrice }, ...rest] });
        const dearer = await saveKitchen(party, undefined, pizzas(4));
        assert.deepEqual([dearer.menuChargedSubtotal, dearer.menuWorkflow.status], [1680, 'finalized'], 'a dish more');
        assert.equal((await saveKitchen(party)).menuChargedSubtotal, 1380, 'the menu that the creator has seen');
        const cheaper = await saveKitchen(party, undefined, pizzas(2));
        assert.deepEqual([cheaper.menuChargedSubtotal, cheaper.menuWorkflow.status], [minimum, 'awaiting_actual'], 'a cheaper menu is open again');
        await asCreator(async () => ok(await close({ ...waive, actualMenuPositions: pizzas(2).menuPositions })));
        assert.equal((await packageOfRow(id)).menuChargedSubtotal, 1080, 'and the creator can waive the minimum once more');
        const sums = [];
        for (const workflow of [{ mode: 'preorder' }, { mode: 'actual', status: 'awaiting_actual' }]) {
            const saved = await saveKitchen(party, () => workflow, pizzas(2));
            sums.push(saved.menuChargedSubtotal ?? saved.positionsSubtotal);
        }
        assert.deepEqual(sums, [1080, minimum], 'a menu that was opened again has no waived minimum');
    });
    await t.test('a note keeps the minimum of the place where the party was booked, another place brings its own', async () => {
        const party = await actualMenu();
        const room = minimumOf(await packageOfRow(party.id));
        const table = { id: 'agreed-table', name: 'Стіл 77' };
        await db.query("INSERT INTO timeline_resources (business_context, resource_id, type, name, is_active) VALUES ($1, $2, 'room', $3, true)", [CONTEXT, table.id, table.name]);
        const moveHidden = async place => {
            const { group } = await banquetOf(party.root.id);
            const primary = await detail(party.root.id);
            ok(await api('PUT', `/api/banquets/${group.id}/booking-set`, {
                primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT,
                shownParts: { programme: true, kitchen: false, comment: 'activity' }, removedActivityIds: [], activities: [],
                primaryPatch: { date: primary.date, time: primary.time, lineId: primary.lineId, programId: primary.programId, status: primary.status,
                    room: place.name, roomResourceId: place.id, extraData: {} }
            }));
        };
        await moveHidden(table);
        assert.equal(minimumOf(await packageOfRow(party.id)), room, 'the kitchen was not on the screen');
        assert.equal(minimumOf(await saveKitchen(party)), room, 'a note');
        // With the kitchen on the screen the move is seen: the new place brings its minimum.
        const other = await actualMenu();
        const atTable = (await saveKitchen(other, undefined, {}, { room: table.name, roomResourceId: table.id })).menuWorkflow.minimumSnapshot;
        assert.equal(atTable.placeType, 'table');
        assert.ok(atTable.minimumAmount < room);
    });

    await t.test('a booking without a programme keeps no price of one', async () => {
        const { id } = await book(await product(1000));
        await put(id, { programId: null, programCode: 'BANQUET', programName: 'Банкет', category: 'banquet' });
        assert.equal((await one('SELECT extra_data FROM bookings WHERE id = $1', [id])).extra_data.priceSnapshot, undefined);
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
