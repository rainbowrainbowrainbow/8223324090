'use strict';

// Purchases and contractors belong to Park, the warehouse is divided between companies. A purchase of Park never reads or moves
// the stock of another company, and another company never reads the contractors of Park through its own stock.
// Who may do what: docs/access-decisions/ACCESS-2026-12-30-park-procurement-open.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSuppliersFixture } = require('../helpers/suppliers-fixture');
const { approveAndOrder } = require('../helpers/purchase-approval');
const { placeActors } = require('../helpers/two-companies');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const MARK = 'ЧУЖИЙ_СКЛАД';

test('purchases of Park and the stock of another company', { skip: !enabled }, async t => {
    const f = await createSuppliersFixture(['director', 'manager', 'manager', 'admin']);
    const { db, root, api, one, location, addStock, addSupplier, card, suffix } = f;
    const [director, manager, foreign, both] = f.actors;
    t.after(async () => {
        await db.end();
        await require('../../db').pool.end();
    });
    await placeActors(f, { foreign: [foreign], both: [both] });
    await db.query('UPDATE businesses SET modules = modules || \'["warehouse","programs"]\'::jsonb WHERE id = $1', [f.dar.id]);
    const theirPlace = await one("INSERT INTO warehouse_locations (slug, name, business_context) VALUES ($1, $2, 'dar') RETURNING id", ['foreign-' + suffix, MARK + ' полиця']);
    const theirs = await one(`INSERT INTO warehouse_stock (name, category, quantity, min_quantity, unit, location_id, purchase_unit_price, sku, notes, business_context)
        VALUES ($1, 'food', 1, 9, 'шт', $2, 777, $3, $4, 'dar') RETURNING id`, [MARK + ' товар', theirPlace.id, 'FR-' + suffix, MARK + ' нотатка']);
    const ours = await addStock({ name: 'Капці для меж', quantity: 2, min: 10, price: 24 });
    const supplier = await addSupplier('Постачальник меж QA', { phone: '+380000000711' });
    const { rows: [dish] } = await db.query(`INSERT INTO products (id, code, timeline_code, label, name, category, duration, price, hosts, domain, kitchen_type, tech_card_mode, is_active, business_context)
        VALUES ($1, $1, 'QA', 'QA', $2, 'custom', 0, 0, 0, 'kitchen', 'menu', 'detailed', true, 'dar') RETURNING id`, ['FD' + suffix, MARK + ' страва']);
    for (const stockId of [theirs.id, ours.id]) {
        await db.query('INSERT INTO product_stock_requirements (product_id, stock_id, quantity) VALUES ($1, $2, 1)', [dish.id, stockId]);
    }
    const theirState = () => one(`SELECT ws.quantity, ws.purchase_unit_price, ws.preferred_contractor_id, ws.location_id, ws.updated_by,
        (SELECT COUNT(*) FROM warehouse_history h WHERE h.stock_id = ws.id)::int AS history,
        (SELECT COUNT(*) FROM warehouse_stock s WHERE s.business_context = 'dar')::int AS items FROM warehouse_stock ws WHERE ws.id = $1`, [theirs.id]);
    const before = await theirState();
    const purchase = async (body = {}) => (await api(manager, 'POST', '/api/procurement', { title: 'Закупівля меж', department: 'admin', ...body })).data.list;
    const line = async (listId, body = {}) => (await api(manager, 'POST', `/api/procurement/${listId}/items`, { name: 'Рядок меж', quantity: 3, unit: 'пара', estimatedPrice: 24, ...body })).data.item;
    const clean = (answer, label) => assert.ok(!JSON.stringify(answer.data).includes(MARK), label + ' names nothing of the other company');

    await t.test('suggestions and the message to a supplier show only the own warehouse', async () => {
        for (const path of ['/api/procurement/suggestions/low-stock', '/api/procurement/suggestions/kitchen-demand']) {
            const answer = await api(manager, 'GET', path);
            assert.equal(answer.status, 200, path);
            clean(answer, path);
        }
        const low = await api(manager, 'GET', '/api/procurement/suggestions/low-stock');
        assert.ok(low.data.suggestions.some(item => item.stockId === ours.id), 'the own item is still suggested');
        const draft = await api(manager, 'GET', `/api/contractors/${supplier.id}/order-context?stockItemId=${theirs.id}`);
        clean(draft, 'order-context');
        assert.equal(draft.data.stockItem, null);
        assert.equal((await api(manager, 'GET', `/api/contractors/${supplier.id}/order-context?stockItemId=${ours.id}`)).data.stockItem.id, ours.id);
    });

    await t.test('a number of the other company is refused on every write', async () => {
        for (const [id, status] of [['abc', 404], ['0', 404], ['99999999999', 400]]) {
            assert.equal((await api(manager, 'POST', '/api/procurement/from-stock-item/' + id, {})).status, status, id);
        }
        const list = await purchase();
        const item = await line(list.id, { warehouseStockId: ours.id });
        const loose = await line(list.id, { name: 'Рядок без товару' });
        const receive = (itemId, body) => ['POST', `/api/procurement/${list.id}/items/${itemId}/receive`, { receivedQty: 1, ...body }];
        for (const [method, path, body] of [
            ['POST', `/api/procurement/from-stock-item/${theirs.id}`, {}],
            ['POST', `/api/procurement/from-stock-item/${ours.id}`, { targetLocationId: theirPlace.id }],
            ['POST', '/api/procurement', { title: 'Чужа полиця', department: 'admin', targetLocationId: theirPlace.id }],
            ['PUT', `/api/procurement/${list.id}`, { targetLocationId: theirPlace.id }],
            ['POST', `/api/procurement/${list.id}/items`, { name: 'Чужий товар', quantity: 1, warehouseStockId: theirs.id }],
            ['POST', `/api/procurement/${list.id}/items`, { name: 'Чужий товар', quantity: 1, stockId: theirs.id }],
            ['PUT', `/api/procurement/${list.id}/items/${item.id}`, { warehouseStockId: theirs.id }],
            ['PUT', `/api/procurement/${list.id}/items/${item.id}`, { stockId: theirs.id }],
            // Two numbers in one request: the wrong one must not slip in behind the right one.
            ['PUT', `/api/procurement/${list.id}/items/${item.id}`, { warehouseStockId: ours.id, stockId: theirs.id }],
            ['POST', `/api/procurement/${list.id}/items`, { name: 'Чужий товар', quantity: 1, warehouseStockId: ours.id, stockId: theirs.id }],
            receive(item.id, { locationId: theirPlace.id }),
            receive(loose.id, { warehouseStockId: theirs.id }),
            receive(loose.id, { stockId: theirs.id }),
            receive(loose.id, { warehouseStockId: theirs.id, locationId: theirPlace.id, selectExistingStock: true })
        ]) {
            const answer = await api(manager, method, path, body);
            assert.ok([404, 409].includes(answer.status), `${method} ${path} ${JSON.stringify(body)}: ${answer.status}`);
            clean(answer, path);
        }
        assert.equal((await one("SELECT COUNT(*)::int AS n FROM procurement_lists WHERE target_location_id = $1", [theirPlace.id])).n, 0);
        assert.equal((await one('SELECT COUNT(*)::int AS n FROM procurement_items WHERE $1 IN (stock_id, warehouse_stock_id)', [theirs.id])).n, 0);
        assert.deepEqual(await theirState(), before, 'nothing moved in the other warehouse');
    });

    // Before this rule a number of another company could get into a purchase. Such a record stays readable without its name.
    await t.test('an old purchase with a number of the other company neither shows nor moves it', async () => {
        const list = await one("INSERT INTO procurement_lists (title, contractor_id, target_location_id) VALUES ('Давня закупівля меж', $1, $2) RETURNING id", [supplier.id, theirPlace.id]);
        const item = await one(`INSERT INTO procurement_items (list_id, stock_id, warehouse_stock_id, contractor_id, name, quantity, unit, estimated_price)
            VALUES ($1, $2, $2, $3, 'Давній рядок', 3, 'шт', 10) RETURNING id`, [list.id, theirs.id, supplier.id]);
        await db.query('INSERT INTO contractor_stock_links (contractor_id, warehouse_stock_id, last_price) VALUES ($1, $2, 777)', [supplier.id, theirs.id]);
        clean(await api(manager, 'GET', '/api/procurement'), 'the list of purchases');
        const shown = await api(manager, 'GET', '/api/procurement/' + list.id);
        clean(shown, 'the purchase');
        assert.deepEqual([shown.data.items[0].name, shown.data.items[0].stockName, shown.data.items[0].stockQuantity], ['Давній рядок', null, null]);
        clean(await api(manager, 'GET', `/api/contractors/${supplier.id}/order-context?procurementItemId=${item.id}`), 'the message about it');
        assert.deepEqual((await card(manager, supplier.id)).stockItems, []);
        assert.deepEqual((await api(manager, 'GET', '/api/contractors/directory?q=' + encodeURIComponent(MARK))).data.suppliers, []);
        const received = await api(manager, 'POST', `/api/procurement/${list.id}/items/${item.id}/receive`, { receivedQty: 1 });
        assert.equal(received.status, 404);
        clean(received, 'the refusal');
        assert.equal((await api(manager, 'POST', `/api/procurement/${list.id}/complete`)).status, 404);
        assert.deepEqual(await theirState(), before);
        assert.equal((await one('SELECT status FROM procurement_lists WHERE id = $1', [list.id])).status, 'draft');
        // The way out: choose an own item and place, then receive.
        assert.equal((await api(manager, 'PUT', '/api/procurement/' + list.id, { targetLocationId: location.id })).status, 200);
        assert.equal((await api(manager, 'PUT', `/api/procurement/${list.id}/items/${item.id}`, { warehouseStockId: ours.id })).status, 200);
        assert.equal((await api(manager, 'POST', `/api/procurement/${list.id}/items/${item.id}/receive`, { receivedQty: 3 })).status, 200);
        assert.equal((await one('SELECT quantity FROM warehouse_stock WHERE id = $1', [ours.id])).quantity, 5);
        assert.deepEqual(await theirState(), before);
    });

    await t.test('without a place the goods never go to the office of another company', async () => {
        await db.query("UPDATE warehouse_locations SET slug = 'office-away' WHERE slug = 'office'");
        await db.query("UPDATE warehouse_locations SET slug = 'office' WHERE id = $1", [theirPlace.id]);
        const list = await purchase({ title: 'Без локації' });
        const item = await line(list.id, { name: 'Рядок без локації', estimatedPrice: 5 });
        await approveAndOrder((method, path, body) => api(root, method, path, body), list.id);
        const received = await api(manager, 'POST', `/api/procurement/${list.id}/items/${item.id}/receive`, { receivedQty: 3 });
        assert.equal(received.status, 200);
        assert.notEqual(received.data.targetLocationId, theirPlace.id);
        assert.equal((await one('SELECT COUNT(*)::int AS n FROM warehouse_stock WHERE location_id = $1', [theirPlace.id])).n, 1, 'only their own item is there');
    });

    await t.test('the other company does not read contractors through its own stock', async () => {
        await db.query('UPDATE contractors SET last_order_price = 4321, last_ordered_at = NOW() WHERE id = $1', [supplier.id]);
        const body = { name: MARK + ' товар', category: 'food', minQuantity: 9, unit: 'шт', locationId: theirPlace.id };
        const names = answer => JSON.stringify(answer.data);
        const asForeign = (method, path, sent) => api(foreign, method, path, sent, 'dar');
        assert.equal((await asForeign('PUT', '/api/warehouse/' + theirs.id, body)).status, 200, 'the own item is saved as before');
        for (const [method, path, sent] of [['PUT', '/api/warehouse/' + theirs.id, { ...body, preferredContractorId: supplier.id }],
            ['POST', '/api/warehouse', { ...body, name: MARK + ' новий', quantity: 0, preferredContractorId: supplier.id }]]) {
            const answer = await asForeign(method, path, sent);
            assert.equal(answer.status, 400, method);
            assert.ok(!names(answer).includes('меж QA'));
        }
        // An old record that already has such a number.
        await db.query('UPDATE warehouse_stock SET preferred_contractor_id = $1 WHERE id = $2', [supplier.id, theirs.id]);
        for (const path of ['/api/warehouse', '/api/warehouse/' + theirs.id]) {
            const answer = await asForeign('GET', path);
            assert.equal(answer.status, 200, path);
            assert.ok(names(answer).includes(MARK), 'the own item is there');
            assert.ok(!/меж QA|4321/.test(names(answer)), path + ' gives neither the name nor the last price');
        }
        assert.equal((await asForeign('GET', '/api/warehouse/' + theirs.id)).data.preferredContractorId ?? null, null);
        const techCard = await asForeign('GET', `/api/products/${dish.id}/tech-card`);
        assert.equal(techCard.status, 200);
        assert.ok(names(techCard).includes(MARK + ' товар'), 'the ingredient of the own dish is there');
        assert.ok(!/меж QA|4321/.test(names(techCard)), 'the technical card does not name the contractor of Park');
        // Park still sees the contractor of its own item.
        assert.equal((await api(manager, 'PUT', '/api/warehouse/' + ours.id, { name: 'Капці для меж', category: 'consumable', minQuantity: 10, unit: 'шт', locationId: location.id,
            preferredContractorId: supplier.id })).status, 200);
        assert.ok(names(await api(manager, 'GET', '/api/warehouse/' + ours.id)).includes('меж QA'));
    });

    await t.test('only a person of Park can be responsible for a supplier', async () => {
        const choose = person => api(director, 'PUT', '/api/contractors/' + supplier.id, { supplier: { responsibleUserId: person.id } });
        const refused = await choose(foreign);
        assert.deepEqual([refused.status, refused.data.field], [400, 'responsibleUserId']);
        for (const person of [both, manager]) assert.equal((await choose(person)).status, 200, person.role);
        assert.equal((await card(director, supplier.id)).responsible.id, manager.id);
    });
});
