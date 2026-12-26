'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const page = read('js/warehouse-page.js');
const html = read('warehouse.html');
const api = read('js/api.js');
const demandApi = api.slice(api.indexOf('async function apiGetProcurementKitchenDemand('),
    api.indexOf('async function apiCreateProcurementFromStockItem('));

// Exercise the real event handlers without opening a server or requesting any live data.
function warehouse(hash = '') {
    const events = {};
    const elements = {};
    const get = id => elements[id] ??= {
        style: {}, value: '', disabled: false, classList: { contains: () => false },
        focus() {}, closest: () => null, querySelectorAll: () => [],
        setAttribute(key, value) { this[key] = value; },
        removeAttribute(key) { delete this[key]; },
        addEventListener(key, fn) { this[key] = fn; }
    };
    const listen = (key, fn) => { events[key] = fn; };
    const ctx = vm.createContext({
        window: { location: { hash }, addEventListener: listen },
        document: { body: get('body'), getElementById: get, querySelectorAll: () => [], addEventListener: listen },
        console: { error() {} }, AppState: {}, API_BASE: '/api',
        apiVerifyToken: async () => ({ name: 'QA' }), initDarkMode() {},
        getAuthHeaders: () => ({}), handleAuthError: response => response.status === 401
    });
    vm.runInContext(page, ctx);
    vm.runInContext(demandApi, ctx);
    for (const name of ['renderCategoryTabs', 'loadLocationsSummary', 'loadWarehouseContractors',
        'loadStock', 'loadHistory', 'loadWarehousePhotoIntake', 'showNotification']) ctx[name] = () => {};
    return { ctx, get, events };
}

for (const mode of ['restock', 'use']) {
    test(`repeated ${mode} confirmation submits one stock movement until settlement`, async () => {
        const { ctx, get } = warehouse();
        const pending = Promise.withResolvers();
        const restock = mode === 'restock';
        let calls = 0, stock = restock ? 3 : 11;
        ctx[restock ? 'apiRestockWarehouseItem' : 'apiUseWarehouseItem'] = async (id, amount) => {
            calls++;
            assert.equal(id, 7);
            await pending.promise;
            stock += restock ? amount : -amount;
            return { success: true };
        };
        ctx.setupEventListeners();
        (restock ? ctx.openRestockModal : ctx.openUseModal)(7);
        get('qtyModalAmount').value = '4';
        const button = get('qtyModalConfirm');
        const saving = button.click();
        assert.equal(button.disabled, true);
        assert.equal(await ctx.closeQtyModal(false), false);
        await button.click();
        assert.equal(calls, 1);
        pending.resolve();
        await saving;
        assert.equal(stock, 7);
        assert.equal(button.disabled, false);
        assert.equal(get('qtyModal').style.display, 'none');
        await ctx.confirmQtyModal();
        assert.equal(calls, 1);
    });
}

test('failed stock movement preserves input and permits an explicit retry', async () => {
    const { ctx, get } = warehouse();
    ctx.openRestockModal(8);
    get('qtyModalAmount').value = '4';
    get('qtyModalReason').value = 'test';
    let calls = 0;
    ctx.apiRestockWarehouseItem = async () => ({ success: ++calls > 1 });
    await ctx.confirmQtyModal();
    assert.equal(get('qtyModalConfirm').disabled, false);
    assert.equal(get('qtyModal').style.display, '');
    assert.equal(get('qtyModalAmount').value, '4');
    assert.equal(get('qtyModalReason').value, 'test');
    await ctx.confirmQtyModal();
    assert.equal(calls, 2);
    assert.equal(get('qtyModal').style.display, 'none');
});

test('direct #pinata, hash navigation and tab click each load the visible tab exactly once', async () => {
    const { ctx, get, events } = warehouse('#pinata');
    let calls = 0;
    ctx.loadPinataTab = () => { calls++; };
    await events.DOMContentLoaded();
    assert.equal(get('pinataTab').style.display, '');
    assert.equal(calls, 1);
    ctx.window.location.hash = '#stock';
    events.hashchange();
    assert.equal(get('pinataTab').style.display, 'none');
    ctx.window.location.hash = '#pinata';
    events.hashchange();
    assert.equal(calls, 2);
    ctx.switchPageTab('stock');
    vm.runInContext(html.match(/data-page-tab="pinata" onclick="([^"]+)"/)[1], ctx);
    assert.equal(get('pinataTab').style.display, '');
    assert.equal(calls, 3);
});

test('kitchen signal failure is distinct from an empty response and can be retried independently', async () => {
    const { ctx, get } = warehouse();
    const panel = get('procKitchenDemandSignals');
    const ok = body => ({ ok: true, json: async () => body });
    for (const failed of [
        async () => ({ ok: false, status: 503 }),
        async () => { throw new Error('offline'); },
        async () => ok({}),
        async () => ok({ success: false, suggestions: [] })
    ]) {
        ctx.apiNetworkFetch = failed;
        await ctx.loadProcurementKitchenDemand();
        assert.match(panel.innerHTML, /Не вдалося завантажити сигнали кухні/);
        assert.match(panel.innerHTML, /Повторити/);
    }
    ctx.apiNetworkFetch = async () => ok({ suggestions: [] });
    await vm.runInContext(panel.innerHTML.match(/onclick="([^"]+)"/)[1], ctx);
    assert.match(panel.innerHTML, /немає сигналів/);
    assert.doesNotMatch(panel.innerHTML, /Повторити/);
    const pending = Promise.withResolvers();
    ctx.apiNetworkFetch = () => pending.promise;
    const stale = ctx.loadProcurementKitchenDemand();
    ctx.apiNetworkFetch = async () => ok({ suggestions: [{ stockId: 2, name: 'Какао', deficit: 3 }] });
    await ctx.loadProcurementKitchenDemand();
    pending.resolve({ ok: false, status: 503 });
    await stale;
    assert.match(panel.innerHTML, /Какао/);
    assert.match(panel.innerHTML, /дефіцит 3/);
    assert.doesNotMatch(panel.innerHTML, /Повторити/);
});

test('the HR deep link opens costumes exactly once and ignores an unknown fragment', async () => {
    const { ctx, get, events } = warehouse('#costumes');
    let calls = 0;
    ctx.loadWarehouseCostumes = () => { calls++; };
    await events.DOMContentLoaded();
    assert.equal(get('costumesTab').hidden, false);
    assert.equal(calls, 1);
    ctx.window.location.hash = '#stock';
    events.hashchange();
    assert.equal(get('costumesTab').hidden, true);
    ctx.window.location.hash = '#bad';
    events.hashchange();
    assert.equal(calls, 1);
    assert.equal(get('stockTab').style.display, '');
});
