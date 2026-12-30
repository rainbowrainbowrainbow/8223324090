'use strict';

// Parties for the tests of a saved banquet: a menu, guests, programmes and a kitchen, made by the same requests that
// the site makes. `state` tells what a person reads in every booking of a party.

const assert = require('node:assert/strict');

const CONTEXT = 'event_genix';
const SERVICE_LINE = { lineId: 'banquet-service', lineName: 'Банкет / кімната', resourceId: 'banquet-service', resourceType: 'room' };
const MENU = [
    { id: 'm1', title: 'Піца', quantity: 3, unitPrice: 300, subtotal: 900, servingTime: '14:30' },
    { id: 'm2', title: 'Компот', quantity: 4, unitPrice: 120, subtotal: 480, servingTime: '14:30' }
];
const EVENTS = [{ id: 'e1', type: 'cake', title: 'Винос торта', time: '15:00' }];
const COMMENTS = { kitchen: 'Без горіхів, торт свій', activity: 'Ведучий приїде раніше', internal: null };
const KITCHEN = { menuPositions: MENU, serviceEvents: EVENTS, banquetGuests: 20, banquetAdults: 6, banquetTables: 2, banquetMenu: 'Піца x3, Компот x4' };
// The form asks only for the name and the length of a programme that is not in the catalogue, so it has no price.
const OWN_PROGRAMME = { programId: 'custom', programCode: 'Інше', programName: 'Квест від батьків', label: 'Квест від батьків(50)', category: 'custom',
    duration: 50, price: 0 };
const EMPTY_KITCHEN = { menuPositions: [], serviceEvents: [], banquetGuests: null, banquetAdults: null, banquetTables: null, banquetMenu: null };

async function createBanquetParties(app, actor) {
    const { db, suffix } = app;
    const api = (method, path, body) => app.api(actor, method, path, body, CONTEXT);
    const { rows: [customer] } = await db.query(
        "INSERT INTO customers (business_context, name, phone) VALUES ($1, 'Тестовий Клієнт', '+380000000002') RETURNING id, name", [CONTEXT]);
    const { rows: [animation, workshop] } = await db.query(
        "SELECT id, code, name, label, category, duration, price, is_per_child FROM products WHERE id IN ('anim60', 'mk_slime') ORDER BY id");

    let days = 0;
    async function freshDay() {
        days += 1;
        const day = days;
        const date = new Date(Date.UTC(2099, 6, day)).toISOString().slice(0, 10);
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

    // An order with tickets is answered with the count of the server; the site repeats the request with that count.
    async function create(path, body, booking = body) {
        const answer = await api('POST', path, body);
        if (answer.status !== 409 || !answer.data?.details?.quote) return ok(answer);
        booking.ticketQuote = answer.data.details.quote;
        return ok(await api('POST', path, body));
    }

    // Made by the same requests that the site makes.
    async function party({ first, second = false }, { place, programmeFields = {}, kitchenFields = {}, secondFields = {} } = {}) {
        place ||= await freshDay();
        const banquetContext = { mode: 'new', guestArrivalTime: '12:00' };
        const [host, otherHost] = place.hosts;
        const ids = {};
        const add = async (key, sourceId, booking) => {
            const { group } = await banquetOf(sourceId);
            const data = ok(await api('POST', `/api/banquets/${group.id}/activity-booking`, { sourceBookingId: group.primaryBookingId, booking }));
            ids[key] = (data.booking || data.activityBooking).id;
        };
        if (first === 'kitchen' || first === 'only kitchen') {
            ids.kitchen = (await create('/api/bookings', kitchenOrder(place, { banquetContext, ...kitchenFields }))).booking.id;
            if (first === 'kitchen') await add('programme', ids.kitchen, programme(place, animation, host, '12:00', programmeFields));
        } else {
            const both = first === 'both';
            const base = priceOf(animation);
            ids.programme = ok(await api('POST', '/api/bookings', programme(place, animation, host, '12:00', {
                banquetContext, ...(both ? { price: base + 1380, programBasePrice: base, ...KITCHEN,
                    extraData: { bookingPackage: packageOf(KITCHEN, base), bookingWorkspace: workspace('event_kitchen', COMMENTS) } } : {}), ...programmeFields
            }))).booking.id;
            if (!both) {
                const booking = kitchenOrder(place, kitchenFields);
                const data = await create('/api/banquets/from-source/member-booking',
                    { sourceBookingId: ids.programme, booking, role: 'kitchen', banquetContext }, booking);
                ids.kitchen = (data.booking || data.memberBooking).id;
            }
        }
        if (second) await add('second', ids.programme, programme(place, workshop, otherHost, '15:30', secondFields));
        return { ...place, ids };
    }

    const row = async id => (await db.query('SELECT * FROM bookings WHERE id = $1', [id])).rows[0];
    // What a person reads in a booking: all of it but its version, its author and the name that the server gives a banquet.
    // A column with kopecks comes from the driver as text, so a sum is always compared as a number.
    const meaning = ({ updated_at: _version, created_by: _author, group_name: _name, extra_data: extra, ...columns }) => {
        const saved = extra?.bookingPackage || {};
        return { ...columns, price: Number(columns.price), pinata_mode: columns.pinata_mode || 'none', hosts: columns.hosts || 0, comments: extra?.bookingWorkspace?.comments, tickets: saved.ticketLines || [],
            menu: (saved.menuPositions || []).map(({ title, quantity, unitPrice }) => [title, quantity, unitPrice]),
            events: (saved.serviceEvents || []).map(({ title, time }) => [title, time]) };
    };
    const state = async ids => {
        const all = {};
        for (const [key, id] of Object.entries(ids)) all[key] = meaning(await row(id));
        all.money = (await db.query('SELECT booking_id, amount FROM finance_transactions WHERE booking_id = ANY($1) ORDER BY booking_id, id',
            [Object.values(ids)])).rows.map(item => ({ ...item, amount: Number(item.amount) }));
        return all;
    };
    // The old form kept one comment for a whole party and put it into the main booking.
    const silent = party => Object.fromEntries(Object.entries(party).map(([key, booking]) => [key, key === 'money' ? booking : { ...booking, comments: 0 }]));
    const detail = async id => ok(await api('GET', `/api/bookings/detail/${id}`)).booking;

    return { api, ok, customer, animation, workshop, freshDay, packageOf, workspace, priceOf, programme, banquetOf, detail, party, state, silent };
}

module.exports = { createBanquetParties, CONTEXT, SERVICE_LINE, COMMENTS, KITCHEN, EMPTY_KITCHEN, OWN_PROGRAMME };
