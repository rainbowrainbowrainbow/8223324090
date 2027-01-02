'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { generateBookingNumber } = require('../db');

const year = new Date().getFullYear();
const number = value => `BK-${year}-${String(value).padStart(4, '0')}`;

/** A counter and the numbers of saved bookings, as the transaction of one booking sees them. */
function transaction({ counter = 0, taken = [] } = {}) {
    const state = { counter, taken: new Set(taken.map(number)) };
    return {
        state,
        async query(sql, params) {
            if (/INSERT INTO booking_counter/.test(sql)) return { rows: [{ counter: ++state.counter }] };
            if (/SELECT 1 FROM bookings WHERE id = \$1/.test(sql)) return { rows: state.taken.has(params[0]) ? [{}] : [] };
            throw new Error('Unexpected query: ' + sql);
        }
    };
}

test('a booking takes the next number of the year', async () => {
    const db = transaction({ counter: 17, taken: [1, 17] });
    assert.equal(await generateBookingNumber(db), number(18));
    assert.equal(db.state.counter, 18, 'no number is skipped');
});

test('numbers given past the counter are stepped over, not offered again and again', async () => {
    const db = transaction({ counter: 2, taken: [1, 2, 3, 4, 6] });
    assert.equal(await generateBookingNumber(db), number(5));
    assert.equal(await generateBookingNumber(db), number(7));
    assert.equal(db.state.counter, 7, 'the counter has caught up');
});

test('the first number of a year may already be taken', async () => {
    assert.equal(await generateBookingNumber(transaction({ taken: [1] })), number(2));
});
