'use strict';

// Prices, needs and the comparison on «Склад» without a browser: texts, rights, repeated presses, late answers.
// Real clicks: tests/browser/procurement-actual-app.js
const assert = require('node:assert/strict');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { BOSS, EVIL, SCRIPTS, assertNoMarkup, openPage, supplier } = require('./helpers/suppliers-page');

const offer = (extra = {}) => ({
    id: 11, contractorId: 7, stockItemId: 5, kind: 'goods', title: 'Капці одноразові', category: 'consumable', unit: 'пара', unitPrice: '29.0000', currency: 'UAH', packSize: 10,
    minOrderQuantity: 20, deliveryPrice: '100.00', commissionPercent: '0.000', extraAmount: '0.00', taxPercent: '0.000', leadTimeDays: 2, availableQuantity: 120, termsNote: null,
    sourceKind: 'price_list', sourceLabel: 'Прайс', sourceUrl: null, sourceNote: 'Марта', checkedOn: '2031-05-12', validUntil: null, previousOfferId: null, freshUntil: '2031-06-11',
    isStale: false, createdBy: 'Менеджер', ...extra
});
const variant = (extra = {}) => ({
    offerId: 11, contractorId: 7, name: 'Лінія догляду', status: 'verified', rating: null, title: 'Капці одноразові', unit: 'пара', unitPrice: '29.0000', currency: 'UAH', packSize: 10,
    minOrderQuantity: 20, orderQuantity: 40, surplus: 0, leadDays: 2, arrivesOn: '2031-05-14', availableQuantity: 120, termsNote: null, sourceKind: 'price_list', sourceLabel: 'Прайс',
    sourceUrl: null, sourceNote: 'Марта', checkedOn: '2031-05-12', freshUntil: '2031-06-11', deliveryPrice: '100.00',
    price: { goods: '1160.00', delivery: '100.00', commission: '0.00', tax: '0.00', extra: '0.00', total: '1260.00' }, pricePerNeeded: '31.50', allowed: true, fits: true, reasons: [], ...extra
});
const need = (extra = {}) => ({
    id: 3, kind: 'goods', title: 'Капці одноразові', category: 'consumable', categoryLabel: 'Витратні матеріали', stockItemId: 5, locationName: 'Рецепція', quantity: 40, unit: 'пара',
    neededOn: '2031-05-15', budgetAmount: '1500.00', isUrgent: false, reportedQuantity: null, requirements: null, status: 'open', closeReason: null, purchase: null,
    owner: { id: 1, name: 'Менеджер' }, version: 1, sources: [{ kind: 'manual', by: 'Менеджер', at: '2031-05-12', reportedQuantity: null, note: null }], history: [],
    stock: { item: { id: 5, name: 'Капці', unit: 'пара', minQuantity: 50 }, onShelf: 0, stockAt: '2031-05-12T08:00:00Z', incoming: 10, orders: [], drafts: [], weeklyUse: 0, suggested: 40 }, ...extra
});
const page = (t, answers) => openPage(t, async (url, options) => await answers(url, options) || { status: 200, body: { success: true, needs: [], items: [], categories: { general: 'Загальні' }, rights: BOSS } });
/** The words as a person reads them: every element is apart from the next one. */
const plain = markup => new JSDOM(markup.replace(/</g, ' <')).window.document.body.textContent.replace(/[\s\u00a0]+/g, ' ');

test('every script of the section is on the page', () => {
    assert.deepEqual(SCRIPTS.slice(0, 5), ['suppliers-page.js', 'supplier-form.js', 'stock-picker.js', 'supplier-offers.js', 'procurement-needs.js']);
});

test('nothing that people typed becomes markup', t => {
    const { w } = page(t, () => null);
    const evil = offer({ title: EVIL, unit: EVIL, sourceLabel: EVIL, sourceNote: EVIL, sourceUrl: EVIL, termsNote: EVIL, createdBy: EVIL, isStale: true, previousOfferId: 1 });
    const lines = [{ listId: 1, title: EVIL, supplier: EVIL, plannedOn: '2031-05-14', ordered: 1, received: 0, left: 1, inTime: true }];
    const asked = need({
        title: EVIL, unit: EVIL, categoryLabel: EVIL, locationName: EVIL, requirements: EVIL, closeReason: EVIL, owner: { id: 1, name: EVIL }, purchase: { id: 1, title: EVIL, status: EVIL },
        sources: [{ kind: 'chat', message: { text: EVIL, author: EVIL, channelName: EVIL, at: '2031-05-12' }, note: EVIL, reportedQuantity: 1 }],
        history: [{ event: EVIL, actor: EVIL, at: '2031-05-12', details: { reason: EVIL } }],
        stock: { ...need().stock, item: { unit: EVIL, minQuantity: 1 }, orders: lines, drafts: lines }
    });
    const bad = variant({ name: EVIL, title: EVIL, unit: EVIL, sourceLabel: EVIL, sourceUrl: EVIL, sourceNote: EVIL, termsNote: EVIL, reasons: [{ hard: true, text: EVIL }] });
    const result = { priority: 'price', variants: [bad], rest: [bad], withoutPrice: [{ contractorId: 1, name: EVIL, status: EVIL, soldBefore: true, lastPrice: 1, lastPriceOn: '2031-05-12' }] };
    for (const markup of [w.SupplierOffers.blockHtml(supplier({ offers: [evil] }), BOSS), w.SupplierOffers.storyHtml([evil]), w.ProcurementNeeds.rowHtml(asked),
        w.ProcurementNeeds.viewHtml(asked, BOSS), w.ProcurementNeeds.compareHtml(result, asked)]) assertNoMarkup(markup);
});

test('a price says when it was checked, from where, and that it is old', t => {
    const { w } = page(t, () => null);
    const block = (list, rights = BOSS) => plain(w.SupplierOffers.blockHtml(supplier({ offers: list }), rights));
    const fresh = block([offer()]);
    for (const part of ['29 ₴ за пару', 'доставка 100 ₴', 'від 20 пар, кратно 10', '2 дні', 'є 120 пар', 'Прайс: Марта', 'перевірено 12 травня 2031']) assert.ok(fresh.includes(part), part + ' | ' + fresh);
    assert.doesNotMatch(fresh, /Застаріла/);
    assert.match(block([offer({ isStale: true })]), /Застаріла з 11 червня 2031/);
    assert.match(block([offer({ deliveryPrice: null, leadTimeDays: null, availableQuantity: null })]), /доставка невідома .* строк невідомий · наявність невідома/);
    assert.match(block([]), /Цін ще немає/);
    assert.equal(w.SupplierOffers.blockHtml(supplier({ offers: [offer()] }), { ...BOSS, canSeePrices: false }), '');
    assert.doesNotMatch(block([offer()], { ...BOSS, canEdit: false }), /Оновити|Більше не продають|\+ Ціна/);
});

test('the warehouse facts warn before an order: a wrong count, a draft, an order without a day, enough stock', t => {
    const { w } = page(t, () => null);
    const text = extra => plain(w.ProcurementNeeds.factsHtml(need(extra)));
    const stock = extra => ({ stock: { ...need().stock, ...extra } });
    const order = { listId: 9, title: 'P-241', supplier: 'Лінія', plannedOn: null, ordered: 15, received: 5, left: 10, inTime: false };
    assert.match(text({}), /Бракує 40 пар/);
    assert.match(text({ reportedQuantity: 100 }), /Порахували 100 пар, а за обліком 0 пар\. Перерахуйте/);
    assert.doesNotMatch(text({ reportedQuantity: 0 }), /Перерахуйте/);
    assert.match(text(stock({ drafts: [order] })), /вже почали готувати/);
    assert.match(text(stock({ orders: [order] })), /не мають дати/);
    const late = text(stock({ orders: [{ ...order, plannedOn: '2031-05-01', overdue: true }] }));
    assert.match(late, /Замовлення прострочене: «P-241» мало приїхати 1 травня 2031\. У розрахунок воно не входить/);
    assert.match(late, /Лінія · мало приїхати 1 травня 2031/);
    assert.doesNotMatch(late, /приїде вчасно|не мають дати/);
    assert.match(text(stock({ onShelf: 45, incoming: 10, suggested: 0 })), /Запасу вистачає/);
    assert.match(text({ stock: null }), /немає на обліку складу/);
});

test('the comparison shows the whole bill, the reasons and who has no price', t => {
    const { w } = page(t, () => null);
    const text = result => plain(w.ProcurementNeeds.compareHtml({ priority: 'price', variants: [], rest: [], withoutPrice: [], ...result }, need()));
    const full = text({
        variants: [variant(), variant({ offerId: 12, name: 'Текстиль Плюс', orderQuantity: 50, surplus: 10, priceMoreThanBest: '100.00', price: { goods: '1200.00', delivery: '160.00', commission: '0.00', tax: '0.00', extra: '0.00', total: '1360.00' } })],
        rest: [variant({ offerId: 13, name: 'Мʼякий крок', allowed: false, reasons: [{ hard: true, text: 'Ціна застаріла, запитайте нову' }] })],
        withoutPrice: [{ contractorId: 8, name: 'Вільна пара', status: 'candidate', soldBefore: true, lastPrice: 26, lastPriceOn: '2031-01-12' }]
    });
    for (const part of ['Лінія догляду Радимо', '1 260 ₴ 40 пар', '40 × 29 ₴ = 1 160 ₴, доставка 100 ₴', '50 пар, на 10 більше, ніж треба', 'на 100 ₴ дорожче', 'Інші пропозиції: 1',
        'Ціна застаріла, запитайте нову', 'Вільна пара колись 26 ₴, 12 січня 2031 · не перевірено', 'немає оцінок']) assert.ok(full.includes(part), part + ' | ' + full);
    assert.match(text({ rest: [variant({ allowed: false, reasons: [{ hard: true, text: 'Невідома вартість доставки' }], price: null })] }), /Жодна пропозиція не підходить повністю.*29 ₴ за пару.*Невідома вартість доставки/);
    assert.match(text({}), /Постачальника ще немає/);
});

test('a repeated try after a lost answer is the same price, the next form is another one', async t => {
    let lost = true;
    const services = { goods: false, services: true };
    const { w, state, settle, el } = page(t, (url, options) => {
        if (options.method !== 'POST') return null;
        if (lost) { lost = false; throw new Error('network'); }
        return { status: 201, body: { success: true, supplier: supplier({ ...services, offers: [offer()] }), rights: BOSS } };
    });
    await settle();
    w.Suppliers.showCard({ supplier: supplier(services), rights: BOSS });
    const send = async () => { el('offerForm').dispatchEvent(new w.Event('submit', { cancelable: true })); await settle(); };
    w.SupplierOffers.openForm(w.Suppliers.current());
    Object.entries({ 'of-title': 'Виклик', 'of-unit': 'виклик', 'of-price': '800', 'of-source': 'call', 'of-note': 'Іван' }).forEach(([id, value]) => { el(id).value = value; });
    await send();
    assert.match(el('offerError').textContent, /другої ціни не буде/);
    assert.equal(el('of-price').value, '800', 'the text of the person stays');
    await send();
    assert.equal(el('offerDialog').open, false);
    w.SupplierOffers.openForm(w.Suppliers.current());
    Object.entries({ 'of-title': 'Інше', 'of-unit': 'виклик', 'of-price': '900', 'of-source': 'call', 'of-note': 'Іван' }).forEach(([id, value]) => { el(id).value = value; });
    await send();
    const keys = state.calls.filter(([method]) => method === 'POST').map(([, , body]) => body.requestKey);
    assert.equal(keys.length, 3);
    assert.equal(keys[0], keys[1]);
    assert.notEqual(keys[1], keys[2]);
});

test('sums are neither asked nor sent without the right, a failed comparison is not an empty one', async t => {
    let rights = { canSeePrices: false };
    const { w, state, settle, el } = page(t, (url, options) => {
        if (url.includes('/compare')) return { status: 503, body: {} };
        if (options.method === 'PUT') return { status: 200, body: { success: true, need: need({ budgetAmount: undefined, version: 2 }), rights } };
        if (url.endsWith('/procurement/needs')) return { status: 200, body: { success: true, needs: [need()], categories: { consumable: 'Витратні матеріали' }, rights } };
        return url.includes('/needs/3') ? { status: 200, body: { success: true, need: need(), rights } } : null;
    });
    await settle();
    await w.ProcurementNeeds.open(3);
    await settle();
    assert.equal(state.calls.some(([, url]) => url.includes('/compare')), false);
    assert.match(el('needBody').textContent, /Порівняння цін бачать ті, кому відкрито суми/);
    await w.ProcurementNeeds.openForm({ need: w.ProcurementNeeds.current() });
    assert.equal(el('nf-budget-field').hidden, true);
    el('nf-quantity').value = '45';
    el('needForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await settle();
    const [, , sent] = state.calls.find(([method]) => method === 'PUT');
    assert.equal('budgetAmount' in sent, false);
    assert.deepEqual([sent.quantity, sent.expectedVersion], ['45', 1]);
    rights = { canSeePrices: true };
    await w.ProcurementNeeds.open(3);
    await settle();
    assert.ok(el('needCompare').querySelector('[data-compare-retry]'), 'the failure offers to try again');
});

test('a late answer about another item does not fill the form', async t => {
    let release;
    const items = [{ id: 1, name: 'Капці дитячі', quantity: 3, unit: 'пара' }, { id: 2, name: 'Капці дорослі', quantity: 4, unit: 'пара' }];
    const facts = (name, suggested) => ({ status: 200, body: { success: true, stock: { ...need().stock, item: { id: 1, name, unit: 'пара', minQuantity: 5 }, suggested }, openNeedId: null } });
    const { w, settle, el } = page(t, url => (url.includes('/warehouse?') ? { status: 200, body: { success: true, items } }
        : url.includes('/stock/1') ? new Promise(done => { release = () => done(facts('Капці дитячі', 77)); }) : url.includes('/stock/2') ? facts('Капці дорослі', 12) : null));
    await settle();
    await w.ProcurementNeeds.openForm({ title: 'капці' });
    await settle();
    const picks = () => Array.from(el('nf-stock').querySelectorAll('.sup-picks button'));
    assert.equal(picks().length, 2, 'two kinds of slippers: the person chooses');
    picks()[0].click();
    el('nf-stock').querySelector('[data-pick-change]').click();
    await settle();
    picks()[1].click();
    await settle();
    release();
    await settle();
    assert.equal(el('nf-quantity').value, '12');
    assert.match(el('nf-facts').textContent, /Бракує 12 пар/);
});

test('a second price for the same thing is a question: replace the old one or keep both', async t => {
    const services = { goods: false, services: true };
    let answer = { status: 409, body: { success: false, code: 'offer_exists', error: 'У постачальника вже є чинна ціна на «' + EVIL + '».', offer: offer({ id: 77, unitPrice: '50.0000', unit: 'виклик' }), canKeepBoth: true } };
    const { w, state, settle, el } = page(t, (url, options) => (options.method === 'POST' ? answer : null));
    await settle();
    w.Suppliers.showCard({ supplier: supplier(services), rights: BOSS });
    const open = async () => {
        w.SupplierOffers.openForm(w.Suppliers.current());
        Object.entries({ 'of-title': 'Виклик', 'of-unit': 'виклик', 'of-price': '80', 'of-source': 'call', 'of-note': 'Іван' }).forEach(([id, value]) => { el(id).value = value; });
        el('offerForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
        await settle();
    };
    const button = text => Array.from(el('offerError').querySelectorAll('button')).find(item => item.textContent === text);
    const sent = () => state.calls.filter(([method]) => method === 'POST').at(-1)[2];
    await open();
    assert.match(plain(el('offerError').innerHTML), /вже є чинна ціна .* Зараз: 50 ₴ за виклик, перевірено 12 травня 2031/);
    assertNoMarkup(el('offerError').innerHTML);
    button('Лишити обидві').click();
    await settle();
    assert.deepEqual([sent().allowSecond, sent().unitPrice, sent().previousOfferId], [true, '80', undefined]);
    answer = { status: 409, body: { ...answer.body, canKeepBoth: false } };
    el('offerForm').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await settle();
    assert.equal(button('Лишити обидві'), undefined, 'equal minimums cannot live side by side');
    answer = { status: 201, body: { success: true, supplier: supplier({ ...services, offers: [offer()] }), rights: BOSS } };
    button('Оновити наявну ціну').click();
    await settle();
    assert.deepEqual([sent().previousOfferId, sent().allowSecond], [77, undefined]);
    assert.equal(el('offerDialog').open, false);
});
