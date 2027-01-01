'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadPinataServicePages, withPinataServicePrices } = require('../services/bookingPinataCatalog');
const { applyEffectiveBookingPrice } = require('../services/productPricing');

const servicePage = { id: 11, catalog_id: 'pinyata', title: 'Допомога з вашою піньятою', price: 400, price_label: 'від 400 ₴' };
const fillerPage = { id: 12, catalog_id: 'pinyata', title: 'Наповнення до піньят', price: null, price_label: 'M 400 ₴ · L 600 ₴' };
const otherPage = { id: 13, catalog_id: 'pinyata', title: 'Піньята', price: 900, price_label: 'від 900 ₴' };
const allRules = (service, medium, large) => [
    { code: 'pinata_client_service', price: service },
    { code: 'pinata_filler_m', price: medium },
    { code: 'pinata_filler_l', price: large }
];

function database({ rules = [], pages = [servicePage, fillerPage], product = null } = {}) {
    const calls = [];
    return {
        calls,
        async query(sql, params) {
            calls.push({ sql, params });
            if (/FROM price_rules\s+WHERE code = ANY/.test(sql)) return { rows: rules };
            if (sql.includes('catalog_pages')) return { rows: pages };
            return { rows: product ? [product] : [] };
        }
    };
}
const text = value => String(value).replace(/[\u00a0\u202f]/g, ' ');

test('pinata services take prices from the price centre without reading the catalog pages', async () => {
    const db = database({ rules: allRules('450', '420', '650') });
    assert.deepEqual(await loadPinataServicePages(db, { priceDate: '2027-02-14' }), {
        clientServicePrice: 450,
        fillerPrices: { '1M': 420, '1L': 650 }
    });
    assert.equal(db.calls.length, 1);
    assert.equal(db.calls[0].params[1], '2027-02-14');
});

test('a missing rule and a rule without a price for that day keep the catalog page amount', async () => {
    const pages = [{ ...servicePage, price: 410 }, { ...fillerPage, price_label: 'M 1 400 ₴ · L 1 600 ₴' }];
    const db = database({ rules: [{ code: 'pinata_filler_m', price: null }, { code: 'pinata_filler_l', price: 700 }], pages });
    assert.deepEqual(await loadPinataServicePages(db), {
        clientServicePrice: 410,
        fillerPrices: { '1M': 1400, '1L': 700 }
    });
    assert.deepEqual(await loadPinataServicePages(database({ pages: [] })), {
        clientServicePrice: 400,
        fillerPrices: { '1M': 400, '1L': 600 }
    });
});

test('a booking total uses the filler price of the event day', async () => {
    const db = database({
        rules: allRules(400, 500, 800),
        product: { id: 'pinata', business_context: 'event_genix', price: 900 }
    });
    const booking = {
        date: '2027-03-08', programId: 'pinata', pinataMode: 'park', pinataNumber: '532', pinataFiller: '1L',
        extraData: { pinataCatalogQuote: { number: '532', total: 1 } }
    };
    await applyEffectiveBookingPrice(db, booking);
    assert.equal(booking.price, 1700);
    assert.equal(booking.extraData.pinataCatalogQuote.total, 1700);
    assert.equal(db.calls.find(call => /FROM price_rules\s+WHERE code = ANY/.test(call.sql)).params[1], '2027-03-08');
});

test('the old catalog pages show the price centre amount and other pages stay as they are', async () => {
    const pages = [otherPage, servicePage, fillerPage];
    const shown = await withPinataServicePrices(database({ rules: allRules(1450, 420, 1650) }), pages);
    assert.equal(shown[0], otherPage);
    assert.equal(shown[1].price, 1450);
    assert.equal(text(shown[1].price_label), 'від 1 450 ₴');
    assert.equal(text(shown[2].price_label), 'M 420 ₴ · L 1 650 ₴');
    assert.equal(shown[1].price_in_center && shown[2].price_in_center, true);

    const withoutRules = await withPinataServicePrices(database(), pages);
    assert.deepEqual(withoutRules, pages);
    const untouched = database({ rules: allRules(1, 2, 3) });
    assert.deepEqual(await withPinataServicePrices(untouched, [otherPage]), [otherPage]);
    assert.equal(untouched.calls.length, 0);
});

function catalogRoutes(query) {
    const endpoints = new Map();
    const router = { use() {} };
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
        router[method] = (url, ...handlers) => endpoints.set(`${method} ${url}`, handlers.at(-1));
    }
    const modules = {
        express: { Router: () => router },
        '../db': { pool: { query } },
        '../middleware/auth': { requireAction() {} },
        '../services/legacyBusinessSurface': { requireLegacyBusinessSurface() {} },
        '../services/bookingPinataCatalog': require('../services/bookingPinataCatalog'),
        '../utils/logger': { createLogger: () => ({ error() {} }) }
    };
    const source = fs.readFileSync(path.join(__dirname, '../routes/catalogs.js'), 'utf8');
    vm.runInNewContext(source, { require: name => modules[name] || {}, process: { env: {} }, module: {} });
    return async (endpoint, body, catalogId = 'pinyata') => {
        const res = { code: 200, status(code) { this.code = code; return this; }, json(value) { this.body = value; } };
        await endpoints.get(endpoint)({ params: { catalogId, pageNumber: '3' }, body }, res);
        return res;
    };
}

test('a page price that lives in the price centre cannot be edited on the page', async () => {
    const updates = [];
    const query = (page, rules) => async sql => {
        if (/FROM price_rules/.test(sql)) return { rows: rules };
        if (sql.includes('UPDATE catalog_pages')) { updates.push(sql); return { rowCount: 1, rows: [page] }; }
        return { rowCount: 1, rows: [page] };
    };
    const put = 'put /:catalogId/pages/:pageNumber';
    const base = { version: 1, pageId: 11 };
    const call = catalogRoutes(query(servicePage, allRules(450, 420, 650)));
    for (const change of [{ price: 500 }, { price_label: 'від 500 ₴' }]) {
        const refused = await call(put, { ...base, ...change });
        assert.equal(refused.code, 400);
        assert.equal(refused.body.code, 'price_in_center');
        assert.match(refused.body.error, /Центрі керування/);
    }
    assert.equal(updates.length, 0);

    const renamed = await call(put, { ...base, subtitle: 'Новий підзаголовок' });
    assert.equal(renamed.code, 200);
    assert.equal(renamed.body.page.price, 450);
    assert.equal((await catalogRoutes(query(otherPage, allRules(450, 420, 650)))(put, { ...base, price: 950 })).code, 200);
    assert.equal((await catalogRoutes(query(servicePage, []))(put, { ...base, price: 500 })).code, 200);
    assert.equal(updates.length, 3);
});

test('the booking form reloads pinata prices for another event day and ignores a late answer', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../js/booking.js'), 'utf8');
    const code = source.slice(source.indexOf('async function loadPinataPickerStatus'), source.indexOf('function refreshBookingPinataPickers'));
    const requests = [];
    const context = vm.createContext({
        PinataPickerState: { status: null, statusDate: null, promise: null, promiseDate: null },
        day: '2027-01-10',
        getTimelineProductsPriceDate: () => context.day,
        getAuthHeaders: () => ({}),
        encodeURIComponent,
        fetch: url => new Promise(resolve => requests.push({
            url, answer: price => resolve({ json: async () => ({ success: true, price }) })
        }))
    });
    vm.runInContext(code, context);

    const first = context.loadPinataPickerStatus();
    context.loadPinataPickerStatus();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/warehouse/pinata-status?priceDate=2027-01-10');
    context.day = '2027-02-10';
    const second = context.loadPinataPickerStatus();
    assert.equal(requests.length, 2);
    requests[1].answer(500);
    assert.equal((await second).price, 500);
    requests[0].answer(400);
    await first;
    assert.equal(context.PinataPickerState.status.price, 500);
    assert.equal((await context.loadPinataPickerStatus()).price, 500);
    assert.equal(requests.length, 2);
});
