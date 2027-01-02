'use strict';

// The agreed price of a programme: the rules that the server and the booking form share.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { agreedAmount, agreedEntryPrice, agreedProgramme } = require('../js/booking-form-parts');

const row = (fields = {}, extra = {}) => ({ program_id: 'mk', kids_count: 15, price: 1500, extra_data: extra, ...fields });
const snapshot = fields => ({ priceSnapshot: { productId: 'mk', price: 100, ...fields } });

test('children keep the unit price of the booking, and a row reads like a booking of the browser', () => {
    const agreed = agreedProgramme(row({}, snapshot({ perChild: true })));
    assert.deepEqual(agreed.parts, [{ count: 15, price: 100 }]);
    assert.equal(agreedAmount(agreed, 17).amount, 1700);
    const browser = { programId: 'mk', kidsCount: 15, price: 1500, extraData: snapshot({ perChild: true }) };
    assert.deepEqual(agreedProgramme(browser), agreed);
});

test('the numbers tell how an older booking was counted, whatever the catalogue says now', () => {
    assert.equal(agreedProgramme(row({}, snapshot()), { perChild: false }).perChild, true);
    assert.equal(agreedProgramme(row({ price: 100 }, snapshot()), { perChild: true }).perChild, false);
    assert.equal(agreedProgramme(row(), { perChild: true }).price, 100);
});

test('children at a newer price are a part of their own and leave first', () => {
    const agreed = agreedProgramme(row({}, snapshot({ perChild: true })));
    const more = agreedAmount(agreed, 17, 120);
    assert.deepEqual(more, { amount: 1740, parts: [{ count: 15, price: 100 }, { count: 2, price: 120 }] });
    const saved = agreedProgramme(row({ kids_count: 17, price: 1740 }, snapshot({ perChild: true, childParts: more.parts })));
    assert.deepEqual(saved.parts, more.parts);
    assert.equal(agreedAmount(saved, 17, 200).amount, 1740);
    assert.equal(agreedAmount(saved, 16).amount, 1620);
    assert.equal(agreedAmount(saved, 14).amount, 1400);
    assert.equal(agreedAmount(saved, 18).amount, 1840);
});

test('the agreed sum is the one of the programme: no kitchen, no extra host, before the discount', () => {
    const extra = { ...snapshot({ price: 1000 }), extraHost: { amount: 700 }, bookingPackage: { menuChargedSubtotal: 500, entrySubtotal: 300 } };
    assert.equal(agreedProgramme(row({ price: 2250, original_price: 2500 }, extra)).amount, 1000);
});

test('a sum that does not divide evenly stays, and stays whole', () => {
    const agreed = agreedProgramme(row({ price: 1450 }), { perChild: true });
    assert.equal(agreedAmount(agreed, 15).amount, 1450);
    assert.equal(agreedAmount(agreed, 16).amount, 1547);
});

test('an uneven share survives a change of the count and the way back', () => {
    const keep = (sum, count, parts) => row({ price: sum, kids_count: count }, { priceSnapshot: { productId: 'mk', price: 1, perChild: true, childParts: parts } });
    const first = agreedAmount(agreedProgramme(row({ price: 1450 }), { perChild: true }), 17, 120);
    assert.equal(first.amount, 1690);
    const back = agreedAmount(agreedProgramme(keep(1690, 17, JSON.parse(JSON.stringify(first.parts)))), 15);
    assert.equal(back.amount, 1450);
    // 1 491 for 15 children is 99.4 each: a whole sum stays whole.
    assert.equal(agreedAmount(agreedProgramme(row({ price: 1491 }), { perChild: true }), 14).amount, 1392);
});

test('nothing is agreed without a programme or a price, but the line of a second animator stays free', () => {
    assert.equal(agreedProgramme(row({ program_id: null })), null);
    assert.equal(agreedProgramme(row({ price: null })), null);
    assert.equal(agreedProgramme(row({ price: 0 })), null);
    assert.equal(agreedProgramme(row({ price: 0, linked_to: 'BK-1' })).amount, 0);
});

test('the entry price of a kitchen holds for the same kind of day', () => {
    const kitchen = { extra_data: { bookingPackage: { entryCharge: { unitPrice: 300, dateType: 'weekday' } } } };
    assert.equal(agreedEntryPrice(kitchen, 'weekday'), 300);
    assert.equal(agreedEntryPrice(kitchen, 'weekend'), null);
    assert.equal(agreedEntryPrice(null, 'weekday'), null);
});
