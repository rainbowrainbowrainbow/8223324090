'use strict';

// The suppliers section of «Склад» without a browser: texts, escaping, rights, the state of the business.
// Real clicks: tests/browser/suppliers-actual-app.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { JSDOM } = require('jsdom');

const Suppliers = require('../js/suppliers-page');
const html = fs.readFileSync(path.join(__dirname, '../warehouse.html'), 'utf8');
const scripts = ['suppliers-page.js', 'supplier-form.js'].map(name => fs.readFileSync(path.join(__dirname, '../js', name), 'utf8'));

const NOBODY = { canEdit: false, canVerify: false, canSeePrices: false };
const BOSS = { canEdit: true, canVerify: true, canSeePrices: true };
const EVIL = '<img src=x onerror=alert(1)>"\'';

function supplier(extra = {}) {
    return {
        id: 7, name: 'Лінія догляду', categoryLabel: 'Витратні матеріали', goods: true, services: false, isActive: true, isPreferred: false, status: 'candidate',
        statusLabel: 'Не перевірено', phone: '+380 00 000 02 01', telegramUsername: 'synthetic_care', responsible: null, verification: {}, contacts: [], documents: [],
        stockItems: [], purchases: [], ratings: [], history: [], revision: 'r1', ...extra
    };
}

test('exact prices, days and numbers read the Ukrainian way', () => {
    const plain = text => text.replace(/\u00a0/g, ' ');
    assert.equal(plain(Suppliers.money('1260.00')), '1 260 ₴');
    assert.equal(plain(Suppliers.money('24.5')), '24,50 ₴');
    assert.equal(plain(Suppliers.money('0.5400', 'EUR')), '0,54 €');
    assert.equal(plain(Suppliers.money('0.1250')), '0,125 ₴', 'a part of a kopeck is not rounded away');
    assert.equal(Suppliers.money(null), '');
    const now = new Date('2031-05-12T09:00:00Z');
    assert.equal(Suppliers.dayText('2031-05-15', now), '15 травня');
    assert.equal(Suppliers.dayText('2030-05-15', now), '15 травня 2030');
    assert.equal(Suppliers.dayText('2031-05-14T22:30:00Z', now), '15 травня', 'a moment is shown by the clock in Kyiv');
    assert.equal(Suppliers.dayText('нічого', now), '');
    assert.deepEqual([1, 2, 5, 11, 21, 112].map(count => Suppliers.plural(count, 'день', 'дні', 'днів')), ['1 день', '2 дні', '5 днів', '11 днів', '21 день', '112 днів']);
});

test('nothing that people typed becomes markup', () => {
    const card = supplier({
        name: EVIL, categoryLabel: EVIL, statusLabel: EVIL, phone: EVIL, telegramUsername: EVIL, email: EVIL, website: EVIL, legalName: EVIL, companyCode: EVIL, paymentTerms: EVIL,
        deliveryTerms: EVIL, returnTerms: EVIL, orderingNotes: EVIL, minimumOrderNote: EVIL, priceNote: EVIL, minOrderAmount: EVIL, responsible: { id: 1, name: EVIL },
        status: 'verified', verification: { by: EVIL, note: EVIL, at: '2031-05-12' }, contacts: [{ name: EVIL, role: EVIL, phone: EVIL, email: EVIL }], documents: [{ title: EVIL, url: EVIL }],
        stockItems: [{ stockItemId: 1, name: EVIL, unit: EVIL, quantity: 1, locationName: EVIL, supplierSku: EVIL, lastPrice: 5 }],
        purchases: [{ id: 1, title: EVIL, status: 'draft', ordered: 1, received: 0 }], ratings: [{ comment: EVIL, by: EVIL, at: '2031-05-12' }],
        history: [{ event: 'supplier.edited', actor: EVIL, at: '2031-05-12', details: { changes: [{ field: 'phone', from: EVIL, to: EVIL }] } }]
    });
    for (const markup of [Suppliers.rowHtml(card), Suppliers.cardHtml(card, BOSS)]) {
        const { document } = new JSDOM(markup).window;
        assert.equal(document.querySelectorAll('img, script').length, 0);
        assert.equal(Array.from(document.querySelectorAll('*')).filter(item => Array.from(item.attributes).some(attribute => attribute.name.startsWith('on'))).length, 0);
    }
});

test('the card offers only what the person may do', () => {
    const buttons = rights => Array.from(new JSDOM(Suppliers.cardHtml(supplier(), rights)).window.document.querySelectorAll('button'), item => item.textContent.trim());
    assert.ok(buttons(BOSS).includes('Редагувати') && buttons(BOSS).includes('Підтвердити перевірку'));
    assert.ok(!buttons(NOBODY).some(label => /Редагувати|архів|перевірку|Призупинити/.test(label)));
    assert.ok(!buttons({ ...BOSS, canVerify: false }).some(label => /перевірку|Призупинити/.test(label)), 'a manager does not vouch for a supplier');
    assert.match(Suppliers.cardHtml(supplier(), NOBODY), /має перевірити/);
});

test('the history says what has changed, a person who left is not offered as responsible', () => {
    const text = extra => new JSDOM(Suppliers.cardHtml(supplier(extra), NOBODY)).window.document.body.textContent;
    const card = text({
        responsible: { id: 3, name: 'Синтетична Особа', works: false },
        history: [{ event: 'supplier.candidate', actor: 'Менеджер', at: '2031-05-12', details: { from: 'verified', reason: 'details_changed' } },
            { event: 'supplier.edited', actor: 'Менеджер', at: '2031-05-12', details: { changes: [{ field: 'companyCode', from: null, to: '00000901' }] } }]
    });
    assert.match(card, /Знято перевірку: змінились реквізити/);
    assert.match(card, /Код: було «порожньо», стало «00000901»/);
    assert.match(card, /Синтетична Особа Більше не працює/);
    assert.doesNotMatch(text({ responsible: { id: 3, name: 'Синтетична Особа', works: true } }), /Більше не працює/);
});

/** The page with a fake server: `answers(url, options)` returns `{ status, body }` or a promise of it. */
function openPage(t, answers, { available = true } = {}) {
    const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/g, ''), { url: 'https://crm.test/warehouse#contractors', runScripts: 'outside-only' });
    const w = dom.window;
    t.after(() => w.close());
    const state = { available, context: 'park', calls: [], notices: [] };
    w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    w.HTMLDialogElement.prototype.close = function () { this.open = false; };
    Object.assign(w, {
        getAuthHeaders: () => ({}), handleAuthError: () => false, canAccess: () => true, loadWarehouseContractors: async () => {}, openProcDetail: () => {},
        showNotification: (text, kind) => state.notices.push([kind, text]), customConfirm: async () => true,
        getLegacyBusinessSurfaceAvailability: () => ({ available: state.available, message: state.available ? null : 'Доступ ще перевіряємо.' }),
        getLegacyBusinessSurfaceContextKey: () => state.context + state.available,
        syncWarehouseLegacyActions: () => ({ available: state.available }),
        apiNetworkFetch: async (url, options = {}) => {
            state.calls.push([options.method || 'GET', url, options.body ? JSON.parse(options.body) : null]);
            const answer = await answers(url, options);
            return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
        }
    });
    for (const script of scripts) w.eval(script);
    w.document.getElementById('contractorsTab').style.display = '';
    const settle = () => new Promise(done => setTimeout(done, 20));
    return { w, state, settle, el: id => w.document.getElementById(id) };
}
const directory = (names, extra = {}) => ({
    status: 200, body: { success: true, suppliers: names.map((name, index) => supplier({ id: index + 1, name })), total: names.length, nextOffset: null, categories: { general: 'Загальні' }, rights: BOSS, ...extra }
});

test('a slow answer of the previous business is not shown in the next one', async t => {
    let release;
    const { w, state, settle, el } = openPage(t, url => (url.includes('/directory')
        ? (state.context === 'park' ? new Promise(done => { release = () => done(directory(['Постачальник ПАРКУ'])); }) : directory(['Інший бізнес'])) : { status: 200, body: {} }));
    void w.Suppliers.load();
    await settle();
    state.context = 'other';
    w.dispatchEvent(new w.CustomEvent('crmBusinessContextChanged'));
    await settle();
    release();
    await settle();
    assert.equal(el('contractorCards').querySelectorAll('.sup-row').length, 1);
    assert.match(el('contractorCards').textContent, /Інший бізнес/);
});

test('the list opened before the business profile is asked again when the profile arrives', async t => {
    const { w, state, settle, el } = openPage(t, url => (url.includes('/card') ? { status: 200, body: { success: true, supplier: supplier(), rights: BOSS } } : directory(['Лінія догляду'])), { available: false });
    w.location.hash = '#contractors/7';
    w.Suppliers.show('7');
    await settle();
    assert.match(el('contractorEmptyState').textContent, /Доступ ще перевіряємо/);
    assert.equal(state.calls.length, 0, 'nothing is asked without access');
    state.available = true;
    w.dispatchEvent(new w.CustomEvent('crmBusinessProfileChanged'));
    await settle();
    assert.equal(el('contractorCards').querySelectorAll('.sup-row').length, 1);
    assert.match(el('supplierCard').textContent, /Лінія догляду/);
    const asked = state.calls.length;
    w.dispatchEvent(new w.CustomEvent('crmBusinessProfileChanged'));
    await settle();
    assert.equal(state.calls.length, asked, 'the same profile asks nothing');
});

test('a failure is a failure, not an empty list', async t => {
    for (const [answer, text] of [[{ status: 503, body: {} }, /Сервер не відповів/], [{ status: 403, body: { error: 'Немає доступу до закупівель' } }, /Немає доступу до закупівель/],
        [{ status: 200, body: { success: true } }, /Сервер не відповів/]]) {
        const { w, settle, el } = openPage(t, () => answer);
        void w.Suppliers.load();
        await settle();
        assert.match(el('contractorEmptyState').textContent, text);
        assert.ok(el('contractorEmptyState').querySelector('[data-list-retry]'));
    }
});

test('the form sends only what was changed, and sums stay with those who see them', async t => {
    const card = supplier({ orderingNotes: 'Дзвонити зранку', minOrderAmount: undefined, contacts: [{ name: 'Марта', phone: '1' }] });
    const { w, state, settle, el } = openPage(t, (url, options) => {
        if (options.method === 'PUT') return { status: 200, body: { success: true, contractor: { id: 7 } } };
        return url.includes('/card') ? { status: 200, body: { success: true, supplier: card, rights: { ...BOSS, canSeePrices: false } } } : directory(['Лінія догляду']);
    });
    w.canAccess = right => right !== 'view_revenue';
    await w.Suppliers.openCard(7);
    w.openContractorForm(7);
    assert.equal(el('cf-min-amount-field').hidden, true);
    el('cf-returns').value = '30 днів';
    await w.saveContractor();
    await settle();
    const [, , sent] = state.calls.find(([method]) => method === 'PUT');
    assert.deepEqual(sent, { supplier: { returnTerms: '30 днів', expectedRevision: 'r1' } });
    assert.equal(el('contractorFormModal').open, false);
});

test('a change of the legal details is announced, a twin on an edit is a question', async t => {
    const card = supplier({ status: 'verified', statusLabel: 'Перевірений', companyCode: '00000901' });
    let twin = true;
    const { w, state, settle, el } = openPage(t, (url, options) => {
        if (options.method === 'PUT') {
            return twin ? { status: 409, body: { success: false, code: 'supplier_exists', error: 'Схожа картка вже є: Сусід.', existing: { id: 9, name: 'Сусід' } } }
                : { status: 200, body: { success: true, contractor: { id: 7 }, verificationReset: true } };
        }
        return url.includes('/card') ? { status: 200, body: { success: true, supplier: card, rights: BOSS } } : directory(['Лінія догляду']);
    });
    await w.Suppliers.openCard(7);
    w.openContractorForm(7);
    assert.equal(el('cf-verified-note').hidden, false, 'the person is warned before saving');
    el('cf-company-code').value = '00000902';
    await w.saveContractor();
    const answer = Array.from(el('contractorFormError').querySelectorAll('button')).find(button => button.textContent === 'Це інша компанія, зберегти');
    twin = false;
    answer.click();
    await settle();
    const [, , sent] = state.calls.filter(([method]) => method === 'PUT').at(-1);
    assert.deepEqual(sent, { supplier: { companyCode: '00000902', expectedRevision: 'r1', allowDuplicate: true } });
    assert.match(state.notices.at(-1)[1], /треба перевірити знову/);
    w.openContractorForm();
    assert.equal(el('cf-verified-note').hidden, true);
});

test('the settings page does not bring a card back from the archive', () => {
    const settings = fs.readFileSync(path.join(__dirname, '../js/settings.js'), 'utf8');
    const submit = settings.slice(settings.indexOf('async function handleContractorSubmit'), settings.indexOf('const pendingContractorDeletes'));
    assert.match(submit, /\.\.\.\(editId \? \{\} : \{ is_active: true \}\)/);
    assert.equal(submit.match(/is_active/g).length, 1);
});
