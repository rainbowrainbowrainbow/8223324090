'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { announceFirstConfirmation } = require('../services/bookingFirstConfirmation');

const row = (status, fields = {}) => ({
    id: 'BK-2099-0001', business_context: 'event_genix', date: '2099-05-01', time: '14:00', room: 'Room', program_code: 'QA',
    program_name: 'Program', kids_count: 5, created_by: 'manager', status, linked_to: null, skip_notification: false,
    price: 5000, customer_id: 7, notes: 'private note', extra_data: { depositAmount: 100 }, ...fields
});
function fakeClient(announced = false) {
    const saved = [];
    return {
        saved,
        async query(sql, params) {
            if (/^SELECT EXISTS/.test(sql)) return { rows: [{ announced }] };
            assert.match(sql, /INSERT INTO outbox_events/);
            saved.push({ type: params[2], payload: JSON.parse(params[3]), key: params[4] });
            return { rows: [] };
        }
    };
}

test('the first confirmation announces the booking without money or customer data', async () => {
    const client = fakeClient();
    assert.equal(await announceFirstConfirmation(client, row('preliminary'), row('confirmed')), true);
    assert.deepEqual(client.saved, [{
        type: 'booking.created', key: 'booking_created_BK-2099-0001',
        payload: {
            booking_id: 'BK-2099-0001', business_context: 'event_genix', date: '2099-05-01', time: '14:00', room: 'Room',
            program_code: 'QA', program_name: 'Program', status: 'confirmed', kids_count: 5, created_by: 'manager',
            announced_by: 'confirmation'
        }
    }]);
});

test('nothing is announced twice, for a linked or silent booking, or without a real confirmation', async () => {
    const cases = [
        [true, row('preliminary'), row('confirmed')],
        [false, row('preliminary'), row('confirmed', { linked_to: 'BK-2099-0000' })],
        [false, row('preliminary'), row('confirmed', { skip_notification: true })],
        [false, row('confirmed'), row('confirmed')],
        [false, row('confirmed'), row('preliminary')],
        [false, row('cancelled'), row('confirmed')],
        [false, undefined, row('confirmed')]
    ];
    for (const [announced, before, after] of cases) {
        const client = fakeClient(announced);
        assert.equal(await announceFirstConfirmation(client, before, after), false);
        assert.deepEqual(client.saved, []);
    }
});

test('a member of a banquet names its primary booking', async () => {
    const client = fakeClient();
    await announceFirstConfirmation(client, row('preliminary'), row('confirmed'), { banquetParentId: 'BK-2099-0009' });
    assert.equal(client.saved[0].payload.banquet_parent_id, 'BK-2099-0009');
});
