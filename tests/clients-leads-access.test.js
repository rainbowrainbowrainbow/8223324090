'use strict';

// Card 13, owner decisions of 2026-12-24: П7-25, Т10-06, Т9-06, Т9-09.
// Synthetic data only; the database is a stub.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { JSDOM, VirtualConsole } = require('jsdom');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-card13';
const auth = require('../middleware/auth');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

async function withRouter(t, routePath, rowsFor) {
    const queries = [];
    const stubs = {
        '../db': { pool: { query: async (sql, params) => { queries.push({ sql, params }); return { rows: rowsFor(sql) }; } } },
        '../middleware/auth': { ...auth, authenticateToken: (_req, _res, next) => next() }
    };
    const ids = [routePath, ...Object.keys(stubs)].map(name => require.resolve(name));
    const previous = ids.map(id => require.cache[id]);
    let router;
    try {
        delete require.cache[ids[0]];
        Object.values(stubs).forEach((exports, index) => {
            const id = ids[index + 1];
            require.cache[id] = { id, filename: id, loaded: true, exports };
        });
        router = require(routePath);
    } finally {
        ids.forEach((id, index) => {
            if (previous[index]) require.cache[id] = previous[index];
            else delete require.cache[id];
        });
    }
    const app = express();
    app.use((req, _res, next) => { req.user = JSON.parse(req.headers['x-user']); next(); });
    app.use(router);
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const call = async (method, url, user) => {
        queries.length = 0;
        const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
            method, headers: { 'x-user': JSON.stringify(user) }
        });
        return { status: response.status, body: await response.json(), queries: [...queries] };
    };
    return call;
}

const loyaltyRows = sql => (/COUNT\(\*\)/.test(sql)
    ? (/GROUP BY/.test(sql) ? [{ tier: 'new', total: 1 }] : [{ total: 1, count: 0 }])
    : [{ id: 1, name: 'Тест' }]);

test('loyalty customer cards follow the access of the Clients page (Т10-06)', async t => {
    const call = await withRouter(t, '../routes/loyalty', loyaltyRows);
    for (const role of ['animator', 'waiter', 'security']) {
        const denied = await call('GET', '/customers', { role });
        assert.equal(denied.status, 403, role);
        assert.equal(denied.queries.length, 0, `${role} must not reach the database`);
    }
    for (const role of ['creator', 'director', 'manager', 'admin', 'reception']) {
        assert.equal((await call('GET', '/customers', { role })).status, 200, role);
    }
    assert.equal((await call('GET', '/customers', { role: 'manager', page_denylist: ['/customers'] })).status, 403);
    assert.equal((await call('GET', '/customers', { role: 'animator', page_allowlist: ['/customers'] })).status, 200);
    assert.equal((await call('GET', '/tiers', { role: 'animator' })).status, 200, 'the tier list itself stays open');
});

test('only leaders delete loyalty tiers and discounts (Т9-09)', async t => {
    const call = await withRouter(t, '../routes/loyalty', loyaltyRows);
    for (const url of ['/tiers/7', '/discounts/7']) {
        for (const role of ['animator', 'reception', 'admin', 'accountant', 'manager']) {
            const denied = await call('DELETE', url, { role });
            assert.equal(denied.status, 403, `${role} ${url}`);
            assert.equal(denied.queries.length, 0, `${role} ${url} must not reach the database`);
        }
        for (const role of ['creator', 'director', 'vice_director', 'senior_manager']) {
            assert.equal((await call('DELETE', url, { role })).status, 200, `${role} ${url}`);
        }
    }
    const manager = await call('DELETE', '/discounts/7', { role: 'manager' });
    assert.match(manager.body.error, /лише керівники/);
    assert.equal((await call('DELETE', '/discounts/7', { role: 'director', action_denylist: ['view_revenue'] })).status, 403,
        'the revenue check for discounts stays');
});

test('program reviews never return booking notes or customer names (Т9-06)', async t => {
    const call = await withRouter(t, '../routes/sales', () => [{
        program_name: 'Тест', date: '2099-01-01', kids_count: 5, label: 'внутрішнє', notes: 'внутрішнє', customer_name: 'внутрішнє'
    }]);
    const result = await call('GET', `/program-reviews/${encodeURIComponent('Тест')}?limit=5000`, { role: 'creator' });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { reviews: [{ program_name: 'Тест', date: '2099-01-01', kids_count: 5 }] });
    assert.doesNotMatch(result.queries[0].sql, /customers|\bnotes\b/);
    assert.equal(result.queries[0].params[1], 20);
});

function leadCard(t) {
    const dom = new JSDOM(read('leads.html').replace(/<script\b[\s\S]*?<\/script>/gi, ''), {
        runScripts: 'outside-only', url: 'https://crm.test/sales-funnel', virtualConsole: new VirtualConsole()
    });
    t.after(() => dom.window.close());
    const { window } = dom;
    const context = dom.getInternalVMContext();
    const state = { notices: [], opened: 0, requests: 0, reply: null };
    const add = window.document.addEventListener.bind(window.document);
    window.document.addEventListener = (type, ...rest) => { if (type !== 'DOMContentLoaded') add(type, ...rest); };
    window.canAccess = () => true;
    window.confirmModal = async () => true;
    window.showNotification = (text, type) => state.notices.push([type, text]);
    vm.runInContext(read('js/lead-dictionary.js'), context);
    vm.runInContext(read('js/leads-page.js'), context, { filename: 'js/leads-page.js' });
    window.document.addEventListener = add;
    window.testReply = async () => { state.requests += 1; return state.reply(); };
    window.testOpened = async () => { state.opened += 1; };
    vm.runInContext('guardLeadWrite = () => true; apiFetch = testReply; openLeadWorkspace = testOpened;', context);
    state.confirm = () => vm.runInContext("confirmLeadWorkspaceBooking(1, 'BK-2099-0001')", context);
    return state;
}
const reply = (status, body) => async () => ({
    ok: status < 400, status, json: async () => { if (body === undefined) throw new SyntaxError('not JSON'); return body; }
});

test('the lead card reports a confirmed booking only after the server confirmed it (П7-25)', async t => {
    const card = leadCard(t);
    const refusals = [
        ['refusal without success flag', reply(400, { error: 'Відмова сервера' }), /Відмова сервера/],
        ['server failure without JSON', reply(502), /не підтверджено/],
        ['200 without a confirmation', reply(200, {}), /не підтверджено/],
        ['banquet booking', reply(409, { success: false, code: 'BANQUET_PACKAGE_OWNER_REQUIRES_ATOMIC_ENDPOINT', error: 'Grouped booking' }), /банкет/],
        ['no answer', async () => { throw new TypeError('Failed to fetch'); }, /[Пп]еревірте/]
    ];
    for (const [name, answer, message] of refusals) {
        card.notices.length = 0;
        card.reply = answer;
        await card.confirm();
        assert.equal(card.notices.length, 1, name);
        assert.equal(card.notices[0][0], 'error', name);
        assert.match(card.notices[0][1], message, name);
        assert.equal(card.opened, 0, name);
    }
    card.notices.length = 0;
    card.reply = reply(200, { success: true });
    await card.confirm();
    assert.deepEqual(card.notices, [['success', 'Бронювання підтверджено']]);
    assert.equal(card.opened, 1);
});

test('a double click sends one confirmation (П7-25)', async t => {
    const card = leadCard(t);
    card.reply = reply(200, { success: true });
    await Promise.all([card.confirm(), card.confirm()]);
    assert.equal(card.requests, 1);
});
