'use strict';

// Contractors and purchases have no business of their own, so they belong to Park. They are open to members of Park only.
// Who may do what: docs/access-decisions/ACCESS-2026-12-30-park-procurement-open.md, ACCESS-2026-12-31-procurement-roles.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('contractors and purchases of Park', { skip: !enabled }, async t => {
    const f = await createParkWorkFixture(['director', 'manager', 'admin', 'accountant', 'art_director', 'reception', 'animator']);
    const { db, root, api } = f;
    const [director, manager, admin, accountant, artDirector, reception, animator] = f.actors;
    t.after(async () => { await db.end(); await require('../../db').pool.end(); });
    const contractor = (await db.query("INSERT INTO contractors (name, phone) VALUES ('SYNTHETIC_CONTRACTOR', '+380000000901') RETURNING id")).rows[0].id;
    const list = (await db.query("INSERT INTO procurement_lists (title, contractor_id) VALUES ('SYNTHETIC_PURCHASE', $1) RETURNING id", [contractor])).rows[0].id;
    const READS = ['/api/contractors', `/api/contractors/${contractor}`, '/api/contractors/overview', '/api/procurement', `/api/procurement/${list}`];
    const WRITES = [['PUT', `/api/contractors/${contractor}`, { name: 'CHANGED' }], ['POST', '/api/contractors', { name: 'ADDED' }], ['DELETE', `/api/contractors/${contractor}`],
        ['PUT', `/api/procurement/${list}`, { title: 'CHANGED' }], ['POST', '/api/procurement', { title: 'ADDED', department: 'admin' }], ['DELETE', `/api/procurement/${list}`]];
    const records = async () => (await db.query(`SELECT (SELECT json_agg(c ORDER BY id) FROM contractors c) AS contractors,
        (SELECT json_agg(p ORDER BY id) FROM procurement_lists p) AS lists`)).rows[0];
    const surface = async (person, context = 'event_genix') => {
        const { data } = await api(person, 'GET', '/api/auth/business-profile', undefined, context);
        const profile = data.businessProfile || data;
        return { mode: profile.membershipMode, value: profile.businesses.find(item => item.key === context)?.legacySurfaces?.contractors_procurement };
    };

    await t.test('members of Park with the page and the right work with them', async () => {
        for (const person of [root, director, admin, accountant, artDirector]) {
            for (const path of READS) assert.equal((await api(person, 'GET', path)).status, 200, `${person.role} ${path}`);
            assert.deepEqual(await surface(person), { mode: 'membership', value: { available: true, code: null } }, person.role);
        }
        for (const person of [admin, accountant, artDirector]) {
            assert.equal((await api(person, 'POST', '/api/contractors', { name: 'SYNTHETIC_ADDED ' + person.role })).status, 200, person.role);
            assert.equal((await api(person, 'POST', '/api/procurement', { title: 'SYNTHETIC_ADDED', department: 'admin', plannedDate: '2032-03-14' })).status, 201, person.role);
        }
    });

    const refused = async (person, label, context) => {
        const before = await records();
        for (const path of READS) {
            const answer = await api(person, 'GET', path, undefined, context);
            assert.equal(answer.status, 403, `${label} GET ${path}`);
            assert.ok(!JSON.stringify(answer.data).includes('SYNTHETIC'), label);
        }
        for (const [method, path, body] of WRITES) assert.equal((await api(person, method, path, body, context)).status, 403, `${label} ${method} ${path}`);
        assert.deepEqual(await records(), before, label + ': nothing changed');
    };

    await t.test('without the page or the right the answer is a refusal', async () => {
        for (const person of [manager, reception, animator]) await refused(person, person.role);
        for (const person of [reception, animator]) assert.equal((await surface(person)).value.available, false, person.role);
        // A manager keeps the page with the stock, the purchases on it are not theirs.
        assert.equal((await api(manager, 'GET', '/api/warehouse')).status, 200);
    });

    await t.test('the administrator and the art director see prices in purchases and nowhere else', async () => {
        const { rows: [stock] } = await db.query(`INSERT INTO warehouse_stock (name, category, quantity, min_quantity, unit, purchase_unit_price, business_context)
            VALUES ('SYNTHETIC_STOCK', 'consumable', 1, 5, 'шт', 777, 'event_genix') RETURNING id`);
        await db.query("INSERT INTO procurement_items (list_id, warehouse_stock_id, name, quantity, unit, unit_price, estimated_price) VALUES ($1, $2, 'SYNTHETIC_LINE', 3, 'шт', 24.5, 25)", [list, stock.id]);
        const shelf = person => api(person, 'GET', '/api/warehouse/' + stock.id);
        for (const person of [admin, artDirector]) {
            assert.equal((await api(person, 'GET', `/api/procurement/${list}`)).data.items[0].unitPrice, '24.5000', person.role);
            const answer = await shelf(person);
            assert.equal(answer.status, 200, person.role);
            assert.doesNotMatch(JSON.stringify(answer.data), /777/, person.role);
        }
        assert.match(JSON.stringify((await shelf(root)).data), /777/);
        // The art director looks at the stock and does not keep it.
        assert.equal((await api(artDirector, 'PUT', '/api/warehouse/' + stock.id, { name: 'CHANGED', category: 'consumable' })).status, 403);
    });

    await t.test('only who buys chooses the supplier of an item, a manager edits the rest of it', async () => {
        const body = { name: 'SYNTHETIC_SHELF', category: 'consumable', minQuantity: 5, unit: 'шт' };
        const created = await api(manager, 'POST', '/api/warehouse', { ...body, quantity: 1 });
        assert.equal(created.status, 201);
        const id = created.data.item.id;
        const saved = async () => (await db.query('SELECT preferred_contractor_id AS supplier, min_quantity AS min FROM warehouse_stock WHERE id = $1', [id])).rows[0];
        const put = (person, sent) => api(person, 'PUT', '/api/warehouse/' + id, { ...body, ...sent });
        assert.equal((await api(manager, 'POST', '/api/warehouse', { ...body, name: 'SYNTHETIC_OTHER', quantity: 1, preferredContractorId: contractor })).status, 403);
        assert.equal((await put(manager, { preferredContractorId: contractor })).status, 403);
        assert.deepEqual(await saved(), { supplier: null, min: 5 });
        assert.equal((await put(admin, { preferredContractorId: contractor })).status, 200);
        for (const preferredContractorId of [null, '']) assert.equal((await put(manager, { preferredContractorId })).status, 403, 'taking it away is a choice too');
        assert.equal((await put(manager, { minQuantity: 7 })).status, 200);
        assert.equal((await put(manager, { minQuantity: 8, preferredContractorId: contractor })).status, 200, 'the same supplier changes nothing');
        assert.deepEqual(await saved(), { supplier: contractor, min: 8 });
    });

    await t.test('a personal ban on purchases closes reading too, also for the accountant', async () => {
        const deny = keys => db.query('UPDATE business_memberships SET action_denylist = $2 WHERE user_id = $1', [accountant.id, keys]);
        await deny(['warehouse.procurement.manage']);
        await refused(accountant, 'purchases are denied');
        assert.equal((await api(accountant, 'GET', '/api/warehouse')).status, 200, 'the list of stock stays');
        await deny([]);
        assert.equal((await api(accountant, 'GET', '/api/procurement')).status, 200);
    });

    await t.test('another business and several businesses at once get nothing, even the owner', async () => {
        await refused(root, 'owner in another business', 'dar');
        const { rows: [org] } = await db.query('SELECT organization_id FROM businesses WHERE id = $1', [f.dar.id]);
        await db.query(`INSERT INTO business_memberships (organization_id, business_id, user_id, role) VALUES ($1, $2, $3, 'director')`, [org.organization_id, f.dar.id, director.id]);
        await refused(director, 'director of both, the other one selected', 'dar');
        assert.equal((await surface(director, 'dar')).value.available, false);
        for (const query of ['?businessScope=all', '?businessScope=multi&businessContexts=event_genix,dar']) {
            for (const path of ['/api/contractors', '/api/procurement']) assert.equal((await api(director, 'GET', path + query)).status, 403, path + query);
        }
        assert.equal((await api(director, 'GET', '/api/contractors')).status, 200, 'Park is still open to the same person');
    });

    await t.test('a page or a membership taken away closes them at once', async () => {
        await db.query("UPDATE business_memberships SET page_denylist = ARRAY['/warehouse'] WHERE user_id = $1 AND business_id = $2", [accountant.id, f.park.id]);
        await refused(accountant, 'the page is denied');
        await db.query('UPDATE business_memberships SET business_id = $2 WHERE user_id = $1', [admin.id, f.dar.id]);
        await refused(admin, 'works in another business now');
    });
});
