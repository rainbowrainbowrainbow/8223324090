'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM, VirtualConsole } = require('jsdom');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'accounting-deposits.html'), 'utf8');
const source = fs.readFileSync(path.join(root, 'js/accounting-deposits.js'), 'utf8');

const settle = () => new Promise(resolve => setImmediate(resolve));
const deposit = (id, extra = {}) => ({
    success: true,
    accountingStatus: extra.accountingStatus || 'Не перевірено',
    deposit: { id, clientNameSnapshot: `Client ${id}`, expectedAmount: 4000, amount: 4000, paidAmount: null, paymentMethod: null, ...extra }
});
const listOf = (deposits, extra = {}) => ({
    success: true,
    deposits,
    count: deposits.length,
    counts: { all: 45, pending: 39, noAmount: 20, byStatus: { 'На перевірці': 39 } },
    ...extra
});

// Real page and controller; only the transport is replaced.
async function openPage(t, overrides = {}) {
    const dom = new JSDOM(html, { url: 'http://localhost/accounting-deposits', runScripts: 'outside-only', virtualConsole: new VirtualConsole() });
    t.after(() => dom.window.close());
    const { window } = dom;
    const calls = { list: [], get: [], start: [], save: [] };
    const notices = [];
    const answer = (name, fallback) => async (...args) => {
        calls[name].push(args);
        return (overrides[name] || fallback)(...args);
    };
    Object.assign(window, {
        apiVerifyToken: async () => ({ name: 'Accountant' }),
        showNotification: (message, type) => notices.push([type, message]),
        apiListBanquetDepositsForAccounting: answer('list', () => listOf([deposit(1), deposit(2)])),
        apiGetBanquetDeposit: answer('get', id => deposit(Number(id))),
        apiStartBanquetDepositReview: answer('start', id => deposit(Number(id), { accountingStatus: 'На перевірці' })),
        apiUpdateBanquetDepositAccounting: answer('save', (id, body) => deposit(Number(id), body))
    });
    window.eval(source);
    if (window.document.readyState === 'loading') {
        await new Promise(resolve => window.document.addEventListener('DOMContentLoaded', resolve, { once: true }));
    }
    await settle();
    await settle();
    const $ = selector => window.document.querySelector(selector);
    const click = async selector => { $(selector).click(); await settle(); await settle(); };
    const submit = async () => {
        $('#depositAccountingForm').dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
        await settle();
        await settle();
    };
    return { window, $, click, submit, calls, notices };
}

test('the page opens on the deposits that wait for a decision, with counts', async t => {
    const { $, calls } = await openPage(t);
    assert.equal(calls.list[0][0].accountingStatus, 'pending');
    const labels = [...$('#depositStatusFilter').options].map(option => option.textContent);
    assert.deepEqual(labels.slice(0, 4), ['Чекають рішення (39)', 'Без суми (20)', 'Не перевірено (0)', 'На перевірці (39)']);
    assert.equal(labels.at(-1), 'Усі (45)');
});

test('opening a record only reads it and starting the review is a separate button', async t => {
    const { $, click, calls } = await openPage(t);
    await click('[data-deposit-id="1"]');
    assert.equal(calls.get.length, 1);
    assert.equal(calls.start.length, 0);
    assert.equal($('#depositPaidAmount').value, '', 'the expected amount is not offered as received');
    assert.match($('#depositPaidHint').textContent, /Очікували 4.000 грн/);
    assert.equal($('#depositAccountingStatus').value, '');
    assert.equal($('#depositPaymentMethod').value, '');
    await click('#depositStartBtn');
    assert.deepEqual(calls.start, [[1]]);
    assert.equal($('#depositStartBtn'), null);
    assert.ok($('#depositAccountingForm'));
});

test('a decision is saved only with the amount and the payment method', async t => {
    const { $, click, submit, calls, notices } = await openPage(t);
    await click('[data-deposit-id="1"]');
    const last = () => notices.at(-1)[1];
    await submit();
    assert.match(last(), /Оберіть рішення/);
    $('#depositAccountingStatus').value = 'Підтверджено';
    await submit();
    assert.match(last(), /Внесіть суму/);
    $('#depositPaidAmount').value = '4000,50';
    await submit();
    assert.match(last(), /цілих гривнях/);
    $('#depositPaidAmount').value = '4 000,00';
    await submit();
    assert.match(last(), /як оплатили/);
    assert.equal(calls.save.length, 0);
    $('#depositPaymentMethod').value = 'cash';
    await submit();
    assert.deepEqual(JSON.parse(JSON.stringify(calls.save)), [[1, { paidAmount: 4000, accountingStatus: 'Підтверджено', accountingNote: '', paymentMethod: 'cash' }]]);
    assert.equal(notices.at(-1)[0], 'success');
});

test('the saved record stays open when it leaves the list', async t => {
    let listed = 0;
    const { $, click, submit } = await openPage(t, { list: () => listOf(listed++ ? [deposit(2)] : [deposit(1), deposit(2)]) });
    await click('[data-deposit-id="1"]');
    $('#depositAccountingStatus').value = 'Оплату не знайдено';
    await submit();
    assert.equal($('[data-deposit-id="1"]'), null);
    assert.equal($('#depositDetailTitle').textContent, 'Client 1');
    assert.equal($('#depositAccountingStatus').value, 'Оплату не знайдено');
});

test('a double submit saves once and a refused save keeps what was typed', async t => {
    let release;
    const { $, click, submit, calls, notices } = await openPage(t, { save: () => new Promise(resolve => { release = resolve; }) });
    await click('[data-deposit-id="1"]');
    $('#depositAccountingStatus').value = 'Оплату не знайдено';
    $('#depositAccountingNote').value = 'note';
    await submit();
    await submit();
    assert.equal(calls.save.length, 1);
    release({ success: false, error: 'Завдаток не знайдено' });
    await settle();
    await settle();
    assert.deepEqual(notices.at(-1), ['error', 'Завдаток не знайдено']);
    assert.equal($('#depositAccountingNote').value, 'note');
    assert.equal($('#depositAccountingForm [type="submit"]').disabled, false);
});

test('a late answer never replaces the record opened after it', async t => {
    const waiting = {};
    const { $, click } = await openPage(t, { get: id => new Promise(resolve => { waiting[id] = () => resolve(deposit(Number(id))); }) });
    await click('[data-deposit-id="1"]');
    await click('[data-deposit-id="2"]');
    waiting[2]();
    await settle();
    waiting[1]();
    await settle();
    await settle();
    assert.equal($('#depositDetailTitle').textContent, 'Client 2');
});

test('a late list never replaces the filter chosen after it', async t => {
    const waiting = [];
    const { window, $ } = await openPage(t, { list: filters => new Promise(resolve => waiting.push([filters.accountingStatus, resolve])) });
    const filter = $('#depositStatusFilter');
    filter.value = 'Підтверджено';
    filter.dispatchEvent(new window.Event('change'));
    waiting[1][1](listOf([deposit(7)]));
    await settle();
    waiting[0][1](listOf([deposit(1)]));
    await settle();
    assert.ok($('[data-deposit-id="7"]'));
    assert.equal($('[data-deposit-id="1"]'), null);
});

test('a failed load says so, keeps the open record and can be repeated', async t => {
    let fail = false;
    const { $, click, calls } = await openPage(t, { list: () => (fail ? { success: false, error: 'Немає зв’язку' } : listOf([deposit(1)])) });
    await click('[data-deposit-id="1"]');
    fail = true;
    await click('#depositRefreshBtn');
    assert.match($('#depositReviewRows').textContent, /Немає зв’язку/);
    assert.doesNotMatch($('#depositReviewRows').textContent, /Записів для цього фільтра немає/);
    assert.ok($('[data-deposit-id="1"]'), 'the previous list stays');
    assert.ok($('#depositAccountingForm'), 'the open record stays');
    fail = false;
    const before = calls.list.length;
    await click('[data-deposit-retry]');
    assert.equal(calls.list.length, before + 1);
    assert.equal($('[data-deposit-retry]'), null);
});

test('"Показати ще" adds the next page without repeating records', async t => {
    const { $, click, calls } = await openPage(t, {
        list: ({ offset }) => (offset ? listOf([deposit(2), deposit(3)], { count: 3 }) : listOf([deposit(1), deposit(2)], { count: 3, hasMore: true }))
    });
    assert.equal($('#depositListMeta').textContent, 'Показано 2 з 3');
    await click('[data-deposit-more]');
    assert.equal(calls.list[1][0].offset, 2);
    assert.equal($('#depositReviewRows').querySelectorAll('[data-deposit-id]').length, 3);
    assert.equal($('[data-deposit-more]'), null);
});
