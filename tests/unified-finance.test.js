'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readReceivedMoney } = require('../services/financeReceivedMoney');
const { businessBookingSql, businessBookingIdSql } = require('../services/financeQaReadScope');
const { requireBusinessScope, pushBusinessScopeCondition } = require('../services/businessContext');

// Execute only the relevant route and renderer. Never start the application or its workers.
function section(file, begin, end) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const start = source.indexOf(begin);
    const stop = source.indexOf(end, start);
    assert.ok(start >= 0 && stop > start, file + ' ' + begin);
    return source.slice(start, stop);
}
const center = section('routes/center.js', 'function formatDateISO(', 'function sendAdmissionTicketError(')
    + section('routes/center.js', "router.get('/reconciliation'", '// ROOM AND ANIMATOR LOAD');
const renderer = section('js/center-page.js', 'function formatPrice(', 'function formatCatalogPrice(')
    + section('js/center-page.js', 'function renderReconciliation(', '// RENDER: EVENT TIMELINE');
const from = '2026-12-01', to = '2026-12-26';
const dar = { mode: 'single', activeContext: 'dar', selectedContexts: ['dar'] };

function render(data) {
    const target = {};
    const ctx = vm.createContext({ document: { getElementById: () => target },
        canViewCenterRevenue: true, centerCount: n => String(n) });
    vm.runInContext(renderer, ctx);
    ctx.renderReconciliation(data);
    return target.textContent || target.innerHTML;
}

async function reconcile({ scope = dar, visibility = 'TRUE', movements = [], value = 1000, fail } = {}) {
    const queries = {};
    const pool = { async query(sql, params) {
        const kind = sql.includes(') received') ? 'receipts' : sql.includes('AS total_expense') ? 'expenses' : 'bookings';
        queries[kind] = { sql, params: Array.from(params) };
        if (kind === fail) throw new Error('offline');
        if (kind === 'receipts') return { rows: movements };
        if (kind === 'expenses') return { rows: [{ total_expense: '125.25', expense_count: 1 }] };
        return { rows: [{ confirmed_revenue: value, confirmed: 1, total_bookings: 1 }] };
    } };
    let handler, data, status = 200;
    vm.runInNewContext(center, {
        router: { get: (_, guard, fn) => { handler = fn; } }, requireCenterRevenue() {},
        getKyivNow: () => new Date(to), resolveBusinessScope: () => scope,
        getVisibleBookingScope: () => ({ condition: visibility, sql: '' }),
        requireBusinessScope, pushBusinessScopeCondition, readReceivedMoney,
        businessBookingSql, businessBookingIdSql, pool, log: { error() {} }
    });
    await handler({ query: { from, to }, user: {} }, {
        status(code) { status = code; return this; }, json(body) { data = body; }
    });
    return { status, data, queries };
}

const movement = (kind, amount) => ({ date: to, method: 'cash', count: 1, kind, amount_minor: String(amount) });

test('a confirmed price alone is not a receipt and a partial payment never closes the gap', async () => {
    const unpaid = await reconcile();
    assert.equal(unpaid.status, 200);
    assert.equal(unpaid.data.reconciliation.payments.total_income, 0);
    assert.equal(unpaid.data.reconciliation.gap, 1000);
    assert.match(unpaid.queries.receipts.sql, /NOT \(ft\.booking_id IS NOT NULL/);
    assert.match(unpaid.queries.receipts.sql, /ft\.type = 'payment'/);
    assert.match(unpaid.queries.receipts.sql, /FROM payment_refunds r/);
    const { data } = await reconcile({ movements: [movement('booking_payment', 30000)] });
    assert.equal(data.reconciliation.payments.total_income, 300);
    assert.equal(data.reconciliation.gap, 700);
    assert.equal(data.reconciliation.gapPercent, 70);
    assert.match(render(data), /Вартість бронювань вища/);
    assert.doesNotMatch(render(data), /Збігається/);
});

test('the center uses net kopecks, omits refunds from receipt count and renders small differences', async () => {
    const { data } = await reconcile({ movements: [
        movement('deposit', 30000), movement('register', 72000), movement('refund', -2001)
    ] });
    const { payments, gap } = data.reconciliation;
    assert.equal(payments.total_income, 999.99);
    assert.equal(payments.income_count, 2);
    assert.equal(payments.total_expense, 125.25);
    assert.equal(gap, 0.01);
    assert.doesNotMatch(render(data), /recon-gap-bar ok|Збігається/);
    const prepayment = await reconcile({ value: 0, movements: [movement('deposit', 30000)] });
    assert.match(render(prepayment.data), /Надходження вищі/);
    assert.doesNotMatch(render(prepayment.data), /0%|NaN|Infinity/);
    const settled = await reconcile({ movements: [movement('booking_payment', 100000)] });
    assert.match(render(settled.data), /Збігається/);
});

test('all three reconciliation sources share the selected businesses, date window and QA exclusions', async () => {
    for (const scope of [dar, { mode: 'multi', selectedContexts: ['dar', 'event_genix'] }]) {
        const { queries, status } = await reconcile({ scope });
        assert.equal(status, 200);
        for (const key of ['bookings', 'expenses', 'receipts']) {
            const { sql, params } = queries[key];
            const contexts = key === 'receipts' || scope.mode === 'multi' ? scope.selectedContexts : 'dar';
            assert.deepEqual(params, [from, to, contexts]);
            assert.match(sql, /trusted_qa_run_entities/);
            assert.match(sql, /business_context/);
            assert.match(sql, Array.isArray(contexts) ? /ANY\(\$3::text\[\]\)/ : /= \$3/);
        }
        assert.match(queries.bookings.sql, /b\.linked_to IS NULL/);
        assert.match(queries.expenses.sql, /ft\.type = 'expense'/);
        assert.match(queries.receipts.sql, /expected_is_test/);
    }
});

test('restricted visibility or invalid scope cannot yield global financial totals', async () => {
    const restricted = await reconcile({ visibility: 'b.line_id = $3' });
    assert.equal(restricted.data.available, false);
    assert.equal(restricted.data.reconciliation, undefined);
    assert.match(render(restricted.data), /доступу до всіх бронювань/);
    assert.deepEqual(restricted.queries, {});
    const denied = await reconcile({ scope: { ...dar, invalid: true } });
    assert.equal(denied.status, 403);
    assert.deepEqual(denied.queries, {});
});

test('no reconciliation query failure is converted to a successful zero', async () => {
    for (const fail of ['bookings', 'receipts', 'expenses']) {
        const { status, data } = await reconcile({ fail });
        assert.equal(status, 500);
        assert.equal(data.success, false);
        assert.equal(data.reconciliation, undefined);
    }
});

test('linked host occupancy is excluded from board, profile, bot and scheduled report aggregates', () => {
    const board = section('routes/board.js', "router.get('/stats'", "router.get('/notes'");
    const profile = section('routes/auth.js', '// 8: Bookings created', '// 10: Certificates issued');
    const bot = section('services/bot.js', 'async function handleStats(', '// v10.0: /tasks');
    const report = section('services/scheduler.js', 'async function checkAutoReport()', 'async function checkHotLeads()');
    for (const [name, source, expected] of [['board', board, 2], ['profile', profile, 2],
        ['bot', bot, 1], ['daily report', report, 2]]) {
        const aggregates = source.split(/FROM bookings\b/i).slice(1);
        assert.equal(aggregates.length, expected, name);
        for (const fragment of aggregates) {
            const where = fragment.split('`')[0];
            assert.match(where, /linked_to IS NULL/i, name);
            if (name !== 'profile') assert.match(where, /status != 'cancelled'/i, name);
        }
    }
});

test('board counts a two-host booking once and fetches its value only with revenue access', async () => {
    const board = section('routes/board.js', "router.get('/stats'", "router.get('/notes'");
    const bookings = [
        { price: 2700, status: 'confirmed' },
        { price: 700, status: 'confirmed', linked_to: 'parent' },
        { price: 800, status: 'cancelled' }
    ];
    let handler, payload, revenueReads = 0;
    const pool = { async query(sql, params) {
        if (!sql.includes('FROM bookings b')) return { rows: [{}] };
        assert.deepEqual(Array.from(params), [to, 'dar']);
        assert.match(sql, /business_context/);
        assert.match(sql, /trusted_qa_run_entities/);
        const included = bookings.filter(b =>
            !(b.linked_to && sql.includes('b.linked_to IS NULL')) &&
            !(b.status === 'cancelled' && sql.includes("b.status != 'cancelled'")));
        if (sql.includes('SUM(b.price)')) {
            revenueReads++;
            return { rows: [{ revenue: included.reduce((sum, b) => sum + b.price, 0) }] };
        }
        return { rows: [{ total: included.length, confirmed: included.filter(b => b.status === 'confirmed').length }] };
    } };
    vm.runInNewContext(board, {
        notRoundTestSql: require('../services/locationRoundTestMode').notRoundTestSql,
        router: { get: (_, fn) => { handler = fn; } }, pool,
        getKyivDateStr: () => to, getKyivDate: () => new Date(to), resolveBusinessScope: () => dar,
        requireBusinessScope, pushBusinessScopeCondition, businessBookingSql,
        getVisibleBookingScope: () => ({ sql: '' }), canUseAction: (user, action) => user.allow === action,
        log: { error: (_, err) => { throw err; } }
    });
    const res = { json(body) { payload = body; } };
    await handler({ user: { allow: 'view_revenue' } }, res);
    assert.equal(payload.bookings, 1);
    assert.equal(payload.confirmed, 1);
    assert.equal(payload.revenue, 2700);
    assert.equal(revenueReads, 1);
    await handler({ user: {} }, res);
    assert.equal(payload.bookings, 1);
    assert.equal(Object.hasOwn(payload, 'revenue'), false);
    assert.equal(revenueReads, 1);
});
