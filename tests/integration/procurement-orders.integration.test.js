'use strict';

// From a chosen offer to the goods on the shelf, against the running app and real PostgreSQL: a draft, an approval of exactly
// these facts, an order that spends it, receipts. Every name and price is invented (docs/specs/suppliers.md, stage 4).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSuppliersFixture } = require('../helpers/suppliers-fixture');
const { getKyivDateStr } = require('../../services/booking');
const { addDays } = require('../../services/suppliers/compare');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('purchases: draft, approval, order and receipt', { skip: !enabled }, async t => {
    const f = await createSuppliersFixture();
    const { db, root, api, actor, addStock, addSupplier, verify, hidePrices, one } = f;
    const [director, manager, buyer, accountant, artDirector, reception] = ['director', 'manager', 'admin', 'accountant', 'art_director', 'reception'].map(actor);
    t.after(async () => {
        await db.end();
        await require('../../db').pool.end();
    });
    const today = getKyivDateStr();
    const count = async (sql, params) => Number((await one(`SELECT COUNT(*) AS n FROM ${sql}`, params)).n);
    const ok = (answer, status = 200) => { assert.equal(answer.status, status, JSON.stringify(answer.data)); return answer.data; };
    const code = answer => [answer.status, answer.data.code];

    const offerOf = async (name, stock, body, { verified = true } = {}) => {
        const supplier = await addSupplier(name);
        if (verified) ok(await verify(supplier.id));
        const saved = ok(await api(buyer, 'POST', `/api/contractors/${supplier.id}/offers`, {
            stockItemId: stock.id, unitPrice: '29', deliveryPrice: '100', packSize: 10, minOrderQuantity: 20, leadTimeDays: 2, availableQuantity: 120,
            sourceKind: 'price_list', sourceNote: 'Синтетичний прайс', checkedOn: today, ...body
        }), 201);
        return { ...supplier, offer: saved.supplier.offers[0] };
    };
    const needOf = async (stock, body = {}) => ok(await api(buyer, 'POST', '/api/procurement/needs', { stockItemId: stock.id, quantity: 40, neededOn: addDays(today, 3), budgetAmount: '1500', ...body }), 201).need;
    const draft = (person, need, offer, body = {}) => api(person, 'POST', `/api/procurement/needs/${need.id}/draft`, { offerId: offer.id, ...body });
    const order = async (id, person = buyer) => ok(await api(person, 'GET', '/api/procurement/orders/' + id)).order;
    const request = async (id, body = {}, person = buyer) => api(person, 'POST', `/api/procurement/orders/${id}/request`, { factsHash: (await order(id)).factsHash, ...body });
    const decide = async (id, decision, body = {}, person = director) => api(person, 'POST', `/api/procurement/orders/${id}/decision`, { decision, factsHash: (await order(id)).factsHash, ...body });
    const place = async (id, body = {}, person = buyer) => api(person, 'POST', `/api/procurement/orders/${id}/place`, { factsHash: (await order(id)).factsHash, ...body });
    const list = async id => ok(await api(buyer, 'GET', '/api/procurement/' + id));
    const receive = (id, item, quantity, body = {}, person = buyer) => api(person, 'POST', `/api/procurement/${id}/items/${item.id}/receive`, { receivedQty: quantity, ...body });
    /** A purchase that is ready to be received. */
    const ordered = async (stock, need, offer) => {
        const { purchaseId } = ok(await draft(buyer, need, offer), 201);
        ok(await request(purchaseId));
        ok(await decide(purchaseId, 'approve'));
        ok(await place(purchaseId));
        return purchaseId;
    };

    const slippers = await addStock({ name: 'Капці одноразові Z4', quantity: 12, min: 50 });
    const care = await offerOf('Лінія догляду Z4', slippers);
    const textile = await offerOf('Текстиль Плюс Z4', slippers, { unitPrice: '24', deliveryPrice: '160', minOrderQuantity: 50, leadTimeDays: 3, availableQuantity: 200 });
    const morning = await offerOf('Ранкова пошта Z4', slippers, { unitPrice: '36', deliveryPrice: '120', minOrderQuantity: 10, packSize: 5, leadTimeDays: 0 });
    const stranger = await offerOf('Вільна пара Z4', slippers, { unitPrice: '20' }, { verified: false });
    const need = await needOf(slippers);
    let purchase;

    await t.test('one need has one draft, however many times and by whomever it is prepared', async () => {
        const presses = await Promise.all([buyer, root, buyer, director].map(person => draft(person, need, care.offer)));
        assert.deepEqual(presses.map(answer => answer.status).sort(), [200, 200, 200, 201], JSON.stringify(presses.map(answer => answer.data.code)));
        const ids = [...new Set(presses.map(answer => answer.data.purchaseId))];
        assert.equal(ids.length, 1);
        [purchase] = ids;
        assert.equal(await count('procurement_items WHERE warehouse_stock_id = $1', [slippers.id]), 1);
        const { items, ...head } = await list(purchase);
        assert.deepEqual([head.status, head.state, head.requiresApproval, head.contractorId, head.plannedDate, head.totalEstimated, head.department], ['draft', 'draft', true, care.id, addDays(today, 2), 1160, 'cleaning']);
        assert.deepEqual(items.map(item => [item.name, item.quantity, item.unit, item.unitPrice, item.estimatedPrice, item.warehouseStockId]), [['Капці одноразові Z4', 40, 'пара', '29.0000', 29, slippers.id]]);
        const seen = await order(purchase);
        assert.deepEqual([seen.price.goods, seen.price.delivery, seen.price.total, seen.need.budgetAmount, seen.problems], ['1160.00', '100.00', '1260.00', '1500.00', []]);
        const linked = ok(await api(buyer, 'GET', '/api/procurement/needs/' + need.id)).need.purchase;
        assert.deepEqual([linked.id, linked.state, linked.stateLabel], [purchase, 'draft', 'Чернетка']);
        assert.deepEqual(seen.lines.map(row => [row.name, row.quantity, row.unitPrice, row.amount, row.received, row.offerId]), [['Капці одноразові Z4', 40, '29.0000', '1160.00', 0, care.offer.id]]);
        // The answer to the first press was lost: the page still has the need as it was before the draft.
        const late = ok(await draft(buyer, need, care.offer, { expectedVersion: need.version }));
        assert.deepEqual([late.result, late.purchaseId], ['same', purchase]);
        assert.deepEqual(code(await draft(buyer, need, textile.offer, { expectedVersion: need.version, replace: true })), [409, 'need_changed']);
    });

    await t.test('another supplier replaces the terms only after a question, a closed one is refused', async () => {
        const question = await draft(buyer, need, textile.offer);
        assert.deepEqual([...code(question), question.data.purchaseId], [409, 'draft_exists', purchase]);
        const swapped = ok(await draft(buyer, need, textile.offer, { replace: true }));
        assert.deepEqual([swapped.result, swapped.purchaseId], ['updated', purchase]);
        assert.deepEqual((await list(purchase)).items.map(item => [item.quantity, item.unitPrice]), [[50, '24.0000']], 'the line is replaced, not added');
        assert.equal((await order(purchase)).price.total, '1360.00');
        const refused = await draft(buyer, need, stranger.offer, { replace: true });
        assert.deepEqual([...code(refused), refused.data.problems.map(item => item.code)], [409, 'purchase_not_ready', ['not_verified']]);
        // Over the budget: possible, with a written reason.
        const dear = await draft(buyer, need, morning.offer, { replace: true });
        assert.deepEqual([dear.status, dear.data.field], [400, 'reason']);
        ok(await draft(buyer, need, morning.offer, { replace: true, reason: 'Свято вже завтра' }));
        assert.deepEqual((await order(purchase)).problems.map(item => [item.code, item.hard]), [['over_budget', false]]);
        assert.equal((await draft(buyer, need, { id: 999999999 })).status, 409);
        assert.equal((await draft(buyer, { id: 999999999 }, care.offer)).status, 404);
        ok(await draft(buyer, need, care.offer, { replace: true }));
        assert.equal(await count('procurement_lists pl JOIN procurement_items pi ON pi.list_id = pl.id WHERE pi.warehouse_stock_id = $1', [slippers.id]), 1);
    });

    await t.test('who may ask and who may decide', async () => {
        await hidePrices(artDirector);
        for (const person of [manager, artDirector, reception]) {
            assert.equal((await draft(person, need, care.offer)).status, 403, person.role);
            assert.equal((await request(purchase, {}, person)).status, 403, person.role);
            assert.equal((await place(purchase, {}, person)).status, 403, person.role);
        }
        for (const person of [manager, reception]) assert.equal((await api(person, 'GET', '/api/procurement/orders/' + purchase)).status, 403, person.role);
        const blind = ok(await api(artDirector, 'GET', '/api/procurement/orders/' + purchase));
        assert.deepEqual([blind.order.state, blind.order.price, blind.order.need.budgetAmount, blind.rights], ['draft', undefined, undefined, { canSeePrices: false, canApprove: false }]);
        assert.doesNotMatch(JSON.stringify(blind), /1260|1160|29\.0/, 'no sums, not in the history either');
        assert.deepEqual(code(await decide(purchase, 'approve')), [409, 'nothing_to_decide']);
        const presses = await Promise.all([request(purchase), request(purchase), request(purchase, {}, accountant)]);
        assert.deepEqual(presses.map(answer => answer.status), [200, 200, 200]);
        assert.equal(presses.filter(answer => !answer.data.repeated).length, 1);
        assert.equal(await count("action_approvals WHERE subject_id = $1 AND state = 'open'", [String(purchase)]), 1);
        for (const person of [manager, buyer, accountant, artDirector, reception]) assert.equal((await decide(purchase, 'approve', {}, person)).status, 403, person.role);
        assert.equal((await order(purchase)).state, 'waiting');
        assert.equal(ok(await api(buyer, 'GET', '/api/procurement')).lists.find(item => item.id === purchase).state, 'waiting');
        const old = await decide(purchase, 'approve', { factsHash: 'f'.repeat(64) });
        assert.deepEqual(code(old), [409, 'purchase_changed'], 'an old screen approves nothing');
        assert.equal((await decide(purchase, 'reject')).data.field, 'comment', 'a refusal says why');
    });

    await t.test('nothing goes around the approval', async () => {
        const [item] = (await list(purchase)).items;
        for (const status of ['approved', 'in_progress', 'purchased', 'delivered']) assert.deepEqual(code(await api(root, 'PUT', '/api/procurement/' + purchase, { status })), [409, 'approval_required'], status);
        assert.deepEqual(code(await api(root, 'POST', `/api/procurement/${purchase}/complete`)), [409, 'approval_required']);
        assert.deepEqual(code(await receive(purchase, item, 40, {}, root)), [409, 'approval_required']);
        assert.deepEqual(code(await api(root, 'PUT', `/api/procurement/${purchase}/items/${item.id}`, { isPurchased: true })), [409, 'approval_required']);
        assert.deepEqual(code(await api(root, 'PUT', `/api/procurement/${purchase}/items/${item.id}`, { actualPrice: 5 })), [409, 'approval_required']);
        assert.deepEqual(code(await place(purchase, {}, root)), [409, 'approval_pending']);
        assert.equal((await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [slippers.id])).quantity, 12);
        await assert.rejects(db.query('UPDATE procurement_lists SET ordered_at = NOW() WHERE id = $1', [purchase]), /procurement_lists_order_has_approval/);
        // A purchase made by hand obeys the same rule, and one that existed before keeps the old ones.
        const byHand = ok(await api(artDirector, 'POST', '/api/procurement', { title: 'Ручна Z4', department: 'admin' }), 201).list;
        ok(await api(buyer, 'POST', `/api/procurement/${byHand.id}/items`, { name: 'Скотч', quantity: 2, estimatedPrice: 40 }), 201);
        assert.deepEqual([byHand.requiresApproval, ...code(await api(root, 'POST', `/api/procurement/${byHand.id}/complete`))], [true, 409, 'approval_required']);
        ok(await request(byHand.id));
        ok(await decide(byHand.id, 'approve'));
        ok(await place(byHand.id));
        ok(await api(root, 'POST', `/api/procurement/${byHand.id}/complete`));
        assert.deepEqual([(await list(byHand.id)).status, (await list(byHand.id)).totalActual], ['delivered', 80]);
    });

    await t.test('a change of anything approved takes the approval back', async () => {
        const [item] = (await list(purchase)).items;
        const line = `/api/procurement/${purchase}/items/${item.id}`;
        const needPath = '/api/procurement/needs/' + need.id;
        const approve = async () => {
            ok(await request(purchase, { reason: 'Перевірка змін' }));
            ok(await decide(purchase, 'approve', { comment: 'Гаразд' }));
            assert.deepEqual([(await order(purchase)).state, (await list(purchase)).status], ['approved', 'approved']);
        };
        const changes = {
            quantity: () => api(buyer, 'PUT', line, { quantity: 60 }),
            price: () => api(buyer, 'PUT', line, { estimatedPrice: 31 }),
            'another line': () => api(buyer, 'POST', `/api/procurement/${purchase}/items`, { name: 'Пакети', quantity: 1, estimatedPrice: 5 }),
            'the same offer again': () => draft(buyer, need, care.offer, { replace: true }),
            supplier: () => api(buyer, 'PUT', '/api/procurement/' + purchase, { contractorId: textile.id }),
            'supplier back': () => api(buyer, 'PUT', '/api/procurement/' + purchase, { contractorId: care.id }),
            day: () => api(buyer, 'PUT', '/api/procurement/' + purchase, { plannedDate: addDays(today, 1) }),
            place: () => api(buyer, 'PUT', '/api/procurement/' + purchase, { targetLocationId: null }),
            budget: () => api(buyer, 'PUT', needPath, { budgetAmount: '2500' }),
            'needed day': () => api(buyer, 'PUT', needPath, { neededOn: addDays(today, 6) }),
            'back to draft': () => api(buyer, 'PUT', '/api/procurement/' + purchase, { status: 'draft' })
        };
        for (const [name, change] of Object.entries(changes)) {
            await approve();
            const answer = await change();
            assert.ok([200, 201].includes(answer.status), name + JSON.stringify(answer.data));
            const after = await order(purchase);
            assert.deepEqual([after.state, (await list(purchase)).status], ['changed', 'draft'], name);
            assert.equal(ok(await api(buyer, 'GET', '/api/procurement')).lists.find(row => row.id === purchase).stateLabel, 'Потрібне нове погодження', name);
            assert.equal(await count("action_approvals WHERE subject_id = $1 AND state IN ('open', 'approved')", [String(purchase)]), 0, name);
            assert.equal((await place(purchase)).status, 409, name);
        }
        // What does not change the order leaves the approval alone.
        await approve();
        ok(await api(buyer, 'PUT', '/api/procurement/' + purchase, { title: 'Капці на січень', notes: 'Подзвонити зранку' }));
        ok(await api(buyer, 'PUT', line, { note: 'сірі' }));
        assert.equal((await order(purchase)).state, 'approved');
        // The same numbers changed behind the back of the page: the order compares the facts itself.
        await db.query('UPDATE procurement_items SET quantity = 400 WHERE id = $1', [item.id]);
        assert.equal((await order(purchase)).state, 'changed');
        assert.deepEqual(code(await place(purchase)), [409, 'approval_mismatch']);
        for (const extra of (await list(purchase)).items.filter(row => row.name === 'Пакети')) ok(await api(buyer, 'DELETE', `/api/procurement/${purchase}/items/${extra.id}`));
        ok(await api(buyer, 'PUT', needPath, { budgetAmount: '1500', neededOn: addDays(today, 3) }));
        ok(await draft(buyer, need, care.offer, { replace: true }));
        assert.equal((await order(purchase)).price.total, '1260.00');
    });

    await t.test('a refusal is final for these terms, an old approval and an old price are refused', async () => {
        ok(await request(purchase));
        ok(await decide(purchase, 'reject', { comment: 'Дочекаймось знижки' }));
        const refused = await order(purchase);
        assert.deepEqual([refused.state, refused.approval.comment, refused.approval.decidedBy], ['rejected', 'Дочекаймось знижки', director.user.name]);
        assert.deepEqual(code(await request(purchase)), [409, 'already_rejected']);
        ok(await request(purchase, { reason: 'Знижки не буде, уточнили сьогодні' }));
        ok(await decide(purchase, 'approve'));
        await db.query("UPDATE action_approvals SET expires_at = NOW() - INTERVAL '1 minute' WHERE subject_id = $1 AND state = 'approved'", [String(purchase)]);
        assert.equal((await order(purchase)).state, 'expired');
        assert.deepEqual(code(await place(purchase)), [409, 'approval_expired']);
        ok(await request(purchase));
        ok(await decide(purchase, 'approve'));
        // The supplier names another price after the «yes».
        const renewed = ok(await api(buyer, 'POST', `/api/contractors/${care.id}/offers`, {
            previousOfferId: care.offer.id, unitPrice: '30', deliveryPrice: '100', packSize: 10, minOrderQuantity: 20, leadTimeDays: 2, sourceKind: 'call', sourceNote: 'Синтетичний дзвінок', checkedOn: today
        }), 201).supplier.offers[0];
        const late = await place(purchase);
        assert.deepEqual([...code(late), late.data.problems.map(item => item.code)], [409, 'purchase_not_ready', ['offer_closed']]);
        const again = ok(await draft(buyer, need, renewed));
        assert.deepEqual([again.result, again.approvalVoided, again.purchaseId], ['updated', true, purchase], 'the same supplier: no question, but a new approval');
        assert.deepEqual([(await order(purchase)).state, (await order(purchase)).price.total], ['changed', '1300.00']);
        // Suspended between the approval and the order.
        ok(await request(purchase));
        ok(await decide(purchase, 'approve'));
        ok(await api(root, 'POST', `/api/contractors/${care.id}/verification`, { status: 'suspended', note: 'Синтетична скарга' }));
        assert.deepEqual((await place(purchase)).data.problems.map(item => item.code), ['suspended']);
        ok(await verify(care.id));
    });

    await t.test('the order spends the approval once, receipts come in parts and close the need', async () => {
        const presses = await Promise.all([place(purchase, { externalRef: 'ЛД-77', promisedOn: addDays(today, 1) }), place(purchase, { externalRef: 'ЛД-77', promisedOn: addDays(today, 1) })]);
        assert.deepEqual(presses.map(answer => [answer.status, answer.data.repeated]).sort((a, b) => Number(a[1]) - Number(b[1])), [[200, false], [200, true]], JSON.stringify(presses.map(answer => answer.data)));
        const placed = await order(purchase);
        assert.deepEqual([placed.state, placed.order.externalRef, placed.order.by, placed.expectedOn, (await list(purchase)).status], ['ordered', 'ЛД-77', buyer.user.name, addDays(today, 1), 'purchased']);
        const [item] = (await list(purchase)).items;
        for (const change of [{ quantity: 41 }, { estimatedPrice: 1 }, { name: 'Інше' }]) assert.deepEqual(code(await api(root, 'PUT', `/api/procurement/${purchase}/items/${item.id}`, change)), [409, 'purchase_ordered'], JSON.stringify(change));
        assert.deepEqual(code(await api(root, 'DELETE', `/api/procurement/${purchase}/items/${item.id}`)), [409, 'purchase_ordered']);
        assert.deepEqual(code(await api(root, 'POST', `/api/procurement/${purchase}/items`, { name: 'Ще одне' })), [409, 'purchase_ordered']);
        assert.deepEqual(code(await api(root, 'PUT', '/api/procurement/' + purchase, { contractorId: textile.id })), [409, 'purchase_ordered']);
        assert.equal((await draft(buyer, need, textile.offer, { replace: true })).data.code, 'need_ordered', 'no second purchase of the same need');
        assert.equal((await api(buyer, 'POST', `/api/procurement/needs/${need.id}/close`, { reason: 'Не треба' })).data.code, 'need_has_purchase');

        const operationId = 'part-one-of-the-slippers';
        ok(await receive(purchase, item, 15, { operationId }));
        const again = ok(await receive(purchase, item, 15, { operationId }));
        assert.equal(again.replayed, true);
        assert.equal((await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [slippers.id])).quantity, 27);
        assert.deepEqual([(await order(purchase)).state, (await list(purchase)).items[0].receivedQuantity], ['partial', 15]);
        const facts = ok(await api(buyer, 'GET', '/api/procurement/needs/stock/' + slippers.id)).stock;
        assert.deepEqual([facts.incoming, facts.suggested], [25, 0], 'the rest is still on its way');
        assert.equal((await receive(purchase, item, 26)).status, 409, 'more than was ordered');
        ok(await receive(purchase, item, 25, { finalPrice: 31 }));
        const done = await order(purchase);
        assert.deepEqual([done.state, done.dearer, done.price.received], ['delivered', [{ name: 'Капці одноразові Z4', unit: 'пара', quantity: 25, unitPrice: '30.0000', finalPrice: '31.00' }], '1225.00']);
        assert.equal((await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [slippers.id])).quantity, 52);
        const closed = ok(await api(buyer, 'GET', '/api/procurement/needs/' + need.id)).need;
        assert.deepEqual([closed.status, closed.closeReason, closed.purchase.state], ['closed', `Отримано за закупівлею №${purchase}.`, 'delivered']);
        assert.deepEqual(done.history.slice(0, 4).map(line => line.event), ['need.closed', 'order.received', 'order.received', 'order.placed']);
        assert.equal((await api(root, 'DELETE', '/api/procurement/' + purchase)).data.code, 'purchase_delivered');
        assert.equal(await count("action_approvals WHERE subject_id = $1 AND state = 'used'", [String(purchase)]), 1);
    });

    await t.test('a cancelled purchase frees its need, the rest that never comes is given up', async () => {
        const caps = await addStock({ name: 'Шапочки Z4', quantity: 0, min: 30 });
        const supplier = await offerOf('Шапки Z4', caps);
        const first = await needOf(caps, { quantity: 20 });
        const { purchaseId } = ok(await draft(buyer, first, supplier.offer), 201);
        ok(await request(purchaseId));
        ok(await api(buyer, 'DELETE', '/api/procurement/' + purchaseId));
        assert.deepEqual([(await order(purchaseId)).state, await count("action_approvals WHERE subject_id = $1 AND state = 'open'", [String(purchaseId)])], ['cancelled', 0]);
        assert.deepEqual(code(await decide(purchaseId, 'approve')), [409, 'purchase_cancelled']);
        const next = await ordered(caps, first, supplier.offer);
        assert.notEqual(next, purchaseId);
        // The need already has another purchase, so the cancelled one does not come back.
        for (const status of ['draft', 'approved', 'delivered']) assert.deepEqual(code(await api(root, 'PUT', '/api/procurement/' + purchaseId, { status })), [409, 'purchase_cancelled'], status);
        const [item] = (await list(next)).items;
        ok(await receive(next, item, 12));
        // The supplier has no more: a smaller quantity finishes the order without a new approval.
        ok(await api(buyer, 'PUT', `/api/procurement/${next}/items/${item.id}`, { quantity: 12 }));
        assert.equal((await order(next)).state, 'delivered');
        assert.equal(ok(await api(buyer, 'GET', '/api/procurement/needs/' + first.id)).need.status, 'closed');
    });

    await t.test('a receipt takes exactly what was approved: neither another item nor another supplier', async () => {
        const [socks, other] = [await addStock({ name: 'Шкарпетки Z4', quantity: 1 }), await addStock({ name: 'Дорогий товар Z4', quantity: 1 })];
        const supplier = await offerOf('Панчохи Z4', socks, { deliveryPrice: '0', minOrderQuantity: 1, packSize: 1 });
        const id = await ordered(socks, await needOf(socks, { quantity: 10 }), supplier.offer);
        const [item] = (await list(id)).items;
        const shelf = async () => (await db.query('SELECT quantity FROM warehouse_stock WHERE id = ANY($1::int[]) ORDER BY id', [[socks.id, other.id]])).rows.map(row => row.quantity);
        const swaps = [[{ warehouseStockId: other.id }, 'other_item'], [{ stockId: other.id }, 'other_item'], [{ warehouseStockId: socks.id, stockId: other.id }, 'other_item'],
            [{ warehouseStockId: 'x' }, 'other_item'], [{ contractorId: stranger.id }, 'other_supplier'], [{ warehouseStockId: socks.id, contractorId: stranger.id }, 'other_supplier']];
        const refused = async () => { for (const [body, why] of swaps) assert.deepEqual(code(await receive(id, item, 1, body, root)), [409, why], JSON.stringify(body)); };
        await refused();
        ok(await receive(id, item, 3, { warehouseStockId: socks.id, contractorId: supplier.id }));
        await refused();
        assert.deepEqual([await shelf(), (await list(id)).items[0].warehouseStockId], [[4, 1], socks.id]);
        assert.equal(await count('contractor_stock_links WHERE contractor_id = $1 AND warehouse_stock_id = ANY($2::int[])', [stranger.id, [socks.id, other.id]]), 0, 'nobody else gets a last price');
        // A purchase without a supplier was approved without one.
        const byHand = ok(await api(buyer, 'POST', '/api/procurement', { title: 'Без постачальника Z4', department: 'admin' }), 201).list;
        const line = ok(await api(buyer, 'POST', `/api/procurement/${byHand.id}/items`, { name: 'Шкарпетки', quantity: 2, unit: 'пара', estimatedPrice: 20, warehouseStockId: socks.id }), 201).item;
        ok(await request(byHand.id, { reason: 'Купимо на ринку' }));
        ok(await decide(byHand.id, 'approve'));
        ok(await place(byHand.id));
        assert.deepEqual(code(await receive(byHand.id, line, 2, { contractorId: stranger.id })), [409, 'other_supplier']);
        ok(await receive(byHand.id, line, 2));
        assert.deepEqual(await shelf(), [6, 1]);
    });

    await t.test('parts with different prices keep their sums, a dear part stays in sight', async () => {
        const buy = async (name, unitPrice, parts) => {
            const stock = await addStock({ name });
            const id = await ordered(stock, await needOf(stock, { quantity: 10, budgetAmount: null }), (await offerOf('Ціни ' + name, stock, { unitPrice, deliveryPrice: '0', minOrderQuantity: 1, packSize: 1 })).offer);
            const [item] = (await list(id)).items;
            for (const [quantity, finalPrice] of parts) ok(await receive(id, item, quantity, { finalPrice }));
            const seen = await order(id);
            return [seen.price.received, (await list(id)).totalActual, seen.dearer.map(row => [row.quantity, row.unitPrice, row.finalPrice])];
        };
        assert.deepEqual(await buy('Мило Z4', '12.50', [[3, 12.5], [7, 20]]), ['177.50', 178, [[7, '12.5000', '20.00']]]);
        assert.deepEqual(await buy('Рушники Z4', '10', [[9, 100], [1, 10]]), ['910.00', 910, [[9, '10.0000', '100.00']]]);
        assert.deepEqual(await buy('Губки Z4', '10', [[2, 11], [2, 11], [1, 9]]), ['53.00', 53, [[4, '10.0000', '11.00']]]);
    });

    await t.test('a second order of the same goods is a question, a repeated press on the stock row is not an order', async () => {
        const cups = await addStock({ name: 'Стаканчики Z4', quantity: 0, min: 10 });
        const supplier = await offerOf('Посуд Z4', cups, { minOrderQuantity: 1, packSize: 1 });
        const presses = await Promise.all([1, 2].map(() => api(buyer, 'POST', '/api/procurement/from-stock-item/' + cups.id, {})));
        assert.deepEqual(presses.map(answer => answer.status).sort(), [201, 409]);
        const first = presses.find(answer => answer.status === 201).data.list;
        assert.deepEqual([presses.find(answer => answer.status === 409).data.purchaseId, first.requiresApproval], [first.id, true]);
        const { purchaseId } = ok(await draft(buyer, await needOf(cups, { quantity: 10 }), supplier.offer), 201);
        const { problems } = await order(purchaseId);
        assert.deepEqual(problems.map(item => [item.code, item.hard]), [['second_order', false]]);
        assert.match(problems[0].text, new RegExp(`№${first.id}`));
        assert.equal((await request(purchaseId)).data.field, 'reason');
        ok(await request(purchaseId, { reason: 'Перша чернетка помилкова' }));
    });

    await t.test('goods that are already bought are not suggested again, «everything» comes for the exact price', async () => {
        const gloves = await addStock({ name: 'Рукавиці Z4', quantity: 0, min: 5 });
        const supplier = await offerOf('Гума Z4', gloves, { unitPrice: '24.50', deliveryPrice: '0', minOrderQuantity: 1, packSize: 1 });
        const suggested = async () => { const data = ok(await api(buyer, 'GET', '/api/procurement/suggestions/low-stock')); return [data.suggestions.some(item => item.stockId === gloves.id), data.inPurchases]; };
        const [before, others] = await suggested();
        const id = await ordered(gloves, await needOf(gloves, { quantity: 5, budgetAmount: null }), supplier.offer);
        assert.deepEqual([before, await suggested()], [true, [false, others + 1]]);
        ok(await api(buyer, 'POST', `/api/procurement/${id}/complete`));
        const done = await order(id);
        assert.deepEqual([done.state, done.price.total, done.dearer], ['delivered', '122.50', []]);
        const row = await one('SELECT quantity, purchase_unit_price FROM warehouse_stock WHERE id = $1', [gloves.id]);
        assert.deepEqual([row.quantity, Number(row.purchase_unit_price)], [5, 24.5]);
    });

    await t.test('a service is approved and done without touching the stock', async () => {
        const electrician = await addSupplier('Електрик Z4', { category: 'repair' }, { supplier: { goods: false, services: true } });
        ok(await verify(electrician.id));
        const saved = ok(await api(buyer, 'POST', `/api/contractors/${electrician.id}/offers`, {
            kind: 'service', category: 'repair', title: 'Заміна розетки', unit: 'виклик', unitPrice: '800.50', deliveryPrice: '0', leadTimeDays: 0, sourceKind: 'call', sourceNote: 'Синтетичний дзвінок', checkedOn: today
        }), 201).supplier.offers[0];
        const wanted = ok(await api(buyer, 'POST', '/api/procurement/needs', { kind: 'service', category: 'repair', title: 'Розетка на рецепції Z4', quantity: 1, unit: 'виклик' }), 201).need;
        const before = await count('warehouse_stock');
        const id = await ordered(null, wanted, saved);
        assert.deepEqual([(await order(id)).service, (await order(id)).price.total], [true, '800.50']);
        const [item] = (await list(id)).items;
        assert.equal((await receive(id, item, 1)).data.code, 'service_not_received');
        ok(await api(buyer, 'POST', `/api/procurement/${id}/complete`));
        assert.deepEqual([(await order(id)).state, await count('warehouse_stock')], ['delivered', before]);
        assert.equal(ok(await api(buyer, 'GET', '/api/procurement/needs/' + wanted.id)).need.status, 'closed');
    });

    await t.test('a purchase that existed before keeps its old rules', async () => {
        const old = await one("INSERT INTO procurement_lists (title, status) VALUES ('Давня Z4', 'draft') RETURNING id");
        const item = await one("INSERT INTO procurement_items (list_id, warehouse_stock_id, name, quantity, unit, estimated_price) VALUES ($1, $2, 'Капці', 5, 'пара', 10) RETURNING id", [old.id, slippers.id]);
        assert.deepEqual([(await order(old.id)).state, (await list(old.id)).state], ['free', 'free']);
        assert.deepEqual(code(await request(old.id)), [409, 'approval_not_needed']);
        ok(await api(buyer, 'PUT', '/api/procurement/' + old.id, { status: 'approved' }));
        ok(await api(buyer, 'POST', `/api/procurement/${old.id}/items`, { name: 'Ще рядок', quantity: 1, estimatedPrice: 5 }), 201);
        ok(await receive(old.id, item, 5));
        ok(await api(buyer, 'POST', `/api/procurement/${old.id}/complete`));
        assert.equal((await list(old.id)).status, 'delivered');
        // A finished one is closed for everybody, so nothing is bought through it past the approval.
        const shelf = (await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [slippers.id])).quantity;
        for (const person of [buyer, root]) assert.deepEqual(code(await api(person, 'POST', `/api/procurement/${old.id}/items`, { name: 'Капці', quantity: 1000, estimatedPrice: 999, warehouseStockId: slippers.id })), [409, 'purchase_delivered']);
        assert.deepEqual(code(await api(root, 'PUT', `/api/procurement/${old.id}/items/${item.id}`, { quantity: 1000 })), [409, 'purchase_delivered']);
        const dropped = await one("INSERT INTO procurement_lists (title, status) VALUES ('Давня скасована Z4', 'cancelled') RETURNING id");
        const line = await one("INSERT INTO procurement_items (list_id, warehouse_stock_id, name, quantity, unit, estimated_price) VALUES ($1, $2, 'Капці', 5, 'пара', 10) RETURNING id", [dropped.id, slippers.id]);
        assert.deepEqual(code(await receive(dropped.id, line, 5)), [409, 'purchase_cancelled']);
        assert.deepEqual(code(await api(root, 'PUT', '/api/procurement/' + dropped.id, { status: 'draft' })), [409, 'purchase_cancelled']);
        assert.equal((await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [slippers.id])).quantity, shelf);
        assert.equal(await count('procurement_journal WHERE procurement_list_id = $1', [old.id]), 0);
    });
});
