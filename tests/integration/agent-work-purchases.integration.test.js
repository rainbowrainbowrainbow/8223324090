'use strict';

// «Закупівлі» from the need to «чекає погодження», on real PostgreSQL and through the real door of agents (gateway.js): the agent sends
// for approval only what it has drafted itself, for the sum it has told its people, and it neither approves nor orders.
// Spec: docs/specs/agent-work.md. Every name and price is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentWorkDatabase } = require('../helpers/agent-work-database');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const PARK = 'event_genix';

test('an agent sends its own purchase for approval, and a person decides', { skip: !enabled }, async t => {
    const f = await createAgentWorkDatabase();
    const { db, people, one } = f;
    t.after(f.close);
    const { director, accountant, waiter } = people;
    const agents = require('../../services/agentWork/agents');
    const decisions = require('../../services/agentWork/decisions');
    const delegations = require('../../services/agentWork/delegations');
    const dispatcher = require('../../services/agentWork/dispatcher');
    const { ROLES } = require('../../services/agentWork/constants');
    const orders = require('../../services/suppliers/orders');
    const { addOffer } = require('../../services/suppliers/offers');
    const { addDays, todayKyivDate } = require('../../services/taskScheduling');
    dispatcher.stopDispatcher();

    const today = todayKyivDate();
    const who = (person, context = PARK) => ({ user: { id: person.id }, businessContext: context });
    const byPerson = person => ({ type: 'user', userId: person.id });
    const inside = async work => {
        const client = await db.connect();
        try { await client.query('BEGIN'); const answer = await work(client); await client.query('COMMIT'); return answer; } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    };
    let number = 0;
    const newAgent = (owner, input = {}) => agents.createAgent(db, { ...who(owner), input: { name: `Закупівлі ${++number}`, roleKey: 'procurement', deadlineMode: 'auto', acceptsFrom: 'business', ...input } });
    /** One run of the agent: every call in turn, and what the CRM said. */
    async function attempt(person, agent, calls, afterDraft = null) {
        const { delegation } = await delegations.delegate(db, { ...who(person), agentId: agent.id, source: { kind: 'agents_page' }, task: { title: `Synthetic purchase ${++number}` }, idempotencyKey: `purchase-${number}` });
        const answers = [];
        await dispatcher.drain(db, { executorFor: () => ({ run: async ({ tools }) => {
            for (const [action, params, key] of calls) {
                answers.push(await tools.call(action, typeof params === 'function' ? params(answers) : params, { key }));
                if (afterDraft && answers.length === 1) await afterDraft(answers[0].data.draftId);
            }
            return { type: 'submit', summary: 'Готово' };
        } }) });
        await decisions.stopWork(db, { ...who(person), id: delegation.id });
        return answers;
    }
    const codes = answers => answers.map(answer => (answer.ok ? 'ok' : answer.code));

    const { id: supplierId } = await one("INSERT INTO contractors (name, category, is_active) VALUES ('Лінія догляду', 'consumable', TRUE) RETURNING id");
    await db.query("INSERT INTO contractor_supplier_profiles (contractor_id, supplies_goods, verification_status, verified_at) VALUES ($1, TRUE, 'verified', NOW())", [supplierId]);
    const goods = async (name, unitPrice = '29.50') => {
        const stock = await f.addStock(name, 100);
        await inside(client => addOffer(client, { contractorId: supplierId, actor: byPerson(director), body: {
            stockItemId: stock.id, unitPrice, deliveryPrice: '100', packSize: 10, minOrderQuantity: 20, leadTimeDays: 0, availableQuantity: 500, sourceKind: 'call', sourceNote: 'Синтетична розмова', checkedOn: today } }));
        return stock;
    };
    const draftOf = (stock, quantity = 160) => ['procurement.prepare_draft', { stockItemId: stock.id, quantity, unit: 'пар', neededBy: addDays(today, 3), contractorId: supplierId, basis: { stockQuantity: 100, onTheWay: 0 } }, `draft-${stock.id}`];
    const send = (key = 'send', change = {}) => ['procurement.request_approval', answers => ({ listId: answers[0].data.draftId, totalPrice: answers[0].data.totalPrice, ...change }), key];
    const approvalsOf = async listId => (await db.query("SELECT state, action_key, level, permission_key, agent_id, requested_by_user_id FROM action_approvals WHERE subject_type = 'procurement_list' AND subject_id = $1 ORDER BY id", [String(listId)])).rows;

    const buyer = await newAgent(director);
    let slippersList;
    await t.test('its own draft goes to those who may approve, once; nothing is ordered', async () => {
        assert.ok(buyer.grants.includes('procurement.request_approval'), 'it is within the role');
        const slippers = await goods('Капці одноразові');
        const told = t.mock.method(require('../../services/suppliers/notices'), 'announceSoon', () => {});
        const answers = await attempt(accountant, buyer, [draftOf(slippers), send(), send(), send('another key'), ['procurement.place_order', answers => ({ listId: answers[0].data.draftId }), 'order']]);
        assert.deepEqual(codes(answers), ['ok', 'ok', 'ok', 'ok', 'person_only']);
        const [draft, asked, again, another] = answers;
        slippersList = draft.data.draftId;
        assert.deepEqual(told.mock.calls.map(call => call.arguments), [[{ listId: slippersList }]], 'those who approve are told once');
        told.mock.restore();
        assert.deepEqual([draft.data.totalPrice, asked.data.asked, again.repeated, another.data.asked], [4820, true, true, false], '160 × 29,50 + 100');
        const approvals = await approvalsOf(slippersList);
        assert.deepEqual(approvals.map(row => [row.state, row.action_key, row.level, row.permission_key, row.agent_id, row.requested_by_user_id]),
            [['open', 'procurement.place_order', 'permission', 'warehouse.procurement.approve', buyer.id, accountant.id]]);
        assert.deepEqual(await one('SELECT status, ordered_at, requires_approval FROM procurement_lists WHERE id = $1', [slippersList]), { status: 'draft', ordered_at: null, requires_approval: true });
    });

    await t.test('only a person with the right approves, and only then a person can mark the order', async () => {
        const { hash } = await orders.loadPurchase(db, slippersList);
        const { loadPerson } = require('../../services/agentWork/people');
        const decide = async person => inside(async client => orders.decide(client, { listId: slippersList, body: { decision: 'approve', factsHash: hash }, user: await loadPerson(client, person.id, PARK), actor: byPerson(person) }));
        await assert.rejects(inside(client => orders.placeOrder(client, { listId: slippersList, body: { factsHash: hash }, actor: byPerson(accountant) })), error => /^approval_/.test(error.code));
        await assert.rejects(decide(accountant));
        await decide(director);
        assert.equal((await approvalsOf(slippersList)).at(-1).state, 'approved');
        await inside(client => orders.placeOrder(client, { listId: slippersList, body: { factsHash: hash }, actor: byPerson(accountant) }));
        assert.ok((await one('SELECT ordered_at FROM procurement_lists WHERE id = $1', [slippersList])).ordered_at);
    });

    await t.test('not the purchase of somebody else, not another sum, not after a refusal', async () => {
        const covers = await goods('Бахіли');
        const [first] = await attempt(director, buyer, [draftOf(covers)]);
        // Another work finds the same purchase: it is told about it and does not send it in place of its people.
        const [found, taken] = await attempt(director, buyer, [draftOf(covers), send('send', { totalPrice: first.data.totalPrice })]);
        assert.deepEqual([found.data.duplicateOf, taken.code], [first.data.draftId, 'purchase_not_own']);
        assert.deepEqual(await approvalsOf(first.data.draftId), []);

        const gloves = await goods('Рукавички');
        const other = await attempt(director, buyer, [draftOf(gloves), send('less', { totalPrice: 1 }), send('none', { totalPrice: undefined }), send('unknown', { listId: 999999 })]);
        assert.deepEqual(codes(other), ['ok', 'purchase_changed', 'bad_params', 'purchase_not_own']);
        assert.deepEqual(await approvalsOf(other[0].data.draftId), []);

        const napkins = await goods('Серветки');
        const rejected = await attempt(director, buyer, [draftOf(napkins), send(), ['tasks.read', {}]]);
        assert.deepEqual(codes(rejected), ['ok', 'ok', 'ok']);
        const listId = rejected[0].data.draftId;
        const { hash } = await orders.loadPurchase(db, listId);
        await inside(client => orders.decide(client, { listId, body: { decision: 'reject', comment: 'Дорого', factsHash: hash }, user: { id: director.id, role: 'director' }, actor: byPerson(director) }));
        assert.equal((await approvalsOf(listId)).at(-1).state, 'rejected');
        const actor = { type: 'agent', agentId: buyer.id, onBehalfOfUserId: director.id };
        await assert.rejects(inside(client => orders.requestApproval(client, { listId, body: { factsHash: hash }, actor })), error => error.code === 'already_rejected');
    });

    await t.test('more of what is already on the way needs a word, and an agent may only give its calculation', async () => {
        const mugs = await goods('Кружки');
        await f.addPurchase(mugs, 40, { plannedDate: addDays(today, 1) });
        const draft = draftOf(mugs, 100);
        draft[1].basis.onTheWay = 40;
        const answers = await attempt(accountant, buyer, [draft, send('silent'), send('told', { reason: 'Має бути 240 пар, на складі 100, вчасно приїде 40.' })]);
        assert.deepEqual(codes(answers), ['ok', 'invalid_field', 'ok']);
        assert.match(answers[1].message, /Поясніть тому, хто погоджує/);
        const listId = answers[0].data.draftId;
        assert.deepEqual([(await orders.readOrder(db, listId)).reason, (await approvalsOf(listId)).length], ['Має бути 240 пар, на складі 100, вчасно приїде 40.', 1]);

        // Above the budget is a choice, and it is a choice of a person whatever the agent says.
        const plates = await goods('Тарілки');
        const dear = await attempt(accountant, buyer, [draftOf(plates), send('dear', { reason: 'Так треба' })], async listOf => {
            await db.query('UPDATE procurement_needs SET budget_amount = 10 WHERE procurement_list_id = $1', [listOf]);
        });
        assert.deepEqual(codes(dear), ['ok', 'purchase_needs_person']);
        assert.match(dear[1].message, /Дорожче за бюджет/);
    });

    await t.test('an administrator buys through an agent as well as by hand, a manager does neither', async () => {
        // The right for purchase prices decides, not the one for the sums of the park: docs/access-decisions/ACCESS-2026-12-31-procurement-roles.md
        const [admin, artDirector] = [await f.addPerson('admin', 'admin'), people.artDirector];
        for (const person of [admin, artDirector]) {
            const own = await newAgent(person, { acceptsFrom: 'owner' });
            for (const agent of [own, buyer]) assert.deepEqual(codes(await attempt(person, agent, [draftOf(await goods(`Губки ${++number}`)), send()])), ['ok', 'ok'], person.key);
        }
        await assert.rejects(delegations.delegate(db, { ...who(people.manager), agentId: buyer.id, source: { kind: 'agents_page' }, task: { title: 'Synthetic' }, idempotencyKey: 'manager' }), error => error.code === 'agent_not_found');
    });

    await t.test('no right of a person, no right of the agent: both people and the permission are asked', async () => {
        const towels = await goods('Рушники');
        const narrow = await newAgent(director, { grants: ROLES.procurement.actions.filter(key => key !== 'procurement.request_approval') });
        assert.deepEqual(codes(await attempt(director, narrow, [draftOf(towels), send()])), ['ok', 'not_granted']);
        // Whoever cannot open purchases is not even offered this agent.
        assert.deepEqual((await agents.eligibleAgents(db, who(waiter))).map(agent => agent.id), []);
        await assert.rejects(delegations.delegate(db, { ...who(waiter), agentId: buyer.id, source: { kind: 'agents_page' }, task: { title: 'Synthetic' }, idempotencyKey: 'waiter' }), error => error.code === 'agent_not_found');
        const own = await agents.createAgent(db, { ...who(waiter), input: { name: 'Мій', roleKey: 'procurement', deadlineMode: 'auto' } });
        assert.deepEqual(own.grants.filter(key => /^(procurement|suppliers|stock)\./.test(key)), []);
    });
});
