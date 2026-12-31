'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const form = require('../js/booking-form-parts');
const server = require('../services/banquetFormParts');

const menu = [{ title: 'Піца', quantity: 3, unitPrice: 300 }];
const comments = { kitchen: 'Без горіхів', activity: 'Ведучий приїде раніше', internal: 'Дзвонила бабуся' };

// One booking with a programme of 1500 and a kitchen of 900 + 6000 for the entry.
const both = () => ({
    id: 'BK-1', date: '2099-05-01', time: '12:00', room: 'Марвел', lineId: 'host-1', programId: 'anim60', programCode: 'АН',
    programName: 'Анімація', label: 'Анімація', category: 'animation', duration: 60, hosts: 1, price: 8400, kidsCount: 15, status: 'confirmed',
    customerId: 7, notes: 'Стара примітка', banquetGuests: 20, banquetAdults: 6, banquetTables: 2, banquetMenu: 'Піца x3',
    extraData: {
        bookingPackage: { programBasePrice: 1500, positionsSubtotal: 900, entrySubtotal: 6000, finalTotal: 8400, menuPositions: menu, serviceEvents: [] },
        bookingWorkspace: { mode: 'room_first_workspace', scenario: 'event_kitchen', hasEvent: true, kitchen: { itemsCount: 3 }, comments }
    }
});
const row = booking => ({
    id: booking.id, date: booking.date, time: booking.time, room: booking.room, room_resource_id: booking.roomResourceId || null, line_id: booking.lineId,
    program_id: booking.programId, program_code: booking.programCode, program_name: booking.programName, label: booking.label, category: booking.category,
    duration: booking.duration, hosts: booking.hosts, price: booking.price, original_price: booking.originalPrice ?? null, kids_count: booking.kidsCount,
    status: booking.status, customer_id: booking.customerId, banquet_guests: booking.banquetGuests ?? null, banquet_adults: booking.banquetAdults ?? null,
    banquet_tables: booking.banquetTables ?? null, banquet_menu: booking.banquetMenu ?? null, extra_data: booking.extraData
});

// What the form sends when only the programme is on the screen: the kitchen is empty.
const programmeForm = () => ({
    ...both(), price: 1500, programBasePrice: 1500, banquetGuests: null, banquetAdults: null, banquetTables: null, banquetMenu: null,
    menuPositions: [], serviceEvents: [], ticketQuantities: [], ticketQuote: null, convertLegacy: false,
    extraData: {
        bookingPackage: { programBasePrice: 1500, positionsSubtotal: 0, entrySubtotal: 0, finalTotal: 1500, menuPositions: [], serviceEvents: [] },
        bookingWorkspace: { mode: 'event_program_only', scenario: 'event', hasEvent: true, comments: { kitchen: null, activity: 'Новий текст', internal: null } }
    }
});
// What it sends when only the kitchen is on the screen: the booking is called «Кухня», without a programme.
const kitchenForm = () => ({
    ...both(), programId: null, programCode: 'KITCHEN', programName: 'Кухонне замовлення', label: 'Кухня', category: 'custom', lineId: 'banquet-service',
    duration: 30, hosts: 0, price: 6900, programBasePrice: 0, kidsCount: 20, menuPositions: menu, serviceEvents: [],
    extraData: {
        bookingPackage: { programBasePrice: 0, positionsSubtotal: 900, entrySubtotal: 6000, finalTotal: 6900, menuPositions: menu, serviceEvents: [] },
        bookingWorkspace: { mode: 'room_first_workspace', scenario: 'kitchen_only', hasEvent: false, kitchen: { itemsCount: 4 }, comments: { kitchen: 'Торт о 13:00', activity: null, internal: null } }
    }
});

test('a booking holds a programme by its number, its code or its kind', () => {
    for (const booking of [{ programId: 'anim60' }, { program_id: 'anim60' }, { programCode: 'АН' }, { category: 'show' }, { category: 'animation', lineId: 'host-1' }]) {
        assert.equal(form.hasProgramme(booking), true, JSON.stringify(booking));
    }
    for (const booking of [{}, { programCode: 'KITCHEN', category: 'custom' }, { programCode: 'LEAD' }, { program_code: 'room_rental' },
        { category: 'animation', lineId: 'banquet-service' }, { category: 'kitchen' }]) {
        assert.equal(form.hasProgramme(booking), false, JSON.stringify(booking));
    }
});

test('a booking holds a kitchen by its guests, menu, tickets or menu workflow', () => {
    for (const booking of [{ banquetGuests: 20 }, { banquet_menu: 'Піца' }, { menuPositions: menu }, { extra_data: JSON.stringify({ bookingPackage: { menuPositions: menu } }) },
        { extraData: { bookingPackage: { ticketLines: [{}] } } }, { extraData: { bookingPackage: { menuWorkflow: { mode: 'preorder' } } } }]) {
        assert.equal(form.carriesKitchen(booking), true, JSON.stringify(booking));
    }
    for (const booking of [{}, { banquetGuests: '', banquetMenu: null }, { extraData: { bookingPackage: { programBasePrice: 1500, menuPositions: [] } } }]) {
        assert.equal(form.carriesKitchen(booking), false, JSON.stringify(booking));
    }
});

test('with the programme on the screen, the empty kitchen is not sent and its text stays', () => {
    const kept = form.withoutHiddenParts(both(), programmeForm(), { programme: true, kitchen: false, comment: 'activity' });
    for (const field of [...form.KITCHEN_FIELDS, 'bookingPackage']) assert.equal(field in kept, false, field);
    assert.equal(kept.extraData.bookingPackage, undefined);
    assert.equal(kept.price, 1500, 'the price of the programme is on the screen');
    assert.equal(kept.kidsCount, 15);
    assert.equal(kept.programId, 'anim60');
    assert.deepEqual(kept.extraData.bookingWorkspace, {
        mode: 'room_first_workspace', scenario: 'event_kitchen', hasEvent: true, kitchen: { itemsCount: 3 },
        comments: { ...comments, activity: 'Новий текст' }
    });
});

test('with the kitchen on the screen, the programme is not renamed, shortened or priced', () => {
    const kept = form.withoutHiddenParts(both(), kitchenForm(), { programme: false, kitchen: true, comment: 'kitchen' });
    for (const field of ['programId', 'programCode', 'programName', 'label', 'category', 'lineId', 'duration', 'hosts', 'price', 'programBasePrice', 'kidsCount']) {
        assert.equal(field in kept, false, field);
    }
    assert.deepEqual(kept.menuPositions, menu);
    assert.equal(kept.banquetGuests, 20);
    assert.deepEqual(kept.extraData.bookingWorkspace, {
        ...both().extraData.bookingWorkspace, kitchen: { itemsCount: 4 }, comments: { ...comments, kitchen: 'Торт о 13:00' }
    });
});

test('with neither on the screen, only the day, the room, the client and the status are sent', () => {
    const patch = { ...kitchenForm(), room: 'Космос', date: '2099-05-02' };
    patch.extraData.bookingWorkspace.comments = { kitchen: null, activity: null, internal: 'Передзвонити' };
    const kept = form.withoutHiddenParts(both(), patch, { programme: false, kitchen: false, comment: 'internal' });
    assert.deepEqual(Object.keys(kept).sort(), ['customerId', 'date', 'extraData', 'id', 'notes', 'room', 'status', 'time']);
    assert.equal(kept.room, 'Космос');
    assert.deepEqual(kept.extraData, { bookingWorkspace: { ...both().extraData.bookingWorkspace, comments: { ...comments, internal: 'Передзвонити' } } });
});

test('what was on the screen may be emptied', () => {
    const patch = { ...kitchenForm(), banquetGuests: null, menuPositions: [], extraData: { bookingPackage: { menuPositions: [] }, bookingWorkspace: { comments: { kitchen: '' } } } };
    const kept = form.withoutHiddenParts(both(), patch, { programme: false, kitchen: true, comment: 'kitchen' });
    assert.equal(kept.banquetGuests, null);
    assert.deepEqual(kept.menuPositions, []);
    assert.deepEqual(kept.extraData.bookingPackage, { menuPositions: [] });
    assert.equal(kept.extraData.bookingWorkspace.comments.kitchen, '', 'the person cleared the comment that they saw');
    assert.equal(kept.extraData.bookingWorkspace.comments.activity, comments.activity);
    const undo = form.withoutHiddenParts(both(), { ...both(), extraData: { bookingWorkspace: { comments: {} } } }, { programme: true, kitchen: true, comment: 'all' });
    assert.deepEqual(undo.extraData.bookingWorkspace.comments, {}, 'an undo restores the whole booking');
});

test('a kitchen order without a programme keeps its name when the module is off', () => {
    const saved = { ...kitchenForm(), id: 'BK-2' };
    const patch = { ...kitchenForm(), label: 'Заявка', programCode: 'LEAD', price: 0, duration: 30, banquetGuests: null, menuPositions: [], kidsCount: null };
    const kept = form.withoutHiddenParts(saved, patch, { programme: false, kitchen: false, comment: 'internal' });
    for (const field of ['label', 'programCode', 'price', 'duration', 'banquetGuests', 'menuPositions', 'kidsCount']) assert.equal(field in kept, false, field);
});

test('the browser and the server read the same rules', () => {
    const context = vm.createContext({ window: {} });
    context.window = context;
    for (const file of ['js/timeline-interaction-model.js', 'js/booking-form-parts.js']) {
        vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8'), context);
    }
    const shown = { programme: false, kitchen: true, comment: 'kitchen' };
    const plain = value => JSON.parse(JSON.stringify(value));
    assert.deepEqual(plain(context.BookingFormParts.withoutHiddenParts(both(), kitchenForm(), shown)), plain(form.withoutHiddenParts(both(), kitchenForm(), shown)));
    const page = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
    const order = ['js/timeline-interaction-model.js', 'js/booking-form-parts.js', 'js/booking.js'].map(file => page.indexOf(`src="${file}?`));
    assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], 'the page loads the rules before the form');
});

test('the server knows an old form by its request', () => {
    const { shownInOldForm } = server;
    assert.deepEqual(shownInOldForm(programmeForm()), { programme: true, kitchen: false, comment: null, oldForm: true });
    assert.deepEqual(shownInOldForm(kitchenForm()), { programme: false, kitchen: true, comment: null, oldForm: true });
    const cleared = { ...kitchenForm(), menuPositions: [], banquetGuests: null, banquetAdults: null, banquetTables: null, banquetMenu: null, extraData: { bookingPackage: { menuPositions: [] }, bookingWorkspace: { scenario: 'kitchen_only' } } };
    assert.equal(shownInOldForm(cleared).kitchen, true, 'a kitchen that was on the screen may be emptied');
    assert.deepEqual(shownInOldForm({ banquetMenu: null, status: 'confirmed' }), { programme: true, kitchen: true, comment: 'all' }, 'another request says what it wants');
    assert.equal(server.readShownParts(null), null);
    assert.deepEqual(server.readShownParts({ programme: 1, kitchen: true, comment: 'x' }), { programme: false, kitchen: true, comment: null });
});

test('the old form also left other fields empty', () => {
    const saved = row(both());
    const patch = { ...programmeForm(), notes: null, groupName: null, paymentMethod: null };
    const kept = server.withoutHiddenParts(saved, patch, server.shownInOldForm(patch));
    for (const field of ['notes', 'groupName', 'paymentMethod', 'banquetGuests', 'menuPositions']) assert.equal(field in kept, false, field);
    const typed = { ...patch, notes: 'Новий текст' };
    assert.equal(server.withoutHiddenParts(saved, typed, server.shownInOldForm(typed)).notes, 'Новий текст');
});

test('the money of a part that nobody saw stays agreed', async () => {
    const saved = row(both());
    assert.deepEqual(server.storedMoney(saved), { gross: 8400, kitchen: 6900, programme: 1500 });
    const catalogue = price => booking => { booking.price = price; booking.programBasePrice = price; };
    const steps = (price, calls = []) => ({
        calls,
        priceProgramme: async () => { calls.push('programme'); catalogue(price)(steps.booking); return { productId: 'anim60' }; },
        pricePackage: async () => { calls.push('kitchen'); steps.booking.price = steps.booking.programBasePrice + 7000; }
    });
    const price = async (patch, shown, cataloguePrice) => {
        steps.booking = { ...both(), ...form.withoutHiddenParts(saved, patch, shown), extraData: {} };
        const { calls, ...callbacks } = steps(cataloguePrice);
        await server.priceShownParts(steps.booking, saved, patch, shown, callbacks);
        return { calls, booking: steps.booking };
    };
    const programme = await price(programmeForm(), { programme: true, kitchen: false, comment: 'activity' }, 1800);
    assert.deepEqual(programme.calls, ['programme']);
    assert.equal(programme.booking.price, 1800 + 6900, 'the kitchen keeps its sum');
    assert.deepEqual(programme.booking.extraData.bookingPackage.menuPositions, menu);
    assert.equal(programme.booking.banquetGuests, 20);
    const kitchen = await price(kitchenForm(), { programme: false, kitchen: true, comment: 'kitchen' }, 1800);
    assert.deepEqual(kitchen.calls, ['kitchen'], 'the programme is not priced again');
    assert.equal(kitchen.booking.price, 1500 + 7000);
    const nothing = await price(kitchenForm(), { programme: false, kitchen: false, comment: 'internal' }, 1800);
    assert.deepEqual(nothing.calls, []);
    assert.equal(nothing.booking.price, 8400);
});

test('tickets of a kitchen that nobody saw keep their day and room', async () => {
    const saved = row(both());
    saved.extra_data = { bookingPackage: { schemaVersion: 3, ticketLines: [{ ticketTypeCode: 'regular_child', quantity: 20, unitPriceUah: 300, subtotalUah: 6000 }] } };
    const shown = { programme: true, kitchen: false };
    const booking = { date: '2099-05-01', roomResourceId: null };
    const resolution = await server.quoteShownTickets(booking, saved, shown, () => assert.fail('a hidden kitchen is not quoted again'));
    assert.deepEqual(resolution, { applied: false, quote: null, preserveNoTicketPackage: false });
    for (const place of [{ date: '2099-05-02' }, { roomResourceId: 'r2' }]) {
        const moved = server.quoteShownTickets({ ...booking, ...place }, saved, shown, () => assert.fail('no quote'));
        await assert.rejects(moved, { code: 'TICKET_FULL_EDIT_REQUIRED', status: 409 });
    }
    let children = null;
    const kitchen = { ...both(), ticketQuantities: [], banquetGuests: 25 };
    await server.quoteShownTickets(kitchen, saved, { programme: false, kitchen: true }, async () => { children = kitchen.kidsCount; return {}; });
    assert.equal(children, 25, 'tickets are counted by the guests of the kitchen');
    assert.equal(kitchen.kidsCount, 15, 'the programme keeps its own children');
});

test('a booking that nobody edited follows the banquet', () => {
    const from = { date: '2099-05-01', room: 'Марвел', roomResourceId: 'r1', status: 'confirmed', customerId: 7 };
    const to = { ...from, date: '2099-05-02', room: 'Космос', roomResourceId: 'r2', status: 'preliminary' };
    const member = { ...row(both()), room_resource_id: 'r1' };
    const { followBanquet } = server;
    assert.deepEqual(followBanquet(member, { from, to: from }), { patch: {} });
    assert.deepEqual(followBanquet(member, { from, to }), { patch: { date: '2099-05-02', room: 'Космос', roomResourceId: 'r2', status: 'preliminary' } });
    assert.deepEqual(followBanquet({ ...member, room: 'Своя', room_resource_id: 'r9' }, { from, to }).patch, { date: '2099-05-02', status: 'preliminary' }, 'its own room stays');
    assert.deepEqual(followBanquet({ ...member, status: 'preliminary' }, { from, to: { ...to, status: 'confirmed' } }).patch.status, undefined, 'its own status stays');
    assert.deepEqual(followBanquet({ ...member, date: '2099-04-30' }, { from, to }), { ambiguous: 'date' }, 'a person decides where another day belongs');
    assert.equal(followBanquet({ ...member, customer_id: null }, { from, to }).patch.customerId, 7);
});
