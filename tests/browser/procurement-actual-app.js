'use strict';

// Real app, disposable database, real clicks: prices with a date and a source, a need, the comparison of offers, the order.
// The numbers are those of the approved prototype, every name is invented. Spec: docs/specs/suppliers.md
// Run: npm run test:browser:procurement (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const { until } = require('../helpers/suppliers-fixture');
const { crmChat, orderAndReceipt, serviceDone, waitingPurchase } = require('./procurement-order-scenario');
const { openHarness, seedPrototype } = require('./suppliers-actual-app');
const { getKyivDateStr } = require('../../services/booking');
const { addDays } = require('../../services/suppliers/compare');

const today = getKyivDateStr();
const words = async locator => (await locator.innerText()).replace(/[\s\u00a0]+/g, ' ');

/** The other offers of the prototype, the same way as the page sends them. */
async function seedOffers(h, { cards, stock }) {
    const offer = async (key, body) => {
        const answer = await h.api(h.actor('admin'), 'POST', `/api/contractors/${cards[key].id}/offers`, {
            stockItemId: stock.id, deliveryPrice: '100', sourceKind: 'price_list', sourceNote: 'Синтетичний прайс', checkedOn: today, ...body
        });
        assert.equal(answer.status, 201, JSON.stringify(answer.data));
        return answer.data.supplier;
    };
    await offer('textile', { unitPrice: '24', deliveryPrice: '160', minOrderQuantity: 50, packSize: 10, leadTimeDays: 3, availableQuantity: 200, sourceKind: 'website', sourceUrl: 'https://example.test/textile', sourceNote: '' });
    await offer('morning', { unitPrice: '36', deliveryPrice: '120', minOrderQuantity: 10, packSize: 5, leadTimeDays: 0, availableQuantity: 80, sourceKind: 'chat', sourceNote: 'Відповідь у переписці' });
    await offer('step', { unitPrice: '21', deliveryPrice: '90', minOrderQuantity: 30, packSize: 10, leadTimeDays: 2, availableQuantity: 70, checkedOn: addDays(today, -40), validUntil: addDays(today, -33) });
    await offer('depot', { unitPrice: '0.54', currency: 'EUR', deliveryPrice: '' });
}

/** Prices in the card of a supplier: a new one, a lost answer, a newer one, the history, «більше не продають». */
async function pricesInTheCard(h, { cards }) {
    const { root, actor, open, shot, pass, one } = h;
    const count = async () => Number((await one('SELECT COUNT(*) AS n FROM supplier_offers WHERE contractor_id = $1', [cards.care.id])).n);
    const page = await open(actor('admin'), '/warehouse#contractors/' + cards.care.id, 'desktop');
    const block = page.locator('#supplierOffers');
    await block.locator('text=Цін ще немає').waitFor();
    await page.getByRole('button', { name: '+ Ціна' }).click();
    await page.locator('#of-price').fill('28');
    await page.locator('#offerForm [type="submit"]').click();
    await page.locator('#offerError', { hasText: 'Оберіть товар складу' }).waitFor();
    await page.locator('#of-stock input').fill('капці');
    await page.locator('#of-stock .sup-picks button', { hasText: 'Капці одноразові' }).click();
    assert.equal(await page.locator('#of-price-label').innerText(), 'Ціна за пару');
    await page.locator('#of-delivery').fill('100');
    await page.locator('#of-lead').fill('2');
    await page.locator('#of-min').fill('20');
    await page.locator('#of-pack').fill('10');
    await page.locator('#offerForm [type="submit"]').click();
    await page.locator('#offerError', { hasText: 'звідки ця ціна' }).waitFor();
    await page.locator('#of-source').selectOption('price_list');
    await page.locator('#offerForm [type="submit"]').click();
    await page.locator('#offerError', { hasText: 'без цього її не перевірити' }).waitFor();
    await page.locator('#of-note').fill('Марта, синтетичний прайс');
    await page.locator('#of-more summary').click();
    await page.locator('#of-available').fill('120');
    await shot(page, '20-price-form');
    // The first press reaches the server, the answer is lost: the second press does not make another price.
    await page.route('**/offers', async route => { await route.fetch(); await route.abort(); }, { times: 1 });
    await page.locator('#offerForm [type="submit"]').click();
    await page.locator('#offerError', { hasText: 'другої ціни не буде' }).waitFor();
    assert.equal(await count(), 1);
    await page.locator('#offerForm [type="submit"]').dblclick();
    await page.locator('#offerDialog').waitFor({ state: 'hidden' });
    await block.locator('text=28 ₴').first().waitFor();
    assert.equal(await count(), 1);
    pass('price: every missing field is named, a lost answer and a double press make one price');

    // Another tab has the old price open while this one saves a newer one.
    const other = await open(root, '/warehouse#contractors/' + cards.care.id, 'desktop', { dark: true });
    await other.getByRole('button', { name: 'Оновити ціну' }).click();
    await page.getByRole('button', { name: 'Оновити ціну' }).click();
    assert.equal(await page.locator('#of-min').inputValue(), '20', 'the terms of the previous price are filled in');
    assert.equal(await page.locator('#of-source').inputValue(), 'price_list');
    await page.locator('#of-price').fill('29');
    await page.locator('#of-note').fill('Марта, новий прайс');
    await page.locator('#offerForm [type="submit"]').click();
    await page.locator('#offerDialog').waitFor({ state: 'hidden' });
    await other.locator('#of-price').fill('1');
    await other.locator('#of-note').fill('Стара вкладка');
    await other.locator('#offerForm [type="submit"]').click();
    await other.locator('#offerError', { hasText: 'вже замінили' }).waitFor();
    await shot(other, '21-price-two-tabs-dark');
    await page.getByRole('button', { name: 'Попередні ціни' }).click();
    await block.locator('.sup-story, [id^="story"], .sup-people', { hasText: '28 ₴' }).first().waitFor();
    const shown = await words(block);
    for (const part of ['29 ₴ за пару', 'від 20 пар, кратно 10', '2 дні', 'Марта, новий прайс', '28 ₴']) assert.ok(shown.includes(part), part + ' | ' + shown);
    await shot(page, '22-card-prices');
    pass('price: a newer one keeps the earlier one, another tab does not overwrite it');
    await other.context().close();

    const extra = await h.api(actor('admin'), 'POST', `/api/contractors/${cards.care.id}/offers`, { kind: 'goods', title: 'Бахіли сині', category: 'consumable', unit: 'пара', unitPrice: '2', sourceKind: 'call', sourceNote: 'Марта', checkedOn: today });
    assert.equal(extra.status, 201);
    await page.reload();
    const gone = block.locator('[data-offer]', { hasText: 'Бахіли сині' });
    await gone.getByRole('button', { name: 'Більше не продають' }).click();
    await page.locator('.confirm-overlay .confirm-ok').click();
    await gone.waitFor({ state: 'detached' });
    // The owner has taken the prices away from the art director, and it stays so till the end of the scenario.
    await h.hidePrices(actor('art_director'));
    const noSums = await open(actor('art_director'), '/warehouse#contractors/' + cards.care.id, 'phone');
    await noSums.locator('#supplierCard h3', { hasText: 'Лінія догляду' }).waitFor();
    assert.equal(await noSums.locator('#supplierOffers').count(), 0, 'no prices without the right');
    pass('price: it leaves the card when it is not sold, whoever has no right for prices sees no sums');
    await noSums.context().close();
    await page.context().close();
}

/** A shortage on the shelf → one need → the comparison. Returns the number of the need. */
async function needAndComparison(h, { cards, stock }) {
    const { root, actor, open, shot, pass, one } = h;
    const needs = async () => Number((await one('SELECT COUNT(*) AS n FROM procurement_needs WHERE warehouse_stock_id = $1', [stock.id])).n);
    const page = await open(actor('admin'), '/warehouse', 'desktop');
    await page.locator('.wh-sites > summary').click();
    await page.locator('.wh-site-select', { hasText: 'Синтетична рецепція' }).click();
    const row = page.locator('#stockTableBody tr', { hasText: 'Капці одноразові' });
    await row.locator('summary', { hasText: 'Ще дії' }).click();
    await shot(page, '23-stock-more');
    await row.getByRole('button', { name: 'Треба купити' }).click();
    await page.locator('#nf-facts', { hasText: 'На складі 12 пар' }).waitFor();
    assert.equal(await page.locator('#nf-quantity').inputValue(), '38', 'the count that lacks is offered');
    await page.locator('#nf-quantity').fill('0');
    await page.locator('#needForm [type="submit"]').click();
    await page.locator('#nf-quantity[aria-invalid="true"]').waitFor();
    await page.locator('#nf-quantity').fill('40');
    await page.locator('#nf-day').fill(addDays(today, 3));
    await page.locator('#nf-budget').fill('1500');
    await page.locator('#nf-requirements').fill('Одноразові, розмір 25–30 см');
    await shot(page, '23-need-form');
    await page.locator('#needForm [type="submit"]').dblclick();
    await page.locator('#needDialog #needTitle', { hasText: 'Капці одноразові' }).waitFor();
    await page.locator('#needCompare .need-offer').first().waitFor();
    assert.equal(await needs(), 1, 'a double press makes one need');
    const id = Number(page.url().split('#needs/')[1]);
    assert.ok(id, page.url());

    const top = page.locator('#needCompare > .need-offers > .need-offer');
    assert.deepEqual(await top.locator('header .sup-link').allInnerTexts(), ['Лінія догляду', 'Текстиль Плюс'], 'only offers that fit the day, the budget and the check');
    assert.match(await words(top.nth(0)), /Радимо 1 260 ₴ 40 пар .*40 × 29 ₴ = 1 160 ₴, доставка 100 ₴/);
    assert.match(await words(top.nth(1)), /1 360 ₴ 50 пар, на 10 більше, ніж треба на 100 ₴ дорожче/);
    await page.locator('.need-rest summary').click();
    const rest = await words(page.locator('.need-rest'));
    for (const part of ['Ранкова пошта', 'Дорожче за бюджет', 'Мʼякий крок', 'Ціна застаріла', 'Опт Простір', 'ще не перевірено', 'у валюті без курсу', 'Невідомий строк доставки']) assert.ok(rest.includes(part), part + ' | ' + rest);
    await shot(page, '24-comparison');
    await page.locator('[data-priority="speed"]').click();
    await page.locator('[data-priority="speed"][aria-pressed="true"]').waitFor();
    pass('need: the shortage is offered, a double press makes one need, the comparison counts the whole price and names reasons');

    // The reception counted the shelf and told the art director: it is the same shortage.
    const noSums = await open(actor('art_director'), '/warehouse#procurement', 'phone');
    await noSums.locator('.need-row', { hasText: 'Капці одноразові' }).waitFor();
    await noSums.getByRole('button', { name: '+ Потреба' }).click();
    assert.equal(await noSums.locator('#nf-budget-field').isVisible(), false, 'no sums without the money right');
    await noSums.locator('#nf-stock input').fill('капці');
    await noSums.locator('#nf-stock .sup-picks button').first().click();
    await noSums.locator('#nf-facts', { hasText: 'кількість не подвоїться' }).waitFor();
    await noSums.locator('#nf-reported').fill('100');
    await noSums.locator('#nf-note').fill('Порахували на рецепції');
    await noSums.locator('#nf-urgent').check();
    await noSums.locator('#needForm [type="submit"]').click();
    await noSums.locator('#needBody', { hasText: 'Порахували 100 пар, а за обліком 12 пар' }).waitFor();
    assert.equal(await needs(), 1);
    const joined = await words(noSums.locator('#needBody'));
    assert.ok(joined.includes('Кількість 40 пар'), 'the count is not added up | ' + joined);
    assert.ok(joined.includes('Порахували на рецепції'));
    assert.ok(!joined.includes('₴'), 'no sums without the right for prices');
    await shot(noSums, '25-need-no-sums-phone');
    await noSums.context().close();
    pass('need: the second report joins the first one, sums stay with those who may see them');

    // This tab still shows the need as it was before the report.
    await page.locator('[data-need-edit]').click();
    await page.locator('#nf-quantity').fill('45');
    await page.locator('#needForm [type="submit"]').click();
    await page.locator('#needFormError', { hasText: 'Оновіть' }).waitFor();
    assert.equal(await page.locator('#nf-quantity').inputValue(), '45', 'the text of the person stays');
    await page.reload();
    await page.locator('#needCompare .need-offer').first().waitFor();
    assert.ok((await words(page.locator('#needBody'))).includes('Порахували 100 пар'), 'the address opens the same need, fresh');
    pass('need: another tab is told about the change, a reload opens the same need');

    // The server fails, then answers; the supplier is opened from the need and «back» returns.
    await page.route('**/compare*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }));
    await page.locator('[data-priority="price"]').click();
    await page.locator('[data-compare-retry]').waitFor();
    await page.unroute('**/compare*');
    await page.locator('[data-compare-retry]').click();
    await top.first().waitFor();
    await top.first().locator('.sup-link').first().click();
    await page.locator('#supplierCard h3', { hasText: 'Лінія догляду' }).waitFor();
    await page.goBack();
    await page.locator('#needDialog #needTitle', { hasText: 'Капці одноразові' }).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#needDialog').waitFor({ state: 'hidden' });
    assert.ok(page.url().endsWith('#procurement'));
    pass('need: a failure is not an empty comparison, «back» and Escape work');

    // A role without purchases asks the server directly.
    for (const person of [actor('manager'), actor('reception'), actor('animator')]) {
        for (const [method, route, body] of [['GET', '/api/procurement/needs'], ['GET', `/api/procurement/needs/${id}`], ['POST', '/api/procurement/needs', { stockItemId: stock.id, quantity: 1 }], ['GET', `/api/procurement/needs/${id}/compare`]]) {
            assert.equal((await h.api(person, method, route, body)).status, 403, person.role + ' ' + method + ' ' + route);
        }
    }
    assert.equal((await h.api(actor('art_director'), 'GET', `/api/procurement/needs/${id}/compare`)).status, 403, 'nobody compares prices without the right for them');

    // A service: nobody has a price, then the price of a call appears.
    await page.getByRole('button', { name: '+ Потреба' }).click();
    await page.locator('input[name="nf-kind"][value="service"]').check();
    await page.locator('#nf-title').fill('Заміна розетки');
    await page.locator('#nf-category').selectOption('repair');
    await page.locator('#nf-unit').fill('виклик');
    await page.locator('#nf-quantity').fill('1');
    await page.locator('#needForm [type="submit"]').click();
    await page.locator('#needCompare', { hasText: 'Іскра Сервіс' }).waitFor();
    assert.ok((await words(page.locator('#needCompare'))).includes('Немає чинної ціни'));
    const call = await h.api(root, 'POST', `/api/contractors/${cards.electrician.id}/offers`, { kind: 'service', title: 'Виклик електрика', category: 'repair', unit: 'виклик', unitPrice: '800', deliveryPrice: '0', leadTimeDays: 1, sourceKind: 'call', sourceNote: 'Синтетичний майстер', checkedOn: today });
    assert.equal(call.status, 201);
    await page.locator('[data-priority="price"]').click();
    await page.locator('#needCompare .need-offer', { hasText: '800 ₴' }).waitFor();
    await page.locator('[data-need-close]').click();
    await page.locator('#needCloseForm [type="submit"]').click();
    await page.locator('#needCloseError:visible').waitFor();
    await page.locator('#needCloseReason').fill('Полагодили самі');
    await page.locator('#needCloseForm [type="submit"]').click();
    await page.locator('#needBody', { hasText: 'Закрито без закупівлі' }).waitFor();
    pass('service: compared by its category, closed with a reason; roles without purchases get 403');
    await page.context().close();
    return id;
}

/** The compact stock list: a table or cards by the room there is, a purchase begins under «Ще дії». */
async function stockList(view, { fits, shot }, name) {
    await view.locator('[data-page-tab="stock"]').click();
    const item = view.locator('#stockTableBody tr:visible, #stockCards .wh-card:visible', { hasText: 'Капці одноразові' });
    await item.locator('summary', { hasText: 'Ще дії' }).click();
    await item.getByRole('button', { name: 'Треба купити' }).scrollIntoViewIfNeeded();
    await fits(view, '#stockTab', name + ' stock');
    await shot(view, `29-stock-${name}`);
    await view.locator('[data-page-tab="procurement"]').click();
}

/** Every size, both themes: the stock, the list, the need with the comparison, both forms, a purchase that waits for a decision. */
async function everySize(h, { cards, needId, purchaseId }) {
    const { root, open, shot, fits, pass } = h;
    for (const size of ['small', 'phone', 'landscape', 'tablet', 'desktop', 'wide']) {
        await Promise.all((size === 'phone' || size === 'wide' ? [false, true] : [size === 'small']).map(async dark => {
            const view = await open(root, '/warehouse#procurement', size, { dark });
            const name = `${size}${dark ? '-dark' : ''}`;
            await stockList(view, h, name);
            await view.locator('.need-row').first().waitFor();
            await fits(view, '#procurementTab', name + ' purchases');
            await shot(view, `30-needs-${name}`);
            await view.getByRole('button', { name: '+ Потреба' }).click();
            await fits(view, '#needFormDialog', name + ' need form');
            await shot(view, `31-need-form-${name}`);
            await view.locator('#needForm .sup-close').click();
            await view.goto(h.origin + '/warehouse#needs/' + needId);
            await view.locator('#needCompare .need-offer').first().waitFor();
            await view.locator('.need-rest summary').click();
            await fits(view, '#needDialog', name + ' need');
            await shot(view, `32-need-${name}`);
            await view.locator('#needCompare .need-offer').first().scrollIntoViewIfNeeded();
            await shot(view, `33-comparison-${name}`);
            await view.goto(h.origin + '/warehouse#contractors/' + cards.care.id);
            await view.getByRole('button', { name: 'Оновити ціну' }).first().click();
            await view.locator('#of-more summary').click().catch(() => {});
            await fits(view, '#offerDialog', name + ' price form');
            await shot(view, `34-price-form-${name}`);
            await view.locator('#offerForm .sup-close').click();
            await view.goto(h.origin + '/warehouse#procurement/' + purchaseId);
            await view.locator('#procOrder .po-state--waiting').waitFor();
            assert.equal(await view.locator('dialog[open]').count(), 0, name + ': nothing lies over the purchase');
            await fits(view, '#procDetailModal .wh-modal', name + ' purchase');
            await shot(view, `35-purchase-${name}`);
            await view.locator('#procOrderStep form').first().scrollIntoViewIfNeeded();
            await shot(view, `36-decision-${name}`);
            await crmChat(h, root, size, { view });
            for (const [kind, text] of [['dearer', 'вища, ніж погодили'], ['waiting', 'чекає вашого погодження']]) {
                const card = view.locator('.chat-personal-card', { hasText: text }).last();
                await card.scrollIntoViewIfNeeded();
                await fits(view, '.chat-personal-card', name + ' personal card ' + kind);
                await shot(view, `37-crm-${kind}-${name}`);
            }
            await view.context().close();
        }));
    }
    pass('sizes 320–1440, portrait and landscape, both themes');
}

async function run() {
    const h = await openHarness();
    let failed = true;
    try {
        const seeded = await seedPrototype(h);
        await pricesInTheCard(h, seeded);
        await seedOffers(h, seeded);
        await orderAndReceipt(h, { ...seeded, needId: await needAndComparison(h, seeded) });
        await serviceDone(h, seeded);
        await everySize(h, { ...seeded, ...await waitingPurchase(h, seeded) });
        assert.deepEqual(h.errors, [], 'no errors of the page');
        failed = false;
    } finally { await h.finish(failed); }
}

if (require.main === module) run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
module.exports = { needAndComparison, pricesInTheCard, run, seedOffers };
