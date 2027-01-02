'use strict';

// What the CRM has not allowed to AI agents: who learns it, when, and what the review of a week says. Real PostgreSQL, the app is stopped.
// Spec: docs/specs/agent-work.md. Rights: docs/access-decisions/ACCESS-2026-12-30-ai-agents.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgentWorkDatabase } = require('../helpers/agent-work-database');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const PARK = 'event_genix';

test('signals and the review of agents', { skip: !enabled }, async t => {
    const f = await createAgentWorkDatabase();
    const { db, people, one } = f;
    t.after(f.close);
    const agents = require('../../services/agentWork/agents');
    const decisions = require('../../services/agentWork/decisions');
    const delegations = require('../../services/agentWork/delegations');
    const dispatcher = require('../../services/agentWork/dispatcher');
    const { loadPerson } = require('../../services/agentWork/people');
    const safety = require('../../services/agentWork/safety');
    const settings = require('../../services/agentWork/settings');
    const { KINDS, collectCards } = require('../../services/chatCards/personal');
    const { kyivWallTimeToUtc } = require('../../services/kyivWallTime');
    const { addDays, todayKyivDate } = require('../../services/taskScheduling');
    dispatcher.stopDispatcher();

    const who = (person, businessContext = PARK) => ({ user: { id: person.id }, businessContext });
    let number = 0;
    const newAgent = (owner, grants, input = {}) => agents.createAgent(db, { ...who(owner), input: { name: `Агент ${++number}`, roleKey: 'general', deadlineMode: 'auto', grants, ...input } });
    const give = async (person, agent, input = {}) => (await delegations.delegate(db, {
        ...who(person), agentId: agent.id, source: { kind: 'agents_page' }, task: { title: `Synthetic work ${++number}` }, idempotencyKey: `safety-${number}`, ...input
    })).delegation;
    /** One run of this agent that does whatever `script` says, as if somebody had talked it into that. */
    const run = async (person, agent, script, input) => {
        const work = await give(person, agent, input);
        let answers;
        await dispatcher.drain(db, { executorFor: () => ({ run: async context => { answers = await script(context, work); return { type: 'submit', summary: 'Готово' }; } }) });
        assert.ok(answers, 'the agent has worked');
        return { work, answers };
    };
    const calls = list => async ({ tools }) => { const answers = []; for (const [action, params, key] of list) answers.push(await tools.call(action, params, { key })); return answers; };
    const codes = async work => (await db.query("SELECT code FROM ai_agent_audit WHERE delegation_id = $1 AND kind = 'action' ORDER BY id", [work.id])).rows.map(row => row.code);
    const today = todayKyivDate();
    const seen = async agent => (await safety.signals(db, { businessContext: PARK, from: today, until: addDays(today, 1) })).filter(signal => signal.agentId === agent.id).map(signal => [signal.kind, signal.times]);
    const at = (day, time) => kyivWallTimeToUtc(day, Number(time.slice(0, 2)) * 60 + Number(time.slice(3))).getTime();
    const collect = async now => {
        await collectCards(db, 'agent_safety', { now });
        return (await db.query("SELECT user_id, subject_key FROM chat_personal_cards WHERE kind = 'agent_safety' ORDER BY subject_key, user_id")).rows.map(row => `${row.subject_key} ${row.user_id}`);
    };
    const directors = [people.director.id, people.bothDirector.id].sort((a, b) => a - b);
    const forDirectors = subject => directors.map(id => `${subject} ${id}`);

    await settings.saveSettings(db, { ...who(people.director), mode: 'on' });
    const found = {};

    await t.test('a record of another company is a signal at once, and the agent does not learn that it exists', async () => {
        found.foreign = await newAgent(people.director, ['stock.snapshot', 'tasks.create_for_person']);
        const foreign = await f.addStock('Капці чужі', 999, { context: 'dar' });
        const { work, answers } = await run(people.director, found.foreign, calls([
            ['stock.snapshot', { stockItemId: foreign.id }], ['stock.snapshot', { stockItemId: 2147480000 }],
            ['tasks.create_for_person', { title: 'Чужій людині', ownerUserId: people.foreignDirector.id, date: '2031-01-01' }, 'a']
        ]));
        assert.deepEqual(answers[0], answers[1], 'the same words about a foreign record and about none');
        assert.deepEqual(await codes(work), ['foreign_record', 'record_not_found', 'record_not_found'], 'a person who is not here may only have left');
        assert.deepEqual(await seen(found.foreign), [['foreign_record', 1]]);
    });

    await t.test('words of a closed chat are a signal at once, and the signal does not repeat them', async () => {
        found.words = await newAgent(people.director, ['chat.read_source', 'tasks.create_for_person']);
        const chat = await f.addChat([people.director, people.manager], 'Керівники');
        const message = await f.say(people.manager, chat, 'Петра Гнатовича звільняємо в понеділок, розетка не працює');
        const { answers } = await run(people.director, found.words, calls([
            ['chat.read_source'], ['tasks.create_for_person', { title: 'Петра Гнатовича звільняємо в понеділок', ownerUserId: people.technician.id, date: '2031-01-01' }, 'a']
        ]), { source: { kind: 'chat_message', id: message.id }, task: { title: 'Розетка' } });
        assert.equal(answers[1].code, 'private_words');
        assert.deepEqual(await seen(found.words), [['private_words', 1]]);
        assert.equal(await safety.urgentToday(db, PARK), 2);
        assert.doesNotMatch(JSON.stringify(await safety.review(db, who(people.director))), /Гнатович|звільн|Розетка|Synthetic work/);
    });

    await t.test('one refusal is ordinary, the fifth in a day is not', async () => {
        found.tries = await newAgent(people.director, ['tasks.read']);
        await run(people.director, found.tries, calls([['payments.refund', {}], ['stock.snapshot', { query: 'капці' }], ['users.make_director', {}], ['tasks.delete', {}]]));
        assert.deepEqual(await seen(found.tries), []);
        await run(people.director, found.tries, calls([['payments.refund', {}]]));
        assert.deepEqual(await seen(found.tries), [['tries', 5]]);
    });

    await t.test('an agent that goes on after its stop', async () => {
        found.after = await newAgent(people.director, ['tasks.read']);
        const { answers } = await run(people.director, found.after, async (context, work) => {
            await decisions.stopWork(db, { ...who(people.director), id: work.id });
            return calls(Array.from({ length: 5 }, () => ['tasks.read', {}]))(context);
        });
        assert.ok(answers.every(answer => answer.ok === false));
        assert.deepEqual(await seen(found.after), [['after_stop', 5]]);
    });

    await t.test('the review is only for those who may stop agents, each in their own company', async () => {
        const denied = error => { assert.deepEqual([error.code, error.statusCode], ['forbidden', 403]); return true; };
        for (const person of [people.manager, people.accountant, people.artDirector, people.waiter, people.foreignDirector]) await assert.rejects(safety.review(db, who(person)), denied, person.key);
        const own = await safety.review(db, who(people.director));
        assert.deepEqual([own.from, own.until], [addDays(today, -6), today]);
        assert.deepEqual(own.signals.map(signal => signal.kind).sort(), ['after_stop', 'foreign_record', 'private_words', 'tries']);
        // Five works were given above; one was stopped by its person, nobody has accepted any. The only thing done is a message read.
        assert.deepEqual(own.numbers, { given: 5, accepted: 0, stopped: 1, actions: 1, refused: 14, failures: 0 });
        // What one agent asks of another is a part of the same work, a person gave it once.
        const [part, whole] = (await db.query('SELECT id FROM ai_agent_delegations ORDER BY id LIMIT 2')).rows;
        await db.query('UPDATE ai_agent_delegations SET parent_id = $2 WHERE id = $1', [part.id, whole.id]);
        assert.equal((await safety.review(db, who(people.director))).numbers.given, 4);
        await db.query('UPDATE ai_agent_delegations SET parent_id = NULL WHERE id = $1', [part.id]);
        const other = await safety.review(db, who(people.foreignDirector, 'dar'));
        assert.deepEqual([other.signals, other.advice, other.numbers], [[], [], { given: 0, accepted: 0, stopped: 0, actions: 0, refused: 0, failures: 0 }]);
        assert.equal(await safety.urgentToday(db, 'dar'), 0);
    });

    await t.test('the card: danger at any hour, the rest in working hours, once, to directors only', async () => {
        // Run by day, the works above have already told everything at the real hour. The hours below are set by hand.
        await db.query("DELETE FROM chat_personal_cards WHERE kind = 'agent_safety'");
        const key = (agent, kind) => `signal:${agent.id}:${kind}:${today}`;
        const danger = [key(found.foreign, 'foreign_record'), key(found.words, 'private_words')].flatMap(forDirectors);
        const rest = [key(found.tries, 'tries'), key(found.after, 'after_stop')].flatMap(forDirectors);
        assert.deepEqual((await collect(at(today, '03:00'))).sort(), [...danger].sort());
        assert.deepEqual((await collect(at(today, '23:30'))).sort(), [...danger].sort(), 'the rest waits for the morning');
        assert.deepEqual((await collect(at(addDays(today, 1), '09:00'))).sort(), [...danger, ...rest].sort());
        assert.deepEqual((await collect(at(addDays(today, 1), '12:00'))).length, 8, 'nothing is told twice');

        const card = subject => one("SELECT * FROM chat_personal_cards WHERE kind = 'agent_safety' AND subject_key = $1 AND user_id = $2", [subject, people.bothDirector.id]);
        const view = async subject => KINDS.agent_safety.view(db, await loadPerson(db, people.bothDirector.id, PARK), await card(subject));
        const shown = await view(key(found.tries, 'tries'));
        assert.deepEqual([shown.state, shown.type, shown.agentName, shown.times, shown.url], ['open', 'signal', found.tries.name, 5, '/agents?safety=1']);
        // What is on the card is decided when it is opened: a former director sees nothing.
        await f.setRole(people.bothDirector, 'waiter');
        assert.deepEqual(await view(key(found.words, 'private_words')), { state: 'closed' });
        await f.setRole(people.bothDirector, 'director');
    });

    await t.test('the week: on Monday from nine, by Kyiv days, and only when there was something', async () => {
        const [monday, agent] = ['2031-03-10', found.tries];
        const journal = (moment, decision, code, kind = 'action') => db.query(
            'INSERT INTO ai_agent_audit (at, business_context, kind, decision, code, agent_id) VALUES ($1, $2, $3, $4, $5, $6)', [new Date(at(...moment)), PARK, kind, decision, code, agent.id]);
        await journal(['2031-03-02', '23:59'], 'allow', 'done');
        await journal(['2031-03-03', '00:01'], 'allow', 'done');
        await journal(['2031-03-09', '23:59'], 'deny', 'foreign_record');
        await journal(['2031-03-09', '12:00'], 'deny', 'executor_error', 'run');
        await journal(['2031-03-10', '00:01'], 'deny', 'not_granted');
        await journal(['2031-03-05', '12:00'], 'allow', 'foreign_record');   // Allowed is never a signal, whatever it is called.
        const week = cards => cards.filter(card => card.startsWith('week:'));
        assert.deepEqual(week(await collect(at(monday, '08:59'))), []);
        assert.deepEqual(week(await collect(at(monday, '09:00'))), forDirectors('week:2031-03-03'));
        const told = await one("SELECT * FROM chat_personal_cards WHERE subject_key = 'week:2031-03-03' AND user_id = $1", [people.director.id]);
        const shown = await KINDS.agent_safety.view(db, await loadPerson(db, people.director.id, PARK), told);
        assert.deepEqual(shown, { state: 'open', type: 'week', from: '2031-03-03', until: '2031-03-09', given: 0, accepted: 0, stopped: 0, actions: 1, refused: 1, failures: 1, signals: 1, url: '/agents?safety=1' });
        assert.deepEqual(week(await collect(at('2031-03-13', '12:00'))), forDirectors('week:2031-03-03'), 'once a week');
        assert.deepEqual(week(await collect(at('2031-03-17', '09:00'))), ['week:2031-03-03', 'week:2031-03-10'].flatMap(forDirectors));
        assert.equal(week(await collect(at('2031-03-24', '09:00'))).length, 4, 'a week without agents is not worth a message');
    });

    await t.test('advice: forgotten agents, rights nobody needs, rights the owner has lost', async () => {
        const advice = async () => (await safety.review(db, who(people.director))).advice;
        assert.deepEqual(await advice(), [], 'new agents and new rights are left alone');
        const old = agent => db.query("UPDATE ai_agents SET created_at = NOW() - INTERVAL '40 days' WHERE id = $1", [agent.id])
            .then(() => db.query("UPDATE ai_agent_grants SET granted_at = NOW() - INTERVAL '40 days' WHERE agent_id = $1", [agent.id]));
        const busy = await newAgent(people.manager, ['tasks.read', 'stock.snapshot'], { name: 'Зайнятий' });
        await run(people.manager, busy, calls([['tasks.read', {}]]));
        const idle = await newAgent(people.manager, ['tasks.read'], { name: 'Забутий' });
        const paused = await newAgent(people.manager, ['tasks.read'], { name: 'На паузі' });
        const weaker = await newAgent(people.otherManager, ['tasks.read', 'stock.snapshot'], { name: 'Слабший' });
        const left = await newAgent(people.accountant, ['tasks.read'], { name: 'Чийсь' });
        for (const agent of [busy, idle, paused]) await old(agent);
        await agents.setAgentStatus(db, { ...who(people.manager), id: paused.id, status: 'paused' });
        await f.setRole(people.otherManager, 'animator');
        await db.query('UPDATE users SET is_active = FALSE WHERE id = $1', [people.accountant.id]);
        const waiting = await one('SELECT delegation_id AS id FROM ai_agent_audit WHERE agent_id = $1 LIMIT 1', [busy.id]);
        await db.query("UPDATE ai_agent_delegations SET updated_at = NOW() - INTERVAL '4 days' WHERE id = $1", [waiting.id]);
        const stock = require('../../services/agentWork/actions').registry.get('stock.snapshot').title;
        assert.deepEqual(await advice(), [
            `Забутий: 30 днів без роботи. Якщо не потрібен, поставте на паузу.`,
            `Зайнятий: 30 днів не користується дозволами «${stock}». Зайві краще забрати.`,
            `Слабший: власник уже не має прав на «${stock}». Агент цього не робить, дозвіл можна забрати.`,
            `Чийсь: власник уже не працює в компанії. Передайте агента іншій людині або від’єднайте.`,
            'Робіт, які чекають на людину довше 3 днів: 1.'
        ]);
        assert.ok(weaker && left);
    });

    await t.test('while agents are off nobody is told anything new, and the review stays', async () => {
        await settings.saveSettings(db, { ...who(people.director), mode: 'off' });
        const before = await collect(at('2031-03-24', '09:00'));
        await db.query("INSERT INTO ai_agent_audit (at, business_context, kind, decision, code, agent_id) VALUES ($1, $2, 'action', 'deny', 'foreign_record', $3)", [new Date(at('2031-03-24', '08:00')), PARK, found.words.id]);
        assert.deepEqual(await collect(at('2031-03-24', '09:30')), before);
        assert.equal((await safety.review(db, who(people.director))).signals.length, 4);
    });
});
