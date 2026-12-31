'use strict';

// Prices with a date and a source, needs and the comparison of offers, against the running app and real PostgreSQL.
// The numbers follow the approved prototype (docs/specs/suppliers.md), every name is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSuppliersFixture } = require('../helpers/suppliers-fixture');
const { getKyivDateStr } = require('../../services/booking');
const { addDays } = require('../../services/suppliers/compare');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('suppliers: prices, needs and comparison', { skip: !enabled }, async t => {
    const f = await createSuppliersFixture();
    const { db, root, api, actor, addStock, addSupplier, card, verify, hidePrices, one } = f;
    const [director, manager, buyer, accountant, artDirector, reception, animator] = ['director', 'manager', 'admin', 'accountant', 'art_director', 'reception', 'animator'].map(actor);
    t.after(async () => {
        await db.end();
        await require('../../db').pool.end();
    });
    const today = getKyivDateStr();
    const count = async (sql, params) => Number((await one(`SELECT COUNT(*) AS n FROM ${sql}`, params)).n);
    const slippers = await addStock({ name: 'Капці одноразові QA', quantity: 0, min: 50, sku: 'SL-01-QA' });
    const price = (person, supplierId, body) => api(person, 'POST', `/api/contractors/${supplierId}/offers`, {
        stockItemId: slippers.id, unitPrice: '29', deliveryPrice: '100', sourceKind: 'price_list', sourceNote: 'Синтетичний прайс', checkedOn: today, ...body
    });

    const care = await addSupplier('Лінія догляду Q3');

    await t.test('a price keeps its date, source and every earlier version', async () => {
        const first = await price(buyer, care.id, { unitPrice: '28,1250', packSize: 10, minOrderQuantity: 20, leadTimeDays: 2, availableQuantity: 120, checkedOn: addDays(today, -3) });
        assert.equal(first.status, 201, JSON.stringify(first.data));
        const [offer] = first.data.supplier.offers;
        assert.deepEqual([offer.unitPrice, offer.deliveryPrice, offer.unit, offer.title, offer.sourceLabel, offer.checkedOn, offer.freshUntil, offer.isStale, offer.createdBy],
            ['28.1250', '100.00', 'пара', 'Капці одноразові QA', 'Прайс', addDays(today, -3), addDays(today, 27), false, buyer.user.name]);
        const second = await price(root, care.id, { previousOfferId: offer.id, unitPrice: '29', packSize: 10, minOrderQuantity: 20, leadTimeDays: 2, availableQuantity: 120 });
        assert.equal(second.status, 201);
        assert.deepEqual(second.data.supplier.offers.map(item => [item.unitPrice, item.previousOfferId]), [['29.0000', offer.id]]);
        const history = await api(buyer, 'GET', `/api/contractors/${care.id}/offers/${offer.id}/history`);
        assert.deepEqual(history.data.versions.map(item => [item.unitPrice, item.closedReason]), [['29.0000', null], ['28.1250', 'replaced']]);
        // The other tab still shows the old price: it is told, and nothing is written.
        const late = await price(buyer, care.id, { previousOfferId: offer.id, unitPrice: '1' });
        assert.deepEqual([late.status, late.data.code], [409, 'offer_changed']);
        assert.equal((await card(root, care.id)).offers.length, 1);
        assert.deepEqual((await card(root, care.id)).history.slice(0, 2).map(item => item.event), ['offer.replaced', 'offer.added']);
        await assert.rejects(db.query('UPDATE supplier_offers SET unit_price = 1 WHERE id = $1', [offer.id]), /not rewritten/);
        await assert.rejects(db.query('UPDATE supplier_offers SET closed_at = NULL, closed_reason = NULL WHERE id = $1', [offer.id]), /not rewritten/);
    });

    await t.test('the form is checked on the server', async () => {
        for (const [body, field] of [[{ unitPrice: '0' }, 'unitPrice'], [{ unitPrice: 'багато' }, 'unitPrice'], [{ sourceKind: 'слух' }, 'sourceKind'],
            [{ sourceNote: '' }, 'sourceNote'], [{ checkedOn: addDays(today, 1) }, 'checkedOn'], [{ checkedOn: '' }, 'checkedOn'], [{ validUntil: addDays(today, -1) }, 'validUntil'],
            [{ checkedOn: '2020-01-01', validUntil: '2099-01-01' }, 'validUntil'], [{ validUntil: addDays(today, 366) }, 'validUntil'],
            [{ sourceUrl: 'javascript:alert(1)' }, 'sourceUrl'], [{ packSize: 0 }, 'packSize'], [{ currency: 'BTC' }, 'currency'], [{ taxPercent: '101' }, 'taxPercent']]) {
            const answer = await price(buyer, care.id, body);
            assert.deepEqual([answer.status, answer.data.field], [400, field], JSON.stringify(body));
        }
        assert.equal((await price(buyer, care.id, { stockItemId: 99999999 })).status, 404);
        assert.equal((await price(buyer, 99999999, {})).status, 404);
    });

    await t.test('one press is one price, and only people who see money work with prices', async () => {
        const other = await addSupplier('Подвійна ціна QA');
        const presses = await Promise.all([1, 2, 3].map(() => price(buyer, other.id, { requestKey: 'one-press-of-the-button' })));
        assert.deepEqual(presses.map(answer => answer.status).sort(), [200, 200, 201]);
        assert.equal(await count('supplier_offers WHERE contractor_id = $1', [other.id]), 1);
        // The answer was lost and the person corrected the price in the same form: it is not swallowed.
        const corrected = await price(buyer, other.id, { requestKey: 'one-press-of-the-button', unitPrice: '31' });
        assert.deepEqual([corrected.status, corrected.data.code], [409, 'offer_saved']);
        assert.equal((await price(buyer, other.id, { requestKey: 'one-press-of-the-button', unitPrice: '29,00', deliveryPrice: '100.0' })).status, 200, 'the same price written another way');
        for (const body of [{ taxPercent: '20' }, { commissionPercent: '2' }, { leadTimeDays: 4 }, { extraAmount: '15' }, { validUntil: addDays(today, 5) }]) {
            assert.equal((await price(buyer, other.id, { requestKey: 'one-press-of-the-button', ...body })).data.code, 'offer_saved', JSON.stringify(body));
        }
        assert.equal(await count('supplier_offers WHERE contractor_id = $1', [other.id]), 1);
        await hidePrices(artDirector);
        for (const person of [manager, artDirector, reception, animator]) {
            assert.equal((await price(person, other.id, {})).status, 403, person.role);
            assert.equal((await api(person, 'GET', `/api/contractors/${other.id}/offers/1/history`)).status, 403, person.role);
        }
        const shown = await card(artDirector, other.id);
        assert.equal(shown.offers, undefined, 'a person without money sees no prices');
        assert.doesNotMatch(JSON.stringify(shown), /29\.0000|"price"/);
        const [offer] = (await card(accountant, other.id)).offers;
        assert.equal((await api(buyer, 'POST', `/api/contractors/${care.id}/offers/${offer.id}/withdraw`)).status, 404, 'a price of another supplier');
        const gone = await api(buyer, 'POST', `/api/contractors/${other.id}/offers/${offer.id}/withdraw`);
        assert.deepEqual([gone.status, gone.data.supplier.offers.length], [200, 0]);
        assert.equal((await api(root, 'DELETE', '/api/contractors/' + other.id)).status, 409, 'a card with prices is not erased');
        await api(root, 'PUT', '/api/contractors/' + other.id, { is_active: false });
    });

    await t.test('one supplier has one current price for one thing, unless the minimum differs', async () => {
        // Not the slippers: these prices must stay out of the comparison below.
        const cups = await addStock({ name: 'Стаканчики QA', sku: 'CUPS-QA' });
        const cupPrice = (person, id, body) => price(person, id, { stockItemId: cups.id, ...body });
        const twins = await addSupplier('Дві ціни QA');
        const old = (await cupPrice(buyer, twins.id, { unitPrice: '50', checkedOn: addDays(today, -20) })).data.supplier.offers[0];
        const second = await cupPrice(buyer, twins.id, { unitPrice: '80' });
        assert.deepEqual([second.status, second.data.code, second.data.offer.id, second.data.offer.unitPrice, second.data.canKeepBoth], [409, 'offer_exists', old.id, '50.0000', false]);
        assert.equal((await cupPrice(buyer, twins.id, { unitPrice: '80', allowSecond: true })).status, 409, 'equal minimums never live side by side');
        const tier = { unitPrice: '40', minOrderQuantity: 100 };
        const question = await cupPrice(buyer, twins.id, tier);
        assert.deepEqual([question.status, question.data.canKeepBoth], [409, true]);
        assert.equal((await cupPrice(buyer, twins.id, { ...tier, allowSecond: true })).status, 201);
        const updated = await cupPrice(buyer, twins.id, { unitPrice: '80', previousOfferId: old.id });
        assert.deepEqual(updated.data.supplier.offers.map(offer => [offer.unitPrice, offer.minOrderQuantity]).sort(), [['40.0000', 100], ['80.0000', 1]]);
        const [lowest] = updated.data.supplier.offers.filter(offer => offer.minOrderQuantity === 1);
        assert.equal((await cupPrice(buyer, twins.id, { unitPrice: '70', minOrderQuantity: 100, previousOfferId: lowest.id })).data.code, 'offer_exists', 'a new version does not become a twin either');
        // Two people press «+ Ціна» at the same moment: one price.
        const race = await addSupplier('Одночасні ціни QA');
        const both = await Promise.all([cupPrice(buyer, race.id, { unitPrice: '10' }), cupPrice(root, race.id, { unitPrice: '11' })]);
        assert.deepEqual(both.map(answer => answer.status).sort(), [201, 409]);
        // A thing without a stock row is recognised by its name and unit.
        const loose = body => price(buyer, race.id, { stockItemId: null, kind: 'goods', category: 'props', title: 'Мильні бульбашки', unit: 'шт', ...body });
        assert.equal((await loose({})).status, 201);
        assert.equal((await loose({ title: ' мильні БУЛЬБАШКИ ' })).data.code, 'offer_exists');
        assert.equal((await loose({ unit: 'ящик' })).status, 201);
        for (const id of [twins.id, race.id]) await api(root, 'PUT', '/api/contractors/' + id, { is_active: false });
    });

    // The offers of the prototype, moved to today: needed in three days, 40 pairs, the budget is 1500.
    const add = async (name, body, { verified = true } = {}) => {
        const supplier = await addSupplier(name + ' Q3');
        if (verified) assert.equal((await verify(supplier.id)).status, 200);
        const saved = await price(buyer, supplier.id, body);
        assert.equal(saved.status, 201, name + JSON.stringify(saved.data));
        return supplier;
    };
    await verify(care.id);
    await add('Текстиль Плюс', { unitPrice: '24', deliveryPrice: '160', minOrderQuantity: 50, packSize: 10, leadTimeDays: 3, availableQuantity: 200 });
    await add('Ранкова пошта', { unitPrice: '36', deliveryPrice: '120', minOrderQuantity: 10, packSize: 5, leadTimeDays: 0, availableQuantity: 80 });
    await add('Мʼякий крок', { unitPrice: '21', deliveryPrice: '90', minOrderQuantity: 30, packSize: 10, leadTimeDays: 2, availableQuantity: 70, checkedOn: addDays(today, -40), validUntil: addDays(today, -33) });
    await add('Опт Простір', { unitPrice: '0.54', currency: 'EUR', deliveryPrice: '', availableQuantity: '' }, { verified: false });
    const free = await add('Вільна пара', { unitPrice: '26', deliveryPrice: '135', minOrderQuantity: 30, packSize: 5, leadTimeDays: 2, availableQuantity: 100, sourceKind: 'website', sourceUrl: 'https://example.test/slippers', sourceNote: '' }, { verified: false });
    let needId;

    await t.test('the second report of a shortage joins the first one', async () => {
        const facts = await api(buyer, 'GET', '/api/procurement/needs/stock/' + slippers.id);
        assert.deepEqual([facts.status, facts.data.stock.onShelf, facts.data.stock.suggested, facts.data.openNeedId], [200, 0, 50, null]);
        const open = (person, body) => api(person, 'POST', '/api/procurement/needs', { stockItemId: slippers.id, quantity: 40, ...body });
        const created = await open(buyer, { neededOn: addDays(today, 3), budgetAmount: '1500', note: 'на рецепції порожньо' });
        assert.equal(created.status, 201, JSON.stringify(created.data));
        needId = created.data.need.id;
        const again = await Promise.all([open(artDirector, { quantity: 60, reportedQuantity: 5, isUrgent: true, neededOn: addDays(today, 5) }), open(root, { quantity: 10 })]);
        assert.deepEqual(again.map(answer => [answer.status, answer.data.joined, answer.data.need.id]), [[200, true, needId], [200, true, needId]]);
        const need = (await api(buyer, 'GET', '/api/procurement/needs/' + needId)).data.need;
        assert.deepEqual([need.quantity, need.neededOn, need.budgetAmount, need.reportedQuantity, need.isUrgent, need.sources.length, need.owner.id],
            [40, addDays(today, 3), '1500.00', 5, true, 3, buyer.id], 'quantities are never added up');
        assert.equal(await count('procurement_needs WHERE warehouse_stock_id = $1', [slippers.id]), 1);
    });

    await t.test('the comparison names the full price and why an offer does not fit', async () => {
        const compare = async (priority, person = buyer) => (await api(person, 'GET', `/api/procurement/needs/${needId}/compare?priority=${priority}`)).data.comparison;
        const byPrice = await compare('price');
        const short = item => [item.name.replace(' Q3', ''), item.orderQuantity, item.price?.total ?? null];
        assert.deepEqual(byPrice.variants.map(short), [['Лінія догляду', 40, '1260.00'], ['Текстиль Плюс', 50, '1360.00']]);
        assert.deepEqual(byPrice.variants.map(item => item.priceMoreThanBest), ['0.00', '100.00']);
        assert.equal(byPrice.variants[0].pricePerNeeded, '31.50');
        const rest = Object.fromEntries(byPrice.rest.map(item => [item.name.replace(' Q3', ''), [item.allowed, item.reasons.map(reason => reason.code)]]));
        assert.deepEqual(rest, {
            'Ранкова пошта': [true, ['over_budget']], 'Мʼякий крок': [false, ['stale_price']],
            'Вільна пара': [false, ['not_verified']], 'Опт Простір': [false, ['not_verified', 'currency', 'lead_unknown']]
        });
        assert.equal((await compare('speed')).variants[0].name, 'Лінія догляду Q3');
        // Verified and with a larger budget, the others join the comparison.
        await verify(free.id);
        const edited = await api(buyer, 'PUT', '/api/procurement/needs/' + needId, { budgetAmount: '1600', expectedVersion: (await api(buyer, 'GET', '/api/procurement/needs/' + needId)).data.need.version });
        assert.equal(edited.status, 200, JSON.stringify(edited.data));
        assert.deepEqual((await compare('price')).variants.map(short), [['Вільна пара', 40, '1175.00'], ['Лінія догляду', 40, '1260.00'], ['Текстиль Плюс', 50, '1360.00'], ['Ранкова пошта', 40, '1560.00']]);
        assert.equal((await compare('speed')).variants[0].name, 'Ранкова пошта Q3');
        assert.equal((await api(artDirector, 'GET', `/api/procurement/needs/${needId}/compare`)).status, 403, 'an order of prices is a price');
        for (const person of [manager, reception]) assert.equal((await api(person, 'GET', '/api/procurement/needs')).status, 403, person.role);
        const seen = (await api(artDirector, 'GET', '/api/procurement/needs/' + needId)).data.need;
        assert.deepEqual([seen.quantity, seen.budgetAmount], [40, undefined]);
        assert.equal((await api(artDirector, 'PUT', '/api/procurement/needs/' + needId, { budgetAmount: '9' })).status, 403);
    });

    await t.test('orders on the way are counted, drafts are only a warning', async () => {
        const purchase = async (title, status, quantity, received, plannedOn) => {
            const list = await one('INSERT INTO procurement_lists (title, status, planned_date) VALUES ($1, $2, $3) RETURNING id', [title, status, plannedOn]);
            await db.query('INSERT INTO procurement_items (list_id, warehouse_stock_id, name, quantity, received_quantity, unit) VALUES ($1, $2, $3, $4, $5, $6)',
                [list.id, slippers.id, 'Капці', quantity, received, 'пара']);
            return list.id;
        };
        await purchase('P-241 QA', 'purchased', 15, 5, addDays(today, 2));
        await purchase('Пізня QA', 'approved', 7, 0, addDays(today, 9));
        await purchase('Без дати QA', 'in_progress', 6, 0, null);
        await purchase('Чернетка QA', 'draft', 30, 0, addDays(today, 1));
        await purchase('Прострочена QA', 'purchased', 18, 0, addDays(today, -1));
        await purchase('Сьогодні QA', 'purchased', 3, 0, today);
        await db.query("INSERT INTO warehouse_history (stock_id, change, reason) VALUES ($1, -12, 'видано'), ($1, 5, 'прихід')", [slippers.id]);
        const { stock } = (await api(buyer, 'GET', '/api/procurement/needs/' + needId)).data.need;
        assert.deepEqual([stock.incoming, stock.suggested, stock.weeklyUse], [13, 37, 12], 'the minimum of 50, less what is on the way');
        assert.deepEqual(stock.orders.map(line => [line.title, line.left, line.inTime, line.overdue]),
            [['Прострочена QA', 18, false, true], ['Сьогодні QA', 3, true, false], ['P-241 QA', 10, true, false], ['Пізня QA', 7, false, false], ['Без дати QA', 6, false, false]]);
        assert.deepEqual(stock.drafts.map(line => line.title), ['Чернетка QA']);
    });

    await t.test('two tabs, closing and a new need after it', async () => {
        const { version } = (await api(buyer, 'GET', '/api/procurement/needs/' + needId)).data.need;
        assert.equal((await api(buyer, 'PUT', '/api/procurement/needs/' + needId, { quantity: 45, expectedVersion: version })).status, 200);
        const late = await api(root, 'PUT', '/api/procurement/needs/' + needId, { quantity: 99, expectedVersion: version });
        assert.deepEqual([late.status, late.data.code], [409, 'need_changed']);
        assert.equal((await api(buyer, 'POST', `/api/procurement/needs/${needId}/close`, { reason: ' ' })).status, 400);
        const closed = await api(buyer, 'POST', `/api/procurement/needs/${needId}/close`, { reason: 'Знайшли коробку на складі' });
        assert.deepEqual([closed.status, closed.data.need.status, closed.data.need.quantity], [200, 'cancelled', 45]);
        assert.equal((await api(buyer, 'PUT', '/api/procurement/needs/' + needId, { quantity: 1 })).status, 409);
        assert.equal((await api(buyer, 'POST', '/api/procurement/needs', { stockItemId: slippers.id, quantity: 12 })).status, 201);
        assert.deepEqual((await api(buyer, 'GET', '/api/procurement/needs')).data.needs.map(need => need.quantity), [12]);
    });

    await t.test('a service is compared by its category, and a chat message is shown only to those who may read it', async () => {
        const electrician = await addSupplier('Електрик Q3', { category: 'repair' }, { supplier: { goods: false, services: true } });
        await verify(electrician.id);
        const saved = await price(buyer, electrician.id, { stockItemId: null, kind: 'service', category: 'repair', title: 'Виклик і заміна розетки', unit: 'виклик', unitPrice: '800', deliveryPrice: '0', sourceKind: 'call', sourceNote: 'Синтетичний дзвінок' });
        assert.equal(saved.status, 201, JSON.stringify(saved.data));
        await addSupplier('Сантехнік Q3', { category: 'repair' }, { supplier: { goods: false, services: true } }).then(item => verify(item.id));
        const channel = await one("INSERT INTO chat_channels (name, slug, type, created_by) VALUES ('Синтетична зміна', $2, 'group', $1) RETURNING id", [buyer.id, 'needs-' + f.suffix]);
        await db.query("INSERT INTO chat_channel_members (channel_id, user_id, role) VALUES ($1, $2, 'member'), ($1, $3, 'member')", [channel.id, buyer.id, reception.id]);
        const message = await one("INSERT INTO chat_messages (channel_id, user_id, seq, content) VALUES ($1, $2, 1, 'Не працює розетка на рецепції') RETURNING id", [channel.id, reception.id]);
        const body = { kind: 'service', category: 'repair', title: 'Розетка на рецепції', quantity: 1, unit: 'виклик', source: { kind: 'chat', messageId: message.id } };
        assert.equal((await api(director, 'POST', '/api/procurement/needs', body)).status, 404, 'not a member of the chat');
        const created = await api(buyer, 'POST', '/api/procurement/needs', body);
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const { need } = created.data;
        assert.deepEqual([need.sources[0].message.text, need.sources[0].message.author, need.stock], ['Не працює розетка на рецепції', reception.user.name, null]);
        const other = (await api(director, 'GET', '/api/procurement/needs/' + need.id)).data.need;
        assert.deepEqual([other.title, other.sources[0].message], ['Розетка на рецепції', null], 'the need is visible, the words from the chat are not');
        const { comparison } = (await api(buyer, 'GET', `/api/procurement/needs/${need.id}/compare`)).data;
        assert.deepEqual(comparison.variants.map(item => [item.title, item.price.total]), [['Виклик і заміна розетки', '800.00']]);
        assert.deepEqual(comparison.withoutPrice.map(item => item.name), ['Сантехнік Q3']);
        // Another unit is another need: three packs are not one kilogram.
        const coffee = unit => api(buyer, 'POST', '/api/procurement/needs', { kind: 'goods', category: 'food', title: 'Кава QA', quantity: 1, unit });
        assert.deepEqual([(await coffee('кг')).data.joined, (await coffee('шт')).data.joined, (await coffee('КГ')).data.joined], [false, false, true]);
        // The same words again: the same need. The same message twice: one source.
        assert.equal((await api(buyer, 'POST', '/api/procurement/needs', { ...body, title: ' розетка на рецепції ' })).data.joined, true);
        assert.equal((await api(buyer, 'GET', '/api/procurement/needs/' + need.id)).data.need.sources.length, 1);
    });
});
