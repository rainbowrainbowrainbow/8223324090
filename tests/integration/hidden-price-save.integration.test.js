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
        ok(await as(reception, 'POST', `/api/bookings/${ids.kitchen}/menu-workflow/finalize`, { actualMenuPositions: menuPositions.map(({ productId, ...dish }) => ({
            ...dish, productId: '', product_id: productId, unitPrice: 1 })) }));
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
        for (const body of [{ price: 0, notes: 'Щотижня' }, { price: 5, productId: '' }, { price: 5, productId: 'zzz' },
            { pinataMode: 'client', clientPinataServicePrice: 5 }, { price: 5, category: 'pinata', pinataMode: 'none' }]) {
            ok(await as(reception, 'PUT', `/api/recurring/${template.id}`, body));
            assert.equal(await saved(), Number(item.price), JSON.stringify(body));
        }
        // The window of a repeated booking shows the comment of the programme in its notes.
        const talked = await post(programme(place, item, place.hosts[1], '15:00', { extraData: { bookingWorkspace: workspace('event', { activity: 'Ведучому 308 грн' }) } }));
        const shown = (await read(talked)).extraData.bookingWorkspace.comments.activity;
        assert.match(shown, /сума прихована/);
        const { template: second } = ok(await as(reception, 'POST', '/api/recurring', { pattern: 'weekly', daysOfWeek: [1], startDate: booking.date, endDate: booking.date,
            timeStart: booking.time, productId: booking.programId, duration: booking.duration, hosts: 1, kidsCount: 15, notes: shown, sumsFromBookingId: talked }));
        ok(await as(reception, 'PUT', `/api/recurring/${second.id}`, { notes: `${shown} Щотижня` }));
        assert.equal((await one('SELECT notes FROM recurring_templates WHERE id = $1', [second.id])).notes, 'Ведучому 308 грн Щотижня');
        const filled = await one("SELECT * FROM products WHERE category = 'pinata' AND is_active ORDER BY id LIMIT 1");
        const own = await post(programme(place, filled, place.hosts[2], '18:00', { pinataMode: 'client', pinataNumber: 1, clientPinataServicePrice: 800, price: 800, kidsCount: null,
            clientPinataServiceNote: 'Своя піньята 311 грн', costume: 'Пірат 312 грн', groupName: 'Група 313 грн' }));
        const { clientPinataServiceNote, costume, groupName } = await read(own);
        assert.equal([clientPinataServiceNote, costume, groupName].every(text => /сума прихована/.test(text)), true);
        const words = { clientPinataServiceNote, costume, groupName };
        const { template: third } = ok(await as(reception, 'POST', '/api/recurring', { pattern: 'weekly', daysOfWeek: [1], startDate: booking.date, endDate: booking.date,
            timeStart: booking.time, productId: filled.id, productName: filled.name, category: 'pinata', duration: filled.duration, hosts: 1, pinataMode: 'client', pinataNumber: 1,
            clientPinataServicePrice: 0, ...words, sumsFromBookingId: own }));
        for (const change of [null, words, { clientPinataServiceNote: `${clientPinataServiceNote}, блакитна` }]) {
            if (change) ok(await as(reception, 'PUT', `/api/recurring/${third.id}`, change));
            const row = await one('SELECT client_pinata_service_note AS note, costume, group_name AS name FROM recurring_templates WHERE id = $1', [third.id]);
            assert.deepEqual(row, { note: `Своя піньята 311 грн${change && change !== words ? ', блакитна' : ''}`, costume: 'Пірат 312 грн', name: 'Група 313 грн' });
        }
        await db.query('DELETE FROM recurring_templates WHERE id = ANY($1)', [[second.id, third.id]]);
        const list = ok(await as(reception, 'GET', '/api/recurring'));
        assert.equal(list.length, 1);
        assert.doesNotMatch(JSON.stringify([list, template]), /"(price|finalPrice|clientPinataServicePrice)"/);
        assert.equal(Number(ok(await as(manager, 'GET', '/api/recurring'))[0].price), Number(item.price));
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

    // A request past the form: each shape must leave every sum as it was, or be refused.
    const both = async () => (await party({ first: 'both' }, {})).ids.programme;
    const actual = async () => kitchen({ menuWorkflow: { mode: 'actual' }, menuPositions: [KITCHEN.menuPositions[0]],
        extraData: { bookingPackage: packageOf({ ...KITCHEN, menuPositions: [KITCHEN.menuPositions[0]] }), bookingWorkspace: workspace('kitchen_only') } });
    const listed = async () => {
        const { rows } = await db.query("SELECT id, name FROM products WHERE category = 'menu' AND is_active AND price > 0 ORDER BY id LIMIT 2");
        const menuPositions = KITCHEN.menuPositions.map((dish, index) => ({ ...dish, productId: rows[index].id, title: rows[index].name }));
        return kitchen({ menuPositions, extraData: { bookingPackage: packageOf({ ...KITCHEN, menuPositions }), bookingWorkspace: workspace('kitchen_only') } });
    };
    const animated = async () => {
        const place = await freshDay();
        return post(programme(place, await one("SELECT * FROM products WHERE id = 'anim60'"), place.hosts[0], '12:00'));
    };
    const withPackage = change => booking => {
        const bookingPackage = change(booking.extraData.bookingPackage);
        return { ...booking, bookingPackage, menuPositions: bookingPackage.menuPositions, extraData: { ...booking.extraData, bookingPackage } };
    };
    const dishes = change => withPackage(pack => ({ ...pack, menuPositions: pack.menuPositions.map(dish => ({ ...change(dish), unitPrice: 1, subtotal: 1 })) }));
    const workflow = change => withPackage(({ menuWorkflow, ...pack }) => ({ ...pack, ...change(menuWorkflow) }));
    const base = { price: 5, programBasePrice: 5 };
    const AROUND = {
        'a dish with a blank product': [listed, dishes(({ productId, ...dish }) => ({ ...dish, productId: '', product_id: productId }))],
        'a dish with a space for a product': [listed, dishes(({ productId, ...dish }) => ({ ...dish, productId: ' ', product_id: productId }))],
        'a dish without its product': [listed, dishes(({ productId, ...dish }) => dish)],
        'a dish by hand that says it has a product': [kitchen, dishes(dish => ({ ...dish, productId: 'zzz' }))],
        'a dish with an unknown product': [listed, dishes(dish => ({ ...dish, productId: 'zzz' }))],
        'a minimum of one hryvnia': [actual, workflow(saved => ({ menuWorkflow: { ...saved, minimumSnapshot: { minimumAmount: 1 } } }))],
        'an empty minimum': [actual, workflow(saved => ({ menuWorkflow: { ...saved, minimumSnapshot: {} } }))],
        'an exception of its own': [actual, workflow(saved => ({ menuWorkflow: { ...saved, creatorException: { reason: 'x' } } }))],
        'a menu without its workflow': [actual, workflow(() => ({}))],
        'a table in the place of a room': [actual, booking => ({ ...workflow(({ minimumSnapshot, ...saved }) => ({ menuWorkflow: saved }))(booking), placeType: 'table' })],
        'two workflows that do not agree': [actual, booking => ({ ...workflow(() => ({ menuWorkflow: { mode: 'preorder' } }))(booking),
            menuWorkflow: { mode: 'actual', status: 'awaiting_actual' }, placeType: 'table' })],
        'an unknown code of a kitchen': [kitchen, booking => ({ ...booking, ...base, programCode: 'X' })],
        'an unknown programme of a kitchen': [kitchen, booking => ({ ...booking, ...base, programId: 'zzz' })],
        'an unknown programme under the other name': [kitchen, ({ programId, ...booking }) => ({ ...booking, ...base, program_id: 'zzz' })],
        "a kitchen that says it is a client's pinata": [kitchen, booking => ({ ...booking, ...base, pinataMode: 'client', clientPinataServicePrice: 5 })],
        'a programme with a blank id': [both, booking => ({ ...booking, ...base, programId: '' })],
        'a programme with an unknown id': [both, booking => ({ ...booking, ...base, programId: 'zzz' })],
        "a programme that says it is a client's pinata": [animated, booking => ({ ...booking, ...base, pinataMode: 'client', clientPinataServicePrice: 5 })],
        "the same with the client's filler": [animated, ({ pinataMode, ...booking }) => ({ ...booking, ...base, pinataFiller: 'client', client_pinata_service_price: 5 })],
        'a programme that says it is a pinata left out': [animated, booking => ({ ...booking, ...base, category: 'pinata', pinataMode: 'none' })],
        'a programme alone with an unknown id': [animated, booking => ({ ...booking, ...base, programId: 'zzz' })],
        'a promotion and an extra host of its own': [animated, booking => ({ ...booking, ...base, originalPrice: 5, extraData: { ...booking.extraData,
            promotion: { originalPrice: 5, discountAmount: 4 }, extraHost: { amount: -5 }, priceSnapshot: { productId: 'anim60', price: 5 } } })],
        'a rental that turns into a reserve': [rental, booking => ({ ...booking, ...base, extraData: { roomReservation: { kind: 'reserve', duration: 60 } } })]
    };
    const send = async (actor, id, body) => {
        const { rows: [member] } = await db.query('SELECT group_id FROM banquet_group_bookings WHERE booking_id = $1', [id]);
        if (!member) return as(actor, 'PUT', `/api/bookings/${id}`, body);
        const { group } = await banquetOf(id);
        return as(actor, 'PUT', `/api/banquets/${group.id}/booking-set`, { primaryBookingId: group.primaryBookingId, expectedGroupUpdatedAt: group.updatedAt,
            businessContext: CONTEXT, activities: [], removedActivityIds: [], shownParts: { programme: true, kitchen: true, comment: 'all' },
            primaryPatch: body, packageOwnerBookingId: id, packageOwnerPatch: {} });
    };
    for (const [title, [make, change]] of Object.entries(AROUND)) {
        await t.test(`past the form: ${title}`, async () => {
            const id = await make();
            const before = await sums(id);
            const answer = await send(reception, id, { ...change(await read(id)), notes: 'Гості приїдуть раніше' });
            assert.ok(answer.status < 500, JSON.stringify(answer.data));
            assert.deepEqual(await sums(id), before, `${answer.status} ${answer.data.error || ''}`);
            if (!/rental/.test(title)) assert.equal(answer.status, 200, JSON.stringify(answer.data));
        });
    }
    await t.test('a programme that is taken off leaves with its sum, another one costs what the catalogue says', async () => {
        const id = await animated();
        const show = await one("SELECT id, code, name, price FROM products WHERE category = 'show' AND is_active AND NOT is_per_child AND price > 0 ORDER BY id LIMIT 1");
        ok(await send(reception, id, { ...await read(id), ...base, programId: show.id, programCode: show.code, programName: show.name }));
        assert.equal((await sums(id)).price, Number(show.price));
        const whole = await both();
        const before = await sums(whole);
        ok(await send(reception, whole, { ...await read(whole), ...base, programId: null, programCode: 'KITCHEN' }));
        const after = await sums(whole);
        assert.deepEqual([after.programme, after.dishes, after.price], [0, before.dishes, before.price - before.programme]);
    });
    await t.test('a menu counted in another way gets its minimum from the rules, as from a manager', async () => {
        const saved = [];
        for (const actor of [manager, reception]) {
            const id = await kitchen();
            const booking = await (actor === manager ? detail(id) : read(id));
            ok(await send(actor, id, { ...booking, menuWorkflow: { mode: 'actual', status: 'awaiting_actual',
                ...(actor === reception ? { minimumSnapshot: { minimumAmount: 1 }, creatorException: { reason: 'x' } } : {}) } }));
            const { minimum, price, entry } = await sums(id);
            saved.push([minimum, price - entry]);
        }
        assert.ok(saved[0][0] > 1);
        assert.deepEqual(saved[1], saved[0]);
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

    await t.test('the status of a menu counts the saved deposit when a request does not bring it', async () => {
        const statusOf = async id => {
            const { depositStatus, currentDepositAmount, depositWarnings } = (await one('SELECT extra_data FROM bookings WHERE id = $1', [id])).extra_data.bookingPackage.banquetPreorderStatus;
            return [depositStatus, currentDepositAmount, depositWarnings.length];
        };
        for (const make of [() => kitchen({ deposit }), async () => (await party({ first: 'programme' }, { kitchenFields: { deposit } })).ids.kitchen]) {
            const id = await make();
            assert.deepEqual(await statusOf(id), ['sufficient', 2000, 0]);
            const { group } = await banquetOf(id).catch(() => ({}));
            const save = async (actor, fields = {}) => {
                const { banquetDeposit: _shown, ...saved } = await (actor === manager ? detail(id) : read(id));
                const booking = { ...saved, notes: 'Гості приїдуть раніше', ...fields };
                if (!group?.id) return ok(await as(actor, 'PUT', `/api/bookings/${id}`, booking));
                const primary = await detail(group.primaryBookingId);
                return ok(await as(actor, 'PUT', `/api/banquets/${group.id}/booking-set`, { primaryBookingId: primary.id, expectedGroupUpdatedAt: (await banquetOf(id)).group.updatedAt,
                    businessContext: CONTEXT, activities: [], removedActivityIds: [], shownParts: { programme: false, kitchen: true, comment: 'kitchen' },
                    primaryPatch: { date: primary.date, room: primary.room, roomResourceId: primary.roomResourceId, status: primary.status, extraData: {}, deposit: fields.deposit },
                    packageOwnerBookingId: id, packageOwnerPatch: booking }));
            };
            for (const [actor, fields] of [[reception, {}], [reception, { deposit: { ...deposit, expectedAmount: 0 } }], [manager, { deposit: undefined }]]) {
                await save(actor, fields);
                assert.deepEqual(await statusOf(id), ['sufficient', 2000, 0], JSON.stringify(fields));
            }
            await save(manager, { deposit: { ...deposit, expectedAmount: 500 } });
            assert.deepEqual(await statusOf(id), ['below_recommended', 500, 1]);
            await save(reception);
            assert.deepEqual(await statusOf(id), ['below_recommended', 500, 1]);
        }
        const none = await kitchen();
        ok(await noted(none, await read(none)));
        assert.equal((await statusOf(none))[0], 'missing');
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

    // The form sends the dishes and the events beside the package, and shows `notes` where an old booking has no comment.
    const NOTED = { menuPositions: KITCHEN.menuPositions.map((dish, index) => (index ? dish : { ...dish, title: 'Піца 302 грн', note: 'Доплата 301 грн за тісто' })),
        serviceEvents: [{ ...KITCHEN.serviceEvents[0], title: 'Винос торта 303 грн', note: 'Свічки 304 грн' }] };
    const notedKitchen = (comments = {}, notes = 'Домовились про 305 грн') => kitchen({ ...NOTED, notes, extraData: {
        bookingPackage: packageOf({ ...KITCHEN, ...NOTED }), bookingWorkspace: workspace('kitchen_only', { kitchen: null, activity: null, internal: null, ...comments }) } });
    const fromForm = (booking, type = 'kitchen') => {
        const { bookingPackage, bookingWorkspace } = booking.extraData;
        const text = `${bookingWorkspace.comments?.[type] || booking.notes} Подзвонити.`;
        return { ...booking, menuPositions: bookingPackage.menuPositions, serviceEvents: bookingPackage.serviceEvents,
            extraData: { ...booking.extraData, bookingWorkspace: { ...bookingWorkspace, comments: { ...bookingWorkspace.comments, [type]: text } } } };
    };
    const textsOf = async id => {
        const row = await one('SELECT notes, banquet_menu, extra_data FROM bookings WHERE id = $1', [id]);
        const { bookingPackage: { menuPositions: [dish], serviceEvents: [event] }, bookingWorkspace: { comments } } = row.extra_data;
        assert.doesNotMatch(JSON.stringify(row), /сума прихована/);
        return [dish.title, dish.note, event.title, event.note, row.notes, comments.kitchen, /302 грн.*301 грн/.test(row.banquet_menu)];
    };
    const KEPT = ['Піца 302 грн', 'Доплата 301 грн за тісто', 'Винос торта 303 грн', 'Свічки 304 грн', 'Домовились про 305 грн'];
    await t.test('the sums inside the texts of dishes, of events and of an old comment stay when reception saves the form', async () => {
        const id = await notedKitchen();
        ok(await as(reception, 'PUT', `/api/bookings/${id}`, fromForm(await read(id))));
        assert.deepEqual(await textsOf(id), [...KEPT, 'Домовились про 305 грн Подзвонити.', true]);
        const other = await notedKitchen({ kitchen: 'Торт 306 грн' });
        ok(await as(reception, 'PUT', `/api/bookings/${other}`, fromForm(await read(other))));
        assert.deepEqual(await textsOf(other), [...KEPT, 'Торт 306 грн Подзвонити.', true]);
    });
    await t.test('the same in a copy', async () => {
        const source = await notedKitchen();
        const { id, updatedAt, updatedAtVersion, ...booking } = fromForm(await read(source));
        const { date, room } = await freshDay();
        const copy = ok(await as(reception, 'POST', '/api/bookings', { ...booking, date, room: room.name, roomResourceId: room.id, sumsFromBookingId: source })).booking.id;
        assert.deepEqual(await textsOf(copy), [...KEPT, 'Домовились про 305 грн Подзвонити.', true]);
    });
    await t.test('the same in a banquet, also for the comment of a programme that moves into the main booking', async () => {
        const { ids } = await party({ first: 'programme', second: true }, { kitchenFields: NOTED, secondFields: { notes: 'Слайм 307 грн', extraData: {} } });
        const { group } = await banquetOf(ids.programme);
        const [primary, owner, second] = [await read(ids.programme), await read(ids.kitchen), await read(ids.second)];
        const workspaceWith = (booking, comments) => ({ ...booking.extraData?.bookingWorkspace, comments: { ...booking.extraData?.bookingWorkspace?.comments, ...comments } });
        ok(await as(reception, 'PUT', `/api/banquets/${group.id}/booking-set`, {
            primaryBookingId: primary.id, expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT, activities: [], removedActivityIds: [second.id],
            shownParts: { programme: true, kitchen: true, comment: 'kitchen' },
            primaryPatch: { date: primary.date, time: second.time, room: primary.room, roomResourceId: primary.roomResourceId, status: primary.status,
                programId: second.programId, programCode: second.programCode, programName: second.programName, label: second.label, category: second.category,
                duration: second.duration, kidsCount: second.kidsCount, extraData: { bookingWorkspace: workspaceWith(primary, { activity: second.notes }) } },
            packageOwnerBookingId: owner.id, packageOwnerPatch: fromForm(owner)
        }));
        assert.deepEqual((await textsOf(ids.kitchen)).slice(0, 4), KEPT.slice(0, 4));
        const moved = (await one('SELECT extra_data FROM bookings WHERE id = $1', [primary.id])).extra_data;
        assert.equal(moved.bookingWorkspace.comments.activity, 'Слайм 307 грн');
    });

    await t.test('a text never shows a part of a sum', async () => {
        const id = await kitchen({ notes: 'Аванс ₴305' });
        for (const notes of ['7[сума прихована]', 'Аванс 7 [сума прихована]', 'Аванс [сума прихована], о 15']) {
            ok(await as(reception, 'PUT', `/api/bookings/${id}`, { notes }));
            assert.doesNotMatch((await read(id)).notes, /305/);
        }
        const kept = await kitchen({ notes: 'Аванс ₴305' });
        ok(await as(reception, 'PUT', `/api/bookings/${kept}`, { notes: 'О 15: аванс [сума прихована]' }));
        assert.equal((await one('SELECT notes FROM bookings WHERE id = $1', [kept])).notes, 'О 15: аванс ₴305');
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

    await t.test('a copy of a party whose menu is closed has an open menu with its minimum', async () => {
        const source = await actual();
        const { rows: [{ role }] } = await db.query('SELECT role FROM users WHERE id = $1', [manager.user.id]);
        await db.query("UPDATE users SET role = 'creator' WHERE id = $1", [manager.user.id]);
        const { menuPositions } = (await detail(source)).extraData.bookingPackage;
        const closed = await as(manager, 'POST', `/api/bookings/${source}/menu-workflow/finalize`, { actualMenuPositions: menuPositions,
            allowBelowMinimumException: true, exceptionReason: 'Домовились із клієнтом' });
        await db.query('UPDATE users SET role = $2 WHERE id = $1', [manager.user.id, role]);
        ok(closed);
        const workflowOf = async id => (await one('SELECT extra_data FROM bookings WHERE id = $1', [id])).extra_data.bookingPackage;
        const before = await workflowOf(source);
        assert.equal(before.menuWorkflow.status, 'finalized');
        assert.ok(before.menuWorkflow.creatorException);
        for (const actor of [manager, reception]) {
            const { id, updatedAt, updatedAtVersion, ...booking } = await (actor === manager ? detail(source) : read(source));
            const { date, room } = await freshDay();
            const copied = ok(await as(actor, 'POST', '/api/bookings', { ...booking, date, room: room.name, roomResourceId: room.id, sumsFromBookingId: source })).booking.id;
            const { menuWorkflow, menuChargedSubtotal, positionsSubtotal } = await workflowOf(copied);
            assert.deepEqual([menuWorkflow.mode, menuWorkflow.status, menuWorkflow.creatorException, menuWorkflow.finalizedAt].map(value => value || null),
                ['actual', 'awaiting_actual', null, null]);
            assert.equal(positionsSubtotal, before.positionsSubtotal);
            assert.equal(menuChargedSubtotal, menuWorkflow.minimumSnapshot.minimumAmount);
            assert.ok(menuChargedSubtotal > positionsSubtotal);
        }
        assert.deepEqual(await workflowOf(source), before, 'the party that was copied stays as it was');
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
