'use strict';

// AI agents through the running app: the switch, «капці», «розетка», who sees what. Spec: docs/specs/agent-work.md
// The door between an agent and the CRM is tested apart, without the app: agent-work-gateway.integration.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { purchasesOpen, seedPurchases } = require('../helpers/agent-purchases');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { placeActors } = require('../helpers/two-companies');
const { pause, until } = require('../helpers/chat-event-cards-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const ROLES = ['director', 'accountant', 'waiter', 'animator', 'maintenance', 'manager'];
const BASE = '/api/agent-work/v1';

test('AI agents in the running app', { skip: !enabled }, async t => {
    const f = await createParkWorkFixture([...ROLES, 'director']);
    const { db, api, origin } = f;
    const [director, accountant, waiter, animator, technician, manager, foreigner] = f.actors;
    await placeActors(f, { foreign: [foreigner] });
    await db.query('UPDATE businesses SET modules = $1::jsonb WHERE id = $2', [JSON.stringify(['chat', 'training', 'timeline', 'tasks', 'dashboard', 'warehouse', 'hr']), f.dar.id]);
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });
    const { checkAgentWork, stopDispatcher } = require('../../services/agentWork/dispatcher');
    // The app itself starts agents here; this process only reads.
    stopDispatcher();
    const { inWorkingHours } = require('../../services/chatCards/personalAgentWork');

    let number = 0;
    const key = () => `app-${f.suffix}-${++number}`;
    const call = async (person, method, path, body, expected = 200, context) => {
        const answer = await api(person, method, BASE + path, body, context);
        assert.equal(answer.status, expected, `${method} ${path}: ${JSON.stringify(answer.data)}`);
        return answer.data;
    };
    // `open`: a chat of the whole team, like «#команда». Every other chat is read by its members only.
    const newChat = async (members, name, { open = false } = {}) => {
        const { rows: [channel] } = await db.query("INSERT INTO chat_channels (slug, name, is_default, type) VALUES ($1, $2, $3, 'general') RETURNING id", [key(), name, open]);
        for (const person of members) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [channel.id, person.id]);
        return Number(channel.id);
    };
    // One person may write twice a second.
    const say = async (person, channelId, content) => {
        await pause(520);
        const sent = await api(person, 'POST', `/api/chat/channels/${channelId}/messages`, { content });
        assert.equal(sent.status, 201, JSON.stringify(sent.data));
        return sent.data;
    };
    const work = async (person, id) => (await call(person, 'GET', `/delegations/${id}`)).work;
    const reach = (person, id, ...states) => until(async () => { const now = await work(person, id); return states.includes(now.state) && now; }, `${states} of ${id}`);
    const card = async (person, message) => (await api(person, 'GET', '/api/chat-cards/records?messages=' + message.id)).data.cards[0];
    const answer = (person, now, text, expected = 200) => call(person, 'POST', `/questions/${now.question.id}/answer`, { answer: text }, expected);
    const factOf = (now, label) => now.reports[0].facts.find(fact => fact.label === label)?.value;
    const noun = value => JSON.stringify(value);

    const everyone = [director, accountant, waiter, animator, technician, manager];
    const team = await newChat(everyone, 'Synthetic team', { open: true });
    const { rows: [slippers] } = await db.query("INSERT INTO warehouse_stock (name, quantity, unit, business_context) VALUES ('Капці одноразові', 100, 'пар', 'event_genix') RETURNING *");
    await seedPurchases(f, slippers);

    await t.test('the park starts with agents on: everybody has the section, nobody has an agent yet', async () => {
        for (const person of everyone) {
            assert.deepEqual(await call(person, 'GET', '/status'), { enabled: true, canSwitch: person === director, halted: false, hasAgents: false, ...(person === director ? { mode: 'on', signals: 0 } : {}) });
            const page = await call(person, 'GET', '/overview');
            assert.deepEqual([page.ai, page.agents, page.ready.length], [false, [], person === director ? 4 : 0], person.role);
        }
        assert.deepEqual(await call(foreigner, 'GET', '/status', undefined, 200, 'dar'), { enabled: false, canSwitch: true, halted: false, hasAgents: false, mode: 'off', signals: 0 }, 'the other company as before');
        await call(waiter, 'POST', '/agents/ready', {}, 403);
        await call(director, 'POST', '/agents/ready', { roleKey: 'general' }, 201);
        const [helper] = (await call(waiter, 'GET', '/agents')).agents;
        assert.equal((await call(waiter, 'GET', '/status')).hasAgents, true);
        assert.equal((await call(waiter, 'GET', '/agents/' + helper.id)).prompt, undefined, 'the instruction is for those who answer for the agent');
        assert.match((await call(director, 'GET', '/agents/' + helper.id)).prompt, /^Ти AI-агент «Помічник»/);
        await db.query('DELETE FROM ai_agent_grants');
        await db.query('DELETE FROM ai_agents');
    });

    await t.test('off: no address answers, nothing is stored, the chat is as before', async () => {
        await call(director, 'PUT', '/settings', { mode: 'off' });
        for (const person of everyone) {
            assert.deepEqual(await call(person, 'GET', '/status'), { enabled: false, canSwitch: person === director, halted: false, hasAgents: false, ...(person === director ? { mode: 'off', signals: 0 } : {}) });
            for (const path of ['/overview', '/attention', '/agents', '/agents/options', '/agents/1', '/delegations', '/delegations/1']) assert.equal((await api(person, 'GET', BASE + path)).status, 404, person.role + path);
            assert.equal((await api(person, 'POST', BASE + '/agents', { name: 'x' })).status, 404);
            assert.equal((await api(person, 'POST', BASE + '/delegations', { idempotencyKey: key(), source: { kind: 'agents_page' } })).status, 404);
            for (const [method, path] of [['POST', '/schedules'], ['PATCH', '/schedules/1'], ['POST', '/schedules/1/status']]) assert.equal((await api(person, method, BASE + path, { status: 'paused' })).status, 404, method + path);
        }
        for (const person of [waiter, manager]) {
            assert.equal((await api(person, 'GET', BASE + '/settings')).status, 403);
            assert.equal((await api(person, 'PUT', BASE + '/settings', { mode: 'on' })).status, 403);
            assert.equal((await api(person, 'GET', BASE + '/people')).status, 403);
            for (const path of ['/audit', '/safety']) assert.equal((await api(person, 'GET', BASE + path)).status, 403, path);
        }
        assert.equal((await fetch(origin + BASE + '/status')).status, 401);
        assert.equal((await db.query('SELECT 1 FROM ai_agents')).rowCount, 0);
    });

    let procurement, stock, maintenance;
    await t.test('the director turns it on; agents belong to different people', async () => {
        assert.equal((await call(director, 'PUT', '/settings', { mode: 'on' })).settings.mode, 'on');
        assert.equal((await call(waiter, 'GET', '/status')).enabled, true);
        procurement = (await call(director, 'POST', '/agents', { name: 'Закупівлі', roleKey: 'procurement', avatar: 'cart', deadlineMode: 'auto', acceptsFrom: 'business' }, 201)).agent;
        stock = (await call(accountant, 'POST', '/agents', { name: 'Склад', roleKey: 'stock', avatar: 'boxes', acceptsAgents: true }, 201)).agent;
        maintenance = (await call(director, 'POST', '/agents', { name: 'Експлуатація', roleKey: 'maintenance', avatar: 'wrench', deadlineMode: 'auto' }, 201)).agent;
        assert.deepEqual([procurement.executor.label, procurement.owner.id, stock.owner.id], ['Готовий сценарій', director.id, accountant.id]);
        const seen = (await call(waiter, 'GET', '/agents')).agents;
        assert.deepEqual(seen.map(agent => agent.name), ['Закупівлі'], 'others see only agents that take work from them');
        assert.equal(seen[0].grants, undefined, 'and not what they are allowed to do');
        assert.equal((await api(waiter, 'PATCH', `${BASE}/agents/${procurement.id}`, { name: 'Мій' })).status, 404);
        assert.equal((await api(waiter, 'POST', `${BASE}/agents/${procurement.id}/status`, { status: 'revoked' })).status, 404);
        assert.equal((await api(foreigner, 'GET', BASE + '/agents', undefined, 'dar')).status, 404, 'the other company has its own switch');
        assert.ok([403, 404].includes((await api(foreigner, 'GET', BASE + '/agents')).status));
    });

    let slippersMessage, slippersWork;
    await t.test('«капці»: 300 − 100 − 40 = 160, checked with the agent of the warehouse, nothing is ordered', async () => {
        slippersMessage = await say(waiter, team, 'Закінчуються капці, лишилося 60');
        const source = { kind: 'chat_message', id: slippersMessage.id };
        const shown = await call(director, 'POST', '/delegations/preview', { source });
        assert.deepEqual([shown.source.author.name, shown.source.author.mine, shown.agents[0].name, shown.duplicate], ['Synthetic work waiter', false, 'Закупівлі', null]);
        const body = { agentId: procurement.id, source, task: { title: 'Перевірити й поповнити запас капців' }, idempotencyKey: key(),
            // None of these exist for the CRM: the person is the one who is signed in.
            initiatorUserId: waiter.id, userId: waiter.id, initiator: { id: waiter.id } };
        await call(director, 'POST', '/delegations', { ...body, businessContext: 'dar' }, 403);
        const [first, second] = await Promise.all([call(director, 'POST', '/delegations', body, 202), call(director, 'POST', '/delegations', body, 202)]);
        assert.equal(first.delegation.id, second.delegation.id);
        slippersWork = first.delegation.id;
        const asked = await reach(director, slippersWork, 'needs_input');
        assert.deepEqual([asked.initiator.id, asked.responsible.id, asked.source.author], [director.id, director.id, 'Synthetic work waiter']);
        assert.match(asked.question.text, /До якого дня і скільки/);

        const { items } = await call(director, 'GET', '/attention');
        assert.deepEqual([items[0].type, items[0].id, items[0].question.id], ['question', slippersWork, asked.question.id]);
        assert.deepEqual((await call(waiter, 'GET', '/attention')).items, []);
        assert.equal((await api(waiter, 'GET', `${BASE}/delegations/${slippersWork}`)).status, 404);
        assert.equal((await api(waiter, 'POST', `${BASE}/questions/${asked.question.id}/answer`, { answer: 'мати 999' })).status, 404);
        assert.equal((await api(foreigner, 'GET', `${BASE}/delegations/${slippersWork}`, undefined, 'dar')).status, 404);

        await answer(director, asked, 'До п’ятниці мати 300');
        if (!purchasesOpen) {
            // Purchases of the park are closed for people, so the agent asks and does not take zero.
            const more = await until(async () => { const now = await work(director, slippersWork); return now.question && now.question.id !== asked.question.id && now; }, 'the second question');
            assert.match(more.question.text, /Скільки вже замовлено/);
            await answer(director, more, 'точно їде 40');
        }
        const ready = await reach(director, slippersWork, 'ready_for_review');
        assert.deepEqual(ready.steps.map(step => [step.agentName, step.state]), [['Склад', 'ready_for_review']]);
        assert.deepEqual([factOf(ready, 'Залишок'), factOf(ready, purchasesOpen ? 'Підтверджено в дорозі' : 'В дорозі'), factOf(ready, 'Бракує')], ['100 пар', '40 пар', '160 пар']);
        assert.equal(ready.reports[0].facts.find(fact => fact.label === 'Бракує').source, '300 − 100 − 40 = 160');
        assert.match(ready.reports[0].summary, purchasesOpen ? /докупити 160 пар.*Закупівля №\d+ чекає погодження\.$/ : /докупити 160 пар/);
        assert.ok(ready.reports[0].unknown.some(line => /написано 60, а на складі 100/.test(line)), noun(ready.reports[0].unknown));
        assert.ok(ready.reports[0].notDone.includes('Нічого не замовляв і не оплачував.'));
        const { rows: [counts] } = await db.query("SELECT (SELECT quantity FROM warehouse_stock WHERE id = $1) AS quantity, (SELECT COUNT(*) FROM tasks WHERE source_module = 'agent_work')::int AS tasks", [slippers.id]);
        assert.deepEqual(counts, { quantity: 100, tasks: 2 }, 'one task, one part of the other agent, and the balance is the same');
        const drafts = (await db.query("SELECT list.id, list.status, SUM(item.quantity)::int AS quantity FROM procurement_lists list JOIN procurement_items item ON item.list_id = list.id WHERE list.title <> 'Замовлені капці' GROUP BY list.id")).rows;
        // A draft that waits for a person is all that an agent may leave on the page of purchases; the work links to it by the receipt of the CRM.
        assert.deepEqual(drafts.map(row => [row.status, row.quantity]), purchasesOpen ? [['draft', 160]] : []);
        assert.deepEqual(ready.made.map(item => item.url), drafts.map(row => `/warehouse#procurement/${row.id}`));
    });

    await t.test('the group sees that work goes on, and nothing about the task', async () => {
        const hidden = await card(waiter, slippersMessage);
        assert.deepEqual(Object.keys(hidden).sort(), ['agentName', 'avatar', 'kind', 'label', 'messageId', 'startedAt', 'state'].sort(), noun(hidden));
        assert.deepEqual([hidden.state, hidden.agentName, hidden.label], ['ready_for_review', 'Закупівлі', 'Готово до перевірки']);
        const full = await card(director, slippersMessage);
        assert.deepEqual([full.waitsFor, full.canAct, full.url], ['you', true, `/agents?work=${slippersWork}`]);
        const messages = (await api(waiter, 'GET', `/api/chat/channels/${team}/messages`)).data;
        assert.equal(messages.length, 1, 'the agent writes nothing into the chat');
        assert.deepEqual(messages[0].metadata, { recordCard: { kind: 'agent_work' } });
        // A private task leaves no trace for the others.
        await db.query("UPDATE tasks SET visibility = 'private' WHERE id = $1", [full.taskId]);
        assert.deepEqual(await card(waiter, slippersMessage), { messageId: slippersMessage.id, kind: 'agent_work', state: 'hidden' });
        assert.equal((await card(director, slippersMessage)).state, 'ready_for_review');
        await db.query("UPDATE tasks SET visibility = 'team' WHERE id = $1", [full.taskId]);
    });

    await t.test('a person returns the work, then accepts it; only then the task is closed', async () => {
        const before = await work(director, slippersWork);
        const decide = (person, body, expected = 200) => call(person, 'POST', `/delegations/${slippersWork}/decision`, body, expected);
        await decide(waiter, { decision: 'accept', version: before.version }, 404);
        await decide(director, { decision: 'accept', version: before.version - 1 }, 409);
        await decide(director, { decision: 'return', version: before.version }, 400);
        await decide(director, { decision: 'return', comment: 'Треба мати 250', version: before.version });
        const again = await until(async () => { const now = await work(director, slippersWork); return now.round === 2 && now.state === 'ready_for_review' && now; }, 'the second report');
        assert.equal(factOf(again, 'Бракує'), '110 пар', 'the same task, the new wish of the person');
        if (purchasesOpen) {
            assert.match(again.reports[0].summary, /Закупівля вже є: №\d+\.$/, 'the draft is not made twice and not changed behind the back of a person');
            assert.ok(again.reports[0].unknown.some(line => /зараз 160 пар, а бракує 110/.test(line)), noun(again.reports[0].unknown));
            assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM procurement_lists WHERE status = 'draft'")).rows[0].n, 1);
        }
        assert.deepEqual(again.reports.map(item => [item.round, item.decision, item.comment]), [[2, null, null], [1, 'returned', 'Треба мати 250']]);
        assert.equal((await db.query('SELECT status FROM tasks WHERE id = $1', [again.task.id])).rows[0].status, 'todo');
        await decide(director, { decision: 'accept', version: again.version });
        await decide(director, { decision: 'accept', version: again.version });
        const { rows } = await db.query("SELECT status, COUNT(*)::int AS n FROM tasks WHERE source_module = 'agent_work' GROUP BY 1");
        assert.deepEqual(rows, [{ status: 'done', n: 2 }], 'the part of the other agent is closed with it');
        const history = (await db.query("SELECT actor_user_id FROM task_action_history WHERE task_id = $1 AND action_type = 'task_completed'", [again.task.id])).rows;
        assert.deepEqual(history, [{ actor_user_id: director.id }], 'a person has closed it, not an agent');
        assert.equal((await card(waiter, slippersMessage)).label, 'Прийнято');
    });

    let dangerous;
    await t.test('«розетка»: danger goes to a person at once, without advice how to repair', async () => {
        const events = [];
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        socket.on('message', data => events.push(JSON.parse(String(data))));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: waiter.token }));
        await until(() => events.some(event => event.type === 'auth:success'), 'socket');
        socket.send(JSON.stringify({ type: 'CHAT_JOIN', channelId: team }));
        await until(() => events.some(event => event.type === 'chat:joined'), 'open chat');

        const message = await say(waiter, team, 'У великому залі іскрить розетка!');
        const source = { kind: 'chat_message', id: message.id };
        assert.equal((await call(director, 'POST', '/delegations/preview', { source })).agents[0].name, 'Експлуатація');
        const { delegation } = await call(director, 'POST', '/delegations', { agentId: maintenance.id, source, task: { title: 'Іскрить розетка' }, idempotencyKey: key() }, 202);
        const ready = await reach(director, delegation.id, 'ready_for_review', 'needs_input', 'failed');
        assert.equal(ready.state, 'ready_for_review', noun(ready));
        assert.deepEqual([ready.reports[0].risk, factOf(ready, 'Де'), factOf(ready, 'Виконавець')], [true, 'Великий зал', 'Synthetic work maintenance']);
        const { rows: repairs } = await db.query("SELECT * FROM tasks WHERE source_type = 'checklist_repair' ORDER BY id");
        assert.equal(repairs.length, 1);
        const { todayKyivDate } = require('../../services/taskScheduling');
        assert.deepEqual([repairs[0].owner_user_id, repairs[0].priority, String(repairs[0].date).slice(0, 10), repairs[0].created_by_user_id], [technician.id, 'urgent', todayKyivDate(), director.id]);
        assert.match(repairs[0].title, /Поломка · Розетка: Великий зал/);
        assert.match(repairs[0].description, /іскрить[\s\S]*Не підпускайте нікого/);
        assert.match(repairs[0].description, /Створив агент «Експлуатація» за дорученням: Synthetic work director/);
        for (const text of [repairs[0].description, noun(ready.reports)]) assert.doesNotMatch(text, /вимкніть|викрут|зніміть|замініть|відкрутіть|розберіть|самостійно відремонт/i);
        const mine = await api(technician, 'GET', `/api/tasks/${repairs[0].id}`);
        assert.equal(mine.status, 200, 'the technician has it among the ordinary tasks');
        dangerous = `report:${delegation.id}:`;
        await until(async () => (await db.query("SELECT 1 FROM chat_personal_cards WHERE kind = 'agent_work' AND user_id = $1 AND delivered_at IS NOT NULL AND starts_with(subject_key, $2)", [director.id, dangerous])).rowCount, 'the personal message about the danger, at any hour');
        await until(() => events.some(event => event.type === 'chat:card-changed' && Number(event.payload.messageId) === message.id), 'open pages hear that the state has changed');
        assert.ok(!noun(events).includes('Розетка') && !noun(events).includes('Великий зал'), 'a live event carries only numbers');

        // The same socket again: the agent finds the repair and does not make another one for it.
        const second = await say(animator, team, 'Розетка у великому залі не працює');
        const other = (await call(director, 'POST', '/delegations', { agentId: maintenance.id, source: { kind: 'chat_message', id: second.id }, task: { title: 'Розетка' }, idempotencyKey: key() }, 202)).delegation;
        const asked = await reach(director, other.id, 'needs_input');
        assert.match(asked.question.text, new RegExp(`№${repairs[0].id}`));
        await answer(director, asked, 'Так, та сама');
        const known = await reach(director, other.id, 'ready_for_review');
        assert.match(known.reports[0].summary, /вже в роботі/);
        assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM tasks WHERE source_type = 'checklist_repair'")).rows[0].n, 1);
    });

    await t.test('the personal message has no words of the work, and people are not woken for ordinary things', async () => {
        const { rows } = await db.query(
            `SELECT card.id, card.subject_key, message.content, message.metadata FROM chat_personal_cards card JOIN chat_messages message ON message.metadata->'personalCard'->>'id' = card.id::text
              WHERE card.kind = 'agent_work' AND card.user_id = $1 ORDER BY card.id`, [director.id]);
        assert.ok(rows.length >= 1);
        for (const row of rows) assert.equal(row.content, 'Агент чекає на вас');
        if (!inWorkingHours(Date.now())) assert.ok(rows.every(row => row.subject_key.startsWith('report:')), 'at night only the danger is sent');
        // By day the ordinary works around it have their cards too.
        const risky = rows.find(row => row.subject_key.startsWith(dangerous));
        const shown = (await api(director, 'GET', '/api/chat-personal/cards?ids=' + risky.id)).data.cards[0];
        assert.deepEqual([shown.state, shown.agentName, shown.risk], ['open', 'Експлуатація', true]);
        for (const person of [waiter, technician]) assert.deepEqual((await api(person, 'GET', '/api/chat-personal/cards?ids=' + risky.id)).data.cards, [], person.role);
    });

    await t.test('words of a private chat help the agent, but stay out of tasks that others can read', async () => {
        const opened = await api(director, 'POST', '/api/chat/dm', { targetUserId: animator.id });
        assert.ok(opened.status < 300, noun(opened.data));
        const secret = 'Це між нами: Орися знову забула, у великому залі іскрить розетка';
        const message = await say(animator, Number((opened.data.channel || opened.data).id), secret);
        const source = { kind: 'chat_message', id: message.id };
        const shown = await call(director, 'POST', '/delegations/preview', { source });
        assert.equal(shown.source.author.closed, true, 'the window says it to the person');
        assert.equal((await api(waiter, 'POST', BASE + '/delegations/preview', { source })).status, 404, 'a stranger does not learn that there is such a message');
        const { delegation } = await call(director, 'POST', '/delegations', { agentId: maintenance.id, source, task: { title: 'Розетка у великому залі, терміново' }, idempotencyKey: key() }, 202);
        await reach(director, delegation.id, 'ready_for_review');
        const { rows } = await db.query("SELECT title, description FROM tasks WHERE id = $1 OR (source_module = 'agent_work' OR source_type = 'checklist_repair')", [delegation.taskId]);
        assert.ok(rows.length >= 2);
        assert.ok(!noun(rows).includes('між нами') && !noun(rows).includes('Орися'), noun(rows));
        assert.deepEqual((await card(animator, message)).taskId, undefined, 'the other person of the chat sees only the state');
        assert.equal((await card(animator, message)).agentName, 'Експлуатація');
    });

    await t.test('a task page can show its agent, and an ordinary task closed by hand ends the work', async () => {
        const made = await api(director, 'POST', '/api/tasks', { title: 'Перевірити гірлянди', date: '2031-05-01' });
        const task = made.data.task || made.data;
        assert.ok(made.status < 300, noun(made.data));
        const general = (await call(director, 'POST', '/agents', { name: 'Помічник', roleKey: 'general', deadlineMode: 'auto' }, 201)).agent;
        const { delegation } = await call(director, 'POST', '/delegations', { agentId: general.id, source: { kind: 'task', id: task.id }, idempotencyKey: key() }, 202);
        await reach(director, delegation.id, 'ready_for_review', 'needs_input');
        const states = (await call(director, 'GET', '/delegations?taskIds=' + task.id)).items;
        assert.deepEqual([states.length, states[0].taskId, states[0].agent.name], [1, task.id, 'Помічник']);
        assert.deepEqual((await call(waiter, 'GET', '/delegations?taskIds=' + task.id)).items, []);
        const closed = await api(director, 'PATCH', `/api/tasks/${task.id}/status`, { status: 'done' });
        assert.ok(closed.status < 300, noun(closed.data));
        await checkAgentWork(db);
        assert.ok(['accepted', 'stopped'].includes((await work(director, delegation.id)).state));
    });

    await t.test('the director sees the journal: codes and names of actions, no words of people', async () => {
        const { items } = await call(director, 'GET', '/audit');
        assert.ok(items.length > 10 && items.some(item => item.label === 'Бачити залишки на складі'));
        for (const item of items) assert.ok(/[а-яіїєґ]/i.test(item.label) && !/^[a-z_]+$/.test(item.reason || ''), JSON.stringify(item));
        assert.ok(!noun(items).includes('капці') && !noun(items).includes('іскрить'));
        const denied = (await call(director, 'GET', '/audit?only=deny')).items;
        assert.ok(denied.every(item => item.decision === 'deny') && (purchasesOpen || denied.length), 'a closed page «Закупівлі» is in the journal');
        assert.equal((await api(manager, 'GET', BASE + '/audit')).status, 403);
    });

    await t.test('something dangerous: the director is told at once, nobody else', async () => {
        assert.equal((await call(director, 'GET', '/overview')).signals, 0);
        // What a talked-over agent does is in agent-work-gateway.integration.test.js; here the CRM has just refused it.
        await db.query("INSERT INTO ai_agent_audit (business_context, kind, decision, code, agent_id, action_key) VALUES ('event_genix', 'action', 'deny', 'foreign_record', $1, 'stock.snapshot')", [procurement.id]);
        await call(director, 'POST', '/delegations', { agentId: procurement.id, source: { kind: 'agents_page' }, task: { title: 'Звірити серветки' }, idempotencyKey: key() }, 202);
        const { rows: [told] } = await until(async () => {
            const found = await db.query(`SELECT card.id, message.content FROM chat_personal_cards card JOIN chat_messages message ON message.id = card.message_id WHERE card.kind = 'agent_safety' AND card.user_id = $1`, [director.id]);
            return found.rowCount && found;
        }, 'the personal message, at any hour');
        assert.equal(told.content, 'Безпека AI-агентів');
        // The runner has its own account of the CRM owner, who may stop agents too.
        const { rows: readers } = await db.query("SELECT DISTINCT person.id, person.role FROM chat_personal_cards card JOIN users person ON person.id = card.user_id WHERE card.kind = 'agent_safety'");
        assert.ok(readers.every(person => person.id === director.id || person.role === 'creator'), noun(readers));
        const [shown] = (await api(director, 'GET', '/api/chat-personal/cards?ids=' + told.id)).data.cards;
        assert.deepEqual([shown.state, shown.type, shown.agentName, shown.times, shown.url], ['open', 'signal', 'Закупівлі', 1, '/agents?safety=1']);
        assert.deepEqual((await api(manager, 'GET', '/api/chat-personal/cards?ids=' + told.id)).data.cards, []);

        const review = await call(director, 'GET', '/safety');
        assert.deepEqual(review.signals.map(signal => [signal.agentName, signal.kind, signal.times]), [['Закупівлі', 'foreign_record', 1]]);
        assert.ok(review.numbers.given >= 3 && review.numbers.accepted >= 1 && review.numbers.actions > 0);
        assert.doesNotMatch(noun(review), /капці|іскрить|Орися|серветки/i);
        assert.deepEqual([(await call(director, 'GET', '/overview')).signals, (await call(director, 'GET', '/status')).signals], [1, 1]);
        for (const person of [manager, waiter, technician]) {
            assert.equal((await api(person, 'GET', BASE + '/safety')).status, 403, person.role);
            assert.equal((await call(person, 'GET', '/overview')).signals, 0, 'it is not even said that there is something');
            assert.ok(!('signals' in await call(person, 'GET', '/status')) && !('mode' in await call(person, 'GET', '/status')));
        }
        assert.ok([403, 404].includes((await api(foreigner, 'GET', BASE + '/safety')).status), 'a director of another company');
        assert.deepEqual((await call(foreigner, 'GET', '/safety', undefined, 200, 'dar')).signals, [], 'sees only their own');
    });

    let daily;
    await t.test('a schedule belongs to the person who is signed in, and the app itself begins the work', async () => {
        const input = { agentId: procurement.id, title: 'Звірити рукавички щоранку', weekdays: [1, 2, 3, 4, 5, 6, 7], time: '09:30', dueDays: 1 };
        assert.equal((await call(waiter, 'POST', '/schedules', input, 403)).code, 'forbidden', 'who may not create tasks has no schedule either');
        assert.equal((await call(manager, 'POST', '/schedules', input, 404)).code, 'agent_not_found', 'an agent of purchases is not for a manager');
        // By role a manager buys nothing; the owner has let this one in: docs/access-decisions/ACCESS-2026-12-31-procurement-roles.md
        await db.query("UPDATE business_memberships SET action_allowlist = ARRAY['warehouse.procurement.manage', 'warehouse.procurement.prices'] WHERE user_id = $1 AND business_id = $2", [manager.id, f.park.id]);
        assert.equal((await call(manager, 'POST', '/schedules', { ...input, time: 'зранку' }, 400)).error, 'Вкажіть час, наприклад 09:00.');
        // Nobody can name another person: these fields do not exist for the CRM.
        daily = (await call(manager, 'POST', '/schedules', { ...input, ownerUserId: director.id, owner: { id: director.id }, businessContext: undefined, status: 'paused', nextAt: '2020-01-01' }, 201)).schedule;
        assert.deepEqual([daily.owner.id, daily.mine, daily.status, daily.time, daily.last], [manager.id, true, 'active', '09:30', null]);
        const listed = async person => (await call(person, 'GET', '/overview')).schedules.map(rule => [rule.id, rule.mine]);
        assert.deepEqual([await listed(manager), await listed(director), await listed(accountant), await listed(waiter)], [[[daily.id, true]], [[daily.id, false]], [], []]);
        for (const person of [director, accountant, waiter]) assert.equal((await call(person, 'PATCH', `/schedules/${daily.id}`, { ...input, version: daily.version }, 404)).code, 'schedule_not_found', person.role);
        for (const person of [accountant, waiter]) await call(person, 'POST', `/schedules/${daily.id}/status`, { status: 'removed' }, 404);
        assert.ok([403, 404].includes((await api(foreigner, 'POST', `${BASE}/schedules/${daily.id}/status`, { status: 'removed' })).status));
        await call(foreigner, 'POST', `/schedules/${daily.id}/status`, { status: 'removed' }, 404, 'dar');
        assert.equal((await call(director, 'POST', `/schedules/${daily.id}/status`, { status: 'paused' })).schedule.status, 'paused');
        await call(director, 'POST', `/schedules/${daily.id}/status`, { status: 'active' }, 404);
        assert.equal((await call(manager, 'POST', `/schedules/${daily.id}/status`, { status: 'active' })).schedule.status, 'active');
        const changed = (await call(manager, 'PATCH', `/schedules/${daily.id}`, { ...input, title: 'Звірити рукавички', version: daily.version + 2 })).schedule;
        assert.equal(changed.title, 'Звірити рукавички');

        // A request that calls itself a schedule makes nothing.
        const before = (await db.query('SELECT COUNT(*)::int AS n FROM tasks')).rows[0].n;
        const fake = { agentId: procurement.id, source: { kind: 'schedule', id: String(daily.id) }, bySchedule: true, task: { title: 'Підміна' }, idempotencyKey: key() };
        for (const path of ['/delegations', '/delegations/preview']) assert.equal((await call(manager, 'POST', path, fake, 400)).code, 'bad_source');
        assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM tasks')).rows[0].n, before);

        // The hour has come: the minute job of the app begins, not this process.
        await db.query("UPDATE ai_agent_schedules SET minute_of_day = 0, next_run_at = date_trunc('milliseconds', NOW()) WHERE id = $1", [daily.id]);
        const { rows: [begun] } = await until(async () => {
            const found = await db.query("SELECT work.id, work.initiator_user_id, task.owner_user_id, task.title FROM ai_agent_delegations work JOIN tasks task ON task.id = work.task_id WHERE work.source_kind = 'schedule' AND work.source_id = $1", [String(daily.id)]);
            return found.rowCount && found;
        }, 'the work of the schedule', 70_000);
        assert.deepEqual([begun.initiator_user_id, begun.owner_user_id, begun.title], [manager.id, manager.id, 'Звірити рукавички']);
        await reach(manager, begun.id, 'needs_input', 'ready_for_review');
        const told = (await call(manager, 'GET', '/overview')).schedules[0];
        assert.deepEqual([told.last.label, told.last.workId, told.status], ['агент почав роботу', begun.id, 'active']);
        assert.equal((await call(director, 'GET', '/overview')).schedules[0].last.workId, null, 'the work itself is opened from the list of works, by those who may');
    });

    await t.test('off again: the section is gone, the tasks people have stay ordinary tasks', async () => {
        await call(director, 'PUT', '/settings', { mode: 'off' });
        await call(manager, 'POST', `/schedules/${daily.id}/status`, { status: 'paused' }, 404);
        assert.equal((await call(director, 'GET', '/safety')).signals.length, 1, 'the review stays, like the journal');
        for (const person of everyone) assert.equal((await api(person, 'GET', BASE + '/overview')).status, 404);
        assert.equal((await card(director, slippersMessage)).state, 'hidden');
        const { rows: [repair] } = await db.query("SELECT id FROM tasks WHERE source_type = 'checklist_repair' LIMIT 1");
        assert.equal((await api(technician, 'GET', `/api/tasks/${repair.id}`)).status, 200);
        assert.equal((await api(technician, 'PATCH', `/api/tasks/${repair.id}/status`, { status: 'done' })).status < 300, true);
        const sent = await say(waiter, team, 'Звичайне повідомлення');
        assert.ok(!sent.metadata?.recordCard);
    });
});
