'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { effectivePortionStep, normalizePortionStep, fitsPortionStep, assertMenuPortions, assertWholeMenuTotal } = require('../services/menuPortions');
const { applyBookingPackage } = require('../services/bookingPackage');

test('a card without a choice sells whole portions, and tenths of a measured unit', () => {
    for (const unit of ['порція', 'шт', 'напій', 'додаток', '', null, 'склянка', 'порція 300 г', '0,2 л / 1 л', 'гірка', 'лимонад']) assert.equal(effectivePortionStep(null, unit), 1, unit);
    for (const unit of ['100г', '100 г', 'кг', '0,5 л', 'мл', '100 грам', '100 грамів', 'за 100 г', 'грн/100г', '₴ / 100 г',
        'ціна за 100 г', 'Кілограм', '1 кг.', 'літр', '250 мілілітрів']) assert.equal(effectivePortionStep(null, unit), 0.1, unit);
    assert.equal(effectivePortionStep('0.50', 'порція'), 0.5);
    assert.equal(effectivePortionStep('1.00', '100 г'), 1);
    for (const value of [0, -1, 0.3, 2, 'x', '', null]) assert.equal(normalizePortionStep(value), null);
});

test('the product form reads measured units like the server', () => {
    const line = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').match(/^const MEASURED_UNIT = .*$/m)[0];
    assert.equal(line('js/programs-page.js'), line('services/menuPortions.js'));
});

test('quantities are compared without binary tails', () => {
    for (const [quantity, step] of [[0.3, 0.1], [2.3, 0.1], [1.75, 0.25], [1.5, 0.5], [3, 1]]) assert.ok(fitsPortionStep(quantity, step));
    for (const [quantity, step] of [[0.25, 0.1], [0.5, 1], [0.75, 0.5]]) assert.ok(!fitsPortionStep(quantity, step));
});

test('whole quantities never read the catalogue', async () => {
    const queryable = { query: () => assert.fail('no query expected') };
    await assertMenuPortions(queryable, { positions: [{ productId: 'p', title: 'Піца', quantity: 3 }] });
    const half = { productId: 'p', title: 'Піца', quantity: 0.5 };
    await assertMenuPortions(queryable, { positions: [half], savedPositions: [{ ...half }] });
});

test('a sum with kopecks is refused only when the total itself has them', () => {
    const order = (...menuPositions) => applyBookingPackage({ menuPositions, programBasePrice: 100, price: 0 });
    const dish = (quantity, unitPrice) => ({ title: `Страва ${unitPrice}`, quantity, unitPrice });
    assert.throws(() => order(dish(0.5, 25)), error => error.code === 'MENU_TOTAL_HAS_KOPECKS' && error.statusCode === 422
        && error.publicMessage.includes('0,5 × 25 ₴ = 12,50 ₴'));
    assert.equal(order(dish(0.5, 25), dish(0.5, 35)).price, 130);
    assert.equal(order(dish(1.5, 420)).price, 730);
    // Kopecks that the menu did not bring are not the menu's message.
    assert.doesNotThrow(() => assertWholeMenuTotal(10.5, [{ title: 'Піца', quantity: 1, unitPrice: 10, subtotal: 10 }]));
});

test('the buttons of the form move by whole portions and reach the allowed part', () => {
    const source = fs.readFileSync(path.join(__dirname, '../js/booking.js'), 'utf8');
    const start = source.indexOf('const BOOKING_MENU_PORTION_RULES');
    const context = vm.createContext({});
    vm.runInContext(source.slice(start, source.indexOf('// A booking keeps whole hryvnias', start)), context);
    const next = context.bookingMenuSteppedQuantity;
    assert.deepEqual([next(0, 1, 1), next(1, 1, 1), next(2, -1, 1), next(1, -1, 1)], [1, 2, 1, 0]);
    assert.deepEqual([next(1, -1, 0.5), next(0.5, 1, 0.5), next(1.5, -1, 0.5), next(0.5, -1, 0.5)], [0.5, 1.5, 0.5, 0]);
    assert.deepEqual([next(1, -1, 0.25), next(0.75, -1, 0.25)], [0.75, 0.5]);
    assert.deepEqual([next(1, -1, 0.1), next(2.3, 1, 0.1), next(0.5, -1, 0.1)], [0, 3.3, 0]);
    // A half saved before the card forbade it goes to the nearest whole portion.
    assert.deepEqual([next(1.5, 1, 1), next(1.5, -1, 1)], [2, 1]);
});
