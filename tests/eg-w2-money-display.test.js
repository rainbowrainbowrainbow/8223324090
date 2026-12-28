'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');

// Use the actual page, request handler and renderer. Supply only local responses.
function page(t, name) {
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const dom = new JSDOM(read(name + '.html'), {
        url: 'http://localhost/' + name, runScripts: 'outside-only', virtualConsole: new VirtualConsole()
    });
    const w = dom.window;
    t.after(() => w.close());
    const listen = w.document.addEventListener.bind(w.document);
    w.document.addEventListener = (type, ...args) => {
        if (type !== 'DOMContentLoaded') listen(type, ...args);
    };
    const pending = [];
    const get = async url => {
        const { pathname } = new URL(url, w.location.href);
        const target = name === 'finance' ? '/api/finance/transactions' : '/api/center/reconciliation';
        if (pathname !== target || !pending.length) throw Error('Unexpected request ' + pathname);
        const body = await pending.shift();
        return { ok: body !== false, status: body === false ? 503 : 200, json: async () => body };
    };
    Object.assign(w, { API_BASE: '/api', getAuthHeaders: () => ({}), handleAuthError: () => false,
        apiFetchWithAuthRetry: get, fetch: get, canAccessPage: () => false });
    w.eval(read('js/' + name + '-page.js') + '\nwindow.setTestRevenue = value => { canViewCenterRevenue = value; };');
    const select = selector => [...w.document.querySelectorAll(selector)].map(e => e.textContent.trim());
    return {
        async journal(transactions) {
            pending.push(Promise.resolve(transactions).then(rows => ({ transactions: rows })));
            await w.fetchTransactions();
            assert.equal(pending.length, 0);
            assert.equal(w.document.querySelector('.fin-transaction-edit'), null);
            return select('#transTableBody [data-label="Сума"]');
        },
        async center(data, visible = true) {
            w.setTestRevenue(visible);
            pending.push(data);
            await w.loadReconciliation();
            assert.equal(pending.length, 0);
            const root = w.document.getElementById('reconciliationContent');
            const gap = root.querySelector('.recon-gap-bar');
            return { cards: select('.recon-card-value'), gap: gap?.textContent.trim(),
                tone: gap?.className, text: root.textContent };
        }
    };
}

function report(gap, revenue = 13.39, received = 13.39, expense = 0, gapPercent = 0) {
    return { success: true, reconciliation: {
        bookings: { confirmed_revenue: revenue, confirmed: 1, total_bookings: 1 },
        payments: { total_income: received, total_expense: expense, income_count: 1, expense_count: 0 },
        gap, gapPercent
    } };
}

test('journal shows the net direction once without changing source amounts', async t => {
    const ui = page(t, 'finance');
    const rows = ['income', 'expense', 'payment'].flatMap(type =>
        [0.49, -0.49].map(amount => Object.freeze({ type, amount })));
    assert.deepEqual(await ui.journal(rows),
        ['+0,49 ₴', '-0,49 ₴', '-0,49 ₴', '+0,49 ₴', '+0,49 ₴', '-0,49 ₴']);
});

test('journal keeps real zero distinct from unavailable amounts on reload', async t => {
    const ui = page(t, 'finance');
    for (const type of ['income', 'expense']) {
        const amounts = [null, undefined, 0, '0.00', '', '  ', false, 'NaN', Infinity];
        assert.deepEqual(await ui.journal(amounts.map(amount => ({ type, amount }))),
            ['—', '—', '0 ₴', '0 ₴', '—', '—', '—', '—', '—']);
    }
    assert.deepEqual(await ui.journal([{ type: 'income', amount: '13.39' }]), ['+13,39 ₴']);
    assert.deepEqual(await ui.journal([]), []);
});

test('late journal response cannot replace the latest successful reload', async t => {
    const ui = page(t, 'finance');
    let done;
    const previous = ui.journal(new Promise(resolve => { done = resolve; }));
    const current = await ui.journal([{ type: 'expense', amount: 13.39 }]);
    done([{ type: 'expense', amount: null }]);
    assert.deepEqual(await previous, ['-13,39 ₴']);
    assert.deepEqual(current, ['-13,39 ₴']);
});

test('center preserves zeros and masks only missing values', async t => {
    const ui = page(t, 'center');
    const data = report(null, null, 0);
    delete data.reconciliation.payments.total_expense;
    assert.deepEqual((await ui.center(data)).cards, ['—', '0 ₴', '—']);
    const ok = await ui.center(report(0));
    assert.deepEqual(ok.cards, ['13,39 ₴', '13,39 ₴', '0 ₴']);
    assert.match(ok.gap, /Збігається/);
    assert.match(ok.tone, /\bok\b/);
});

test('unknown gap or operands never imply parity, direction or a percentage', async t => {
    const ui = page(t, 'center');
    for (const data of [report(null), report(undefined), report(''), report(NaN), report(Infinity),
        report(0, null), report(0, 0, null)]) {
        const result = await ui.center(data);
        assert.match(result.gap, /Різниця:\s*—/);
        assert.doesNotMatch(result.gap, /Збігається|вищ|%|₴|✔|⚠|❌/);
        assert.doesNotMatch(result.tone, /\b(ok|warn|danger)\b/);
    }
});

test('center keeps direction and magnitude on refresh and omits a missing percentage', async t => {
    const ui = page(t, 'center');
    const up = await ui.center(report(0.49, 13.39, 12.90, 0, 4));
    assert.match(up.gap, /0,49 ₴ \(4%\)/);
    assert.match(up.gap, /Вартість бронювань вища/);
    const down = await ui.center(report(-0.49, 12.90, 13.39, 0, null));
    assert.match(down.gap, /0,49 ₴/);
    assert.match(down.gap, /Надходження вищі/);
    assert.doesNotMatch(down.gap, /%|null/);
});

test('center clears stale amounts on access loss, failed load and retry', async t => {
    const ui = page(t, 'center');
    await ui.center(report(0));
    const hidden = await ui.center(report(0.49, 13.39, 12.9, 0, 4), false);
    assert.deepEqual(hidden.cards, ['—', '—', '—']);
    assert.doesNotMatch(hidden.text, /₴|%|Збігається|вищ/);
    const denied = await ui.center({ ...report(0), available: false, reason: 'visibility' });
    assert.match(denied.text, /потребує доступу/);
    assert.equal(denied.cards.length, 0);
    assert.match((await ui.center(false)).text, /не завантажилась/);
    assert.deepEqual((await ui.center(report(0))).cards, ['13,39 ₴', '13,39 ₴', '0 ₴']);
});
