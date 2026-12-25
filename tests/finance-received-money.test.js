'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
    contextsOf, mergeDailyMoney, readMoneySummary, readShiftCash, receivedMovementsSql
} = require('../services/financeReceivedMoney');
const { getTrendPeriods, kyivCalendarDate, weekStartDate } = require('../utils/financeReporting');

const PERIOD = { from: '2026-12-01', to: '2026-12-31', scope: 'event_genix' };

test('delivered, planned and received money stay apart', async () => {
    const client = { async query(sql) {
        if (/AS planned/.test(sql)) return { rows: [
            { date: '2026-12-12', planned: false, total: '19720', count: 2 },
            { date: '2026-12-30', planned: true, total: '7920', count: 1 }
        ] };
        if (/\) received/.test(sql)) return { rows: [
            { date: '2026-12-10', kind: 'deposit', method: 'card', amount_minor: '400000', count: 1 },
            { date: '2026-12-12', kind: 'booking_payment', method: 'cash', amount_minor: '1000050', count: 2 },
            { date: '2026-12-13', kind: 'refund', method: 'cash', amount_minor: '-50050', count: 1 }
        ] };
        return { rows: [{ date: '2026-12-12', total: '300', count: 1 }] };
    } };
    const money = await readMoneySummary(client, PERIOD);
    assert.equal(money.held, 20020);
    assert.equal(money.bookingsHeld, 19720);
    assert.equal(money.otherIncome, 300);
    assert.equal(money.planned, 7920);
    assert.equal(money.plannedCount, 1);
    assert.equal(money.received, 13500, 'kopecks are added before rounding and a refund is taken off');
    assert.equal(money.receivedCount, 3, 'a refund is not one more receipt');
    assert.deepEqual(money.receivedMethods, [
        { method: 'cash', total: 9500, count: 2 }, { method: 'card', total: 4000, count: 1 }
    ]);
    assert.deepEqual(money.daily, [
        { date: '2026-12-10', held: 0, received: 4000 },
        { date: '2026-12-12', held: 20020, received: 10000.5 },
        { date: '2026-12-13', held: 0, received: -500.5 }
    ]);
});

test('a chart day appears when only an expense happened', () => {
    assert.deepEqual(mergeDailyMoney(
        [{ date: '2026-12-12', held: 500, received: 100 }, { date: '2026-12-14', held: 0, received: 0 }],
        [{ date: '2026-12-11', expense: '70' }, { date: '2026-12-12', expense: '30' }]
    ), [
        { date: '2026-12-11', held: 0, received: 0, income: 0, expense: 70 },
        { date: '2026-12-12', held: 500, received: 100, income: 500, expense: 30 }
    ]);
});

test('one sale is received once: the cash register replaces the deposit of the same booking', () => {
    const [, deposit] = receivedMovementsSql('$1').split('UNION ALL');
    assert.match(deposit, /FROM banquet_deposits d/);
    assert.match(deposit, /NOT EXISTS \(SELECT 1 FROM payment_orders p/);
    assert.match(receivedMovementsSql('$1'), /NOT \(ft\.booking_id IS NOT NULL/, 'a booking price is not a receipt');
    assert.doesNotMatch(receivedMovementsSql('$1'), /finance_categories/, 'a new category does not turn a price into a receipt');
});

test('shift cash counts from the opening moment of this shift', async () => {
    const openedAt = '2026-12-24T08:00:00.000Z';
    let call;
    const cash = await readShiftCash({ async query(sql, params) {
        call = { sql, params };
        return { rows: [{ income_minor: '150050', expense_minor: '20000' }] };
    } }, { openedAt, scope: 'dar' });
    assert.deepEqual(cash, { income: 1500.5, expense: 200 });
    assert.deepEqual(call.params, [openedAt, ['dar']]);
    assert.match(call.sql, /received\.happened_at >= shift\.opened_at/);
    assert.match(call.sql, /ft\.created_at::timestamptz >= shift\.opened_at/);
});

test('businesses of a request never widen by themselves', () => {
    assert.deepEqual(contextsOf('dar'), ['dar']);
    assert.deepEqual(contextsOf({ mode: 'single', activeContext: 'dar', selectedContexts: ['dar', 'event_genix'] }), ['dar']);
    assert.deepEqual(contextsOf({ mode: 'all', selectedContexts: ['dar', 'event_genix'] }).sort(), ['dar', 'event_genix']);
});

test('charts begin on the first of a month and on a Monday, by the Kyiv calendar', () => {
    assert.equal(kyivCalendarDate(new Date('2026-12-23T22:30:00Z')), '2026-12-24');
    assert.equal(weekStartDate('2026-12-24'), '2026-12-21');
    assert.equal(weekStartDate('2026-12-21'), '2026-12-21');
    assert.deepEqual(getTrendPeriods(new Date('2026-12-23T22:30:00Z')), { to: '2026-12-24', monthsFrom: '2026-07-01', weeksFrom: '2026-11-02' });
});
