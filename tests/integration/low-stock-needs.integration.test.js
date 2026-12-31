'use strict';

// Little is left of an item with an automatic rule: CRM writes down one need and nothing more, against the running app and real PostgreSQL.
// The app has its own hourly job on the same database, so what counts is what is stored, not who has done it. Every name is invented.
// Spec: docs/specs/suppliers.md, «Automatic needs»
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSuppliersFixture } = require('../helpers/suppliers-fixture');
const { getKyivDateStr } = require('../../services/booking');
const { addDays } = require('../../services/suppliers/compare');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('automatic needs', { skip: !enabled }, async t => {
    const f = await createSuppliersFixture();
    const { db, root, api, actor, addStock, addSupplier, verify, one } = f;
    const buyer = actor('admin');
    t.after(async () => {
        await db.end();
        await require('../../db').pool.end();
    });
    const { checkAutoOrdering } = require('../../services/scheduler');
    const ok = (answer, status = 200) => { assert.equal(answer.status, status, JSON.stringify(answer.data)); return answer.data; };
    const rule = (stock, { quantity = 40, supplier = null, active = true, context = 'event_genix' } = {}) => db.query(
        'INSERT INTO auto_order_rules (stock_id, contractor_id, reorder_quantity, is_active, business_context) VALUES ($1, $2, $3, $4, $5)', [stock.id, supplier?.id || null, quantity, active, context]);
    const needsOf = async stock => (await db.query('SELECT * FROM procurement_needs WHERE warehouse_stock_id = $1 ORDER BY id', [stock.id])).rows;
    const statuses = async stock => (await needsOf(stock)).map(need => need.status);
    const counts = async () => one(`SELECT (SELECT COUNT(*) FROM auto_order_requests)::int AS requests, (SELECT COUNT(*) FROM procurement_lists)::int AS lists,
        (SELECT COUNT(*) FROM action_approvals)::int AS approvals, (SELECT COUNT(*) FROM chat_personal_cards)::int AS cards`);
    const close = async (stock, status = 'cancelled') => {
        const need = (await needsOf(stock)).at(-1);
        ok(await api(buyer, 'POST', `/api/procurement/needs/${need.id}/close`, { status, reason: 'Поки вистачає', expectedVersion: need.version }));
    };
    const older = (stock, days) => db.query("UPDATE procurement_needs SET updated_at = NOW() - make_interval(days => $2) WHERE warehouse_stock_id = $1", [stock.id, days]);

    const care = await addSupplier('Лінія догляду N3');
    const slippers = await addStock({ name: 'Капці N3', quantity: 10, min: 10 });
    await t.test('at the minimum: one need from CRM with the count of the rule, nothing is ordered or asked', async () => {
        const before = await counts();
        await rule(slippers, { supplier: care });
        await Promise.all([checkAutoOrdering(), checkAutoOrdering()]);
        await checkAutoOrdering();
        const [need, ...others] = await needsOf(slippers);
        assert.deepEqual([need.status, need.quantity, need.unit, need.is_urgent, need.reported_quantity, need.created_by_user_id, others.length], ['open', 40, 'пара', false, null, null, 0]);
        assert.deepEqual(await counts(), before);
        const { need: seen } = ok(await api(buyer, 'GET', '/api/procurement/needs/' + need.id));
        assert.equal(seen.sources.length, 1);
        assert.deepEqual([seen.sources[0].kind, seen.sources[0].note], ['low_stock', 'На складі 10 пара, мінімум 10. У правилі вказано постачальника «Лінія догляду N3».']);
        assert.deepEqual(seen.history.map(event => [event.event, event.actor]), [['need.opened', 'CRM']]);
        assert.equal((await api(actor('manager'), 'GET', '/api/procurement/needs/' + need.id)).status, 403);
    });

    await t.test('a need that a person closed stays closed for seven days', async () => {
        for (const status of ['cancelled', 'closed']) {
            await close(slippers, status);
            await checkAutoOrdering();
            await older(slippers, 6);
            await checkAutoOrdering();
            assert.equal((await statuses(slippers)).at(-1), status);
            await older(slippers, 8);
            await checkAutoOrdering();
            assert.equal((await statuses(slippers)).at(-1), 'open');
        }
        assert.deepEqual(await statuses(slippers), ['cancelled', 'closed', 'open']);
    });

    await t.test('no need: enough on the shelf, a rule that is off, a removed item, another company, somebody has written it down', async () => {
        const [plenty, off, removed, foreign, foreignRule, byHand] = await Promise.all(['Серветки', 'Мило', 'Рушники', 'Чашки', 'Ложки', 'Бахіли'].map(name => addStock({ name: name + ' N3', quantity: name === 'Серветки' ? 11 : 0, min: 10 })));
        await rule(plenty);
        await rule(off, { active: false });
        await rule(removed);
        await db.query('UPDATE warehouse_stock SET is_active = false WHERE id = $1', [removed.id]);
        await rule(foreign, { context: 'dar' });
        await db.query("UPDATE warehouse_stock SET business_context = 'dar' WHERE id = $1", [foreign.id]);
        await rule(foreignRule, { context: 'dar' });
        ok(await api(buyer, 'POST', '/api/procurement/needs', { stockItemId: byHand.id, quantity: 5 }), 201);
        await rule(byHand);
        await checkAutoOrdering();
        for (const stock of [plenty, off, removed, foreign, foreignRule]) assert.deepEqual(await needsOf(stock), [], stock.name);
        const [own, ...others] = await needsOf(byHand);
        assert.deepEqual([own.quantity, own.version, others.length], [5, 1, 0], 'the need of a person is not touched');
    });

    await t.test('goods that are on the way are enough; what came and was too little is not a refusal', async () => {
        const gloves = await addStock({ name: 'Рукавички N3', quantity: 5, min: 10 });
        ok(await verify(care.id));
        const { supplier } = ok(await api(buyer, 'POST', `/api/contractors/${care.id}/offers`, {
            stockItemId: gloves.id, unitPrice: '10', deliveryPrice: '0', packSize: 1, minOrderQuantity: 1, leadTimeDays: 1, sourceKind: 'call', sourceNote: 'Синтетична розмова', checkedOn: getKyivDateStr()
        }), 201);
        const offer = supplier.offers.find(item => item.stockItemId === gloves.id);
        const purchase = async quantity => {
            const { need } = ok(await api(buyer, 'POST', '/api/procurement/needs', { stockItemId: gloves.id, quantity, neededOn: addDays(getKyivDateStr(), 3) }), 201);
            const { purchaseId } = ok(await api(buyer, 'POST', `/api/procurement/needs/${need.id}/draft`, { offerId: offer.id }), 201);
            for (const [step, body] of [['request', {}], ['decision', { decision: 'approve' }], ['place', { expectedOn: addDays(getKyivDateStr(), 1) }]]) {
                const { order } = ok(await api(root, 'GET', '/api/procurement/orders/' + purchaseId));
                ok(await api(root, 'POST', `/api/procurement/orders/${purchaseId}/${step}`, { factsHash: order.factsHash, ...body }));
            }
            return { needId: need.id, purchaseId };
        };
        const { needId, purchaseId } = await purchase(6);
        // The need is gone, the order is not.
        await db.query("UPDATE procurement_needs SET status = 'closed', close_reason = 'Synthetic', updated_at = NOW() - INTERVAL '8 days' WHERE id = $1", [needId]);
        await rule(gloves);
        await checkAutoOrdering();
        assert.deepEqual(await statuses(gloves), ['closed'], '5 on the shelf and 6 on the way are more than 10');
        await db.query("UPDATE procurement_needs SET status = 'open', close_reason = NULL, updated_at = NOW() WHERE id = $1", [needId]);
        const [line] = ok(await api(buyer, 'GET', '/api/procurement/' + purchaseId)).items;
        ok(await api(buyer, 'POST', `/api/procurement/${purchaseId}/items/${line.id}/receive`, { receivedQty: 6, finalPrice: '10' }));
        await db.query('UPDATE warehouse_stock SET quantity = 2 WHERE id = $1', [gloves.id]);
        await checkAutoOrdering();
        assert.deepEqual(await statuses(gloves), ['closed', 'open'], 'the goods came and are used up: a new shortage, no need to wait a week');
    });

    await t.test('one broken rule does not hold the others', async () => {
        const [broken, whole] = await Promise.all(['Клей', 'Папір'].map(name => addStock({ name: name + ' N3', quantity: 0, min: 10 })));
        await rule(broken);
        await rule(whole, { quantity: 0 });
        const needs = require('../../services/suppliers/needs');
        const open = needs.openNeed;
        t.mock.method(needs, 'openNeed', (client, input) => { if (input.body.stockItemId === broken.id) throw new Error('synthetic'); return open(client, input); });
        await checkAutoOrdering();
        t.mock.restoreAll();
        assert.deepEqual((await needsOf(whole)).map(need => [need.status, need.quantity]), [['open', 10]], 'a rule without a count takes what lacks');
        assert.deepEqual(await needsOf(broken), []);
        await checkAutoOrdering();
        assert.deepEqual(await statuses(broken), ['open'], 'the next hour tries again');
    });
});
