'use strict';

// Real clicks from the chosen offer to the goods on the shelf: draft, approval, order, receipt in parts, a service.
// Part of procurement-actual-app.js. Spec: docs/specs/suppliers.md, stage 4

const assert = require('node:assert/strict');
const { getKyivDateStr } = require('../../services/booking');
const { addDays } = require('../../services/suppliers/compare');

const today = getKyivDateStr();
const words = async locator => (await locator.innerText()).replace(/[\s\u00a0]+/g, ' ');
const inState = (page, state) => page.locator('#procOrder .po-state--' + state).waitFor();
const SEND = 'Надіслати на погодження';

/** `needId` is an open need for 40 pairs of slippers. Returns the number of the purchase. */
async function orderAndReceipt(h, { cards, stock, needId }) {
    const { root, actor, open, shot, pass, one, api } = h;
    const count = async (sql, params = []) => Number((await one(`SELECT COUNT(*) AS n FROM ${sql}`, params)).n);
    const onShelf = async () => (await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [stock.id])).quantity;
    const before = await onShelf();
    const manager = await open(actor('manager'), '/warehouse#needs/' + needId, 'desktop');
    const best = manager.locator('#needCompare .need-offer.is-best');

    // The first press reaches the server and its answer is lost, then two quick presses: one draft.
    await manager.route('**/draft', async route => { await route.fetch(); await route.abort(); }, { times: 1 });
    await best.locator('[data-draft]').click();
    await best.locator('.po-answer', { hasText: 'другої чернетки не буде' }).waitFor();
    await best.locator('[data-draft]').dblclick();
    await inState(manager, 'draft');
    const id = Number(manager.url().split('#procurement/')[1]);
    assert.ok(id, manager.url());
    assert.equal(await count('procurement_items WHERE COALESCE(warehouse_stock_id, stock_id) = $1', [stock.id]), 1);
    const draft = await words(manager.locator('#procDetailModal'));
    for (const part of ['1 260 ₴ товар 1 160 ₴, доставка 100 ₴', 'Лінія догляду', 'бюджет 1 500 ₴', '40 пар × 29 ₴ = 1 160 ₴']) assert.ok(draft.includes(part), part + ' | ' + draft);
    await shot(manager, '40-draft');
    // Nobody gets around the approval, not even the owner by a direct request.
    for (const [method, route, body] of [['POST', `orders/${id}/place`, {}], ['PUT', id, { status: 'purchased' }], ['POST', `${id}/complete`]]) {
        assert.equal((await api(root, method, '/api/procurement/' + route, body)).status, 409, method + ' ' + route);
    }
    pass('draft: a lost answer and a double press make one, nothing is ordered without an approval');

    await manager.route('**/request', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }), { times: 1 });
    await manager.getByRole('button', { name: SEND }).click();
    await manager.locator('#procOrderError', { hasText: 'не надіслано' }).waitFor();
    await manager.getByRole('button', { name: SEND }).dblclick();
    await inState(manager, 'waiting');
    assert.equal(await count('action_approvals WHERE subject_id = $1', [String(id)]), 1);
    assert.equal(await manager.getByRole('button', { name: /^Погодити/ }).count(), 0, 'a manager does not decide');
    const { factsHash } = (await api(actor('manager'), 'GET', '/api/procurement/orders/' + id)).data.order;
    for (const role of ['manager', 'admin', 'accountant', 'reception']) {
        assert.equal((await api(actor(role), 'POST', `/api/procurement/orders/${id}/decision`, { decision: 'approve', factsHash })).status, 403, role);
    }
    pass('approval: a failure sends nothing, a double press asks once, only the owner and the director decide');

    // The director reads the purchase on a phone while the manager changes the count.
    const director = await open(actor('director'), '/warehouse#procurement', 'phone', { dark: true });
    await director.locator('#procNotice', { hasText: 'чекає вашого погодження' }).waitFor();
    await shot(director, '41-notice-phone-dark');
    await director.locator('[data-show-waiting]').click();
    await inState(director, 'waiting');
    await shot(director, '42-decide-phone-dark');
    await manager.locator('[data-line-edit]').click();
    await manager.locator('[id^="po-quantity-"]').fill('0');
    await manager.locator('[data-line-form] [type="submit"]').click();
    await manager.locator('#procOrderError', { hasText: 'ціле число від 1' }).waitFor();
    await manager.locator('[id^="po-quantity-"]').fill('50');
    await manager.locator('[data-line-form] [type="submit"]').click();
    await inState(manager, 'changed');
    await shot(manager, '43-changed');
    await director.getByRole('button', { name: /^Погодити/ }).click();
    await director.locator('#procOrderError', { hasText: 'вже змінили' }).waitFor();
    await inState(director, 'changed');
    assert.match(await words(director.locator('#procOrder')), /1 550 ₴ .*Дорожче за бюджет/);
    assert.equal(await count("action_approvals WHERE subject_id = $1 AND state = 'approved'", [String(id)]), 0);
    pass('approval: another count takes it back, an open window of the director approves nothing old');

    // Over the budget: a reason first. The director refuses, the same terms cannot be asked again.
    await manager.getByRole('button', { name: SEND }).click();
    await manager.locator('#po-reason[aria-invalid="true"]').waitFor();
    await manager.locator('#po-reason').fill('Запас на два свята');
    await manager.getByRole('button', { name: SEND }).click();
    await inState(manager, 'waiting');
    await director.reload();
    await inState(director, 'waiting');
    assert.ok((await words(director.locator('#procOrder'))).includes('Запас на два свята'));
    await director.getByRole('button', { name: 'Відхилити', exact: true }).click();
    await director.getByRole('button', { name: 'Відхилити закупівлю' }).click();
    await director.locator('#procOrderError', { hasText: 'чому відхиляєте' }).waitFor();
    await director.locator('#po-comment').fill('Візьміть 40, цього досить');
    await director.getByRole('button', { name: 'Відхилити закупівлю' }).click();
    await inState(director, 'rejected');
    await manager.reload();
    await inState(manager, 'rejected');
    assert.ok((await words(manager.locator('#procOrder'))).includes('Візьміть 40, цього досить'));
    await shot(manager, '44-rejected');
    await manager.getByRole('button', { name: SEND }).click();
    await manager.locator('#procOrderError', { hasText: 'вже відхилили' }).waitFor();
    await manager.locator('[data-line-edit]').click();
    await manager.locator('[id^="po-quantity-"]').fill('40');
    await manager.locator('[data-line-form] [type="submit"]').click();
    await inState(manager, 'draft');
    await manager.getByRole('button', { name: SEND }).click();
    await inState(manager, 'waiting');
    await director.reload();
    await director.getByRole('button', { name: /^Погодити/ }).click();
    await inState(director, 'approved');
    pass('approval: a refusal needs a reason and is seen by the manager, the same terms are not asked twice');

    // The supplier has a new price: the approval for the old one is worth nothing.
    const [offer] = (await api(actor('manager'), 'GET', `/api/contractors/${cards.care.id}/card`)).data.supplier.offers.filter(item => item.stockItemId === stock.id);
    const renewed = await api(actor('manager'), 'POST', `/api/contractors/${cards.care.id}/offers`, {
        previousOfferId: offer.id, unitPrice: '30', deliveryPrice: '100', minOrderQuantity: 20, packSize: 10, leadTimeDays: 2, availableQuantity: 120, sourceKind: 'call', sourceNote: 'Марта', checkedOn: today
    });
    assert.equal(renewed.status, 201, JSON.stringify(renewed.data));
    await manager.reload();
    await manager.locator('#procOrder .need-reasons .is-hard', { hasText: 'іншу ціну' }).waitFor();
    assert.equal(await manager.getByRole('button', { name: 'Позначити як замовлене' }).count(), 0);
    await manager.getByRole('button', { name: 'Порівняти пропозиції' }).click();
    await best.locator('[data-draft]').click();
    await inState(manager, 'changed');
    assert.match(await words(manager.locator('#procOrder')), /1 300 ₴/);
    await manager.getByRole('button', { name: SEND }).click();
    await inState(manager, 'waiting');
    await director.reload();
    await director.getByRole('button', { name: 'Погодити 1 300 ₴' }).click();
    await inState(director, 'approved');
    await shot(director, '45-approved-phone-dark');
    await director.context().close();
    pass('approval: a new price of the supplier takes it back, the comparison puts the new price into the same purchase');

    await manager.reload();
    await manager.locator('#po-number').fill('ЛД-77');
    await manager.locator('#po-promised').fill(addDays(today, 1));
    await shot(manager, '46-place');
    await manager.getByRole('button', { name: 'Позначити як замовлене' }).dblclick();
    await inState(manager, 'ordered');
    assert.ok((await words(manager.locator('#procOrder'))).includes('№ ЛД-77'));
    assert.deepEqual([await count("action_approvals WHERE subject_id = $1 AND state = 'used'", [String(id)]), await count("procurement_journal WHERE procurement_list_id = $1 AND event = 'order.placed'", [id])], [1, 1]);
    pass('order: marked once with its number, the approval is spent');

    // A part comes: received on a phone, the answer is lost; the other tab still waits for everything.
    const phone = await open(actor('manager'), '/warehouse#procurement/' + id, 'phone');
    await phone.locator('[id^="proc-receive-"]').fill('41');
    await phone.getByRole('button', { name: 'Прийняти на склад' }).click();
    await phone.locator('#procOrderError', { hasText: 'від 1 до 40' }).waitFor();
    await phone.locator('[id^="proc-receive-"]').fill('15');
    await shot(phone, '47-receive-phone');
    await phone.route('**/receive', async route => { await route.fetch(); await route.abort(); }, { times: 1 });
    await phone.getByRole('button', { name: 'Прийняти на склад' }).dblclick();
    await inState(phone, 'partial');
    await phone.locator('#procOrderError', { hasText: 'приймання записано: отримано 15 з 40' }).waitFor();
    assert.equal(await onShelf(), before + 15);
    await manager.getByRole('button', { name: 'Прийняти на склад' }).click();
    await inState(manager, 'partial');
    await manager.locator('#procOrderError', { hasText: 'вже змінено' }).waitFor();
    assert.equal(await onShelf(), before + 15, 'the other tab is told and receives nothing');
    assert.equal(await manager.locator('[id^="proc-receive-"]').inputValue(), '25');
    await manager.locator('[id^="proc-final-"]').fill('31,50');
    await manager.getByRole('button', { name: 'Прийняти на склад' }).click();
    await inState(manager, 'delivered');
    assert.equal(await onShelf(), before + 40);
    assert.match(await words(manager.locator('#procOrder')), /погодили 30 ₴, а 25 пар прийняли по 31,50 ₴/);
    await manager.locator('#procOrderStep .sup-history summary').click();
    const story = await words(manager.locator('#procOrderStep .sup-history'));
    for (const part of ['Отримано: Капці одноразові 25–30 см, 25 пар', 'Позначено як замовлене', 'Відхилено', 'Погодження скасовано', 'Підготовлено чернетку: Лінія догляду, 40 пар']) assert.ok(story.includes(part), part + ' | ' + story);
    await shot(manager, '48-delivered');
    await manager.locator('[data-order-need]').click();
    await manager.locator('#needBody', { hasText: 'Отримано за закупівлею' }).waitFor();
    pass('receipt: parts, two tabs and a double press count once, a dearer invoice is shown, the need is closed');
    await phone.context().close();
    await manager.context().close();
    return id;
}

/** A call of an electrician: approved by the owner at once, done without any stock. */
async function serviceDone(h, { cards }) {
    const { root, open, pass, one, api, verify } = h;
    await verify(cards.electrician.id);
    const rows = async () => Number((await one('SELECT COUNT(*) AS n FROM warehouse_stock')).n);
    const before = await rows();
    const need = (await api(root, 'POST', '/api/procurement/needs', { kind: 'service', category: 'repair', title: 'Світло в залі', quantity: 1, unit: 'виклик' })).data.need;
    const page = await open(root, '/warehouse#needs/' + need.id, 'phone');
    const card = page.locator(`#needCompare .need-offer:has([data-supplier-open="${cards.electrician.id}"])`);
    await card.locator('[data-draft]').click();
    await inState(page, 'draft');
    await page.getByRole('button', { name: /^Погодити/ }).click();
    await inState(page, 'approved');
    await page.getByRole('button', { name: 'Позначити як замовлене' }).click();
    await inState(page, 'ordered');
    assert.equal(await page.getByRole('button', { name: 'Прийняти на склад' }).count(), 0);
    await page.getByRole('button', { name: 'Роботу виконано' }).click();
    await page.locator('.confirm-overlay .confirm-ok').click();
    await page.locator('#procDetailModal').waitFor({ state: 'hidden' });
    assert.equal((await one('SELECT status FROM procurement_needs WHERE id = $1', [need.id])).status, 'closed');
    assert.equal(await rows(), before);
    pass('service: the owner approves an own purchase in one press, the work is accepted without any stock row');
    await page.context().close();
}

/** One purchase that waits for a decision, for the check of every size. */
async function waitingPurchase(h, { stock }) {
    const { actor, api } = h;
    const manager = actor('manager');
    const need = (await api(manager, 'POST', '/api/procurement/needs', { stockItemId: stock.id, quantity: 60, neededOn: addDays(today, 3), budgetAmount: '1700' })).data.need;
    const { comparison } = (await api(manager, 'GET', `/api/procurement/needs/${need.id}/compare`)).data;
    const chosen = comparison.rest.find(item => !item.reasons.some(reason => reason.hard));
    const reason = 'Постачальник із найшвидшою доставкою, інші не встигають до свята';
    const { purchaseId } = (await api(manager, 'POST', `/api/procurement/needs/${need.id}/draft`, { offerId: chosen.offerId, reason })).data;
    const { order } = (await api(manager, 'GET', '/api/procurement/orders/' + purchaseId)).data;
    assert.equal((await api(manager, 'POST', `/api/procurement/orders/${purchaseId}/request`, { factsHash: order.factsHash })).status, 200);
    return { needId: need.id, purchaseId };
}

module.exports = { orderAndReceipt, serviceDone, waitingPurchase };
