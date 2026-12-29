'use strict';

// Reviewing children of a customer over the real API and a migrated PostgreSQL database.
// Synthetic data only.

const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const { replaceCustomerChildren } = require('../../services/customerChildren');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';

test('children review keeps ids, groups and decisions', { skip: !enabled, timeout: 120000 }, async t => {
    const { authRequest } = require('../helpers');
    // The runner verified this target and passes it on; see REQUIRE_ISOLATED_TEST_TARGET.
    const db = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
    t.after(() => db.end());

    let next = 1;
    const family = async () => {
        const phone = `+38000${String(Date.now()).slice(-4)}${String(next++).padStart(3, '0')}`;
        const lead = (await db.query("INSERT INTO leads (client_name, phone, business_context) VALUES ('QA Review', $1, 'event_genix') RETURNING id", [phone])).rows[0].id;
        const id = (await db.query("INSERT INTO customers (name, phone, business_context) VALUES ('QA Review', $1, 'event_genix') RETURNING id", [phone])).rows[0].id;
        const sync = children => replaceCustomerChildren(id, children, 'event_genix', {
            sourceKind: 'lead_celebrant', sourceLeadId: lead, source: 'leads.celebrants', sortOrderBase: 10
        }, { pool: db });
        const card = children => replaceCustomerChildren(id, children, 'event_genix', {
            sourceKind: 'customer_api', source: 'customers.update', replaceAllForCustomer: true
        }, { pool: db });
        const rows = async () => (await db.query('SELECT * FROM customer_children WHERE customer_id = $1 ORDER BY id', [id])).rows;
        const shown = async () => (await authRequest('GET', `/api/customers/${id}?businessContext=event_genix`)).data.children
            .map(child => ({ id: Number(child.id), name: child.name, tags: child.dietaryTags, review: child.needsReview }))
            .sort((a, b) => a.id - b.id);
        const waiting = async () => (await rows()).find(row => row.source_payload.needs_review);
        const resolve = (sourceChildIds, children) => authRequest('POST', `/api/customers/children-review/${id}/resolve?businessContext=event_genix`, { sourceChildIds, children });
        return { id, lead, sync, card, rows, shown, waiting, resolve };
    };
    let groupId;
    const joinGroup = async childId => {
        groupId ||= (await db.query("INSERT INTO education_groups (business_context, name, capacity) VALUES ('event_genix', 'QA Group', 10) RETURNING id")).rows[0].id;
        await db.query("INSERT INTO education_group_members (business_context, group_id, child_id, start_date) VALUES ('event_genix', $1, $2, '2026-01-01')", [groupId, childId]);
    };
    const dana = { name: 'Dana', birthday: '2018-01-02' };
    const diana = { name: 'Diana', birthday: '2018-01-02' };
    const renamed = async ({ group = false } = {}) => {
        const f = await family();
        await f.sync([dana]);
        const first = Number((await f.rows())[0].id);
        await f.card([{ id: first, ...dana, dietaryTags: ['nuts'] }]);
        if (group) await joinGroup(first);
        await f.sync([diana]);
        assert.equal(Number((await f.waiting()).id), first);
        return { ...f, first };
    };

    await t.test('an answer that names a child already on the card updates that child', async () => {
        const f = await renamed();
        const res = await f.resolve([f.first], [{ id: f.first, ...diana, dietaryTags: ['nuts'] }]);
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual((await f.shown()).map(child => [child.name, child.tags, child.review]), [['Diana', ['nuts'], false]]);
        await f.sync([diana]);
        await f.sync([{ ...diana, birthday: '2018-01-12' }]);
        assert.deepEqual((await f.shown()).map(child => [child.name, child.tags]), [['Diana', ['nuts']]], 'the lead does not bring a second one');
    });

    await t.test('the reviewed child stays in the education group', async () => {
        const f = await renamed({ group: true });
        const res = await f.resolve([f.first], [{ id: f.first, name: 'Dana Fixture', birthday: '2018-01-02', dietaryTags: ['nuts'] }]);
        assert.equal(res.status, 200, JSON.stringify(res.data));
        assert.deepEqual((await f.shown()).map(child => [child.id === f.first, child.name]), [[true, 'Dana Fixture'], [false, 'Diana']]);
    });

    await t.test('a grouped child that turns out to be another row keeps its id and absorbs it', async () => {
        const f = await renamed({ group: true });
        await f.resolve([f.first], [{ id: f.first, ...diana, dietaryTags: ['nuts'] }]);
        assert.deepEqual(await f.shown(), [{ id: f.first, name: 'Diana', tags: ['nuts'], review: false }]);
        await f.sync([{ ...diana, birthday: '2018-01-12' }]);
        assert.deepEqual((await f.shown()).map(child => child.id), [f.first]);
        assert.equal((await f.rows()).find(row => Number(row.id) === f.first).birthday.getDate(), 12);
    });

    await t.test('two grouped rows are not joined silently, and a grouped child is not dropped', async () => {
        const f = await renamed({ group: true });
        const other = Number((await f.rows()).find(row => row.name === 'Diana').id);
        const before = await f.rows();
        await joinGroup(other);
        assert.equal((await f.resolve([f.first], [{ id: f.first, ...diana }])).status, 409);
        assert.deepEqual(await f.rows(), before);

        const g = await family();
        await g.sync([{ name: '7' }, { name: '8' }]);
        const ids = (await g.rows()).map(row => Number(row.id));
        await joinGroup(ids[1]);
        assert.equal((await g.resolve(ids, [{ id: ids[0], name: 'Anna' }])).status, 409);
        assert.deepEqual((await g.shown()).map(child => child.name), ['7', '8']);
    });

    await t.test('the decision holds until the lead changes its list', async () => {
        for (const answer of ['review', 'card']) {
            const f = await renamed();
            const other = Number((await f.rows()).find(row => row.name === 'Diana').id);
            if (answer === 'review') await f.resolve([f.first], [{ id: f.first, ...dana, dietaryTags: ['nuts'] }]);
            else await f.card([{ id: f.first, ...dana, note: 'checked', dietaryTags: ['nuts'] }, { id: other, ...diana }]);
            await f.sync([diana]);
            await f.sync([diana]);
            assert.deepEqual((await f.shown()).map(child => [child.name, child.review]), [['Dana', false], ['Diana', false]], answer);
            // Listed again and dropped again: this is a new question.
            await f.sync([dana, diana]);
            await f.sync([diana]);
            assert.deepEqual((await f.shown()).map(child => [child.name, child.review]), [['Dana', true], ['Diana', false]], answer);
        }
    });

    await t.test('one text split into two children, and an answer without ids from an old page', async () => {
        const f = await family();
        await db.query(`INSERT INTO customer_children (business_context, customer_id, name, source_kind, source_payload)
            VALUES ('event_genix', $1, 'Anna, Bohdan', 'legacy_customer_child', '{"source_columns":{"child_name":"Anna, Bohdan"}}')`, [f.id]);
        const [row] = await f.rows();
        assert.equal((await f.resolve([Number(row.id)], [{ name: 'Anna' }, { name: 'Bohdan' }])).status, 200);
        assert.deepEqual((await f.shown()).map(child => child.name), ['Anna', 'Bohdan']);
        const list = await authRequest('GET', '/api/customers/children-review?limit=500&businessContext=event_genix');
        assert.equal(list.data.items.some(item => item.customerId === f.id), false);
    });

    await t.test('twins answered together stay two children', async () => {
        const f = await family();
        await f.sync([{ name: '1', birthday: '2018-01-02' }, { name: '2', birthday: '2018-01-02' }]);
        const ids = (await f.rows()).map(row => Number(row.id));
        assert.equal((await f.resolve(ids, [{ id: ids[0], ...dana }, { id: ids[1], ...diana }])).status, 200);
        assert.deepEqual((await f.shown()).map(child => [child.id, child.name]), [[ids[0], 'Dana'], [ids[1], 'Diana']]);
    });
});
