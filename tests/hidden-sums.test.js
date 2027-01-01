'use strict';

// A person without the right to see sums gets a booking without them. The screen says «приховано»; a real zero stays «0 ₴».

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const config = read('js/config.js');
const booking = read('js/booking.js');
const cut = (source, name) => {
    const start = source.indexOf(`function ${name}(`);
    assert.notEqual(start, -1, name);
    return source.slice(start, source.indexOf('\n}\n', start) + 3);
};

function screen({ sees, status = 'ready' } = {}) {
    const context = vm.createContext({
        Intl, console,
        ...(sees === undefined ? {} : { canAccess: key => key === 'view_revenue' && sees, getPermissionLifecycle: () => ({ status }) }),
        escapeHtml: String, bookingKitchenTypeLabel: () => 'Меню', formatBookingMenuPositionQuantity: item => `${item.quantity} порції`,
        formatBookingMenuQuantityNumber: String, bookingMenuMissingServingTimeCount: () => 0, BOOKING_SERVICE_EVENT_TYPES: {}
    });
    vm.runInContext(`var window = globalThis;
        ${['normalizePriceAmount', 'hiddenSumLabel', 'formatPrice'].map(name => cut(config, name)).join('\n')}
        ${read('js/booking-package-renderer.js')}
        ${['toBookingMoney', 'normalizeBookingServingTime', 'normalizeBookingServiceEvent', 'normalizeBookingMenuPosition', 'bookingMenuHiddenSum',
        'bookingMenuPositionsSubtotal', 'getBookingPackageFromBooking'].map(name => cut(booking, name)).join('\n')}`, context);
    context.text = item => context.renderBookingPackageDetailText(item);
    vm.runInContext(`function renderBookingPackageDetailText(item) {
        return BookingPackageRenderer.renderBookingPackageDetail(item).replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ');
    }`, context);
    return context;
}

const dishes = (...prices) => prices.map((unitPrice, index) => ({ id: `m${index}`, title: `Страва ${index}`, quantity: 2, servingTime: '14:30',
    ...(unitPrice === undefined ? {} : { unitPrice, subtotal: unitPrice * 2 }) }));
const party = (menuPositions, sums = {}) => ({ ...(sums.finalTotal === undefined ? {} : { price: sums.finalTotal }), extraData: { bookingPackage: { menuPositions, ...sums } } });

test('a missing sum is «приховано» only for a person who may not see sums', () => {
    assert.equal(screen({ sees: false }).formatPrice(undefined), 'приховано');
    assert.equal(screen({ sees: true }).formatPrice(undefined), '0 ₴');
    assert.equal(screen().formatPrice(undefined), '0 ₴');
    assert.equal(screen({ sees: false, status: 'loading' }).formatPrice(undefined), '0 ₴');
    for (const sees of [true, false]) {
        for (const [value, text] of [[0, '0 ₴'], ['0', '0 ₴'], [null, '0 ₴'], [300, '300 ₴']]) assert.equal(screen({ sees }).formatPrice(value), text);
    }
});

test('the card of a party says «приховано» for every sum that did not come', () => {
    const text = screen({ sees: false }).text(party(dishes(undefined, undefined)));
    assert.equal(text.match(/приховано/g).length, 5);
    assert.doesNotMatch(text, /₴/);
});

test('a dish that is free stays at zero, and so does a party without a sum', () => {
    const text = screen({ sees: true }).text(party(dishes(0, 300), { finalTotal: 600, positionsSubtotal: 600 }));
    assert.match(text, /0 ₴ 0 ₴/);
    assert.match(text, /Загальна сума 600 ₴/);
    assert.match(screen({ sees: true }).text(party(dishes(0), { finalTotal: 0, positionsSubtotal: 0 })), /Загальна сума 0 ₴/);
});

test('an actual menu hides its four sums and keeps its state', () => {
    const open = party(dishes(undefined), { menuWorkflow: { mode: 'actual', status: 'awaiting_actual', minimumSnapshot: {} } });
    const text = screen({ sees: false }).text(open);
    for (const label of ['Мінімум меню', 'Попередня сума', 'Різниця до мінімуму', 'Сума меню до оплати']) assert.match(text, new RegExp(`${label}: приховано`));
});

test('the mark of a hidden price survives each pass of the form and ends with a typed price', () => {
    const view = screen({ sees: false });
    const first = view.normalizeBookingMenuPosition(dishes(undefined)[0]);
    assert.equal(first.priceHidden, true);
    const again = view.normalizeBookingMenuPosition(first);
    assert.equal(again.priceHidden, true);
    assert.equal(view.bookingMenuHiddenSum([again, view.normalizeBookingMenuPosition(dishes(300)[0])]), 'приховано');
    assert.equal('priceHidden' in view.normalizeBookingMenuPosition({ ...again, unitPrice: 300, subtotal: 600, priceHidden: false }), false);
    assert.equal('priceHidden' in screen({ sees: true }).normalizeBookingMenuPosition(dishes(undefined)[0]), false);
});
