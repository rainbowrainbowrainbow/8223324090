'use strict';

// Clients audit C-13: «Повторні продажі» replaces the RFM tab.
require('./helpers/forbid-real-db');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const metrics = require('../services/customerBookingMetrics');
const repeatSales = require('../services/customerRepeatSales');
const businessContext = require('../services/businessContext');

test('segments and pages normalize to safe values', () => {
    assert.equal(repeatSales.normalizeRepeatSalesSegment('REGULAR'), 'regular');
    assert.equal(repeatSales.normalizeRepeatSalesSegment('champions'), 'lapsed');
    assert.equal(repeatSales.normalizeRepeatSalesSegment(undefined), 'lapsed');
    assert.equal(repeatSales.normalizeRepeatSalesPage('3'), 3);
    assert.equal(repeatSales.normalizeRepeatSalesPage('-1'), 1);
    assert.equal(repeatSales.normalizeRepeatSalesPage('1; DROP TABLE customers'), 1);
    assert.equal(repeatSales.normalizeRepeatSalesPage('99999'), 1);
});

test('lapsed means a past party over six months ago and nothing booked ahead', () => {
    const sql = repeatSales.repeatSalesSegmentConditionSql('lapsed');
    assert.match(sql, /COALESCE\(b_agg\.rfm_frequency, 0\) >= 1/);
    assert.match(sql, /b_agg\.rfm_last_visit < \(b_agg\.metrics_as_of - INTERVAL '6 months'\)::date/);
    assert.match(sql, /b_agg\.next_booking_date IS NULL/);
});

test('regular means two or more past parties with the last one inside six months', () => {
    const sql = repeatSales.repeatSalesSegmentConditionSql('regular');
    assert.match(sql, /COALESCE\(b_agg\.rfm_frequency, 0\) >= 2/);
    assert.match(sql, /b_agg\.rfm_last_visit >= \(b_agg\.metrics_as_of - INTERVAL '6 months'\)::date/);
    assert.doesNotMatch(sql, /next_booking_date/);
});

test('queries keep caller parameters, page with bound LIMIT/OFFSET and never read money', () => {
    const params = [];
    const agg = metrics.buildScopedBookingAggregateSql({ role: 'creator' }, params, 'b', 'dar', { asOf: '2026-12-11', repeatSalesOnly: true });
    const contextSql = businessContext.pushBusinessContextCondition(params, 'dar', 'c');
    const before = [...params];
    const q = repeatSales.buildRepeatSalesQueries({ businessContext: 'dar', segment: 'regular', page: '3', bookingAggSql: agg.sql, contextSql, params });
    assert.deepEqual(params, before, 'caller params are not mutated');
    assert.equal(q.segment, 'regular');
    assert.equal(q.page, 3);
    assert.deepEqual(q.params, [...before, 'dar', 50, 100]);
    assert.ok(q.sql.includes('LIMIT $' + (before.length + 2) + ' OFFSET $' + (before.length + 3)));
    assert.match(q.sql, /COUNT\(\*\) FILTER \(WHERE .*>= 1.*\) AS lapsed/s);
    assert.match(q.sql, /AS regular/);
    const { neverCallCustomerIdsSql } = require('../services/customerFamily');
    assert.ok(q.sql.includes(neverCallCustomerIdsSql('$' + (before.length + 1))));
    assert.match(q.sql, /blocked\.id IS NOT NULL AS never_call/);
    assert.match(q.sql, /blocked ON blocked\.id = c\.id/);
    assert.doesNotMatch(q.sql, /price|spent|monetary/i);
    assert.equal(q.sql.match(/FROM bookings/g).length, 1);
    assert.match(q.sql, /JOIN \(/, 'customers without bookings never enter either group');
    assert.match(q.sql, /AS MATERIALIZED/);
});

test('rows map to the list shape without money fields', () => {
    const row = repeatSales.mapRepeatSalesRow({
        id: '7', name: 'Fixture', phone: '+380500000001', instagram: null, business_context: 'dar',
        past_parties: '3', last_party: '2026-01-10', next_booking_date: null, booking_spent: '9000'
    });
    assert.deepEqual(row, {
        id: 7, name: 'Fixture', phone: '+380500000001', instagram: null, businessContext: 'dar',
        neverCall: null, pastBookings: 3, lastVisit: '2026-01-10', nextBookingDate: null
    });
    assert.deepEqual(repeatSales.mapRepeatSalesCounts({ lapsed: '4', regular: null }), { lapsed: 4, regular: 0 });
});

function routeHarness({ empty = false, omniFails = false } = {}) {
    const source = fs.readFileSync(path.join(__dirname, '../routes/customers.js'), 'utf8');
    const start = source.indexOf("router.get('/repeat-sales'");
    const end = source.indexOf("router.get('/segments'", start);
    assert.ok(start >= 0 && end > start, 'repeat sales route exists');
    const handlers = new Map();
    const calls = [];
    const warnings = [];
    const context = vm.createContext({
        ...repeatSales,
        scopedBookingAggregateSql: (user, params, alias, ctx, options) => metrics.buildScopedBookingAggregateSql(user, params, alias, ctx, { ...options, asOf: '2026-12-11' }),
        ensureBusinessContext: req => req.query.businessContext || 'event_genix',
        customerContextCondition: (params, ctx, alias) => businessContext.pushBusinessContextCondition(params, ctx, alias),
        activeCustomerContextCondition: (params, ctx, alias) => `(${businessContext.pushBusinessContextCondition(params, ctx, alias)} AND ${alias}.archived_at IS NULL)`,
        getCustomerOmniSummaries: async rows => {
            if (omniFails) throw new Error('Omni unavailable');
            return new Map(rows.map(row => [Number(row.id), { conversations: [], links: { omniExact: `/omni?conversation=c-${row.id}` } }]));
        },
        pool: {
            query: async (sql, params) => {
                calls.push({ sql: String(sql), params });
                assert.match(String(sql).trim(), /^WITH\b/);
                assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE|price)\b/i);
                if (empty) return { rows: [{ lapsed: '120', regular: '8', id: null }] };
                return { rows: [{ lapsed: '120', regular: '8', id: 11, name: 'Fixture', phone: '+380500000003', business_context: 'dar', never_call: true, past_parties: '2', last_party: '2026-02-01' }] };
            }
        },
        router: { get: (route, ...callbacks) => handlers.set(route, callbacks.at(-1)) },
        log: { error() {}, warn: (...args) => warnings.push(args) }
    });
    vm.runInContext(source.slice(start, end), context);
    async function request(query = {}) {
        let status = 200;
        let body;
        const res = { status(code) { status = code; return this; }, json(value) { body = JSON.parse(JSON.stringify(value)); return this; } };
        await handlers.get('/repeat-sales')({ query, user: { id: 1, role: 'creator' }, method: 'GET' }, res);
        return { status, body };
    }
    return { request, calls, warnings };
}

test('route returns both counts, the chosen page and Omni links in the selected business', async () => {
    const h = routeHarness();
    const { status, body } = await h.request({ businessContext: 'dar', segment: 'lapsed', page: '2' });
    assert.equal(status, 200);
    assert.deepEqual(body.counts, { lapsed: 120, regular: 8 });
    assert.equal(body.segment, 'lapsed');
    assert.equal(body.total, 120);
    assert.equal(body.page, 2);
    assert.equal(body.pages, 3);
    assert.equal(body.customers[0].neverCall, true);
    assert.equal(body.customers[0].omniNavigation.links.omniExact, '/omni?conversation=c-11');
    assert.equal(h.calls.length, 1);
    assert.ok(h.calls.every(call => call.params.includes('dar')));
    assert.deepEqual(h.calls[0].params.slice(-2), [50, 50]);
});

test('route still answers when Omni lookup fails', async () => {
    const h = routeHarness({ omniFails: true });
    const { status, body } = await h.request({ segment: 'regular' });
    assert.equal(status, 200);
    assert.equal(body.segment, 'regular');
    assert.deepEqual(body.customers[0].omniNavigation.links, {});
    assert.equal(h.warnings.length, 1);
    assert.doesNotMatch(JSON.stringify(h.warnings), /Fixture|\+380/, 'warnings carry no customer data');
});

test('out-of-range page retains counts without inventing an empty customer', async () => {
    const h = routeHarness({ empty: true });
    const { status, body } = await h.request({ segment: 'regular', page: '99' });
    assert.equal(status, 200);
    assert.deepEqual(body.customers, []);
    assert.equal(body.total, 8);
    assert.equal(h.calls.length, 1);
});

test('both repeat lists honor a family refusal, allow again after refresh, and keep service and Omni links', t => {
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<section id="tabRepeat"></section>', { runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const ctx = dom.getInternalVMContext();
    const read = file => fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8');
    const source = read('customers-page.js');
    const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
    Object.assign(ctx, {
        CrmState: {}, escapeHtml: String, formatDateOnly: String, customerContextualizeHref: href => href
    });
    vm.runInContext(read('phone-normalize.js'), ctx);
    vm.runInContext([
        part('const REPEAT_SALES_SEGMENTS', 'const BIRTHDAY_MONTH_TITLES'),
        part('function customerPhoneInfo(', 'function customerDialHref('),
        part('function customerDialablePhone(', 'const CUSTOMER_CHANNEL_META'),
        part('function repeatSalesOmniHref(', 'async function loadRepeatSales(')
    ].join('\n'), ctx);
    const phone = '+380000000001';
    for (const segment of ['lapsed', 'regular']) {
        ctx.CrmState.repeatSalesSegment = segment;
        for (const flag of [true, null, false]) {
            const row = repeatSales.mapRepeatSalesRow({ id: 42, name: 'QA', business_context: 'event_genix', phone, never_call: flag });
            row.omniNavigation = { links: { omniExact: '/omni?conversation=42' } };
            ctx.CrmState.repeatSales = { counts: {}, customers: [row] };
            ctx.renderRepeatSales();
            const table = ctx.document.querySelector('tbody');
            assert.equal(Boolean(table.querySelector('a[href^="tel:"]')), flag === false);
            assert.ok(table.querySelector('a[href^="/omni"]'));
            assert.ok(table.querySelector('[data-repeat-open="42"]'));
            if (flag === true) assert.match(table.textContent, /Не дзвонити.*родина/);
            if (flag === null) assert.match(table.textContent, /не перевірено/);
            assert.match(ctx.renderCustomerPhoneLink(phone), /href="tel:/, 'ordinary service contact remains available');
        }
    }
});

test('family refusal keys from the same scoped lookup cover archived cards, re-allow and the shared-phone exception', async () => {
    const { familyCallOptOutsSql, neverCallCustomerIdsSql } = require('../services/customerFamily');
    const { loadFamilies } = require('../services/birthdayCalls');
    const lookup = familyCallOptOutsSql('$1');
    assert.match(lookup, /o\.business_context = \$1/);
    assert.match(lookup, /c\.business_context, 'event_genix'\) = \$1/);
    assert.doesNotMatch(lookup, /archived_at IS NULL/);
    const ids = neverCallCustomerIdsSql('$1');
    assert.ok(ids.includes(lookup));
    assert.match(ids, /FILTER \(WHERE archived_at IS NULL\) OVER \(PARTITION BY family_phone\) <= 3/);
    // Fake query results at the SQL boundary. PostgreSQL tests exercise the actual grouping.
    let refusals = [{ customer_id: 9, family: 'family-A' }, { customer_id: 3, family: 'common-phone' }];
    const db = { async query(sql, params) {
        assert.equal(params[0], 'event_genix');
        assert.doesNotMatch(sql, /\b(INSERT|UPDATE|DELETE)\b/i);
        if (sql === lookup) return { rows: refusals };
        if (sql.includes('kids AS MATERIALIZED')) return { rows: [
            { customer_id: 1, family: 'family-A' }, { customer_id: 2, family: 'family-A' },
            { customer_id: 3, family: 'card:3' }, { customer_id: 4, family: 'card:4' }
        ] };
        return { rows: [] };
    } };
    const status = async () => (await loadFamilies(db, { today: '2026-12-29', leadDays: 30 }))
        .map(f => [f.customerIds, f.neverCall]);
    assert.deepEqual(await status(), [[[1, 2], true], [[3], true], [[4], false]]);
    refusals = refusals.filter(row => row.customer_id !== 9);
    assert.deepEqual(await status(), [[[1, 2], false], [[3], true], [[4], false]]);
});
