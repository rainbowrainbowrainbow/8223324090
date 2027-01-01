'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// Invoke real route functions in isolation. No listening sockets, DB or real auth/session.
function fixture(name, query) {
    const scope = { mode: 'single', activeContext: 'site-a', selectedContexts: ['site-a'] };
    const bind = (params, _, alias) => alias + '.business_context = $' + params.push('site-a');
    const noop = () => {};
    const deps = {
        express: require('express'), exceljs: require('exceljs'),
        '../utils/financeAmounts': require('../utils/financeAmounts'),
        '../db': { pool: { query } },
        '../utils/logger': { createLogger: () => ({ warn: noop, error: noop, info: noop }) },
        '../middleware/auth': { requireAction: () => noop, requirePageCapability: () => noop },
        '../middleware/accountant-page-read': { allowAccountantPageRead: () => noop },
        '../services/bookingVisibility': { getVisibleBookingScope: () => ({ condition: 'TRUE' }) },
        '../services/financeQaReadScope': { businessBookingSql: () => 'TRUE' },
        '../services/financeReceivedMoney': {}, '../services/leadStageTransition': {},
        '../services/analyticsCache': { analyticsCache: new Map() },
        '../services/businessContext': { DEFAULT_BUSINESS_CONTEXT: 'site-a', businessContextFromRequest: () => 'site-a',
            normalizeBusinessContext: x => x, resolveBusinessScope: () => scope, requireBusinessScope: () => true,
            pushBusinessScopeCondition: bind, pushBusinessContextCondition: bind }
    };
    const module = { exports: {} };
    vm.runInNewContext(read('routes/' + name + '.js'), { module, setImmediate, Buffer,
        require: id => { assert.ok(Object.hasOwn(deps, id), id); return deps[id]; } });
    return async (method, route, data = {}) => {
        const layer = module.exports.stack.find(x => x.route?.path === route && x.route.methods[method]);
        const chunks = [];
        const res = Object.assign(new (require('node:stream').PassThrough)(), { statusCode: 200, status(n) { this.statusCode = n; return this; },
            setHeader: noop, json(value) { this.body = value; }, send(value) { this.body = value; } });
        res.on('data', chunk => chunks.push(chunk));
        await layer.route.stack.at(-1).handle({ params: { id: 42 }, body: data, query: data, user: { id: 1 } }, res);
        await new Promise(resolve => setImmediate(resolve));
        if (chunks.length) res.body = Buffer.concat(chunks);
        return res;
    };
}

test('one sales selection drives heading, totals, rows, CSV and XLSX query across program and site changes', async t => {
    const modal = read('index.html').split('<div id="productSalesModal"')[1].split('</section>')[0];
    const { window } = new JSDOM('<div id="productSalesModal"' + modal + '<table><tbody id="productSalesDetailsBody"></tbody></table></div>',
        { runScripts: 'outside-only' });
    t.after(() => window.close());
    const el = id => window.document.getElementById(id);
    const app = read('js/app.js');
    const data = { businessScope: { activeContext: 'site-a' }, period: { month: '2099-01' },
        summary: ['A', 'B'].map((programKey, i) => ({ programKey, name: programKey, count: 1,
            revenue: 100 * (i + 1), avgPrice: 100 * (i + 1) })),
        details: [{ programKey: 'A', name: 'A', price: 100 }, { programKey: 'B', name: 'B', price: 200 }] };
    const calls = [];
    let release;
    const files = [];
    Object.assign(window, { canAccess: () => true, getAuthHeaders: () => ({ 'X-Business-Context': 'site-a' }),
        CrmBusinessContext: { scope: () => data.businessScope }, handleAuthError: () => false,
        showNotification() {}, escapeHtml: String, finishBlobDownload: blob => files.push(blob),
        fetch: async (url, options) => {
            calls.push({ url: new URL(url, 'https://example.invalid'), options });
            return { ok: true, headers: { get: () => null }, blob: async () => 'synthetic',
                json: async () => url.includes('2099-02') ? new Promise(resolve => { release = resolve; })
                    : url.includes('2099-03') ? { ...data, period: { month: '2099-03' }, summary: [], details: [] } : data };
        } });
    window.eval(app.slice(app.indexOf('const ProductSalesState'), app.indexOf('};', app.indexOf('const ProductSalesState')) + 2)
        + '\n' + app.slice(app.indexOf('function getProductSalesMonthValue'), app.indexOf('function resolveTimelineBootHandler'))
        + '\nwindow.sales = {initProductSalesListeners, loadProductSalesReport, downloadProductSalesExport};');
    el('productSalesMonth').value = '2099-01';
    el('productSalesCategory').value = 'quest';
    window.sales.initProductSalesListeners();
    await window.sales.loadProductSalesReport();
    const pick = value => {
        el('productSalesProgram').value = value;
        el('productSalesProgram').dispatchEvent(new window.Event('change'));
    };
    for (const [key, amount] of [['A', 100], ['B', 200], ['', 300]]) {
        pick(key);
        assert.match(el('productSalesScope').textContent, /2099-01.*site-a.*Квести/);
        assert.ok(el('productSalesScope').textContent.endsWith(key || 'Усі програми'));
        assert.equal(el('productSalesStats').querySelectorAll('strong')[1].textContent, amount + ' ₴');
        for (const id of ['productSalesSummaryBody', 'productSalesDetailsBody']) {
            assert.equal(el(id).rows.length, key ? 1 : 2);
        }
        for (const format of ['csv', 'xlsx']) {
            await window.sales.downloadProductSalesExport(format);
            const last = calls.at(-1);
            assert.equal(last.options.headers['X-Business-Context'], 'site-a');
            assert.deepEqual(Object.fromEntries(last.url.searchParams), { month: '2099-01', category: 'quest',
                ...(key ? { programId: key } : {}), format });
        }
    }
    assert.equal(files.length, 6);
    el('productSalesMonth').value = '2099-02';
    const slow = window.sales.loadProductSalesReport();
    await new Promise(resolve => setImmediate(resolve));
    el('productSalesMonth').value = '2099-03';
    await window.sales.loadProductSalesReport();
    release(data);
    await slow;
    assert.equal(el('productSalesDetailsBody').rows.length, 0);
    assert.equal(el('productSalesStats').querySelectorAll('strong')[1].textContent, '0 ₴');
    window.dispatchEvent(new window.Event('timeline:business-context-changed'));
    assert.equal(el('productSalesStats').textContent, '');
    assert.equal(el('productSalesCsvBtn').disabled, true);
});

test('product CSV uses the same scope and program selection as the JSON rows, including empty data', async () => {
    const calls = [];
    const call = fixture('analytics', async (sql, params) => {
        calls.push([sql, Array.from(params)]);
        const key = params.at(-1);
        const rows = key === 'A' ? [{ id: 'demo', name: 'Only A', program_key: key, price: 100,
            count: 1, revenue: 100, avg_price: 100, date: '2099-01-03' }] : [];
        return { rows };
    });
    for (const programId of ['A', 'empty', 'custom:' + 'x'.repeat(135)]) {
        const filter = { month: '2099-01', category: 'quest', programId };
        const json = await call('get', '/product-sales', filter);
        const csv = await call('get', '/product-sales/export', { ...filter, format: 'csv' });
        assert.equal(csv.statusCode, 200);
        assert.equal(csv.body.split('\n').length, json.body.details.length + 1);
        if (programId === 'A') {
            assert.equal(json.body.totals.revenue, 100);
            assert.match(csv.body, /"Only A".*"100"/);
        } else assert.equal(json.body.totals.revenue, 0);
        for (const [sql, params] of calls.splice(0)) {
            assert.deepEqual(params, ['2099-01-01', '2099-01-31', 'site-a', 'quest', programId]);
            assert.match(sql, /b.status = 'confirmed'.*b.business_context = \$3.*END = \$4.*END = \$5/s);
        }
    }
});


function sale(id, programId, name, price) {
    return { id, program_id: programId, program_key: programId || 'custom:Q', name, code: 'Q',
        date: '2099-01-03', count: 1, price, revenue: price, avg_price: price };
}

const renamed = [sale('s1', 'A', 'First', 60), sale('s2', 'A', 'Renamed', 40)];
const homonym = sale('s3', 'B', 'Renamed', 25);
const legacy = sale('s4', null, 'Renamed', 15);
const keyOnly = renamed.map(({ program_id, ...row }) => row);

for (const [scenario, rows, filter, expectedIds, programs] of [
    ['rename', [...renamed, homonym, legacy], 'A', ['s1', 's2'], 1],
    ['key-only projection', keyOnly, '', ['s1', 's2'], 1],
    ['same name and code, distinct IDs', [...renamed, homonym], '', ['s1', 's2', 's3'], 2],
    ['select homonym', [...renamed, homonym], 'B', ['s3'], 1],
    ['legacy unknown', [...renamed, legacy], 'custom:Q', ['s4'], null],
    ['legacy key without ID field', [{ ...legacy, program_id: undefined }], '', ['s4'], null],
    ['blank ID', [{ ...legacy, program_id: ' ' }], '', ['s4'], null],
    ['mixed unknown', [...renamed, homonym, legacy], '', ['s1', 's2', 's3', 's4'], null],
    ['empty', renamed, 'missing', [], 0]
]) {
    test('program identity in API, UI, CSV and XLSX: ' + scenario, async t => {
        const call = fixture('analytics', async (sql, args) => {
            assert.deepEqual(Array.from(args), ['2099-01-01', '2099-01-31', 'site-a', 'quest',
                ...(filter ? [filter] : [])]);
            if (filter) assert.match(sql, /END = \$5/);
            return { rows: rows.filter(row => !args[4] || row.program_key === args[4]) };
        });
        const query = { month: '2099-01', category: 'quest', programId: filter };
        const data = (await call('get', '/product-sales', query)).body;
        const expected = rows.filter(row => expectedIds.includes(row.id));
        const total = expected.reduce((n, row) => n + row.price, 0);
        const details = expected.map(row => [row.name, row.price, row.id]);
        assert.equal(data.totals.programCount, programs);
        assert.equal(data.totals.count, expected.length);
        assert.equal(data.totals.revenue, total);
        assert.deepEqual(Array.from(data.details, row => [row.name, row.price, row.id]), details);

        const { window } = new JSDOM('<select id="productSalesProgram"></select><div id="productSalesStats"></div>'
            + '<table><tbody id="productSalesSummaryBody"></tbody><tbody id="productSalesDetailsBody"></tbody></table>',
            { runScripts: 'outside-only' });
        t.after(() => window.close());
        window.escapeHtml = String;
        const app = read('js/app.js');
        window.eval(app.slice(app.indexOf('const ProductSalesState'), app.indexOf('};', app.indexOf('const ProductSalesState')) + 2)
            + '\n' + app.slice(app.indexOf('function getProductSalesMonthValue'), app.indexOf('function resolveTimelineBootHandler'))
            + '\nwindow.showSales = (data, key) => { syncProductSalesProgramOptions(data.summary, key); renderProductSalesReport(data); };');
        window.showSales(data, filter);
        const options = Array.from(window.document.querySelectorAll('option')).slice(1);
        assert.deepEqual(options.map(o => o.value), [...new Set(expected.map(row => row.program_key))]);
        const label = key => options.find(o => o.value === key)?.textContent;
        if (label('A')) assert.match(label('A'), /First.*Renamed/);
        if (label('A') && label('B')) {
            assert.match(label('A'), /\[A\]/);
            assert.match(label('B'), /\[B\]/);
            const selected = window.document.querySelector('select');
            selected.value = 'A';
            window.showSales(data, 'A');
            assert.equal(window.document.querySelectorAll('strong')[2].textContent, '1');
            assert.equal(window.document.querySelectorAll('#productSalesDetailsBody tr').length, 2);
            selected.value = '';
            window.showSales(data, '');
        }
        if (programs === null) assert.match(label('custom:Q'), /без ID/);
        const stats = window.document.querySelectorAll('#productSalesStats strong');
        assert.equal(stats[1].textContent, total + ' ₴');
        assert.equal(stats[2].textContent, programs === null ? 'Невідомо (без ID)' : String(programs));
        assert.equal(window.document.querySelectorAll('#productSalesDetailsBody tr').length, expected.length);

        const download = async format => (await call('get', '/product-sales/export', { ...query, format })).body;
        const csv = await download('csv');
        assert.deepEqual(csv.split('\n').slice(1).map(line => {
            const cols = line.slice(1, -1).split('";"');
            return [cols[2], Number(cols[8]), cols[9]];
        }), details);
        const workbook = new (require('exceljs').Workbook)();
        await workbook.xlsx.load(await download('xlsx'));
        const sheet = name => workbook.getWorksheet(name).getSheetValues().slice(2);
        assert.deepEqual(sheet('Виписка').map(r => [r[3], r[9], r[10]]), details);
        assert.deepEqual(sheet('Підсумок').map(r => [r[1], r[4], r[5]]),
            expected.map(row => [row.name, 1, row.price]));
    });
}
