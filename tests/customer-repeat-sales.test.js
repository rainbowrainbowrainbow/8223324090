'use strict';

// Clients audit C-13: «Повторні продажі» replaces the RFM tab.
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
    const q = repeatSales.buildRepeatSalesQueries({ segment: 'regular', page: '3', bookingAggSql: agg.sql, contextSql, params });
    assert.deepEqual(params, before, 'caller params are not mutated');
    assert.equal(q.segment, 'regular');
    assert.equal(q.page, 3);
    assert.deepEqual(q.params, [...before, 50, 100]);
    assert.ok(q.sql.includes('LIMIT $' + (before.length + 1) + ' OFFSET $' + (before.length + 2)));
    assert.match(q.sql, /COUNT\(\*\) FILTER \(WHERE .*>= 1.*\) AS lapsed/s);
    assert.match(q.sql, /AS regular/);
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
        pastBookings: 3, lastVisit: '2026-01-10', nextBookingDate: null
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
                return { rows: [{ lapsed: '120', regular: '8', id: 11, name: 'Fixture', phone: '+380500000003', business_context: 'dar', past_parties: '2', last_party: '2026-02-01' }] };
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
