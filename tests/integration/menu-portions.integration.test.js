'use strict';

// A dish is ordered whole until its product card allows parts of it, and a sum with kopecks is explained instead of
// failing in the database. The same rule holds on every way a menu is saved. docs/specs/menu-portions.md

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { createBanquetParties, CONTEXT, SERVICE_LINE } = require('../helpers/banquet-party-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('portions of a dish follow its product card on every save', { skip: !enabled }, async t => {
    const app = await createParkWorkFixture(['manager']);
    const { db, suffix } = app;
    t.after(() => db.end());
    await db.query(`UPDATE businesses SET modules = modules || '["programs"]' WHERE id = $1`, [app.park.id]);
    const { api, ok, customer, freshDay, packageOf, workspace, animation, programme, banquetOf, detail } = await createBanquetParties(app, app.actors[0]);
    const products = (method, path, body) => app.api(app.root, method, `/api/products${path}`, body, CONTEXT);

    const card = (name, price, fields = {}) => ({ code: `QA${name}`.slice(0, 20), timelineCode: name.slice(0, 6), label: `${name} ${suffix}`, name: `${name} ${suffix}`,
        category: 'menu', domain: 'kitchen', kitchenType: 'menu', menuSection: 'Піца', servingUnit: 'порція', duration: 0, hosts: 0, price, ...fields });
    const dish = async (name, price, fields) => {
        const answer = await products('POST', '', card(name, price, fields));
        assert.equal(answer.status, 201, JSON.stringify(answer.data));
        return answer.data;
    };
    const line = (product, quantity) => ({ id: `line-${product.id}`, productId: product.id, title: product.name, quantity, unitPrice: product.price,
        subtotal: quantity * product.price, servingUnit: 'порція', servingTime: '14:30' });
    const menu = (...menuPositions) => ({ menuPositions, serviceEvents: [], banquetGuests: null, banquetAdults: null, banquetTables: null, banquetMenu: null });
    const order = (place, kitchen, fields = {}) => {
        const bookingPackage = packageOf(kitchen);
        return { date: place.date, time: '14:00', ...SERVICE_LINE, room: place.room.name, roomResourceId: place.room.id, programCode: 'KITCHEN',
            programName: 'Кухонне замовлення', label: 'Кухня', category: 'custom', duration: 60, price: bookingPackage.finalTotal, status: 'confirmed',
            customerId: customer.id, programBasePrice: 0, ...kitchen,
            extraData: { bookingPackage, bookingWorkspace: workspace('kitchen_only', {}) }, ...fields };
    };
    const refused = (answer, code, ...texts) => {
        assert.equal(answer.status, 422, JSON.stringify(answer.data));
        assert.equal(answer.data.code, code);
        for (const text of texts) assert.ok(answer.data.error.includes(text), answer.data.error);
    };
    const saved = async id => {
        const { rows: [row] } = await db.query('SELECT price, extra_data FROM bookings WHERE id = $1', [id]);
        const { positionsSubtotal, entrySubtotal, menuPositions } = row.extra_data.bookingPackage;
        assert.equal(Number(row.price), positionsSubtotal + entrySubtotal);
        return [positionsSubtotal, menuPositions.map(item => item.quantity)];
    };
    const save = async (id, kitchen, fields = {}) => {
        const booking = await detail(id);
        return api('PUT', `/api/bookings/${id}`, { ...booking, ...kitchen, programBasePrice: 0,
            extraData: { ...booking.extraData, bookingPackage: packageOf(kitchen) }, ...fields });
    };

    const whole = await dish('Whole', 420);
    const half = await dish('Half', 360, { portionStep: 0.5 });
    const cake = await dish('Cake', 100, { servingUnit: '100 г' });
    const cheap = await dish('Cheap', 25, { portionStep: 0.5 });

    await t.test('the card keeps the choice and an older page does not reset it', async () => {
        assert.deepEqual([whole.portionStep, half.portionStep, cake.portionStep], [1, 0.5, 0.1]);
        const changed = await products('PUT', `/${half.id}`, card('Half', 360));
        assert.equal(changed.data.portionStep, 0.5);
        const quarter = await products('PUT', `/${half.id}`, card('Half', 360, { portionStep: 0.25 }));
        assert.equal(quarter.data.portionStep, 0.25);
        assert.equal((await products('PUT', `/${half.id}`, card('Half', 360, { portionStep: 0.3 }))).status, 400);
        assert.equal((await products('PUT', `/${half.id}`, card('Half', 360, { portionStep: 0.5 }))).data.portionStep, 0.5);
    });

    await t.test('a new order: whole by default, halves by the card, no kopecks', async () => {
        const place = await freshDay();
        refused(await api('POST', '/api/bookings', order(place, menu(line(whole, 0.5)))), 'MENU_PORTION_NOT_ALLOWED', whole.name, 'лише цілими', '0,5');
        refused(await api('POST', '/api/bookings', order(place, menu(line(half, 0.25)))), 'MENU_PORTION_NOT_ALLOWED', 'половинку', '0,25');
        refused(await api('POST', '/api/bookings', order(place, menu(line(cheap, 0.5)))), 'MENU_TOTAL_HAS_KOPECKS', cheap.name, '0,5 × 25 ₴ = 12,50 ₴');
        refused(await api('POST', '/api/bookings', order(place, menu({ ...line(whole, 1), id: 'own', productId: null, title: 'Своя страва', quantity: 1.5, subtotal: 630 }))),
            'MENU_PORTION_NOT_ALLOWED', 'Своя страва');
        refused(await api('POST', '/api/bookings/full', { main: order(place, menu(line(cheap, 0.5))), linked: [] }), 'MENU_TOTAL_HAS_KOPECKS');
        assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM bookings WHERE date = $1', [place.date])).rows[0].n, 0);

        const { booking } = ok(await api('POST', '/api/bookings', order(place, menu(line(half, 1.5), line(whole, 2), line(cake, 12.5)))));
        assert.deepEqual(await saved(booking.id), [2630, [1.5, 2, 12.5]]);
    });

    await t.test('an edit: the saved half stays when the card forbids it, a new one does not', async () => {
        const place = await freshDay();
        const { booking: { id } } = ok(await api('POST', '/api/bookings', order(place, menu(line(half, 1.5)))));
        refused(await save(id, menu(line(half, 1.5), line(cheap, 0.5))), 'MENU_TOTAL_HAS_KOPECKS');
        ok(await products('PUT', `/${half.id}`, card('Half', 360, { portionStep: 1 })));
        ok(await save(id, menu(line(half, 1.5), line(whole, 1)), { notes: 'Лише нотатка' }));
        assert.deepEqual(await saved(id), [960, [1.5, 1]]);
        refused(await save(id, menu(line(half, 2.5))), 'MENU_PORTION_NOT_ALLOWED', half.name);
        assert.deepEqual(await saved(id), [960, [1.5, 1]]);
        ok(await products('PUT', `/${half.id}`, card('Half', 360, { portionStep: 0.5 })));
    });

    await t.test('a kitchen added to a party and the whole party saved at once', async () => {
        const place = await freshDay();
        const { booking: main } = ok(await api('POST', '/api/bookings', programme(place, animation, place.hosts[0], '12:00',
            { banquetContext: { mode: 'new', guestArrivalTime: '12:00' } })));
        const add = booking => api('POST', '/api/banquets/from-source/member-booking',
            { sourceBookingId: main.id, booking, role: 'kitchen', banquetContext: { mode: 'new', guestArrivalTime: '12:00' } });
        refused(await add(order(place, menu(line(whole, 0.5)))), 'MENU_PORTION_NOT_ALLOWED');
        refused(await add(order(place, menu(line(cheap, 0.5)))), 'MENU_TOTAL_HAS_KOPECKS');
        const added = ok(await add(order(place, menu(line(half, 0.5)))));
        const kitchen = added.booking || added.memberBooking;
        assert.deepEqual(await saved(kitchen.id), [180, [0.5]]);

        const { group } = await banquetOf(main.id);
        const party = async positions => {
            const next = menu(...positions);
            return api('PUT', `/api/banquets/${group.id}/booking-set`, { primaryBookingId: group.primaryBookingId, activities: [], businessContext: CONTEXT,
                expectedGroupUpdatedAt: (await banquetOf(main.id)).group.updatedAt, formParts: { programme: false, kitchen: true },
                primaryPatch: {}, packageOwnerBookingId: kitchen.id,
                packageOwnerPatch: { ...next, programBasePrice: 0, extraData: { bookingPackage: packageOf(next) } } });
        };
        refused(await party([line(half, 0.5), line(whole, 0.5)]), 'MENU_PORTION_NOT_ALLOWED');
        refused(await party([line(cheap, 0.5)]), 'MENU_TOTAL_HAS_KOPECKS');
        ok(await party([line(half, 1.5)]));
        assert.deepEqual(await saved(kitchen.id), [540, [1.5]]);
    });

    await t.test('the actual menu is closed by the same rule', async () => {
        const place = await freshDay();
        const { booking: { id } } = ok(await api('POST', '/api/bookings', order(place, menu(line(half, 1)), { menuWorkflow: { mode: 'actual' } })));
        await db.query(`UPDATE bookings SET extra_data = jsonb_set(extra_data, '{bookingPackage,menuWorkflow,minimumSnapshot}', '{"minimumAmount": 100}') WHERE id = $1`, [id]);
        const close = (...positions) => api('POST', `/api/bookings/${id}/menu-workflow/finalize`, { actualMenuPositions: positions });
        refused(await close(line(whole, 0.5)), 'MENU_PORTION_NOT_ALLOWED');
        refused(await close(line(cheap, 5.5)), 'MENU_TOTAL_HAS_KOPECKS');
        ok(await close(line(half, 1.5)));
        assert.deepEqual(await saved(id), [540, [1.5]]);
        assert.equal((await close(line(half, 1.5))).data.idempotent, true);
    });
});
