'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateRoomReservation, syncRoomReminder } = require('../services/bookingRoomReservation');

function draft(kind = 'reserve', price = null) {
    return {
        id: 'BK-2027-0001', date: '2027-01-20', time: '12:00',
        lineId: 'banquet-service', room: 'Марвел', duration: 60,
        programCode: kind === 'reserve' ? 'ROOM_RESERVE' : 'ROOM_RENTAL',
        status: kind === 'reserve' ? 'preliminary' : 'confirmed',
        price: price ?? 0,
        extraData: { roomReservation: { kind, duration: 60, price } }
    };
}

test('a room reserve must be standalone, time-bounded and preliminary, even through status-only edits', async () => {
    const booking = draft();
    assert.equal(await validateRoomReservation(null, booking), null);
    for (const patch of [{ status: 'confirmed' }, { status: null }, { status: 'confirmed', extraData: {} },
        { linkedTo: 'BK-2027-0002' }, { room: 'На виніс' }, { duration: 0 }, { price: 800 }]) {
        assert.ok(await validateRoomReservation(null, { ...booking, ...patch }, booking), JSON.stringify(patch));
    }
    assert.equal((await validateRoomReservation(null, draft('rental', 700), booking)).code, 'ROOM_ANIMATOR_REQUIRED');
    const legacy = { ...booking, status: 'confirmed', programCode: 'LEAD', extraData: {} };
    assert.equal((await validateRoomReservation(null, legacy)).code, 'ROOM_SCENARIO_REQUIRED');
    assert.equal(await validateRoomReservation(null, { ...legacy, programCode: 'KITCHEN' }), null);
});

test('confirmation checks the actual host roster and program before clearing the reserve', async () => {
    const booking = draft();
    const updated = {
        ...structuredClone(booking), status: 'confirmed', lineId: 'qa1',
        programId: 'anim60', programCode: 'АН', price: 1500
    };
    const db = { query: async sql => {
        if (sql.includes('FROM lines_by_date l')) return { rows: [{ line_id: 'qa1', name: 'Аніматор', from_sheet: false }] };
        if (sql.includes('FROM products')) return { rowCount: 1 };
        return { rows: [] };
    } };
    assert.equal((await validateRoomReservation(db, { ...updated, lineId: 'missing' }, booking)).code, 'ROOM_ANIMATOR_REQUIRED');
    assert.equal((await validateRoomReservation(db, { ...updated, programId: null }, booking)).code, 'ROOM_ANIMATOR_REQUIRED');
    assert.equal(await validateRoomReservation(db, updated, booking), null);
    assert.equal(updated.extraData.roomReservation, undefined);
});

test('a paid rental requires the entered price, a free rental requires explicit consent and a reason', async () => {
    assert.equal(await validateRoomReservation(null, draft('rental', 900)), null);
    assert.equal((await validateRoomReservation(null, draft('rental'))).code, 'ROOM_PRICE_INVALID');
    assert.equal((await validateRoomReservation(null, { ...draft('rental', 900), price: 0 })).code, 'ROOM_PRICE_INVALID');
    const free = draft('rental', 0);
    const details = free.extraData.roomReservation;
    for (const [zeroConfirmed, zeroReason] of [[false, 'подія'], [true, '   '], ['true', 'подія']]) {
        Object.assign(details, { zeroConfirmed, zeroReason });
        assert.equal((await validateRoomReservation(null, free)).code, 'ROOM_FREE_REASON_REQUIRED');
    }
    Object.assign(details, { zeroConfirmed: true, zeroReason: 'Благодійна подія' });
    assert.equal(await validateRoomReservation(null, free), null);
});

test('changing a reservation updates its reminder and both cancellation and conversion close it', async () => {
    const queries = [];
    const client = { query: async (sql, args) => {
        queries.push({ sql, args });
        return { rowCount: 1, rows: [{ date: '2027-01-14', remind_at: '2027-01-14 08:00:00' }] };
    } };
    const booking = draft();
    await syncRoomReminder(client, booking, booking);
    assert.equal(queries.length, 0);
    await syncRoomReminder(client, { ...booking, date: '2027-01-21' }, booking);
    assert.match(queries[0].sql, /date - 7/);
    assert.match(queries[0].sql, /Europe\/Kyiv/);
    assert.equal(queries[1].args[0], booking.id);
    assert.equal(queries[1].args[2], '2027-01-14');
    await syncRoomReminder(client, null, booking);
    await syncRoomReminder(client, { ...booking, programCode: 'АН', status: 'confirmed' }, booking);
    assert.equal(queries.length, 4);
    for (const query of queries.slice(2)) {
        assert.match(query.sql, /remind_at = NULL/);
        assert.deepEqual(query.args, [booking.id]);
    }
});
