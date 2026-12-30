'use strict';

// The approval and the order of a purchase on «Склад» without a browser: who sees which button, repeated presses, late answers.
// Real clicks: tests/browser/procurement-actual-app.js
const assert = require('node:assert/strict');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { BOSS, EVIL, assertNoMarkup, openPage } = require('./helpers/suppliers-page');

const MANAGER = { canSeePrices: true, canApprove: false };
const DIRECTOR = { canSeePrices: true, canApprove: true };
const ADMIN = { canSeePrices: false, canApprove: false };
const LABELS = { draft: 'Чернетка', waiting: 'Чекає погодження', approved: 'Погоджено', rejected: 'Відхилено', changed: 'Потрібне нове погодження', expired: 'Строк погодження минув', ordered: 'Замовлено', partial: 'Отримано частину', delivered: 'Отримано', cancelled: 'Скасовано' };
const row = (extra = {}) => ({ id: 21, name: 'Капці одноразові', quantity: 40, unit: 'пара', received: 0, isPurchased: false, stockItemId: 5, offerId: 11, supplierName: null, unitPrice: '29.0000', amount: '1160.00', ...extra });
const order = (state = 'draft', extra = {}) => ({
    id: 9, state, stateLabel: LABELS[state], requiresApproval: true, factsHash: 'hash-1', supplier: { id: 7, name: 'Лінія догляду', status: 'verified' },
    need: { id: 3, title: 'Капці одноразові', budgetAmount: '1500.00', neededOn: '2031-05-15', status: 'open' },
    price: { goods: '1160.00', delivery: '100.00', commission: '0.00', tax: '0.00', extra: '0.00', total: '1260.00', received: '0.00' }, reason: null, expectedOn: '2031-05-14', place: 'Рецепція',
    offer: { id: 11, sourceLabel: 'Прайс', sourceUrl: null, sourceNote: 'Марта', checkedOn: '2031-05-12', freshUntil: '2031-06-11' }, problems: [], service: false, dearer: [], history: [], lines: [row()],
    approval: ['draft'].includes(state) ? null : { state, requestedBy: 'Менеджер', requestedAt: '2031-05-12T10:00:00Z', expiresAt: '2031-05-15T10:00:00Z', decidedBy: 'Директор', decidedAt: '2031-05-12T11:00:00Z', comment: 'Задорого' },
    order: ['ordered', 'partial', 'delivered'].includes(state) ? { at: '2031-05-12T12:00:00Z', by: 'Менеджер', externalRef: 'ЛД-77' } : null, ...extra
});
const HARD = { code: 'stale_price', hard: true, text: 'Ціна застаріла' };
const SOFT = { code: 'over_budget', hard: false, text: 'Дорожче за бюджет' };
const plain = markup => new JSDOM(markup.replace(/</g, ' <')).window.document.body.textContent.replace(/[\s\u00a0]+/g, ' ');
const buttons = markup => Array.from(new JSDOM(markup).window.document.querySelectorAll('button')).filter(item => !item.closest('[hidden]')).map(item => item.textContent.replace(/\u00a0/g, ' ').trim());

/** The window of purchase 9 with a fake server: `answers(method, path, body)` returns `[status, body]`. */
function openWindow(t, answers) {
    const page = openPage(t, async (url, { method = 'GET', body } = {}) => {
        const [status, data] = await answers(method, url.replace('/api', ''), body ? JSON.parse(body) : null) || [200, { success: true, needs: [], rights: BOSS }];
        return { status, body: { success: status < 400, ...data } };
    });
    const { w } = page;
    w.openProcDetail = async id => { await w.ProcurementOrders.show({ id, requiresApproval: true }); };
    w.closeProcDetail = () => w.ProcurementOrders.hide();
    w.loadProcLists = async () => {};
    const press = text => Array.from(page.el('procDetailModal').querySelectorAll('.sup button')).find(item => item.textContent.replace(/\u00a0/g, ' ').trim() === text && !item.closest('[hidden]')).click();
    // The form itself is sent: which button does it is checked by real clicks.
    const submit = name => page.el('procOrderStep').querySelector(`form[data-step="${name}"]`).dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
    return { ...page, press, submit, sent: method => page.state.calls.filter(call => call[0] === method) };
}

test('nothing that people typed becomes markup', t => {
    const { w } = openWindow(t, () => null);
    const evil = order('ordered', {
        supplier: { id: 7, name: EVIL }, need: { id: 3, title: EVIL, budgetAmount: EVIL, neededOn: '2031-05-15', status: 'open' }, reason: EVIL, place: EVIL, problems: [{ hard: true, text: EVIL }],
        offer: { id: 11, sourceLabel: EVIL, sourceUrl: EVIL, sourceNote: EVIL, checkedOn: '2031-05-12' }, dearer: [{ name: EVIL, unitPrice: '1', finalPrice: '2' }],
        order: { at: '2031-05-12', by: EVIL, externalRef: EVIL }, lines: [row({ name: EVIL, unit: EVIL, supplierName: EVIL })], history: [{ event: EVIL, actor: EVIL, at: '2031-05-12', details: { reason: EVIL } }]
    });
    const { ProcurementOrders: orders } = w;
    for (const state of Object.keys(LABELS)) {
        const item = { ...evil, state, approval: { requestedBy: EVIL, decidedBy: EVIL, comment: EVIL, expiresAt: '2031-05-15' } };
        for (const markup of [orders.summaryHtml(item, DIRECTOR), orders.linesHtml(item, DIRECTOR), orders.stepHtml({ ...item, problems: [] }, DIRECTOR), orders.stepHtml(item, MANAGER)]) assertNoMarkup(markup);
    }
    assertNoMarkup(orders.variantActions({ offerId: 11, reasons: [{ hard: false, text: EVIL }] }, { status: 'open', purchase: null }));
    assert.ok(orders.eventText({ event: 'order.drafted', details: { supplier: EVIL } }).includes('<img'), 'plain words, the history makes them safe');
    assertNoMarkup(w.ProcurementNeeds.historyHtml({ history: [{ event: 'order.drafted', actor: EVIL, at: '2031-05-12', details: { supplier: EVIL, comment: EVIL } }] }));
});

test('each state shows only the steps that the person may take', t => {
    const { w } = openWindow(t, () => null);
    const step = (state, can, extra) => buttons(w.ProcurementOrders.stepHtml(order(state, extra), can));
    const send = 'Надіслати на погодження';
    for (const state of ['draft', 'rejected', 'changed', 'expired']) {
        assert.deepEqual(step(state, MANAGER), [send], state);
        assert.deepEqual(step(state, DIRECTOR), ['Погодити 1 260 ₴', send], state);
        assert.deepEqual(step(state, ADMIN), [], state);
        assert.deepEqual(step(state, DIRECTOR, { problems: [HARD] }), ['Порівняти пропозиції'], state);
    }
    assert.deepEqual([step('waiting', MANAGER), step('waiting', DIRECTOR), step('waiting', DIRECTOR, { problems: [HARD] })], [[], ['Погодити 1 260 ₴', 'Відхилити'], ['Відхилити']]);
    assert.deepEqual([step('approved', MANAGER), step('approved', ADMIN)], [['Позначити як замовлене', 'Написати постачальнику'], []]);
    assert.deepEqual(step('approved', DIRECTOR, { problems: [HARD], need: null }), []);
    for (const state of ['ordered', 'partial', 'delivered', 'cancelled']) assert.deepEqual(step(state, DIRECTOR), [], state);
    // A doubt has to be explained to whoever decides.
    assert.match(w.ProcurementOrders.stepHtml(order('draft', { problems: [SOFT] }), MANAGER), /id="po-reason"/);
    assert.doesNotMatch(w.ProcurementOrders.stepHtml(order('draft'), MANAGER), /id="po-reason"/);
    // Without the right to sums there are no sums and nothing to change.
    const poor = order('draft', { price: undefined, lines: [row({ unitPrice: undefined, amount: undefined })] });
    const text = plain(w.ProcurementOrders.summaryHtml(poor, ADMIN) + w.ProcurementOrders.linesHtml(poor, ADMIN));
    assert.doesNotMatch(text, /₴|Змінити/);
    assert.match(text, /40 пар/);
});

test('the window says who decided, what was refused and what came dearer', t => {
    const { w } = openWindow(t, () => null);
    const text = (state, extra) => plain(w.ProcurementOrders.summaryHtml(order(state, extra), MANAGER));
    assert.match(text('draft'), /Замовляти ще не можна: спершу закупівлю має погодити власник або директор\. 1 260 ₴ товар 1 160 ₴, доставка 100 ₴/);
    assert.match(text('waiting'), /Чекає на рішення власника або директора до 15 травня 2031\. Запит: Менеджер, 12 травня 2031/);
    assert.match(text('rejected'), /Відхилено: Директор, 12 травня 2031\. «Задорого»/);
    assert.match(text('changed'), /попереднє рішення більше не діє/);
    assert.match(text('ordered'), /Замовлено: Менеджер, 12 травня 2031, № ЛД-77\./);
    const dearer = [{ name: 'Капці', unit: 'пара', quantity: 25, unitPrice: '29.0000', finalPrice: '31.00' }];
    assert.match(text('delivered', { dearer }), /Капці: погодили 29 ₴, а 25 пар прийняли по 31 ₴/);
    assert.equal(w.ProcurementOrders.eventText({ event: 'order.received', details: { lines: [{ name: 'Капці', quantity: 15, unit: 'пара' }] } }), 'Отримано: Капці, 15 пар');
    assert.equal(w.ProcurementOrders.eventText({ event: 'order.received', details: { lines: [{ name: 'Капці', quantity: 15, unit: 'пара', price: 29.5 }] } }).replace(/\u00a0/g, ' '), 'Отримано: Капці, 15 пар по 29,50 ₴');
    assert.doesNotMatch(plain(w.ProcurementOrders.summaryHtml(order('delivered', { price: undefined, dearer: [{ name: 'Капці', unit: 'пара', quantity: 25 }] }), ADMIN)), /погодили|undefined|NaN/);
    assert.equal(w.ProcurementOrders.eventText({ event: 'need.opened' }), '');
});

test('the list: a purchase waits, an old purchase keeps its status, only the one who decides is called', t => {
    const { w } = openWindow(t, () => null);
    const { badge, noticeHtml } = w.ProcurementOrders;
    assert.deepEqual({ ...badge({ requiresApproval: true, state: 'waiting', stateLabel: 'Чекає погодження', status: 'draft', statusLabel: 'Чернетка' }) }, { tone: 'in_progress', label: 'Чекає погодження' });
    assert.deepEqual({ ...badge({ requiresApproval: false, state: 'free', status: 'approved', statusLabel: 'Затверджено' }) }, { tone: 'approved', label: 'Затверджено' });
    const lists = [{ id: 9, state: 'waiting' }, { id: 10, state: 'draft' }];
    assert.match(plain(noticeHtml(lists)), /1 закупівля чекає вашого погодження\. Переглянути/);
    assert.match(plain(noticeHtml([...lists, { id: 11, state: 'waiting' }])), /2 закупівлі чекають вашого погодження\. Показати/);
    assert.equal(noticeHtml([lists[1]]), '');
    w.canAccess = () => false;
    assert.equal(noticeHtml(lists), '');
});

test('two quick presses send one request, a lost answer says that it is safe to repeat, a refusal shows the purchase as it is now', async t => {
    let release;
    let state = 'draft';
    let answer = () => new Promise(done => { release = done; });
    const page = openWindow(t, (method, url) => {
        if (method === 'GET' && url === '/procurement/orders/9') return [200, { order: order(state, { factsHash: 'hash-' + state }), rights: MANAGER }];
        return method === 'POST' ? answer() : null;
    });
    await page.w.openProcDetail(9);
    page.submit('request');
    page.submit('request');
    await page.settle();
    assert.equal(page.sent('POST').length, 1);
    assert.deepEqual(page.sent('POST')[0].slice(1), ['/api/procurement/orders/9/request', { factsHash: 'hash-draft' }]);
    release([500, {}]);
    await page.settle();
    assert.match(page.el('procOrderError').textContent, /Закупівлю не надіслано/);
    answer = () => { throw new Error('offline'); };
    page.submit('request');
    await page.settle();
    assert.match(page.el('procOrderError').textContent, /двічі це не спрацює/);
    state = 'changed';
    answer = () => [409, { code: 'purchase_changed', error: 'Закупівлю вже змінили.' }];
    page.submit('request');
    await page.settle();
    assert.match(page.el('procOrder').textContent, /попереднє рішення більше не діє/);
    assert.equal(page.el('procOrderError').textContent, 'Закупівлю вже змінили.');
    state = 'waiting';
    answer = () => [200, { order: order('waiting'), rights: MANAGER }];
    page.submit('request');
    await page.settle();
    assert.equal(page.sent('POST').at(-1)[2].factsHash, 'hash-changed');
    assert.deepEqual(page.state.notices.at(-1), ['success', 'Надіслано на погодження']);
});

test('the owner approves an own draft at once: the request is written first, the decision is for its facts', async t => {
    const page = openWindow(t, (method, url) => {
        if (url.startsWith('/procurement/orders/9')) return [200, { order: order(method === 'GET' ? 'draft' : url.endsWith('request') ? 'waiting' : 'approved', url.endsWith('request') ? { factsHash: 'hash-2' } : {}), rights: DIRECTOR }];
    });
    await page.w.openProcDetail(9);
    page.submit('approve');
    await page.settle();
    assert.deepEqual(page.sent('POST').map(call => [call[1].split('/').at(-1), call[2].factsHash, call[2].decision]), [['request', 'hash-1', undefined], ['decision', 'hash-2', 'approve']]);
});

test('a refusal needs a reason, and what was typed stays when the purchase has changed meanwhile', async t => {
    let status = 409;
    const page = openWindow(t, (method, url) => {
        if (method === 'GET' && url === '/procurement/orders/9') return [200, { order: order('waiting'), rights: DIRECTOR }];
        if (method === 'POST') return status === 409 ? [409, { code: 'approval_busy', error: 'Спробуйте ще раз.' }] : [200, { order: order('rejected'), rights: DIRECTOR }];
    });
    await page.w.openProcDetail(9);
    page.press('Відхилити');
    page.submit('reject');
    await page.settle();
    assert.equal(page.sent('POST').length, 0);
    assert.match(page.el('procOrderError').textContent, /Напишіть, чому відхиляєте/);
    page.el('po-comment').value = 'Задорого';
    page.submit('reject');
    await page.settle();
    assert.deepEqual([page.el('po-comment').value, page.el('procOrderError').textContent], ['Задорого', 'Спробуйте ще раз.']);
    status = 200;
    page.submit('reject');
    await page.settle();
    assert.deepEqual(page.sent('POST').at(-1)[2], { factsHash: 'hash-1', decision: 'reject', comment: 'Задорого' });
});

test('an answer about another purchase is not shown, an old purchase has no block here', async t => {
    const waiting = {};
    const page = openWindow(t, (method, url) => {
        const id = /orders\/(\d+)$/.exec(url)?.[1];
        if (id) return new Promise(done => { waiting[id] = () => done([200, { order: order('draft', { id: Number(id), place: 'Місце ' + id }), rights: MANAGER }]); });
    });
    const { w, el } = page;
    void w.ProcurementOrders.show({ id: 9, requiresApproval: true });
    void w.ProcurementOrders.show({ id: 10, requiresApproval: true });
    await page.settle();
    waiting[10]();
    waiting[9]();
    await page.settle();
    assert.match(el('procOrder').textContent, /Місце 10/);
    await w.ProcurementOrders.show({ id: 8, requiresApproval: false });
    assert.deepEqual([el('procOrder').hidden, el('procOrderStep').hidden, el('procAddItem').hidden, w.ProcurementOrders.completeQuestion()], [true, true, false, null]);
});

test('the comparison: a doubt asks why, another supplier asks before it replaces the draft, a draft is prepared once', async t => {
    const offers = [{ id: 11, name: 'Лінія догляду', reasons: [] }, { id: 12, name: 'Ранкова пошта', reasons: [{ hard: false, text: 'Дорожче за бюджет' }] }, { id: 13, name: 'Стара', reasons: [{ hard: true, text: 'Ціна застаріла' }] }]
        .map(({ id, name, reasons }) => ({
            offerId: id, contractorId: id, name, status: 'verified', rating: null, title: 'Капці одноразові', unit: 'пара', unitPrice: '29.0000', currency: 'UAH', packSize: 1, minOrderQuantity: 1, orderQuantity: 40, surplus: 0,
            leadDays: 2, arrivesOn: '2031-05-14', availableQuantity: 120, termsNote: null, sourceKind: 'price_list', sourceLabel: 'Прайс', sourceUrl: null, sourceNote: 'Марта', checkedOn: '2031-05-12', freshUntil: '2031-06-11',
            price: { goods: '1160.00', delivery: '100.00', commission: '0.00', tax: '0.00', extra: '0.00', total: '1260.00' }, reasons
        }));
    const need = {
        id: 3, kind: 'goods', title: 'Капці одноразові', category: 'consumable', categoryLabel: 'Витратні', stockItemId: null, locationName: null, quantity: 40, unit: 'пара', neededOn: '2031-05-15', budgetAmount: '1500.00',
        isUrgent: false, reportedQuantity: null, requirements: null, status: 'open', closeReason: null, purchase: null, owner: null, version: 4, sources: [], history: [], stock: null
    };
    let reply;
    const page = openWindow(t, (method, url) => {
        if (url.endsWith('/compare?priority=price')) return [200, { comparison: { priority: 'price', variants: offers.slice(0, 2), rest: offers.slice(2), withoutPrice: [] } }];
        if (url.endsWith('/draft')) return reply();
        if (url === '/procurement/needs/3') return [200, { need, rights: BOSS }];
    });
    const { w, el } = page;
    await w.ProcurementNeeds.open(3);
    await page.settle();
    const card = id => el('needBody').querySelector(`[data-variant="${id}"]`);
    assert.equal(card(13).querySelector('[data-draft]'), null, 'a stale price cannot be ordered');
    card(12).querySelector('[data-draft]').click();
    assert.equal(card(12).querySelector('.po-why').hidden, false);
    card(12).querySelector('[data-draft]').click();
    assert.match(card(12).querySelector('.po-answer').textContent, /Напишіть, чому/);
    assert.equal(page.sent('POST').length, 0);
    card(12).querySelector('textarea').value = 'Свято вже завтра';
    reply = () => [409, { code: 'draft_exists', error: 'Чернетку вже підготовлено: Лінія догляду. Замінити її на «Ранкова пошта»?', purchaseId: 9 }];
    card(12).querySelector('[data-draft]').click();
    card(12).querySelector('[data-draft]').click();
    await page.settle();
    assert.equal(page.sent('POST').length, 1);
    assert.deepEqual(page.sent('POST')[0][2], { offerId: 12, reason: 'Свято вже завтра', replace: false, expectedVersion: 4 });
    reply = () => [200, { result: 'updated', purchaseId: 9 }];
    card(12).querySelector('[data-draft-replace]').click();
    await page.settle();
    assert.equal(page.sent('POST').at(-1)[2].replace, true);
    assert.deepEqual([w.location.hash, w.ProcurementNeeds.isOpen()], ['#procurement/9', false]);
});
