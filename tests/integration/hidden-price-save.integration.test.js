'use strict';

/*
 * A person who may edit a booking but may not see its sums saves it without wiping them.
 * Real HTTP server, migrated PostgreSQL, invented data.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { createBanquetParties, CONTEXT, SERVICE_LINE, KITCHEN, COMMENTS } = require('../helpers/banquet-party-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

test('a save by a person who does not see the sums keeps them', { skip: !enabled, timeout: 300000 }, async t => {
    const app = await createParkWorkFixture(['manager', 'reception', 'admin']);
    const { db } = app;
    t.after(() => db.end());
    const [manager, reception, admin] = app.actors;
    const { ok, customer, freshDay, packageOf, workspace, programme, banquetOf, detail, party } = await createBanquetParties(app, manager);
    const as = (actor, method, path, body) => app.api(actor, method, path, body, CONTEXT);
    const one = async (sql, params) => (await db.query(sql, params)).rows[0];

    /** Every sum that a booking holds. */
    async function sums(id) {
        const row = await one('SELECT price, extra_data, client_pinata_service_price AS service FROM bookings WHERE id = $1', [id]);
        const saved = row.extra_data?.bookingPackage || {};
        const deposit = await one('SELECT expected_amount, status FROM banquet_deposits WHERE primary_booking_id = $1', [id]);
        return { price: Number(row.price), service: Number(row.service || 0), programme: saved.programBasePrice || 0, entry: saved.entrySubtotal || 0,
            dishes: (saved.menuPositions || []).map(({ title, quantity, unitPrice, subtotal }) => [title, quantity, unitPrice, subtotal]),
            minimum: saved.menuWorkflow?.minimumSnapshot?.minimumAmount ?? null, rental: row.extra_data?.roomReservation?.price ?? null,
            deposit: deposit ? [Number(deposit.expected_amount), deposit.status] : null };
    }
    // What reception reads has no sums. An open form fills them with zeros, a plain request sends the booking back as it is.
    const read = async id => ok(await as(reception, 'GET', `/api/bookings/detail/${id}`)).booking;
    const zeros = booking => {
        const pack = booking.extraData?.bookingPackage;
        const free = (pack?.menuPositions || []).map(dish => ({ ...dish, unitPrice: 0, subtotal: 0 }));
        return { ...booking, price: 0, ...(booking.pinataMode === 'client' ? { clientPinataServicePrice: 0 } : {}),
            ...(pack ? { programBasePrice: 0, menuPositions: free, extraData: { ...booking.extraData,
                bookingPackage: { ...pack, programBasePrice: 0, positionsSubtotal: 0, entrySubtotal: 0, finalTotal: 0, menuPositions: free } } } : {}) };
    };
    const SHAPES = [['the sums left out', booking => booking], ['zeros, as the form sends them', zeros]];
    const post = async body => {
        const answer = await as(manager, 'POST', '/api/bookings', body);
        if (answer.status !== 409 || !answer.data?.details?.quote) return ok(answer).booking.id;
        return ok(await as(manager, 'POST', '/api/bookings', { ...body, ticketQuote: answer.data.details.quote })).booking.id;
    };
    const kitchen = async (fields = {}) => {
        const place = await freshDay();
        return post({ date: place.date, time: '14:00', ...SERVICE_LINE, room: place.room.name, roomResourceId: place.room.id, programCode: 'KITCHEN',
            programName: 'Кухонне замовлення', label: 'Кухня', category: 'custom', duration: 60, price: 1380, kidsCount: 20, status: 'confirmed',
            customerId: customer.id, programBasePrice: 0, ...KITCHEN,
            extraData: { bookingPackage: packageOf(KITCHEN), bookingWorkspace: workspace('kitchen_only', { ...COMMENTS, activity: null }) }, ...fields });
    };
    const pinata = async () => {
        const place = await freshDay();
        const item = await one("SELECT * FROM products WHERE category = 'pinata' AND is_active ORDER BY id LIMIT 1");
        return post(programme(place, item, place.hosts[0], '12:00', { pinataMode: 'client', pinataNumber: 1, clientPinataServicePrice: 800, price: 800, kidsCount: null }));
    };
    const rental = async () => {
        const place = await freshDay();
        return post({ date: place.date, time: '12:00', ...SERVICE_LINE, room: place.room.name, roomResourceId: place.room.id, programCode: 'ROOM_RENTAL',
            programName: 'Оренда кімнати', label: 'Оренда кімнати', category: 'custom', duration: 60, price: 3000, status: 'confirmed', customerId: customer.id,
            extraData: { roomReservation: { kind: 'rental', duration: 60, price: 3000 } } });
    };
    const noted = (id, booking) => as(reception, 'PUT', `/api/bookings/${id}`, { ...booking, notes: 'Гості приїдуть раніше' });

    const deposit = { expectedAmount: 2000, managerStatus: 'Очікуємо оплату', managerNote: 'переказ' };
    const ALONE = { 'a kitchen': () => kitchen(), 'a kitchen with its own deposit': () => kitchen({ deposit }),
        "a client's own pinata": pinata, 'a rented room': rental };
    for (const [title, make] of Object.entries(ALONE)) {
        for (const [shape, edit] of SHAPES) {
            await t.test(`${title}: ${shape}`, async () => {
                const id = await make();
                const before = await sums(id);
                ok(await noted(id, edit(await read(id))));
                assert.deepEqual(await sums(id), before);
            });
        }
    }
    for (const sent of [{ ...deposit, expectedAmount: 0 }, { operation: 'clear' }]) {
        await t.test(`a deposit that the person does not see stays: ${sent.operation || 'zero'}`, async () => {
            const id = await kitchen({ deposit });
            const before = (await sums(id)).deposit;
            await noted(id, { ...await read(id), deposit: sent });
            assert.deepEqual((await sums(id)).deposit, before);
        });
    }

    for (const [title, kind, fields] of [['a kitchen of a banquet', 'programme', {}], ['a programme and a kitchen in one booking', 'both', {}],
        ['a kitchen that pays for what was eaten', 'programme', { menuWorkflow: { mode: 'actual' } }]]) {
        for (const [shape, edit] of SHAPES) {
            await t.test(`${title}: ${shape}`, async () => {
                const { ids } = await party({ first: kind }, { kitchenFields: fields });
                const id = ids.kitchen || ids.programme;
                const before = await sums(id);
                const { group } = await banquetOf(ids.programme);
                const primary = await detail(group.primaryBookingId);
                const whole = { ...edit(await read(id)), notes: 'Гості приїдуть раніше' };
                const apart = id !== primary.id;
                ok(await as(reception, 'PUT', `/api/banquets/${group.id}/booking-set`, {
                    primaryBookingId: primary.id, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT, activities: [], removedActivityIds: [],
                    shownParts: { programme: !apart, kitchen: true, comment: apart ? 'kitchen' : 'all' },
                    primaryPatch: apart ? { date: primary.date, room: primary.room, roomResourceId: primary.roomResourceId, status: primary.status, extraData: {} } : whole,
                    packageOwnerBookingId: id, packageOwnerPatch: apart ? whole : {}
                }));
                assert.deepEqual(await sums(id), before);
            });
        }
    }

    await t.test('closing an actual menu counts the saved prices of its dishes', async () => {
        const { ids } = await party({ first: 'programme' }, { kitchenFields: { menuWorkflow: { mode: 'actual' } } });
        const before = await sums(ids.kitchen);
        const { menuPositions } = (await read(ids.kitchen)).extraData.bookingPackage;
        ok(await as(reception, 'POST', `/api/bookings/${ids.kitchen}/menu-workflow/finalize`, { actualMenuPositions: menuPositions }));
        assert.deepEqual((await sums(ids.kitchen)).dishes, before.dishes);
    });

    await t.test('more portions cost the saved price, a new dish the price of the catalogue', async () => {
        const id = await kitchen();
        const before = await sums(id);
        const dish = await one("SELECT id, name, price FROM products WHERE category = 'menu' AND is_active AND price > 0 ORDER BY id LIMIT 1");
        const booking = await read(id);
        const [pizza, drink] = booking.extraData.bookingPackage.menuPositions;
        const menuPositions = [{ ...pizza, quantity: 5 }, drink, { productId: dish.id, title: dish.name, quantity: 2 }];
        booking.extraData.bookingPackage.menuPositions = menuPositions;
        ok(await noted(id, { ...booking, menuPositions }));
        const after = await sums(id);
        assert.deepEqual(after.dishes, [['Піца', 5, 300, 1500], ['Компот', 4, 120, 480], [dish.name, 2, Number(dish.price), 2 * Number(dish.price)]]);
        assert.equal(after.price, before.price + 600 + 2 * Number(dish.price));
    });

    await t.test('a repeated booking takes the sum of the booking it repeats', async () => {
        // Repeated bookings are closed in a company whose data is kept apart.
        await db.query("UPDATE businesses SET access_mode = 'compatibility' WHERE id = $1", [app.park.id]);
        const place = await freshDay();
        const item = await one("SELECT * FROM products WHERE id = 'anim60'");
        const booking = await read(await post(programme(place, item, place.hosts[0], '12:00')));
        const { template } = ok(await as(reception, 'POST', '/api/recurring', { pattern: 'weekly', daysOfWeek: [1], startDate: booking.date, endDate: booking.date,
            timeStart: booking.time, productId: booking.programId, productCode: booking.programCode, productName: booking.programName,
            duration: booking.duration, price: booking.price, hosts: 1, kidsCount: booking.kidsCount }));
        assert.equal(Number((await one('SELECT price FROM recurring_templates WHERE id = $1', [template.id])).price), Number(item.price));
        const saved = async () => Number((await one('SELECT price FROM recurring_templates WHERE id = $1', [template.id])).price);
        ok(await as(reception, 'PUT', `/api/recurring/${template.id}`, { price: 0, notes: 'Щотижня' }));
        assert.equal(await saved(), Number(item.price));
    });

    await t.test('admin has the same rule, and other names of the same fields do not go around it', async () => {
        const id = await kitchen();
        const before = await sums(id);
        const { extraData: { bookingPackage, ...extra }, ...booking } = await read(id);
        const free = bookingPackage.menuPositions.map(({ productId, id: line, ...dish }) => ({ ...dish, line_id: line, product_id: productId, unit_price: 1, price: 1, subtotal: 1 }));
        for (const body of [{ menu_positions: free }, { bookingPackage: { ...bookingPackage, menuPositions: free } },
            { extra_data: { ...extra, booking_package: { ...bookingPackage, menu_positions: free, program_base_price: 1 } } }]) {
            const whole = { ...booking, ...body, price: 1, program_base_price: 1, notes: 'Гості приїдуть раніше' };
            if (body.extra_data) delete whole.bookingPackage;
            const answer = await as(admin, 'PUT', `/api/bookings/${id}`, { ...whole, updatedAt: null, updatedAtVersion: null });
            if (answer.status < 400) assert.deepEqual(await sums(id), before, Object.keys(body)[0]);
            else assert.deepEqual(await sums(id), before, `${answer.status} ${answer.data.error}`);
        }
    });

    await t.test('a dish that leaves takes its sum with it, a swapped one is priced by the catalogue', async () => {
        // Only a manager changes the serving times, so the dishes of this kitchen have none.
        const menuPositions = KITCHEN.menuPositions.map(({ servingTime, ...dish }) => dish);
        const id = await kitchen({ menuPositions, extraData: { bookingPackage: packageOf({ ...KITCHEN, menuPositions }),
            bookingWorkspace: workspace('kitchen_only', { ...COMMENTS, activity: null }) } });
        const before = await sums(id);
        const dish = await one("SELECT id, name, price FROM products WHERE category = 'menu' AND is_active AND price > 0 ORDER BY id LIMIT 1");
        const save = async change => {
            const booking = await read(id);
            const menuPositions = change(booking.extraData.bookingPackage.menuPositions);
            booking.extraData.bookingPackage.menuPositions = menuPositions;
            ok(await noted(id, { ...booking, menuPositions }));
            return sums(id);
        };
        const swapped = await save(([pizza, drink]) => [pizza, { ...drink, productId: dish.id, title: dish.name, quantity: 1, unitPrice: 1, subtotal: 1 }]);
        assert.deepEqual(swapped.dishes.at(-1), [dish.name, 1, Number(dish.price), Number(dish.price)]);
        const cake = await save(([pizza]) => [pizza, { title: 'Торт на замовлення', quantity: 2, unitPrice: 450 }]);
        assert.deepEqual(cake.dishes.at(-1), ['Торт на замовлення', 2, 450, 900]);
        assert.equal(cake.price, before.price - 480 + 900);
    });

    await t.test('a typed deposit is refused when there is one already, a first deposit is saved', async () => {
        const first = await kitchen();
        ok(await as(reception, 'PUT', `/api/bookings/${first}`, { deposit: { expectedAmount: 700, managerStatus: 'Очікуємо оплату' } }));
        assert.equal((await sums(first)).deposit[0], 700);
        const answer = await as(reception, 'PUT', `/api/bookings/${first}`, { deposit: { expectedAmount: 500, managerStatus: 'Очікуємо оплату' } });
        assert.deepEqual([answer.status, answer.data.code], [403, 'DEPOSIT_SUM_HIDDEN']);
        assert.equal(JSON.stringify(answer.data).includes('700'), false);
        assert.equal((await sums(first)).deposit[0], 700);
    });

    await t.test('a sum inside a comment stays when reception adds a word or deletes a line', async () => {
        const id = await kitchen({ notes: 'Аніматору 500 грн готівкою. Торт привезуть, 1 200 ₴.' });
        const saved = async () => (await one('SELECT notes FROM bookings WHERE id = $1', [id])).notes;
        const { notes } = await read(id);
        assert.match(notes, /сума прихована/);
        ok(await as(reception, 'PUT', `/api/bookings/${id}`, { notes: `${notes} Подзвонити.` }));
        assert.equal(await saved(), 'Аніматору 500 грн готівкою. Торт привезуть, 1 200 ₴. Подзвонити.');
        ok(await as(reception, 'PUT', `/api/bookings/${id}`, { notes: 'Торт привезуть, [сума прихована].' }));
        assert.equal(await saved(), 'Торт привезуть, 1 200 ₴.');
    });

    await t.test('a copy has the sums that the copy of a manager has', async () => {
        for (const make of [kitchen, rental]) {
            const source = await make();
            const before = await sums(source);
            const { id, updatedAt, updatedAtVersion, ...booking } = zeros(await read(source));
            const { date, room } = await freshDay();
            const body = { ...booking, date, room: room.name, roomResourceId: room.id };
            const copied = ok(await as(reception, 'POST', '/api/bookings', { ...body, sumsFromBookingId: source })).booking.id;
            const after = await sums(copied);
            // The entry is counted for the day of the copy, a weekend costs more.
            assert.deepEqual([after.price - after.entry, after.dishes, after.rental], [before.price - before.entry, before.dishes, before.rental]);
            assert.equal('sumsFromBookingId' in (await one('SELECT extra_data FROM bookings WHERE id = $1', [copied])).extra_data, false);
        }
    });

    await t.test('a person who sees the sums still agrees a price of a dish by hand', async () => {
        const id = await kitchen();
        const booking = await detail(id);
        const menuPositions = booking.extraData.bookingPackage.menuPositions.map(dish => ({ ...dish, unitPrice: 100, subtotal: dish.quantity * 100 }));
        booking.extraData.bookingPackage.menuPositions = menuPositions;
        ok(await as(manager, 'PUT', `/api/bookings/${id}`, { ...booking, menuPositions }));
        assert.deepEqual((await sums(id)).dishes, [['Піца', 3, 100, 300], ['Компот', 4, 100, 400]]);
    });
    await t.test('reception reads the booking without its sums', async () => {
        const booking = await read(await kitchen());
        assert.equal('price' in booking, false);
        assert.ok(booking.extraData.bookingPackage.menuPositions.every(dish => !('unitPrice' in dish) && !('subtotal' in dish)));
    });
});
