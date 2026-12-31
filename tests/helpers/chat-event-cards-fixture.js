'use strict';

// Events, chats and shifts for the tests of event cards. Every name is invented.
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('./park-work-app-fixture');

const SECRET = Object.freeze({
    program: 'SYNTHETIC_PROGRAM', child: 'SYNTHETIC_CHILD', customer: 'SYNTHETIC_CUSTOMER', phone: '+380000000777', menu: 'SYNTHETIC_PIZZA', sum: '12 500'
});
const future = '2031-05-10';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const menu = (quantity, title = SECRET.menu) => ({ bookingPackage: { menuPositions: [{ id: 'm1', title, quantity, servingTime: '15:00' }] } });

async function until(check, label, ms = 15_000) {
    const end = Date.now() + ms;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > end) assert.fail('Timed out: ' + label);
        await pause(100);
    }
}

/** Everybody works today and on `future`, except `offDuty` (roles or positions in the list). */
async function createEventCardFixture(roles, { offDuty = [], texts = SECRET } = {}) {
    const f = await createParkWorkFixture(roles);
    const { db, root, api } = f;
    const { queueChange } = require('../../services/bookingNotifications');
    const { kyivClock } = require('../../services/dashboardPeople');
    const { today } = kyivClock();
    const general = (await db.query("SELECT id FROM chat_channels WHERE linked_entity_type = 'business' AND linked_entity_key = 'event_genix' LIMIT 1")).rows[0]
        || (await db.query(`INSERT INTO chat_channels (slug, name, linked_entity_type, linked_entity_key, is_default, type)
            VALUES ($1, 'Synthetic general', 'business', 'event_genix', false, 'general') RETURNING id`, ['cards-general-' + f.suffix])).rows[0];
    const join = (channelId, person) => db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [channelId, person.id]);
    for (const person of [root, ...f.actors]) await join(general.id, person);

    const scheduleShifts = async date => {
        for (const person of f.actors.filter((item, index) => !offDuty.includes(item.role) && !offDuty.includes(index))) {
            await db.query(`INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status) VALUES ($1, $2, '09:00', '21:00', 'working')`,
                [person.staffId, date]);
        }
    };
    for (const date of [today, future]) await scheduleShifts(date);
    // The day for a scenario that is only possible on the day of the event. The run may start before midnight and end after it.
    let workDay = today;
    const currentDay = async () => {
        while (kyivClock().nowMinutes >= 24 * 60 - 2) await pause(1000);
        const day = kyivClock().today;
        if (day !== workDay) await scheduleShifts(workDay = day);
        return day;
    };
    const { rows: [customer] } = await db.query(
        `INSERT INTO customers (business_context, name, phone, child_name) VALUES ('event_genix', $1, $2, $3) RETURNING id`,
        [texts.customer, texts.phone, texts.child]);
    let number = 0;
    const addBooking = async (values = {}) => {
        const row = { date: future, time: '14:00', line: 'nobody', extra: menu(3), room: 'ROOM_A', program: texts.program, kids: 12, price: 12500, duration: 120, ...values };
        const id = `BK-CARD-${++number}-${f.suffix}`;
        await db.query(`INSERT INTO bookings (id, business_context, date, time, duration, line_id, status, room, room_resource_id, program_name, kids_count, price, customer_id, extra_data)
            VALUES ($1, 'event_genix', $2, $3, $11, $4, 'confirmed', $8, 'synthetic-room', $5, $9, $10, $6, $7)`,
        [id, row.date, row.time, row.line, row.program, customer.id, JSON.stringify(row.extra), row.room, row.kids, row.price, row.duration]);
        return id;
    };
    // An event that is not over at any hour of its day: the minute check closes the cards of a finished one.
    const addDayLongBooking = (date, values) => addBooking({ duration: 24 * 60, ...values, date });
    const addEventChat = async (bookingId, members) => {
        const { rows: [channel] } = await db.query(`INSERT INTO chat_channels (slug, name, is_default, type, linked_booking_id)
            VALUES ($1, 'Synthetic event', false, 'booking', $2) RETURNING id`, ['cards-' + bookingId.toLowerCase(), bookingId]);
        for (const person of members) await join(channel.id, person);
        return channel.id;
    };
    // Exactly what the booking routes do: the row, then queueChange in the same transaction. The app relays the event.
    const change = async (id, set, actor = f.actors.find(item => item.role === 'manager')) => {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const { rows: [before] } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [id]);
            const keys = Object.keys(set);
            const { rows: [after] } = await client.query(`UPDATE bookings SET ${keys.map((key, i) => `${key} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
                [id, ...Object.values(set)]);
            await queueChange(client, before, after, { id: actor.id, username: actor.username });
            await client.query('COMMIT');
        } finally { client.release(); }
    };
    const relayed = bookingId => until(async () => (await db.query(
        "SELECT 1 FROM outbox_events o LEFT JOIN event_queue q ON q.idempotency_key = o.idempotency_key WHERE o.aggregate_id = $1 AND (q.id IS NULL OR q.status = 'pending')", [bookingId]
    )).rows.length === 0, 'events of ' + bookingId);
    const openCards = async (bookingId, kind = 'booking_change') => (await db.query(
        'SELECT * FROM chat_event_cards WHERE booking_id = $1 AND kind = $2 ORDER BY id', [bookingId, kind])).rows;
    const cardOf = async (bookingId, kind) => (await openCards(bookingId, kind)).at(-1);
    const rule = async (code, active) => assert.equal((await api(root, 'PATCH', '/api/chat-cards/rules/' + code, { active })).status, 200);
    return { ...f, general, today, addBooking, currentDay, addDayLongBooking, addEventChat, change, relayed, openCards, cardOf, rule };
}

module.exports = { createEventCardFixture, SECRET, future, menu, pause, until };
