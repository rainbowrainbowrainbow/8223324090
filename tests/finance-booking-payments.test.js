'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    normalizePayment, readDebts, recordBookingPayment, reverseBookingPayment
} = require('../services/bookingDebtPayments');

const TODAY = '2026-12-24';
const PAYMENT = { amount: 2500, paymentMethod: 'cash', date: '2026-12-24', expectedDebt: 7900 };

function fakeClient(booking, { manual = false } = {}) {
    const queries = [];
    return {
        queries,
        find: pattern => queries.find(query => pattern.test(query.sql)),
        async query(sql, params = []) {
            queries.push({ sql, params });
            if (/^SELECT 1 FROM finance_manual_booking_scopes/.test(sql)) return { rows: manual ? [{ exists: 1 }] : [], rowCount: manual ? 1 : 0 };
            if (/INSERT INTO finance_transactions/.test(sql)) return { rows: [{ id: 501 }], rowCount: 1 };
            if (/UPDATE bookings/.test(sql)) return { rows: [], rowCount: 1 };
            return booking ? { rows: [{ id: 'BK-1', ...booking }], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
    };
}
const BOOKING = { price: 8900, status: 'confirmed', linked_to: null, label: 'Свято', payment_status: 'partial', collected_amount: '1000' };
const record = (client, input = PAYMENT) => recordBookingPayment(client, {
    businessContext: 'event_genix', bookingId: 'BK-1', input, createdBy: 'accountant', today: TODAY
});

test('a payment needs a whole amount, a method and a day that has come', () => {
    assert.deepEqual(normalizePayment(PAYMENT, TODAY), { amount: 2500, paymentMethod: 'cash', date: TODAY });
    for (const [change, code] of [
        [{ amount: 0 }, 'BOOKING_PAYMENT_AMOUNT_INVALID'],
        [{ amount: 10.5 }, 'BOOKING_PAYMENT_AMOUNT_INVALID'],
        [{ amount: undefined }, 'BOOKING_PAYMENT_AMOUNT_INVALID'],
        [{ paymentMethod: '' }, 'BOOKING_PAYMENT_METHOD_REQUIRED'],
        [{ paymentMethod: 'crypto' }, 'BOOKING_PAYMENT_METHOD_REQUIRED'],
        [{ date: '' }, 'BOOKING_PAYMENT_DATE_INVALID'],
        [{ date: '2026-02-30' }, 'BOOKING_PAYMENT_DATE_INVALID'],
        [{ date: '2026-12-25' }, 'BOOKING_PAYMENT_DATE_FUTURE']
    ]) {
        assert.throws(() => normalizePayment({ ...PAYMENT, ...change }, TODAY), error => error.code === code && error.status === 400, code);
    }
});

test('a partial payment stores who, how and when, and leaves the rest as debt', async () => {
    const client = fakeClient(BOOKING);
    assert.deepEqual(await record(client), {
        transactionId: 501, amount: 2500, paidAmount: 3500, paymentStatus: 'partial', debtAmount: 5400
    });
    const insert = client.find(/INSERT INTO finance_transactions/);
    assert.match(insert.sql, /'payment', NULL/, 'never an income row, so reports do not double');
    assert.deepEqual(insert.params, ['event_genix', 2500, 'Оплата бронювання BK-1 (Свято)', TODAY, 'cash', 'BK-1', 'accountant']);
    assert.deepEqual(client.find(/UPDATE bookings/).params, [2500, 'partial', 'BK-1'],
        'the 1 000 received earlier stays where it was recorded');
    assert.match(client.find(/UPDATE bookings/).sql, /paid_amount = COALESCE\(paid_amount, 0\) \+ \$1/);
});

test('a paid booking whose deposit was taken back can be paid again', async () => {
    const client = fakeClient({ ...BOOKING, payment_status: 'paid', has_recorded_payments: true, collected_amount: '7900' });
    const result = await record(client, { ...PAYMENT, amount: 1000, expectedDebt: 1000 });
    assert.equal(result.paymentStatus, 'paid');
    assert.match(client.find(/AS collected_amount/).sql, /AS has_recorded_payments/);
});

test('the last payment closes the debt', async () => {
    const client = fakeClient(BOOKING);
    const result = await record(client, { ...PAYMENT, amount: 7900 });
    assert.equal(result.paymentStatus, 'paid');
    assert.equal(result.debtAmount, 0);
});

test('a stale form, an overpayment and a wrong booking write nothing', async () => {
    for (const [booking, input, code] of [
        [BOOKING, { ...PAYMENT, expectedDebt: 8900 }, 'BOOKING_DEBT_CHANGED'],
        [BOOKING, { ...PAYMENT, expectedDebt: undefined }, 'BOOKING_DEBT_CHANGED'],
        [BOOKING, { ...PAYMENT, amount: 7901 }, 'BOOKING_PAYMENT_TOO_LARGE'],
        [{ ...BOOKING, payment_status: 'paid' }, PAYMENT, 'BOOKING_DEBT_CHANGED'],
        [{ ...BOOKING, status: 'preliminary' }, PAYMENT, 'BOOKING_NOT_PAYABLE'],
        [{ ...BOOKING, linked_to: 'BK-0' }, PAYMENT, 'BOOKING_NOT_PAYABLE']
    ]) {
        const client = fakeClient(booking);
        await assert.rejects(record(client, input), error => error.code === code, code);
        assert.equal(client.find(/INSERT|UPDATE bookings/), undefined, code);
    }
});

test('deleting a payment gives the same sum back to the debt', async () => {
    const client = fakeClient(BOOKING);
    await reverseBookingPayment(client, { type: 'payment', booking_id: 'BK-1', amount: 2500 });
    assert.deepEqual(client.queries.map(query => query.params), [['BK-1', 2500], ['BK-1']]);
    assert.match(client.queries[1].sql, /SET payment_status = CASE/, 'the status is read after the sum has changed');
    const other = fakeClient(BOOKING);
    await reverseBookingPayment(other, { type: 'income', booking_id: 'BK-1', amount: 2500 });
    assert.equal(other.queries.length, 0, 'an ordinary income row never changes a booking');
});

test('debt pages carry the full count and total', async () => {
    const client = { async query(sql, params) {
        if (/COUNT\(\*\)/.test(sql)) return { rows: [{ count: 101, total_debt: '976506' }] };
        assert.deepEqual(params, ['event_genix', TODAY, 100, 100]);
        return { rows: [{ id: 'BK-1' }] };
    } };
    assert.deepEqual(await readDebts(client, 'event_genix', { offset: 100, today: TODAY }),
        { count: 101, totalDebt: 976506, rows: [{ id: 'BK-1' }] });
});
