'use strict';

// A party keeps its menu, guests, tables, programmes and money whichever card a manager saves it from.
// The booking form shows one part of a party at a time: «Свята» the programmes, «Кімнати» the kitchen, and not even that
// in a company without the kitchen section. The form of 0.86.70 sent the hidden part empty, and a tab with it may still
// be open. The current form says what it showed. Both send their real requests here, copied from the browser.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true'
    && process.env.REQUIRE_ISOLATED_TEST_TARGET === 'true';

const CONTEXT = 'event_genix';
const SERVICE_LINE = { lineId: 'banquet-service', lineName: 'Банкет / кімната', resourceId: 'banquet-service', resourceType: 'room' };
const MENU = [
    { id: 'm1', title: 'Піца', quantity: 3, unitPrice: 300, subtotal: 900, servingTime: '14:30' },
    { id: 'm2', title: 'Компот', quantity: 4, unitPrice: 120, subtotal: 480, servingTime: '14:30' }
];
const EVENTS = [{ id: 'e1', type: 'cake', title: 'Винос торта', time: '15:00' }];
const COMMENTS = { kitchen: 'Без горіхів, торт свій', activity: 'Ведучий приїде раніше', internal: null };
const KITCHEN = { menuPositions: MENU, serviceEvents: EVENTS, banquetGuests: 20, banquetAdults: 6, banquetTables: 2, banquetMenu: 'Піца x3, Компот x4' };
const EMPTY_KITCHEN = { menuPositions: [], serviceEvents: [], banquetGuests: null, banquetAdults: null, banquetTables: null, banquetMenu: null };
const PROGRAMME_FIELDS = ['lineId', 'lineName', 'resourceId', 'resourceType', 'programId', 'programCode', 'label', 'programName', 'category',
    'duration', 'price', 'hosts', 'secondAnimator', 'secondAnimatorLineId', 'secondAnimatorLineName', 'pinataMode', 'pinataNumber',
    'pinataFillerNumber', 'pinataFiller', 'clientPinataServicePrice', 'clientPinataServiceNote', 'costume', 'kidsCount'];
const SHARED_FIELDS = ['id', 'date', 'time', 'room', 'roomResourceId', 'roomResourceType', 'status', 'customerId', 'updatedAt'];
const EMPTIED_FIELDS = ['notes', 'groupName', 'paymentMethod'];

const PARTIES = {
    'a programme, its kitchen apart': { first: 'programme' },
    'two programmes, the kitchen apart': { first: 'programme', second: true },
    'a kitchen order, then a programme': { first: 'kitchen' },
    'a kitchen order, then two programmes': { first: 'kitchen', second: true },
    'a programme and a kitchen in one booking': { first: 'both' },
    'both in one booking and a second programme': { first: 'both', second: true }
};
// The card that the manager opened and whether the company has the kitchen section. A card with a programme always
// opens in «Свята», where the kitchen is never shown.
const CARDS = [
    { card: 'programme', kitchenSection: true },
    { card: 'programme', kitchenSection: false },
    { card: 'kitchen', kitchenSection: true },
    { card: 'kitchen', kitchenSection: false }
];

test('a save of a party keeps what its form did not show', { skip: !enabled }, async t => {
    const app = await createParkWorkFixture(['manager']);
    const { db, suffix } = app;
    t.after(() => db.end());
    const [manager] = app.actors;
    const api = (method, path, body) => app.api(manager, method, path, body, CONTEXT);
    const { rows: [customer] } = await db.query(
        "INSERT INTO customers (business_context, name, phone) VALUES ($1, 'Тестовий Клієнт', '+380000000002') RETURNING id, name", [CONTEXT]);
    const { rows: products } = await db.query(
        "SELECT id, code, name, label, category, duration, price, is_per_child FROM products WHERE id IN ('anim60', 'mk_slime') ORDER BY id");
    const [animation, workshop] = products;

    let day = 0;
    async function freshDay() {
        const date = new Date(Date.UTC(2099, 6, 1 + day)).toISOString().slice(0, 10);
        day += 1;
        const hosts = ['a', 'b', 'c'].map(letter => ({ id: `qa-host-${suffix}-${day}-${letter}`, name: `Ведучий ${letter.toUpperCase()}` }));
        for (const host of hosts) {
            await db.query("INSERT INTO lines_by_date (business_context, date, line_id, name, color, from_sheet) VALUES ($1, $2, $3, $4, '#008060', false)",
                [CONTEXT, date, host.id, host.name]);
        }
        const rooms = [];
        for (const letter of ['A', 'B']) {
            const room = { id: `qa-room-${suffix}-${day}-${letter}`, name: `Зала ${letter}${day} ${suffix}` };
            await db.query("INSERT INTO timeline_resources (business_context, resource_id, type, name, is_active) VALUES ($1, $2, 'room', $3, true)",
                [CONTEXT, room.id, room.name]);
            rooms.push(room);
        }
        return { date, hosts, room: rooms[0], otherRoom: rooms[1] };
    }

    const packageOf = (kitchen, base = 0) => {
        const positionsSubtotal = kitchen.menuPositions.reduce((sum, position) => sum + position.subtotal, 0);
        return { schemaVersion: 2, programBasePrice: base, positionsSubtotal, entryCharge: null, entrySubtotal: 0, finalTotal: base + positionsSubtotal,
            menuPositions: kitchen.menuPositions, serviceEvents: kitchen.serviceEvents, source: 'booking_workspace' };
    };
    const workspace = (scenario, comments) => ({ schemaVersion: 1, mode: scenario === 'event' ? 'event_program_only' : 'room_first_workspace',
        hasEvent: scenario.startsWith('event'), scenario, comments, source: 'booking_workspace_v2' });
    const priceOf = product => Number(product.price) * (product.is_per_child ? 15 : 1);
    const programme = (place, product, host, time, fields = {}) => ({
        date: place.date, time, lineId: host.id, lineName: host.name, room: place.room.name, roomResourceId: place.room.id,
        programId: product.id, programCode: product.code, programName: product.name, label: product.label, category: product.category,
        duration: product.duration, price: priceOf(product), hosts: 1, kidsCount: 15, status: 'confirmed', customerId: customer.id,
        extraData: { bookingWorkspace: workspace('event', { ...COMMENTS, kitchen: null }) }, ...fields
    });
    const kitchenOrder = (place, fields = {}) => ({
        date: place.date, time: '14:00', ...SERVICE_LINE, room: place.room.name, roomResourceId: place.room.id, programCode: 'KITCHEN',
        programName: 'Кухонне замовлення', label: 'Кухня', category: 'custom', duration: 60, price: 1380, kidsCount: 20, status: 'confirmed',
        customerId: customer.id, programBasePrice: 0, ...KITCHEN,
        extraData: { bookingPackage: packageOf(KITCHEN), bookingWorkspace: workspace('kitchen_only', { ...COMMENTS, activity: null }) }, ...fields
    });
    const ok = ({ status, data }) => {
        assert.ok(status === 200 || status === 201, `${status} ${data?.code} ${data?.error}`);
        return data;
    };
    const banquetOf = async id => ok(await api('GET', `/api/banquets/by-booking/${id}`));

    // Made by the same requests that the site makes.
    async function party({ first, second = false }, { place, programmeFields = {}, kitchenFields = {} } = {}) {
        place ||= await freshDay();
        const banquetContext = { mode: 'new', guestArrivalTime: '12:00' };
        const [host, otherHost] = place.hosts;
        const ids = {};
        const add = async (key, sourceId, booking) => {
            const { group } = await banquetOf(sourceId);
            const data = ok(await api('POST', `/api/banquets/${group.id}/activity-booking`, { sourceBookingId: group.primaryBookingId, booking }));
            ids[key] = (data.booking || data.activityBooking).id;
        };
        if (first === 'kitchen') {
            ids.kitchen = ok(await api('POST', '/api/bookings', kitchenOrder(place, { banquetContext, ...kitchenFields }))).booking.id;
            await add('programme', ids.kitchen, programme(place, animation, host, '12:00', programmeFields));
        } else {
            const both = first === 'both';
            const base = priceOf(animation);
            ids.programme = ok(await api('POST', '/api/bookings', programme(place, animation, host, '12:00', {
                banquetContext, ...(both ? { price: base + 1380, programBasePrice: base, ...KITCHEN,
                    extraData: { bookingPackage: packageOf(KITCHEN, base), bookingWorkspace: workspace('event_kitchen', COMMENTS) } } : {}), ...programmeFields
            }))).booking.id;
            if (!both) {
                const data = ok(await api('POST', '/api/banquets/from-source/member-booking',
                    { sourceBookingId: ids.programme, booking: kitchenOrder(place, kitchenFields), role: 'kitchen', banquetContext }));
                ids.kitchen = (data.booking || data.memberBooking).id;
            }
        }
        if (second) await add('second', ids.programme, programme(place, workshop, otherHost, '15:30'));
        return { ...place, ids };
    }

    const row = async id => (await db.query('SELECT * FROM bookings WHERE id = $1', [id])).rows[0];
    // What a person reads in a booking: all of it but its version, its author and the name that the server gives a banquet.
    const meaning = ({ updated_at: _version, created_by: _author, group_name: _name, extra_data: extra, ...columns }) => {
        const saved = extra?.bookingPackage || {};
        return { ...columns, pinata_mode: columns.pinata_mode || 'none', comments: extra?.bookingWorkspace?.comments, tickets: saved.ticketLines || [],
            menu: (saved.menuPositions || []).map(({ title, quantity, unitPrice }) => [title, quantity, unitPrice]),
            events: (saved.serviceEvents || []).map(({ title, time }) => [title, time]) };
    };
    const state = async ids => {
        const all = {};
        for (const [key, id] of Object.entries(ids)) all[key] = meaning(await row(id));
        all.money = (await db.query('SELECT booking_id, amount FROM finance_transactions WHERE booking_id = ANY($1) ORDER BY booking_id, id',
            [Object.values(ids)])).rows;
        return all;
    };
    const detail = async id => ok(await api('GET', `/api/bookings/detail/${id}`)).booking;
    const pick = (booking, keys) => Object.fromEntries(keys.map(key => [key, booking[key] ?? null]));
    const save = (group, body) => api('PUT', `/api/banquets/${group.id}/booking-set`,
        { primaryBookingId: group.primaryBookingId, activities: [], expectedGroupUpdatedAt: group.updatedAt, businessContext: CONTEXT, ...body });

    /** The whole banquet as the form of 0.86.70 sent it: a hidden kitchen empty, a hidden programme as a request of half an hour. */
    async function oldTab({ ids }, { card, kitchenSection }, typed) {
        const { group } = await banquetOf(ids.programme);
        const rooms = card === 'kitchen';
        const shown = rooms && kitchenSection;
        const primary = await detail(group.primaryBookingId);
        const kitchen = ids.kitchen ? await detail(ids.kitchen) : null;
        const others = [ids.programme, ids.second].filter(id => id && id !== primary.id);
        const whole = booking => ({ ...pick(booking, [...SHARED_FIELDS, ...PROGRAMME_FIELDS, ...EMPTIED_FIELDS]) });
        const comments = { kitchen: null, activity: null, internal: null, [shown ? 'kitchen' : rooms ? 'internal' : 'activity']: typed };
        const activities = rooms ? [] : await Promise.all(others.map(async id => {
            const { id: bookingId, updatedAt: _updated, ...booking } = whole(await detail(id));
            return { bookingId, ...booking, ...EMPTY_KITCHEN, extraData: { bookingPackage: packageOf(EMPTY_KITCHEN, booking.price),
                bookingWorkspace: workspace('event', { kitchen: null, activity: null, internal: null }) } };
        }));
        const visibleKitchen = shown ? KITCHEN : EMPTY_KITCHEN;
        if (kitchen && kitchen.id !== primary.id) {
            const hiddenProgramme = { ...SERVICE_LINE, programId: null, programCode: kitchenSection ? 'KITCHEN' : 'LEAD', label: kitchenSection ? 'Кухня' : 'Заявка',
                programName: customer.name, category: 'custom', duration: 30, price: 0, hosts: 0, kidsCount: 20,
                ...(kitchenSection ? { menuWorkflow: { mode: 'preorder' } } : {}) };
            return save(group, {
                primaryPatch: { ...whole(primary), ...(rooms ? hiddenProgramme : {}), extraData: primary.extraData },
                packageOwnerBookingId: kitchen.id,
                packageOwnerPatch: { ...pick(kitchen, ['date', 'room', 'roomResourceId', 'customerId']), kidsCount: rooms ? 20 : 15, programBasePrice: 0,
                    ...visibleKitchen, extraData: { bookingPackage: packageOf(visibleKitchen) } },
                activities
            });
        }
        const base = rooms ? 0 : priceOf(animation);
        const scenario = shown ? 'kitchen_only' : rooms ? 'lead_only' : 'event';
        return save(group, { activities, primaryPatch: { ...whole(primary), programBasePrice: base, ...visibleKitchen,
            extraData: { bookingPackage: packageOf(visibleKitchen, base), bookingWorkspace: workspace(scenario, comments) } } });
    }

    /** The current form: only what was on the screen, and the names of those parts. `edit` changes the request like a person. */
    async function currentForm({ ids }, { card, kitchenSection }, typed, edit = () => {}) {
        const { group } = await banquetOf(ids.programme);
        const rooms = card === 'kitchen';
        const shown = rooms && kitchenSection;
        const primary = await detail(group.primaryBookingId);
        const comment = shown ? 'kitchen' : rooms ? 'internal' : 'activity';
        const commented = await detail(rooms ? ids.kitchen : ids.programme);
        const bookingWorkspace = { ...commented.extraData.bookingWorkspace, comments: { ...commented.extraData.bookingWorkspace.comments, [comment]: typed } };
        const programmeInPrimary = !rooms && primary.id === ids.programme;
        const body = { primaryPatch: pick(primary, SHARED_FIELDS.filter(key => key !== 'time')), activities: [], removedActivityIds: [],
            shownParts: { programme: !rooms, kitchen: shown, comment } };
        body.primaryPatch.extraData = {};
        if (programmeInPrimary) Object.assign(body.primaryPatch, { time: primary.time, ...pick(primary, ['lineId', 'lineName', 'resourceId', 'resourceType', 'programId']) });
        if (!rooms) {
            for (const id of [ids.programme, ids.second]) {
                if (!id || id === primary.id) continue;
                const { programId, time } = await detail(id);
                body.activities.push({ bookingId: id, programId, time, extraData: id === commented.id ? { bookingWorkspace } : {} });
            }
        }
        let kitchenPatch = null;
        if (shown) {
            const own = primary.id === ids.kitchen;
            kitchenPatch = own ? body.primaryPatch : { ...pick(commented, ['date', 'room', 'roomResourceId', 'customerId']), extraData: {} };
            Object.assign(kitchenPatch, { time: commented.time, kidsCount: 20, programBasePrice: 0, ...KITCHEN });
            kitchenPatch.extraData = { bookingPackage: packageOf(KITCHEN), bookingWorkspace };
            if (!own) Object.assign(body, { packageOwnerBookingId: ids.kitchen, packageOwnerPatch: kitchenPatch });
        } else if (rooms) {
            // Without the kitchen section the form shows the main booking of the banquet and its internal comment.
            const main = primary.extraData.bookingWorkspace;
            body.primaryPatch.time = primary.time;
            body.primaryPatch.extraData.bookingWorkspace = { ...main, comments: { ...main.comments, internal: typed } };
        } else if (programmeInPrimary) {
            body.primaryPatch.extraData.bookingWorkspace = bookingWorkspace;
        }
        await edit(body, kitchenPatch);
        return save(group, body);
    }

    for (const [name, structure] of Object.entries(PARTIES)) {
        for (const view of CARDS) {
            if (view.card === 'kitchen' && structure.first === 'both') continue;
            const where = `${view.card} card, kitchen section ${view.kitchenSection ? 'on' : 'off'}`;
            await t.test(`${name}; ${where}: an open tab with the old form loses nothing`, async () => {
                const event = await party(structure);
                const before = await state(event.ids);
                ok(await oldTab(event, view, 'Нова примітка'));
                const after = await state(event.ids);
                for (const key of Object.keys(before)) {
                    // The old form did send a new comment when the booking that it showed holds the whole party.
                    if (after[key].comments) delete after[key].comments;
                    if (before[key].comments) delete before[key].comments;
                    assert.deepEqual(after[key], before[key], key);
                }
            });
            await t.test(`${name}; ${where}: the current form changes only the comment`, async () => {
                const event = await party(structure);
                const before = await state(event.ids);
                ok(await currentForm(event, view, 'Нова примітка'));
                const leader = (await banquetOf(event.ids.programme)).group.primaryBookingId === event.ids.kitchen ? 'kitchen' : 'programme';
                const [key, type] = view.card === 'programme' ? ['programme', 'activity'] : view.kitchenSection ? ['kitchen', 'kitchen'] : [leader, 'internal'];
                before[key].comments[type] = 'Нова примітка';
                assert.deepEqual(await state(event.ids), before);
            });
        }
    }
});
