'use strict';

// The travel fee of a mobile party agency in the sum of a party (AGENCY-TRAVEL-FEE-1). Spec: docs/specs/agency-mode.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { startAgencyApp } = require('../helpers/agency-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const DAY = '2031-06-14';

test('the travel fee is a part of the sum of a party', { skip: !enabled && 'Run through scripts/run-isolated-postgres-tests.js', timeout: 240_000 }, async t => {
    const app = await startAgencyApp();
    t.after(() => app.stop());
    const { api, db, owner } = app;
    const sonia = await app.addPerson('animator', 'Соня Тестова');
    const lev = await app.addPerson('animator', 'Лев Тестовий');
    const manager = await app.addPerson('manager', 'Марта Менеджерка');
    const reception = await app.addPerson('reception', 'Рената Рецепція');
    await app.workOn(DAY, [sonia, lev]);
    for (const [id, category, price] of [['show-1', 'show', 5000], ['anim-1', 'animation', 3000]]) {
        await db.query(`INSERT INTO products (id, business_context, code, label, name, timeline_code, category, duration, price)
            VALUES ($1::text, 'event_genix', $1::text, $1::text, $1::text, UPPER($1::text), $2, 60, $3) ON CONFLICT DO NOTHING`, [id, category, price]);
    }
    const { rows: [{ id: customerId }] } = await db.query("INSERT INTO customers (name, business_context) VALUES ('Кіра Тестова', 'event_genix') RETURNING id");
    const visit = values => ({ placeKind: 'home', address: 'вул. Тестова, 1', roadMinutes: 10, travelFee: 400, ...values });
    const body = values => ({
        date: DAY, time: '12:00', lineId: sonia.lineId, programId: 'anim-1', programCode: 'A', programName: 'Піратська пригода', label: 'Пірати',
        duration: 60, price: 3000, category: 'animation', status: 'confirmed', visit: visit(), ...values,
        extraData: { bookingPackage: { schemaVersion: 2, programBasePrice: values?.price ?? 3000, positionsSubtotal: 0, finalTotal: values?.price ?? 3000, menuPositions: [] } }
    });
    const done = result => { assert.ok(result.status < 300, result.text); return result; };
    const created = async (values, person = manager) => done(await api(person, 'POST', '/api/bookings', body(values))).data.booking;
    const load = async (id, person = manager) => { const { data } = done(await api(person, 'GET', `/api/bookings/detail/${id}`)); return data.booking || data; };
    const put = async (id, values, person = manager) => api(person, 'PUT', `/api/bookings/${id}`, { ...(await load(id, person)), ...values });
    const clear = async () => { await db.query('DELETE FROM banquet_groups'); await db.query('DELETE FROM finance_transactions'); await db.query('DELETE FROM bookings'); };
    /** Every place that keeps the sum says the same: the booking, its package, the finance row and the mark of the fee. */
    const money = async (id, price, fee) => {
        const { rows: [row] } = await db.query(`SELECT b.price, b.extra_data AS extra, b.status, f.amount FROM bookings b
            LEFT JOIN finance_transactions f ON f.booking_id = b.id AND f.type = 'income' WHERE b.id = $1`, [id]);
        assert.deepEqual([Number(row.price), row.extra.travelFee?.amount || 0], [price, fee], 'booking');
        if (row.extra.bookingPackage) assert.equal(Number(row.extra.bookingPackage.finalTotal), price, 'package');
        if (row.extra.priceSnapshot) assert.equal(Number(row.extra.priceSnapshot.finalPrice), price, 'snapshot');
        if (row.status === 'confirmed') assert.equal(Number(row.amount), price, 'finance');
    };

    await t.test('a new party, and every change that is not about the price', async () => {
        const booking = await created({});
        assert.equal(Number(booking.price), 3400, 'the answer has the new sum');
        await money(booking.id, 3400, 400);
        const answer = done(await put(booking.id, { notes: 'Дзвонити в домофон' })).data;
        assert.equal(Number((answer.booking || answer).price), 3400);
        await money(booking.id, 3400, 400);
        // The form counts the programme and sends the sum without the fee and without the mark.
        const { extraData: { travelFee, ...extraData }, ...saved } = await load(booking.id);
        assert.equal(travelFee.amount, 400);
        done(await api(manager, 'PUT', `/api/bookings/${booking.id}`, { ...saved, price: 3000, extraData: body().extraData, time: '13:00' }));
        await money(booking.id, 3400, 400);
        done(await api(manager, 'POST', `/api/bookings/${booking.id}/linked-atomic`, { main: { time: '14:00' } }));
        await money(booking.id, 3400, 400);
        done(await put(booking.id, { lineId: lev.lineId }));
        await money(booking.id, 3400, 400);
    });

    await t.test('a new fee, a new zone in the settings, a new programme, no fee', async () => {
        await clear();
        const booking = await created({});
        done(await api(owner, 'PUT', '/api/visits/zones', { zones: [{ name: 'Центр', minutes: 20, fee: 900 }] }));
        done(await put(booking.id, { notes: 'Зона подорожчала' }));
        await money(booking.id, 3400, 400);
        done(await put(booking.id, { visit: visit({ travelFee: 700 }) }));
        await money(booking.id, 3700, 700);
        done(await put(booking.id, { programId: 'show-1', programName: 'Шоу', category: 'show', price: 5000, extraData: body({ price: 5000 }).extraData }));
        await money(booking.id, 5700, 700);
        done(await put(booking.id, { visit: visit({ travelFee: 0 }) }));
        await money(booking.id, 5000, 0);
        for (const travelFee of [99.5, -1]) {
            assert.equal((await put(booking.id, { visit: visit({ travelFee }) })).data.code, 'VISIT_FEE_INVALID');
        }
        await money(booking.id, 5000, 0);
    });

    await t.test('who does not see sums neither sees nor erases the fee', async () => {
        await clear();
        done(await api(owner, 'PUT', '/api/visits/zones', { zones: [{ name: 'Центр', minutes: 20, fee: 300 }] }));
        const booking = await created({});
        const seen = await api(reception, 'GET', `/api/bookings/detail/${booking.id}`);
        assert.ok(!/3400|"travelFee"|3000/.test(seen.text), seen.text);
        const saved = done(await put(booking.id, { notes: 'Рецепція дописала' }, reception));
        assert.ok(!/3400|"travelFee"/.test(saved.text), saved.text);
        await money(booking.id, 3400, 400);
        // A typed fee is ignored, the zone decides.
        done(await put(booking.id, { visit: visit({ zoneName: 'Центр', travelFee: 1 }) }, reception));
        await money(booking.id, 3300, 300);
        done(await put(booking.id, { visit: visit({ zoneName: 'Центр', address: 'вул. Інша, 2', travelFee: undefined }) }, reception));
        await money(booking.id, 3300, 300);
    });

    await t.test('a paid party: a note makes no debt, a correction of the accountant stays', async () => {
        await clear();
        const booking = await created({});
        await db.query("UPDATE bookings SET paid_amount = 3400, payment_status = 'paid' WHERE id = $1", [booking.id]);
        done(await put(booking.id, { notes: 'Оплачено' }));
        await money(booking.id, 3400, 400);
        const { rows: [paid] } = await db.query('SELECT paid_amount, payment_status FROM bookings WHERE id = $1', [booking.id]);
        assert.deepEqual([Number(paid.paid_amount), paid.payment_status], [3400, 'paid']);
        await db.query('UPDATE finance_transactions SET amount = 3000 WHERE booking_id = $1', [booking.id]);
        done(await put(booking.id, { notes: 'Бухгалтер виправив' }));
        const { rows: [row] } = await db.query('SELECT amount FROM finance_transactions WHERE booking_id = $1', [booking.id]);
        assert.equal(Number(row.amount), 3000);
    });

    await t.test('several programmes, two hosts: one fee; it moves when its booking is cancelled', async () => {
        await clear();
        const first = await created({ customerId });
        const part = done(await api(manager, 'POST', '/api/banquets/from-source/activity-booking', {
            sourceBookingId: first.id, linkedBookings: [], banquetContext: { mode: 'new', guestArrivalTime: '12:00' },
            booking: body({ customerId, time: '13:30', lineId: lev.lineId, visit: undefined })
        }));
        const { rows: members } = await db.query('SELECT group_id, booking_id FROM banquet_group_bookings');
        const second = members.find(row => row.booking_id !== first.id).booking_id;
        assert.ok(part.data);
        await money(first.id, 3400, 400);
        await money(second, 3000, 0);
        const group = async () => (await db.query('SELECT id, primary_booking_id AS main, updated_at FROM banquet_groups')).rows[0];
        const set = async values => {
            const { id, main, updated_at: expectedGroupUpdatedAt } = await group();
            return api(manager, 'PUT', `/api/banquets/${id}/booking-set`, {
                primaryBookingId: main, primaryPatch: { notes: 'Зміна' }, activities: [], removedActivityIds: [],
                shownParts: { programme: false, kitchen: false }, expectedGroupUpdatedAt, ...values
            });
        };
        done(await set({}));
        await money(first.id, 3400, 400);
        done(await set({ visit: visit({ travelFee: 650 }) }));
        await money(first.id, 3650, 650);
        await money(second, 3000, 0);
        const sheet = done(await api(manager, 'GET', `/api/bookings/${first.id}/banquet-summary`)).data;
        const summary = sheet.summary || sheet;
        assert.deepEqual(summary.orderRows.filter(row => row.title === 'Виїзд').map(row => row.subtotal), [650]);
        assert.equal(summary.totals.orderTotal, 6650);
        // The form sends every programme back, and the programme of the main booking is counted again.
        const sent = async id => { const { extraData: { travelFee, ...extraData }, ...saved } = await load(id); return { ...saved, price: 3000, extraData: body().extraData }; };
        await db.query("UPDATE finance_transactions SET amount = 3000 WHERE booking_id = $1", [first.id]);
        const answer = done(await set({
            shownParts: { programme: true, kitchen: false }, primaryPatch: await sent(first.id),
            activities: [{ ...(await sent(second)), bookingId: second, notes: 'Друга програма' }]
        })).data;
        assert.equal(Number(answer.primaryBooking.price), 3650, 'the answer has the whole sum');
        const { rows: [corrected] } = await db.query('SELECT amount FROM finance_transactions WHERE booking_id = $1', [first.id]);
        assert.equal(Number(corrected.amount), 3000, 'the correction of the accountant stays');
        await db.query('UPDATE finance_transactions SET amount = 3650 WHERE booking_id = $1', [first.id]);
        await money(first.id, 3650, 650);
        await money(second, 3000, 0);
        done(await api(manager, 'DELETE', `/api/banquets/${(await group()).id}/bookings/${second}`));
        await money(first.id, 3650, 650);
        await money(second, 3000, 0);
        // A second host of the same programme.
        await clear();
        const full = done(await api(manager, 'POST', '/api/bookings/full', {
            main: body({}), visit: visit(), linked: [{ ...body({ lineId: lev.lineId, price: 0 }), visit: undefined }]
        }));
        assert.ok(full.data);
        const { rows } = await db.query('SELECT price, linked_to FROM bookings ORDER BY linked_to NULLS FIRST');
        assert.deepEqual(rows.map(row => Number(row.price)), [3400, 0]);
    });

    await t.test('a cancelled booking keeps its sum and gives the fee to the part that is left', async () => {
        await clear();
        const first = await created({ partyId: 'party-1', customerId });
        done(await api(manager, 'POST', '/api/banquets/from-source/activity-booking', {
            sourceBookingId: first.id, linkedBookings: [], banquetContext: { mode: 'new', guestArrivalTime: '12:00' },
            booking: body({ customerId, time: '13:30', lineId: lev.lineId, visit: visit({ travelFee: 400 }) })
        }));
        const { rows: all } = await db.query('SELECT id, price FROM bookings ORDER BY time');
        assert.deepEqual(all.map(row => Number(row.price)).sort(), [3000, 3400], 'one party, one fee');
        const { rows: [group] } = await db.query('SELECT id FROM banquet_groups');
        const holder = all.find(row => Number(row.price) === 3400).id;
        const other = all.find(row => row.id !== holder).id;
        const removed = await api(manager, 'DELETE', `/api/bookings/${holder}`);
        if (removed.status >= 300) done(await api(manager, 'DELETE', `/api/banquets/${group.id}/activities/${other}`));
        const { rows: left } = await db.query("SELECT price FROM bookings WHERE status <> 'cancelled'");
        assert.deepEqual(left.map(row => Number(row.price)), [3400], removed.text);
    });

    await t.test('a discount and an extra host do not touch the fee', async () => {
        await clear();
        await db.query(`INSERT INTO discount_codes (code, name, type, value, category, is_active, min_order)
            VALUES ('TEST10', 'Тестова', 'percent', 10, 'animation', TRUE, 0)`);
        const booking = await created({ customerId, promoCode: 'TEST10', extraHost: null });
        await money(booking.id, 3100, 400);
        done(await put(booking.id, { notes: 'Зі знижкою' }));
        await money(booking.id, 3100, 400);
    });

    await t.test('an extra host is paid beside the fee, in every save', async () => {
        await clear();
        const booking = await created({});
        done(await put(booking.id, { extraHost: { lineId: lev.lineId } }));
        await money(booking.id, 4100, 400);
        done(await put(booking.id, { notes: 'З другим ведучим' }));
        await money(booking.id, 4100, 400);
        done(await put(booking.id, { extraHost: null, visit: visit({ travelFee: 500 }) }));
        await money(booking.id, 3500, 500);
    });

    await t.test('the real menu is counted without the fee', async () => {
        await clear();
        const menuPositions = quantity => [{ id: 'pizza', title: 'Піца', quantity, unitPrice: 300, subtotal: quantity * 300 }];
        const booking = await created({ price: 3000 });
        const { extraData: { travelFee, ...extraData }, ...saved } = await load(booking.id);
        done(await api(manager, 'PUT', `/api/bookings/${booking.id}`, { ...saved, price: 9000, programBasePrice: 3000, extraData: {
            ...extraData, menuPositions: menuPositions(20), menuWorkflow: { mode: 'actual' },
            bookingPackage: { schemaVersion: 2, programBasePrice: 3000, positionsSubtotal: 6000, finalTotal: 9000, menuPositions: menuPositions(20), menuWorkflow: { mode: 'actual' } }
        } }));
        // Until the menu is closed its minimum is charged, 4000.
        await money(booking.id, 7400, 400);
        const closed = done(await api(manager, 'POST', `/api/bookings/${booking.id}/menu-workflow/finalize`, { actualMenuPositions: menuPositions(24) })).data;
        assert.deepEqual([Number(closed.booking.price), closed.calculation.finalTotal], [10600, 10600]);
        // Closing a menu does not rewrite the snapshot of the programme, with a fee or without one.
        const { rows: [row] } = await db.query(`SELECT b.price, b.extra_data AS extra, f.amount FROM bookings b
            JOIN finance_transactions f ON f.booking_id = b.id AND f.type = 'income' WHERE b.id = $1`, [booking.id]);
        assert.deepEqual([row.price, row.extra.bookingPackage.finalTotal, row.amount].map(Number), [10600, 10600, 10600]);
        assert.equal(row.extra.travelFee.amount, 400);
    });

    await t.test('a cancelled booking keeps its sum; a party keeps its fee when a part is deleted for good', async () => {
        await clear();
        const booking = await created({});
        done(await put(booking.id, { status: 'cancelled' }));
        await money(booking.id, 3400, 400);
        for (const permanent of ['', '?permanent=true']) {
            await clear();
            const party = done(await api(manager, 'POST', '/api/bookings/full', {
                main: body({ customerId, visit: undefined }), visit: visit(), linked: [], banquetActivities: [body({ customerId, time: '13:30', visit: undefined })]
            })).data;
            const [first, second] = [party.mainBooking, party.activityBookings[0]];
            assert.deepEqual([first, second].map(item => Number(item.price)), [3400, 3000], 'the answer');
            await money(second.id, 3000, 0);
            done(await api(owner, 'DELETE', `/api/bookings/${first.id}${permanent}`));
            await money(second.id, 3400, 400);
        }
    });

    await t.test('a preliminary party is confirmed with its fee, and the events say the whole sum', async () => {
        await clear();
        const booking = await created({ status: 'preliminary' });
        await money(booking.id, 3400, 400);
        const confirmed = done(await api(manager, 'POST', `/api/bookings/${booking.id}/confirm`, {})).data;
        assert.equal(Number(confirmed.booking.price), 3400);
        await money(booking.id, 3400, 400);
        const next = await created({ time: '16:00' });
        const { rows: [event] } = await db.query("SELECT payload FROM outbox_events WHERE payload->>'booking_id' = $1 AND event_type = 'booking.created'", [next.id]);
        assert.equal(Number(event.payload.price), 3400);
    });

    await t.test('reception saves a banquet and copies a booking: the fee stays one and unseen', async () => {
        await clear();
        const first = await created({ customerId });
        done(await api(manager, 'POST', '/api/banquets/from-source/activity-booking', {
            sourceBookingId: first.id, linkedBookings: [], banquetContext: { mode: 'new', guestArrivalTime: '12:00' },
            booking: body({ customerId, time: '13:30', lineId: lev.lineId, visit: undefined })
        }));
        const { rows: [group] } = await db.query('SELECT id, primary_booking_id AS main, updated_at FROM banquet_groups');
        const saved = done(await api(reception, 'PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: group.main, expectedGroupUpdatedAt: group.updated_at, activities: [], removedActivityIds: [],
            shownParts: { programme: true, kitchen: false }, primaryPatch: { ...(await load(first.id, reception)), notes: 'Рецепція' }
        }));
        assert.ok(!/3400|3000|"travelFee"/.test(saved.text), saved.text);
        await money(first.id, 3400, 400);
        const copy = await created({ sumsFromBookingId: first.id, time: '17:00', price: 0, visit: visit({ travelFee: undefined }) }, reception);
        await money(copy.id, 3000, 0);
    });

    await t.test('a party that has paid more than its sum says so, and nothing is written', async () => {
        await clear();
        const overpaid = async (id, person = manager) => api(person, 'GET', `/api/visits/booking/${id}/overpaid`);
        const party = done(await api(manager, 'POST', '/api/bookings/full', {
            main: body({ customerId, visit: undefined }), visit: visit(), linked: [], banquetActivities: [body({ customerId, time: '13:30', visit: undefined })]
        })).data;
        const [first, second] = [party.mainBooking.id, party.activityBookings[0].id];
        await db.query("UPDATE bookings SET paid_amount = 3400, payment_status = 'paid' WHERE id = $1", [first]);
        assert.equal(done(await overpaid(first)).data.overpaid, 0, 'the second programme is not paid');
        await db.query("UPDATE bookings SET paid_amount = 3000, payment_status = 'paid' WHERE id = $1", [second]);
        assert.equal(done(await overpaid(first)).data.overpaid, 0);
        done(await put(first, { visit: visit({ travelFee: 100 }) }));
        const state = async () => (await db.query(`SELECT b.id, b.price, b.paid_amount, b.payment_status, b.updated_at, f.amount FROM bookings b
            LEFT JOIN finance_transactions f ON f.booking_id = b.id ORDER BY b.id, f.id`)).rows;
        const before = await state();
        assert.deepEqual([(await overpaid(first)).data.overpaid, (await overpaid(second)).data.overpaid], [300, 300], 'every card of the party');
        assert.deepEqual(await state(), before);
        assert.deepEqual([(await overpaid(first, reception)).status, (await overpaid(first, sonia)).status], [403, 403]);
        done(await put(first, { visit: visit({ travelFee: 400 }) }));
        assert.equal((await overpaid(first)).data.overpaid, 0);
        await db.query("UPDATE bookings SET paid_amount = 0, payment_status = 'pending' WHERE id = $1", [first]);
        assert.equal((await overpaid(first)).data.overpaid, 0, 'a debt is not an overpayment');
    });
});

test('a company with its own venue has no travel fee', { skip: !enabled && 'Run through scripts/run-isolated-postgres-tests.js' }, async t => {
    const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
    const { createBanquetParties, CONTEXT } = require('../helpers/banquet-party-fixture');
    const app = await createParkWorkFixture(['manager']);
    t.after(() => app.db.end());
    const [manager] = app.actors;
    const { ok, animation, freshDay, programme } = await createBanquetParties(app, manager);
    const day = await freshDay();
    const visit = { address: 'вул. Тестова, 1', travelFee: 400 };
    const save = async (method, path, body) => ok(await app.api(manager, method, path, { ...body, visit }, CONTEXT)).booking;
    const created = await save('POST', '/api/bookings', programme(day, animation, day.hosts[0], '12:00'));
    const changed = await save('PUT', `/api/bookings/${created.id}`, { notes: 'Дзвонити' });
    for (const booking of [created, changed]) {
        assert.equal(Number(booking.price), Number(animation.price));
        assert.ok(!booking.extraData?.travelFee);
    }
});
