'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { parsePriceStart, priceDay } = require('../services/priceRuleDates');

// 2099-03-10 23:30 in Kyiv is still the 10th in Kyiv and 21:30 in UTC.
const now = new Date('2099-03-10T21:30:00Z');

test('a price change starts on a Kyiv day', () => {
    assert.deepEqual(parsePriceStart(undefined, now), { day: null, scheduled: false });
    assert.deepEqual(parsePriceStart('2099-03-10', now), { day: '2099-03-10', scheduled: false });
    assert.deepEqual(parsePriceStart('2099-03-10T08:00', now), { day: '2099-03-10', scheduled: false });
    assert.deepEqual(parsePriceStart('2099-03-11T08:00', now), { day: '2099-03-11', scheduled: true });
});

test('past, broken and later-today starts are refused with a clear message', () => {
    assert.match(parsePriceStart('2099-03-09', now).error, /в минулому/);
    assert.match(parsePriceStart('2099-02-31', now).error, /правильну дату/);
    assert.match(parsePriceStart('завтра', now).error, /правильну дату/);
    assert.match(parsePriceStart(20990311, now).error, /правильну дату/);
    assert.match(parsePriceStart('2099-03-10T23:45', now).error, /з початку дня/);
});

test('an event date is read as a calendar day', () => {
    assert.equal(priceDay(new Date(2099, 2, 10)), '2099-03-10');
    assert.equal(priceDay('2099-03-10T00:00:00.000Z'), '2099-03-10');
    assert.equal(priceDay(''), null);
    assert.equal(priceDay('2099-13-01'), null);
});

test('the booking form shows the entry price of the event date', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'booking.js'), 'utf8');
    const cut = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
    const sandbox = {
        AppState: {},
        BOOKING_ENTRY_PRICE_RULE_CODES: { weekday: 'weekday', weekend: 'weekend' },
        bookingEntryPriceRuleRows: () => ['weekday', 'weekend'].map(code => (
            { code, value: 400, previous_value: 300, effective_from: '2099-03-09T22:00:00.000Z' })),
        toBookingMoney: Number
    };
    vm.runInNewContext(`${cut('function bookingEntryNormalizeDate(', 'function bookingEntryPriceRuleRows(')}
        ${cut('function bookingPriceRuleValueOn(', 'function bookingEntryNormalizeTitle(')}
        this.price = date => bookingEntryPriceRuleForDate(date).unitPrice;`, sandbox);
    assert.equal(sandbox.price('2099-03-09'), 300);
    assert.equal(sandbox.price('2099-03-10'), 400);
});
