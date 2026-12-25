'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { test } = require('node:test');
const express = require('express');

const filename = path.join(__dirname, '../routes/finance.js');
const source = fs.readFileSync(filename, 'utf8');
const USER = { id: 1, username: 'finance_fixture', role: 'creator', business_contexts: ['event_genix'], default_business_context: 'event_genix' };

// The real router over a scripted database: `answer(sql, params)` returns rows, or undefined for none.
async function withFinance(answer, run) {
    const queries = [];
    const query = async (sql, params = []) => {
        queries.push({ sql, params });
        const rows = answer(sql, params) || [];
        return { rows, rowCount: rows.length };
    };
    const pool = { query, connect: async () => ({ query, release() {} }) };
    const realRequire = createRequire(filename);
    const module = { exports: {} };
    vm.runInNewContext(source, { module, exports: module.exports,
        require(id) {
            if (id === '../db') return { pool };
            if (id === '../services/eventBus') return { publish: async () => {} };
            if (id === '../services/payroll') return { getSalaryReport: async () => { throw new Error('Payroll not under test'); } };
            return realRequire(id);
        }, console, process, Buffer, Date, setTimeout, clearTimeout }, { filename });
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.user = USER; next(); });
    app.use('/api/finance', module.exports);
    const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const request = async (method, route, body) => {
        const response = await fetch(`http://127.0.0.1:${server.address().port}/api/finance${route}`, {
            method, headers: { 'Content-Type': 'application/json', Connection: 'close', 'X-Business-Context': 'event_genix' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const text = await response.text();
        let json = null;
        try { json = JSON.parse(text); } catch { /* a CSV file */ }
        return { status: response.status, body: json, text };
    };
    try { await run(request, queries); }
    finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
const wrote = (queries, table) => queries.filter(item => new RegExp(`(INSERT INTO|UPDATE|DELETE FROM) ${table}`).test(item.sql));

test('a shift is opened and closed only with a clearly entered amount', async () => {
    await withFinance(() => [], async (request, queries) => {
        for (const value of [undefined, '', ' ', 'abc', -5, 10.5, '1e3', null]) {
            for (const [route, field] of [['/shift/open', 'openingCash'], ['/shift/close', 'closingCash']]) {
                const result = await request('POST', route, { [field]: value });
                assert.equal(result.status, 400, `${route} ${value}`);
                assert.match(result.body.error, /введіть 0/);
            }
        }
        assert.equal(wrote(queries, 'cash_register_shifts').length, 0);
    });
});

test('closing a shift compares the drawer with cash taken during it; a second close writes nothing new', async () => {
    let open = true;
    await withFinance(sql => {
        if (/^\s*SELECT \* FROM cash_register_shifts/.test(sql)) return [{ id: 7, opening_cash: 1000, opened_at: '2026-12-24T07:00:00Z' }];
        if (/WITH shift AS/.test(sql)) return [{ income_minor: '250000', expense_minor: '30000' }];
        if (/UPDATE cash_register_shifts/.test(sql)) return open ? [{ id: 7 }] : [];
    }, async (request, queries) => {
        const result = await request('POST', '/shift/close', { closingCash: 3100 });
        assert.equal(result.status, 200, result.text);
        assert.deepEqual(result.body.summary, {
            openingCash: 1000, cashIncome: 2500, cashExpense: 300, expectedCash: 3200, closingCash: 3100, difference: -100
        });
        assert.match(wrote(queries, 'cash_register_shifts')[0].sql, /AND status = 'open'/);
        open = false;
        assert.equal((await request('POST', '/shift/close', { closingCash: 3100 })).status, 409);
    });
});

const ROW = { id: 5, type: 'expense', category_id: 3, amount: 200, description: 'Фарба', date: '2026-12-10', payment_method: 'cash', booking_id: null };

test('editing really clears the category, description and method, and keeps what was not sent', async () => {
    const answer = sql => {
        if (/SELECT \* FROM finance_transactions/.test(sql)) return [ROW];
    };
    await withFinance(answer, async (request, queries) => {
        const cleared = await request('PUT', '/transactions/5', { type: 'expense', amount: 200, categoryId: null, description: '', paymentMethod: '' });
        assert.equal(cleared.status, 200, cleared.text);
        const [update] = wrote(queries, 'finance_transactions');
        assert.equal(update.params[1], null, 'category');
        assert.ok(!update.params[3], 'description');
        assert.ok(!update.params[5], 'payment method');

        queries.length = 0;
        assert.equal((await request('PUT', '/transactions/5', { amount: 250 })).status, 200);
        const [kept] = wrote(queries, 'finance_transactions');
        assert.deepEqual([kept.params[1], kept.params[3], kept.params[5]], [3, 'Фарба', 'cash']);
    });
});

test('a booking payment cannot be edited, and no edit can turn a row into a payment', async () => {
    await withFinance(sql => (/SELECT \* FROM finance_transactions/.test(sql) ? [{ ...ROW, type: 'payment' }] : []), async (request, queries) => {
        const result = await request('PUT', '/transactions/5', { amount: 1 });
        assert.equal(result.status, 409);
        assert.equal(result.body.code, 'BOOKING_PAYMENT_NOT_EDITABLE');
        assert.equal((await request('PUT', '/transactions/5', { type: 'payment' })).status, 400);
        assert.equal(wrote(queries, 'finance_transactions').length, 0);
    });
});

test('a file contains what the list shows, and its text cannot run as a formula', async () => {
    const filters = 'from=2026-12-01&to=2026-12-31&type=expense&categoryId=3&paymentMethod=cash&search=%D1%84%D0%B0%D1%80%D0%B1%D0%B0';
    await withFinance((sql, params) => {
        if (/FROM finance_transactions ft/.test(sql) && params.includes('%фарба%')) {
            return [{ ...ROW, category_name: 'Ремонт', description: '=HYPERLINK("x")', created_by: 'olena' }];
        }
    }, async (request, queries) => {
        const file = await request('GET', `/export?${filters}`);
        assert.equal(file.status, 200, file.text);
        const { params } = queries.find(item => /FROM finance_transactions ft/.test(item.sql));
        for (const value of ['event_genix', 'expense', 3, '2026-12-01', '2026-12-31', 'cash', '%фарба%']) assert.ok(params.includes(value), String(value));
        assert.match(file.text, /Витрата/);
        assert.match(file.text, /'=HYPERLINK\(""x""\)/);
        assert.doesNotMatch(file.text, /Payroll historical/);
    });
});

test('the debt list and the payment form speak about the same debt', async () => {
    await withFinance(sql => {
        if (/COUNT\(\*\)/.test(sql)) return [{ count: 101, total_debt: '900' }];
        if (/customer_name/.test(sql)) return [{ id: 'BK-1', date: '2026-12-10', price: 1000, collected_amount: '100', debt_amount: '900' }];
    }, async request => {
        const { status, body } = await request('GET', '/debts?offset=100');
        assert.equal(status, 200);
        assert.equal(body.offset, 100);
        assert.equal(body.count, 101);
        assert.equal(body.hasMore, false);
        assert.equal(Number(body.debts[0].debtAmount), 900);
    });
});

test('a budget plan is whole hryvnias and an account keeps a real name', async () => {
    await withFinance(sql => /UPDATE finance_accounts/.test(sql) ? [{ id: 1, name: 'Каса' }] : [], async (request, queries) => {
        for (const plannedAmount of [100.5, 2147483648]) {
            const result = await request('PUT', '/budget', { year: 2026, month: 12, categoryId: 1, plannedAmount });
            assert.equal(result.status, 400);
            assert.match(result.body.error, /цілих гривнях/);
        }
        assert.equal(wrote(queries, 'budget_plans').length, 0);
        for (const name of ['', '   ', null]) {
            const result = await request('PATCH', '/accounts/1', { name });
            assert.equal(result.status, 400);
            assert.match(result.body.error, /назву рахунку/);
        }
        assert.equal(wrote(queries, 'finance_accounts').length, 0);
        assert.equal((await request('PATCH', '/accounts/1', { name: ' Каса ' })).status, 200);
    });
});
