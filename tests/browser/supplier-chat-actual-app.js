'use strict';

// Real app, disposable database, real clicks: «Закінчуються капці, залишилось 100 шт» from the chat to the goods on the shelf, with
// everything that may go wrong on the way. Every name and price is invented. Spec: docs/specs/suppliers.md, stage 5
// Run: npm run test:browser:supplier-chat (needs TEST_DATABASE_URL, see scripts/run-isolated-postgres-tests.js)

const assert = require('node:assert/strict');
const { until } = require('../helpers/suppliers-fixture');
const { declineNotifications } = require('./chat-threads-layout-browser-smoke');
const { seedOffers } = require('./procurement-actual-app');
const { openHarness, seedPrototype } = require('./suppliers-actual-app');
const { getKyivDateStr } = require('../../services/booking');
const { addDays } = require('../../services/suppliers/compare');

const today = getKyivDateStr();
const words = async locator => (await locator.innerText()).replace(/[\s\u00a0]+/g, ' ');
const dayText = day => new Date(day + 'T00:00:00Z').toLocaleDateString('uk-UA', { day: 'numeric', month: 'long', timeZone: 'UTC' });
const inState = (page, state) => page.locator('#procOrder .po-state--' + state).waitFor();
const SEND = 'Надіслати на погодження';
const WORDS = 'Закінчуються капці, залишилось 100 шт';

async function chatOf(h, person, size, options) {
    const page = await h.open(person, '/chat.html?channelId=' + h.general.id, size, options);
    await page.waitForSelector('#chatInput:not([disabled])');
    await declineNotifications(page);
    return page;
}
const message = (page, id) => page.locator(`.chat-message[data-message-id="${id}"]`);
/** What the chat says under the message now. The page is not reloaded: the news comes by itself. */
const saysUnder = (page, id, text) => message(page, id).locator('[data-record-card]', { hasText: text }).waitFor();
async function menuOf(page, id) {
    await message(page, id).locator('.chat-bubble-content').click({ button: 'right' });
    await page.locator('#chatContextMenu [data-action="copy"]').waitFor();
    return page.locator('#chatContextMenu [data-action="purchase-need"]');
}
async function write(h, page, text) {
    await page.locator('#chatInput').fill(text);
    await page.locator('#chatSendBtn').click();
    const row = await until(() => h.one('SELECT id FROM chat_messages WHERE content = $1 ORDER BY id DESC LIMIT 1', [text]), 'the message');
    await message(page, row.id).waitFor();
    return Number(row.id);
}

/** From the words to the form and the need: who may, what is filled in, a failure, a repeated press. */
async function fromWordsToNeed(h, { stock }) {
    const { actor, open, shot, pass, one, api } = h;
    const needs = async () => Number((await one('SELECT COUNT(*) AS n FROM procurement_needs WHERE warehouse_stock_id = $1', [stock.id])).n);
    const reception = await chatOf(h, actor('reception'), 'phone');
    const said = await write(h, reception, WORDS);
    assert.equal(await (await menuOf(reception, said)).isVisible(), false, 'the reception has no purchases');
    await reception.keyboard.press('Escape');
    const manager = await chatOf(h, actor('manager'), 'phone');
    assert.equal(await (await menuOf(manager, said)).isVisible(), false, 'a manager has no purchases');
    await manager.context().close();

    const buyer = await chatOf(h, actor('admin'), 'desktop');
    const item = await menuOf(buyer, said);
    await shot(buyer, '50-message-menu');
    await buyer.route('**/needs/message/*', route => route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }), { times: 1 });
    await item.click();
    await buyer.locator('#needBody [data-need-retry]').waitFor();
    await buyer.locator('#needBody [data-need-retry]').click();
    await buyer.locator('#needFormDialog[open] #nf-facts', { hasText: 'На складі 12 пар' }).waitFor();
    assert.match(await words(buyer.locator('#needFormSource')), /чат «.+»: Закінчуються капці, залишилось 100 шт Назву й стан побачать усі в цьому чаті/);
    assert.match(await words(buyer.locator('#nf-stock .sup-picked')), /Капці одноразові 25–30 см/);
    assert.deepEqual([await buyer.locator('#nf-reported').inputValue(), await buyer.locator('#nf-quantity').inputValue()], ['100', '38']);
    await buyer.locator('#nf-quantity').fill('40');
    await buyer.locator('#nf-day').fill(addDays(today, 3));
    await buyer.locator('#nf-budget').fill('1500');
    await shot(buyer, '51-need-from-chat');
    await buyer.locator('#needForm [type="submit"]').dblclick();
    await buyer.locator('#needBody', { hasText: 'Порахували 100 пар, а за обліком 12 пар' }).waitFor();
    await buyer.locator('#needCompare .need-offer').first().waitFor();
    assert.equal(await needs(), 1, 'a double press makes one need');
    assert.ok((await words(buyer.locator('#needBody'))).includes(WORDS), 'the words stay with the need');
    await shot(buyer, '52-need-with-words');
    const needId = Number(buyer.url().split('#needs/')[1]);
    assert.ok(needId, buyer.url());
    pass('chat: the words fill the form, a failure can be repeated, a double press makes one need, the reception has no such button');

    await saysUnder(reception, said, 'Записано, шукаємо постачальника');
    assert.equal(await message(reception, said).locator('a[href*="needs"]').count(), 0, 'no link without the right');
    await shot(reception, '53-chat-reception-phone');
    await buyer.goBack();
    await saysUnder(buyer, said, 'Записано');
    assert.ok(buyer.url().includes('/chat'), '«back» leads to the chat and not to the same form');
    // The same message once more: CRM leads to the need that is already there.
    await (await menuOf(buyer, said)).click();
    await buyer.locator('#needFormSource [data-open-need]', { hasText: 'Уже записано: Капці одноразові' }).click();
    await buyer.locator('#needDialog #needTitle', { hasText: 'Капці одноразові' }).waitFor();
    assert.ok(buyer.url().endsWith('#needs/' + needId));
    // Somebody else writes about the same shortage: it joins, the count is not added up.
    const other = await chatOf(h, actor('animator'), 'phone', { dark: true });
    const second = await write(h, other, 'Капці скоро закінчаться!');
    await buyer.goto(h.origin + '/warehouse#needs/message-' + second);
    await buyer.locator('#nf-facts', { hasText: 'кількість не подвоїться' }).waitFor();
    await buyer.locator('#nf-quantity').fill('40');
    await buyer.locator('#needForm [type="submit"]').click();
    await saysUnder(other, second, 'Записано, шукаємо постачальника');
    assert.equal(await needs(), 1);
    assert.equal((await one('SELECT quantity FROM procurement_needs WHERE id = $1', [needId])).quantity, 40);
    await other.context().close();
    // Past the page: a role without purchases, and words from a chat that this person does not read.
    for (const role of ['manager', 'reception', 'animator']) {
        for (const route of ['needs/message/' + said, 'needs/' + needId, `needs/${needId}/compare`]) assert.equal((await api(actor(role), 'GET', '/api/procurement/' + route)).status, 403, role + ' ' + route);
        assert.equal((await api(actor(role), 'POST', '/api/procurement/needs', { stockItemId: stock.id, quantity: 1, source: { kind: 'chat', messageId: said } })).status, 403, role);
    }
    pass('chat: the state comes to the open chat by itself, a second message joins the same need, roles without purchases get 403');
    return { reception, buyer, said, second, needId };
}

/** The same need: comparison with an old price marked, draft, approval, a change that takes it back, order, receipt in two parts. */
async function fromNeedToShelf(h, { cards, stock }, { reception, buyer, said, second, needId }) {
    const { actor, open, shot, pass, one, api } = h;
    const count = async (sql, params) => Number((await one(`SELECT COUNT(*) AS n FROM ${sql}`, params)).n);
    const onShelf = async () => (await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [stock.id])).quantity;
    await buyer.goto(h.origin + '/warehouse#needs/' + needId);
    const best = buyer.locator('#needCompare .need-offer.is-best');
    await best.locator('.sup-link', { hasText: 'Лінія догляду' }).waitFor();
    await buyer.locator('.need-rest summary').click();
    assert.match(await words(buyer.locator('.need-rest')), /Мʼякий крок .*Ціна застаріла/);
    await shot(buyer, '54-comparison');
    await best.locator('[data-draft]').dblclick();
    await inState(buyer, 'draft');
    const id = Number(buyer.url().split('#procurement/')[1]);
    assert.equal(await count('procurement_items WHERE COALESCE(warehouse_stock_id, stock_id) = $1', [stock.id]), 1, 'one purchase');
    await saysUnder(reception, said, 'Готуємо закупівлю');
    await buyer.getByRole('button', { name: SEND }).click();
    await inState(buyer, 'waiting');
    await saysUnder(reception, said, 'Закупівля чекає погодження');
    const { factsHash } = (await api(actor('admin'), 'GET', '/api/procurement/orders/' + id)).data.order;
    for (const role of ['manager', 'admin', 'accountant', 'art_director', 'reception']) assert.equal((await api(actor(role), 'POST', `/api/procurement/orders/${id}/decision`, { decision: 'approve', factsHash })).status, 403, role);
    assert.equal((await api(actor('admin'), 'POST', `/api/procurement/orders/${id}/place`, { factsHash })).status, 409, 'no order without an approval');
    pass('order: the best offer goes into one draft, an old price is marked, only the owner and the director may decide');

    const director = await open(actor('director'), '/warehouse#procurement/' + id, 'phone', { dark: true });
    await director.getByRole('button', { name: 'Погодити 1 260 ₴' }).click();
    await inState(director, 'approved');
    await saysUnder(reception, said, 'Погоджено, замовляємо');
    // Another count and then another price: each takes the approval back.
    await buyer.reload();
    await buyer.locator('[data-line-edit]').click();
    await buyer.locator('[id^="po-quantity-"]').fill('50');
    await buyer.locator('[data-line-form] [type="submit"]').click();
    await inState(buyer, 'changed');
    await saysUnder(reception, said, 'Готуємо закупівлю');
    assert.equal(await count("action_approvals WHERE subject_id = $1 AND state = 'approved'", [String(id)]), 0);
    assert.equal(await buyer.getByRole('button', { name: 'Позначити як замовлене' }).count(), 0);
    await shot(buyer, '55-approval-gone');
    await buyer.getByRole('button', { name: SEND }).click();
    await buyer.locator('#po-reason[aria-invalid="true"]').waitFor();
    await buyer.locator('#po-reason').fill('Запас на два свята');
    await buyer.getByRole('button', { name: SEND }).click();
    await inState(buyer, 'waiting');
    await director.reload();
    await director.getByRole('button', { name: 'Погодити 1 550 ₴' }).click();
    await inState(director, 'approved');
    const [offer] = (await api(actor('admin'), 'GET', `/api/contractors/${cards.care.id}/card`)).data.supplier.offers.filter(row => row.stockItemId === stock.id);
    assert.equal((await api(actor('admin'), 'POST', `/api/contractors/${cards.care.id}/offers`, {
        previousOfferId: offer.id, unitPrice: '30', deliveryPrice: '100', minOrderQuantity: 20, packSize: 10, leadTimeDays: 2, availableQuantity: 120, sourceKind: 'call', sourceNote: 'Марта', checkedOn: today
    })).status, 201);
    await buyer.reload();
    await buyer.locator('#procOrder .need-reasons .is-hard', { hasText: 'іншу ціну' }).waitFor();
    assert.equal(await buyer.getByRole('button', { name: 'Позначити як замовлене' }).count(), 0, 'the approval was for the old price');
    await buyer.getByRole('button', { name: 'Порівняти пропозиції' }).click();
    await best.locator('[data-draft]').click();
    await inState(buyer, 'changed');
    await buyer.getByRole('button', { name: SEND }).click();
    await inState(buyer, 'waiting');
    await director.reload();
    await director.getByRole('button', { name: /^Погодити/ }).click();
    await inState(director, 'approved');
    await director.context().close();
    pass('approval: another count and another price take it back, each time it is asked again');

    const { items: [line] } = (await api(actor('admin'), 'GET', '/api/procurement/' + id)).data;
    const [half, whole] = [Math.floor(line.quantity / 2), line.quantity];
    const before = await onShelf();
    await buyer.reload();
    await buyer.locator('#po-promised').fill(addDays(today, 1));
    await buyer.getByRole('button', { name: 'Позначити як замовлене' }).dblclick();
    await inState(buyer, 'ordered');
    await saysUnder(reception, said, 'Замовлено, чекаємо ' + dayText(addDays(today, 1)));
    await buyer.locator('[id^="proc-receive-"]').fill(String(half));
    await buyer.route('**/receive', async route => { await route.fetch(); await route.abort(); }, { times: 1 });
    await buyer.getByRole('button', { name: 'Прийняти на склад' }).dblclick();
    await inState(buyer, 'partial');
    await saysUnder(reception, said, 'Приїхала частина');
    assert.equal(await onShelf(), before + half, 'a lost answer and a double press count once');
    await shot(reception, '56-chat-partial-phone');
    await buyer.getByRole('button', { name: 'Прийняти на склад' }).click();
    await inState(buyer, 'delivered');
    assert.equal(await onShelf(), before + whole);
    await Promise.all([saysUnder(reception, said, 'Отримано'), saysUnder(reception, second, 'Отримано')]);
    assert.deepEqual(await one('SELECT status FROM procurement_needs WHERE id = $1', [needId]), { status: 'closed' });
    assert.equal(await count('procurement_needs WHERE warehouse_stock_id = $1', [stock.id]), 1);
    const card = await words(message(reception, said));
    assert.doesNotMatch(card, /₴|Лінія|свята/, 'no sum, supplier or reason in the chat');
    await shot(reception, '57-chat-received-phone');
    await buyer.context().close();
    await reception.context().close();
    pass('receipt: two parts, a repeated press counts once, the shelf and both messages in the chat say that it came');
    return id;
}

/** «Не працює розетка»: nothing of it is in the warehouse, so the person says that it is a service. */
async function electrician(h) {
    const { actor, shot, pass, one } = h;
    const reception = await chatOf(h, actor('reception'), 'phone', { dark: true });
    const said = await write(h, reception, 'На рецепції не працює розетка, потрібен електрик');
    const buyer = await h.open(actor('admin'), '/warehouse#needs/message-' + said, 'phone');
    await buyer.locator('#needFormDialog[open]').waitFor();
    await buyer.locator('input[name="nf-kind"][value="service"]').check();
    await buyer.locator('#nf-title').fill('Полагодити розетку');
    await buyer.locator('#nf-category').selectOption('repair');
    await buyer.locator('#nf-unit').fill('виклик');
    await buyer.locator('#nf-quantity').fill('1');
    await shot(buyer, '58-service-from-chat-phone');
    await buyer.locator('#needForm [type="submit"]').click();
    await buyer.locator('#needCompare', { hasText: 'Іскра Сервіс' }).waitFor();
    await saysUnder(reception, said, 'Записано, шукаємо виконавця');
    await buyer.locator('[data-need-close]').click();
    await buyer.locator('#needCloseReason').fill('Полагодили самі, вимикач на щитку');
    await buyer.locator('#needCloseForm [type="submit"]').click();
    await saysUnder(reception, said, 'Вирішили не замовляти');
    assert.doesNotMatch(await words(message(reception, said)), /щитку/, 'the reason is for those who buy');
    await shot(reception, '59-chat-service-phone-dark');
    assert.equal((await one('SELECT status FROM procurement_needs ORDER BY id DESC LIMIT 1')).status, 'cancelled');
    await buyer.context().close();
    await reception.context().close();
    pass('service: written in the chat, compared by its category, closed without a purchase; the reason is not told in the chat');
    return said;
}

/** An empty shelf is easier to show than to describe: a photo without a word is enough for a need, and has its state under it. */
async function photoWithoutWords(h, { stock }) {
    const { actor, shot, fits, pass, one, api } = h;
    const said = Number((await api(actor('reception'), 'POST', `/api/chat/channels/${h.general.id}/messages`, { content: '📷 Фото' })).data.id);
    await one('UPDATE chat_messages SET metadata = $2 WHERE id = $1 RETURNING id', [said, { file: { type: 'image', url: '/images/empty-state.png', name: 'polytsia.png' } }]);
    await one("INSERT INTO warehouse_stock (name, quantity, unit, location_id) SELECT 'Фотопапір A4', 3, 'пачка', location_id FROM warehouse_stock WHERE id = $1 RETURNING id", [stock.id]);
    const reception = await chatOf(h, actor('reception'), 'phone');
    const buyer = await chatOf(h, actor('admin'), 'desktop');
    await message(buyer, said).locator('.chat-attached-image').click({ button: 'right' });
    await buyer.locator('#chatContextMenu [data-action="purchase-need"]').click();
    await buyer.locator('#needFormDialog[open] #needFormSource', { hasText: 'Фото' }).waitFor();
    assert.deepEqual((await api(actor('admin'), 'GET', '/api/procurement/needs/message/' + said)).data.hint, { reportedQuantity: null, stockItem: null, search: '' }, 'the word «Фото» is written by the chat, it is not about photo paper');
    assert.equal(await buyer.locator('#nf-stock .sup-picked').isVisible(), false);
    await buyer.context().close();
    assert.equal((await api(actor('admin'), 'POST', '/api/procurement/needs', { stockItemId: stock.id, quantity: 10, source: { kind: 'chat', messageId: said } })).status, 201);
    for (const reload of [false, true]) {
        if (reload) await reception.reload();
        await saysUnder(reception, said, 'Записано, шукаємо постачальника');
        const [photo, title, frame] = await Promise.all(['.chat-attached-image', '[data-record-card] strong', '.chat-bubble'].map(part => message(reception, said).locator(part).boundingBox()));
        assert.ok(title.y >= photo.y + photo.height && title.x >= frame.x + 8 && title.x + title.width <= frame.x + frame.width - 8, 'under the photo and inside the frame');
        await fits(reception, `.chat-message[data-message-id="${said}"] [data-record-card]`, 'card under a photo');
        await shot(reception, '59-chat-photo-phone' + (reload ? '-again' : ''));
    }
    await reception.context().close();
    pass('photo: a picture without words gives a need, its state comes under the picture at once and stays after a reload');
}

async function everySize(h, { said, service }) {
    const { root, shot, fits, pass, api, actor } = h;
    const fresh = Number((await api(actor('reception'), 'POST', `/api/chat/channels/${h.general.id}/messages`, { content: 'Немає рушників для рук, залишилось 2 упаковки' })).data.id);
    for (const size of ['small', 'phone', 'landscape', 'tablet', 'desktop', 'wide']) {
        await Promise.all((size === 'phone' || size === 'wide' ? [false, true] : [size === 'small']).map(async dark => {
            const name = `${size}${dark ? '-dark' : ''}`;
            const view = await chatOf(h, root, size, { dark });
            await saysUnder(view, said, 'Отримано');
            await saysUnder(view, service, 'Вирішили не замовляти');
            await message(view, said).scrollIntoViewIfNeeded();
            // Only the card: the quick buttons over a message belong to the chat and are for a mouse.
            await fits(view, `.chat-message[data-message-id="${said}"] [data-record-card]`, name + ' card in the chat');
            await shot(view, `60-chat-card-${name}`);
            await view.goto(h.origin + '/warehouse#needs/message-' + fresh);
            await view.locator('#needFormDialog[open] #nf-reported').waitFor();
            assert.equal(await view.locator('#nf-reported').inputValue(), '2');
            await fits(view, '#needFormDialog', name + ' form from the chat');
            await shot(view, `61-form-from-chat-${name}`);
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
        const care = await h.api(h.actor('admin'), 'POST', `/api/contractors/${seeded.cards.care.id}/offers`, {
            stockItemId: seeded.stock.id, unitPrice: '29', deliveryPrice: '100', minOrderQuantity: 20, packSize: 10, leadTimeDays: 2, availableQuantity: 120, sourceKind: 'price_list', sourceNote: 'Марта, синтетичний прайс', checkedOn: today
        });
        assert.equal(care.status, 201, JSON.stringify(care.data));
        await seedOffers(h, seeded);
        const begun = await fromWordsToNeed(h, seeded);
        await fromNeedToShelf(h, seeded, begun);
        const service = await electrician(h);
        await photoWithoutWords(h, seeded);
        await everySize(h, { said: begun.said, service });
        assert.deepEqual(h.errors, [], 'no errors of the page');
        failed = false;
    } finally { await h.finish(failed); }
}

if (require.main === module) run().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
module.exports = { run };
