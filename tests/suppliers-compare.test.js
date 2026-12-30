'use strict';

// Exact sums and the order of offers. The numbers are those of the approved prototype (docs/specs/suppliers.md).
const assert = require('node:assert/strict');
const test = require('node:test');
const { compareOffers, evaluate, freshUntil, orderQuantity } = require('../services/suppliers/compare');
const money = require('../services/suppliers/money');

const TODAY = '2031-05-12';
const supplier = (id, name, extra = {}) => ({ id, name, status: 'verified', isActive: true, rating: null, minOrderAmount: null, ...extra });
const offer = (id, name, unitPrice, deliveryPrice, minOrderQuantity, packSize, leadTimeDays, availableQuantity, validUntil, extra = {}) => ({
    id, supplier: supplier(id, name, extra.supplier), unit: 'пара', category: 'consumable', currency: 'UAH', unitPrice, deliveryPrice, minOrderQuantity, packSize, leadTimeDays,
    availableQuantity, checkedOn: '2031-05-10', validUntil, commissionPercent: '0', taxPercent: '0', extraAmount: '0', ...extra, supplier: supplier(id, name, extra.supplier)
});
const CARE = offer(81, 'Лінія догляду', '29.0000', '100.00', 20, 10, 2, 120, '2031-05-18');
const TEXTILE = offer(90, 'Текстиль Плюс', '24.0000', '160.00', 50, 10, 3, 200, '2031-05-19');
const MORNING = offer(74, 'Ранкова пошта', '36.0000', '120.00', 10, 5, 0, 80, '2031-05-13');
const STALE = offer(60, 'Мʼякий крок', '21.0000', '90.00', 30, 10, 2, 70, '2031-04-09', { checkedOn: '2031-04-01' });
const EURO = offer(55, 'Опт Простір', '0.5400', null, 1, 1, null, null, null, { currency: 'EUR', supplier: { status: 'candidate' } });
const FOUND = offer(99, 'Вільна пара', '26.0000', '135.00', 30, 5, 2, 100, '2031-05-20', { supplier: { status: 'candidate' } });
const NEED = { quantity: 40, unit: 'пара', neededOn: '2031-05-15', budgetAmount: '1500.00' };
const names = list => list.map(item => item.offer.supplier.name);
const total = item => money.text(item.price.total);

test('money is exact', () => {
    assert.equal(money.text(money.lineAmount('29', 40)), '1160.00');
    assert.equal(money.text(money.lineAmount('0.1250', 3)), '0.38', '0,375 is rounded half up once, at the end');
    assert.equal(money.text(money.lineAmount('0.1', 3)), '0.30', 'not 0.30000000000000004');
    assert.equal(money.text(money.lineAmount('9999999999.9999', 2147483647)), '21474836469999785251.64');
    assert.equal(money.text(money.percentOf(116000n, '2.5')), '29.00');
    assert.equal(money.text(money.perPiece(126000n, 40)), '31.50');
    for (const bad of ['', '1,5', 'NaN', '1e3', '0.00001']) assert.throws(() => money.lineAmount(bad, 1), TypeError, bad);
});

test('whole packs, not less than the minimum', () => {
    const quantity = (needed, pack, min) => orderQuantity(needed, { packSize: pack, minOrderQuantity: min });
    assert.deepEqual([quantity(40, 10, 20), quantity(40, 10, 50), quantity(41, 10, 20), quantity(1, 12, 1), quantity(40, 7, 45), quantity(40, 1, 1)], [40, 50, 50, 12, 49, 40]);
});

test('the prototype: 1 260 ₴ wins, a cheaper pair with a surplus is second, a dearer one is over the budget', () => {
    const { fitting, rest } = compareOffers(NEED, [EURO, STALE, FOUND, MORNING, TEXTILE, CARE], { today: TODAY });
    assert.deepEqual(names(fitting), ['Лінія догляду', 'Текстиль Плюс']);
    assert.deepEqual(fitting.map(item => [item.quantity, item.surplus, total(item), item.arrivesOn]), [[40, 0, '1260.00', '2031-05-14'], [50, 10, '1360.00', '2031-05-15']]);
    assert.equal(money.text(money.perPiece(fitting[0].price.total, NEED.quantity)), '31.50');
    const why = Object.fromEntries(rest.map(item => [item.offer.supplier.name, item.reasons.map(reason => reason.code)]));
    assert.deepEqual(why, { 'Ранкова пошта': ['over_budget'], 'Мʼякий крок': ['stale_price'], 'Вільна пара': ['not_verified'], 'Опт Простір': ['not_verified', 'currency', 'lead_unknown'] });
    assert.equal(names(rest)[0], 'Ранкова пошта', 'what a person may still choose comes before what is closed');
    assert.equal(total(rest[0]), '1560.00');
    assert.deepEqual(rest.map(item => item.allowed), [true, false, false, false]);
    assert.equal(rest.at(-1).price, null, 'no sum is invented for a price without a rate');
});

test('«швидше» changes the order and never the rules', () => {
    const offers = [CARE, TEXTILE, MORNING, STALE, FOUND];
    assert.deepEqual(names(compareOffers({ ...NEED, budgetAmount: '1600' }, offers, { today: TODAY, priority: 'speed' }).fitting), ['Ранкова пошта', 'Лінія догляду', 'Текстиль Плюс']);
    assert.deepEqual(names(compareOffers(NEED, offers, { today: TODAY, priority: 'speed' }).fitting), ['Лінія догляду', 'Текстиль Плюс'], 'the fastest one is still over the budget');
});

test('«діє до» is trusted for a year after the check and not longer', () => {
    const until = (checkedOn, validUntil, category = 'consumable') => freshUntil({ checkedOn, validUntil, category });
    assert.equal(until('2020-01-01', '2099-01-01'), '2020-12-31');
    assert.equal(until('2031-05-10', '2031-12-31'), '2031-12-31');
    assert.equal(until('2031-05-10', null), '2031-06-09');
    assert.equal(until('2031-05-10', null, 'food'), '2031-05-17');
    const old = evaluate({ ...CARE, checkedOn: '2020-01-01', validUntil: '2099-01-01' }, NEED, TODAY);
    assert.deepEqual([old.fits, old.reasons.map(reason => reason.code)], [false, ['stale_price']]);
});

test('every reason has its own border', () => {
    const codes = (extra, need = {}, today = TODAY) => evaluate({ ...CARE, ...extra }, { ...NEED, ...need }, today).reasons.map(reason => reason.code);
    assert.deepEqual(codes({}), []);
    assert.deepEqual(codes({}, { budgetAmount: '1260.00' }), [], 'exactly the budget fits');
    assert.deepEqual(codes({}, { budgetAmount: '1259.99' }), ['over_budget']);
    assert.deepEqual(codes({}, { budgetAmount: null, neededOn: null }), []);
    assert.deepEqual(codes({}, { neededOn: '2031-05-14' }), [], 'on the very day is in time');
    assert.deepEqual(codes({}, { neededOn: '2031-05-13' }), ['late']);
    assert.deepEqual(codes({ leadTimeDays: null }), ['lead_unknown']);
    assert.deepEqual(codes({ leadTimeDays: null }, { neededOn: null }), []);
    assert.deepEqual(codes({ availableQuantity: 39 }), ['not_enough']);
    assert.deepEqual(codes({ availableQuantity: null }), [], 'unknown stock is a note, not a refusal');
    assert.deepEqual(codes({ deliveryPrice: null }), ['delivery_unknown']);
    assert.deepEqual(codes({ deliveryPrice: '0' }), [], 'free delivery is known');
    assert.deepEqual(codes({ unit: 'уп' }), ['unit']);
    assert.deepEqual(codes({ supplier: supplier(1, 'х', { minOrderAmount: '1160.01' }) }), ['below_minimum']);
    assert.deepEqual(codes({ supplier: supplier(1, 'х', { status: 'suspended', isActive: false }) }), ['archived', 'suspended']);
    // The price is good through its last day and stale on the next one.
    assert.deepEqual(codes({}, { neededOn: null }, '2031-05-18'), []);
    assert.deepEqual(codes({}, { neededOn: null }, '2031-05-19'), ['stale_price']);
    assert.equal(freshUntil({ ...CARE, validUntil: null }), '2031-06-09', '30 days after the check');
    assert.equal(freshUntil({ ...CARE, validUntil: null, category: 'food' }), '2031-05-17', 'food: 7 days');
});

test('commission, a tax on top and tare are part of the full price', () => {
    const item = evaluate({ ...CARE, unitPrice: '10.0050', deliveryPrice: '50.5', commissionPercent: '1.5', taxPercent: '20', extraAmount: '12.30' }, { ...NEED, budgetAmount: null }, TODAY);
    assert.deepEqual(Object.values(item.price).map(money.text), ['400.20', '50.50', '6.00', '80.04', '12.30', '549.04']);
});

test('equal sums: confirmed availability, less surplus, a better rating, then the older offer', () => {
    const same = (id, extra) => offer(id, 'П' + id, '10', '0', 1, 1, 2, 100, '2031-05-18', extra);
    const order = compareOffers({ ...NEED, budgetAmount: null }, [
        same(5), same(4, { supplier: { rating: 4.5 } }), same(3, { supplier: { rating: 5 } }), same(2, { availableQuantity: null, supplier: { rating: 5 } })
    ], { today: TODAY }).fitting.map(item => item.offer.id);
    assert.deepEqual(order, [3, 4, 5, 2]);
});
