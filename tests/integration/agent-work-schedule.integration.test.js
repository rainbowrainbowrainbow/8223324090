'use strict';

// «За розкладом»: an agent begins the same work on chosen days, on behalf of one person and never with more than they may do.
// Real PostgreSQL, the app is stopped; the days are given by the test. Spec: docs/specs/agent-work.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { purchasesOpen } = require('../helpers/agent-purchases');
const { createAgentWorkDatabase } = require('../helpers/agent-work-database');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const PARK = 'event_genix';
// A Monday and the days after it. Nobody works on these days for real, so the clock of the test decides alone.
const [MON, TUE, WED, SAT, NEXT_MON] = ['2031-03-10', '2031-03-11', '2031-03-12', '2031-03-15', '2031-03-17'];

test('work of agents by a schedule', { skip: !enabled }, async t => {
    const f = await createAgentWorkDatabase();
    const { db, people, one } = f;
    t.after(f.close);
    const agents = require('../../services/agentWork/agents');
    const decisions = require('../../services/agentWork/decisions');
    const delegations = require('../../services/agentWork/delegations');
    const dispatcher = require('../../services/agentWork/dispatcher');
    const schedules = require('../../services/agentWork/schedules');
    const settings = require('../../services/agentWork/settings');
    const views = require('../../services/agentWork/views');
    const { KINDS, collectCards } = require('../../services/chatCards/personal');
    const { loadPerson } = require('../../services/agentWork/people');
    const { kyivWallTimeToUtc } = require('../../services/kyivWallTime');
    dispatcher.stopDispatcher();

    const who = (person, businessContext = PARK) => ({ user: { id: person.id }, businessContext });
    const refused = (promise, code, label = code) => assert.rejects(promise, error => { assert.equal(error.code, code, `${label}: ${error.stack}`); return true; });
    const at = (day, time) => kyivWallTimeToUtc(day, Number(time.slice(0, 2)) * 60 + Number(time.slice(3)));
    const kyiv = moment => (moment ? new Date(moment).toLocaleString('sv-SE', { timeZone: 'Europe/Kyiv' }).slice(0, 16) : null);
    let number = 0;
    const newAgent = (owner, input = {}) => agents.createAgent(db, { ...who(owner), input: { name: `Агент ${++number}`, roleKey: 'general', deadlineMode: 'ask', ...input } });
    const RULE = { title: 'Звірити запас', weekdays: [1, 2, 3, 4, 5], time: '09:00' };
    /** A schedule of this person, alone in the database: what the parts before have left does not begin any more. */
    const plan = async (person, agent, input = {}, now = at(MON, '08:00')) => {
        await db.query("UPDATE ai_agent_schedules SET status = 'removed'");
        return schedules.createSchedule(db, { ...who(person), now, input: { agentId: agent.id, ...RULE, ...input } });
    };
    const tick = async (day, time) => (await schedules.startDue(db, { now: at(day, time) })).map(([, outcome]) => outcome);
    const change = (person, rule, input = {}, now = at(MON, '08:00')) => schedules.updateSchedule(db, { ...who(person), now, id: rule.id, input: { agentId: rule.agent.id, ...RULE, version: rule.version, ...input } });
    const status = (person, rule, next, now = at(MON, '08:00')) => schedules.setScheduleStatus(db, { ...who(person), now, id: rule.id, status: next });
    const row = rule => one('SELECT *, last_day::text AS last_day FROM ai_agent_schedules WHERE id = $1', [rule.id]);
    const worksOf = async rule => (await db.query(
        `SELECT work.id, work.state, work.initiator_user_id, task.id AS task_id, task.title, task.date::text AS date, task.owner_user_id, task.created_by_user_id, work.goal FROM ai_agent_delegations work
           JOIN tasks task ON task.id = work.task_id WHERE work.source_kind = 'schedule' AND work.source_id = $1 ORDER BY work.id`, [String(rule.id)])).rows;
    const finish = async rule => { for (const work of await worksOf(rule)) if (!['accepted', 'stopped'].includes(work.state)) await decisions.stopWork(db, { ...who({ id: work.initiator_user_id }), id: work.id }); };
    const journal = async rule => (await db.query("SELECT code FROM ai_agent_audit WHERE kind = 'schedule' AND resource_id = $1 ORDER BY id", [String(rule.id)])).rows.map(line => line.code);

    await t.test('while agents are off there are no schedules', async () => {
        await settings.saveSettings(db, { ...who(people.director), mode: 'off' });
        await refused(schedules.createSchedule(db, { ...who(people.director), input: { agentId: 1, ...RULE } }), 'agent_work_disabled');
        await refused(schedules.listSchedules(db, who(people.director)), 'agent_work_disabled');
        assert.deepEqual(await schedules.startDue(db), []);
    });
    await settings.saveSettings(db, { ...who(people.director), mode: 'on' });
    const own = await newAgent(people.manager);

    await t.test('the day comes: one ordinary task and one work, for the person who made the schedule', async () => {
        const rule = await plan(people.manager, own, { goal: 'Капці й бахіли', dueDays: 2 });
        assert.deepEqual([rule.status, kyiv(rule.nextAt), rule.time, rule.mine, rule.last], ['active', `${MON} 09:00`, '09:00', true, null]);
        assert.deepEqual(await tick(MON, '08:59'), []);
        assert.deepEqual(await tick(MON, '09:00'), ['started']);
        const [work, ...more] = await worksOf(rule);
        assert.equal(more.length, 0);
        assert.deepEqual([work.state, work.initiator_user_id, work.owner_user_id, work.created_by_user_id, work.title, work.goal, work.date], ['queued', people.manager.id, people.manager.id, people.manager.id, 'Звірити запас', 'Капці й бахіли', WED]);
        const [told] = await schedules.listSchedules(db, who(people.manager));
        assert.deepEqual([told.last, kyiv(told.nextAt), told.version], [{ day: MON, label: 'агент почав роботу', workId: work.id }, `${TUE} 09:00`, rule.version], 'a start is not a change of the schedule');
        assert.equal((await views.openWork(db, { ...who(people.manager), id: work.id })).source.kind, 'schedule');
        // Nobody has pressed anything: the journal and the history of the work do not say that this person did.
        assert.deepEqual(await one('SELECT decision, code, resource_type, actor_user_id, initiator_user_id FROM ai_agent_audit WHERE delegation_id = $1 ORDER BY id LIMIT 1', [work.id]),
            { decision: 'allow', code: 'scheduled', resource_type: 'schedule', actor_user_id: null, initiator_user_id: people.manager.id });
        assert.deepEqual((await db.query("SELECT actor_user_id FROM ai_agent_events WHERE delegation_id = $1 AND name = 'work.assigned'", [work.id])).rows, [{ actor_user_id: null }]);
    });

    await t.test('the answer was lost and the same is sent again, or sent twice at once: one schedule', async () => {
        const shared = await newAgent(people.director, { acceptsFrom: 'business' });
        const rule = await plan(people.manager, own, { goal: 'Капці', untilDay: NEXT_MON });
        const send = (input = {}, person = people.manager) => schedules.createSchedule(db, { ...who(person), now: at(MON, '08:01'), input: { agentId: own.id, ...RULE, goal: 'Капці', untilDay: NEXT_MON, ...input } });
        assert.deepEqual((await Promise.all([send(), send({ weekdays: [5, 4, 3, 2, 1, 1] }), send()])).map(one => one.id), [rule.id, rule.id, rule.id]);
        assert.deepEqual([(await schedules.listSchedules(db, who(people.manager))).length, await journal(rule)], [1, ['created']]);
        const fresh = await Promise.all([send({ title: 'Двічі' }), send({ title: 'Двічі' })]);
        assert.equal(fresh[0].id, fresh[1].id, 'two at once, when there was none');
        // Anything else is another schedule. So is the same of another person, and the same beside a paused one: it has to begin.
        const others = [{ title: 'Інше' }, { goal: '' }, { goal: 'Бахіли' }, { time: '10:00' }, { weekdays: [1] }, { dueDays: 1 }, { untilDay: null }, { agentId: shared.id }];
        const ids = [rule.id, fresh[0].id];
        for (const input of others) ids.push((await send(input)).id);
        ids.push((await send({ agentId: shared.id }, people.otherManager)).id);
        await status(people.manager, rule, 'paused');
        const beside = await send();
        assert.equal(beside.status, 'active');
        assert.equal(new Set([...ids, beside.id]).size, others.length + 4);
    });

    await t.test('one day begins once: two servers, a second minute, a crash after the start, another time on the same day', async () => {
        const rule = await plan(people.manager, own);
        const before = await row(rule);
        const both = await Promise.all([tick(MON, '09:00'), tick(MON, '09:00'), tick(MON, '09:00')]);
        // Whoever comes after the day is settled finds nothing to begin.
        assert.ok(both.flat().includes('started') && both.flat().every(outcome => ['started', 'schedule_changed'].includes(outcome)), JSON.stringify(both));
        assert.equal((await worksOf(rule)).length, 1);
        assert.deepEqual(await tick(MON, '09:01'), []);
        // The server went down after the work was written and before the day was settled.
        await db.query('UPDATE ai_agent_schedules SET last_day = NULL, last_outcome = NULL, next_run_at = $2 WHERE id = $1', [rule.id, before.next_run_at]);
        assert.deepEqual(await tick(MON, '09:02'), ['started']);
        assert.equal((await worksOf(rule)).length, 1);
        // Also when that work is already closed.
        await finish(rule);
        await db.query('UPDATE ai_agent_schedules SET last_day = NULL, last_outcome = NULL, next_run_at = $2 WHERE id = $1', [rule.id, before.next_run_at]);
        assert.deepEqual(await tick(MON, '09:03'), ['started']);
        assert.equal((await worksOf(rule)).length, 1);
        const moved = await change(people.manager, rule, { time: '15:00' }, at(MON, '10:00'));
        assert.equal(kyiv(moved.nextAt), `${TUE} 15:00`);
        assert.deepEqual(await tick(MON, '15:00'), []);
    });

    await t.test('open work holds the next day, a closed one does not', async () => {
        const rule = await plan(people.manager, own);
        await tick(MON, '09:00');
        assert.deepEqual(await tick(TUE, '09:00'), ['still_open']);
        const [work] = await worksOf(rule);
        assert.deepEqual((await schedules.listSchedules(db, who(people.manager)))[0].last, { day: TUE, label: 'не почав, бо попередня робота ще відкрита', workId: work.id }, 'and it is said which one');
        // Work that did not succeed waits for a person too: there is no second one beside it.
        await db.query("UPDATE ai_agent_delegations SET state = 'failed', state_reason = 'gave_up' WHERE id = $1", [work.id]);
        assert.deepEqual(await tick(WED, '09:00'), ['still_open']);
        await finish(rule);
        assert.deepEqual(await tick('2031-03-13', '09:00'), ['started']);
        assert.equal((await worksOf(rule)).length, 2);
    });

    await t.test('late on the same day it begins, days that have passed are not caught up', async () => {
        const rule = await plan(people.manager, own);
        assert.deepEqual(await tick(MON, '18:30'), ['started']);
        await finish(rule);
        // Three working days without a server, then a Saturday.
        assert.deepEqual(await tick(SAT, '12:00'), ['missed']);
        const after = await row(rule);
        assert.deepEqual([after.last_day, after.last_outcome, kyiv(after.next_run_at)], [TUE, 'missed', `${NEXT_MON} 09:00`]);
        assert.equal((await worksOf(rule)).length, 1);
        // Before the hour of its own day it only forgets the past, the day itself is still to come.
        const other = await plan(people.manager, own);
        assert.deepEqual([await tick(TUE, '07:00'), kyiv((await row(other)).next_run_at)], [['missed'], `${TUE} 09:00`]);
        assert.deepEqual(await tick(TUE, '09:00'), ['started']);
        await finish(other);
    });

    await t.test('the last day', async () => {
        const rule = await plan(people.manager, own, { untilDay: TUE });
        assert.deepEqual(await tick(MON, '09:00'), ['started']);
        await finish(rule);
        assert.deepEqual(await tick(TUE, '09:00'), ['started']);
        await finish(rule);
        const after = await row(rule);
        assert.deepEqual([after.status, after.next_run_at], ['finished', null]);
        assert.deepEqual(await tick(WED, '09:00'), []);
        await refused(status(people.manager, rule, 'active', at(WED, '10:00')), 'bad_schedule');
        const [told] = await schedules.listSchedules(db, who(people.manager));
        const again = await change(people.manager, told, { untilDay: NEXT_MON }, at(WED, '10:00'));
        assert.deepEqual([again.status, kyiv(again.nextAt)], ['active', '2031-03-13 09:00']);
    });

    await t.test('what cannot be a schedule', async () => {
        const wrong = (input, code = 'bad_schedule') => refused(plan(people.manager, own, input), code, JSON.stringify(input));
        for (const input of [{ weekdays: [] }, { weekdays: [0] }, { weekdays: [8] }, { weekdays: ['x'] }, { weekdays: undefined }, { time: '9:00' }, { time: '24:00' }, { time: '' }, { dueDays: -1 }, { dueDays: 61 }, { dueDays: 1.5 }, { untilDay: '2031-03-09' }]) await wrong(input);
        // The last day comes before the first of the chosen ones.
        await wrong({ weekdays: [5], untilDay: WED });
        for (const input of [{ title: '' }, { title: 'х'.repeat(201) }, { goal: 'х'.repeat(601) }, { untilDay: '2031-02-30' }]) await wrong(input, 'bad_params');
        assert.deepEqual((await plan(people.manager, own, { weekdays: [5, 1, 1, '3'] })).weekdays, [1, 3, 5]);
        await db.query("INSERT INTO ai_agent_schedules (business_context, agent_id, grant_version, owner_user_id, title, weekdays, minute_of_day) SELECT 'event_genix', $1, 1, $2, 'Synthetic', '{1}', 540 FROM generate_series(1, 20)", [own.id, people.manager.id]);
        await refused(schedules.createSchedule(db, { ...who(people.manager), input: { agentId: own.id, ...RULE } }), 'too_many_schedules');
        // Those that are over can begin again after a new last day, so they count too.
        await db.query("UPDATE ai_agent_schedules SET status = 'finished' WHERE title = 'Synthetic'");
        await refused(schedules.createSchedule(db, { ...who(people.manager), input: { agentId: own.id, ...RULE } }), 'too_many_schedules', 'finished');
        // The twentieth was made and its answer was lost: the same again is still that one.
        await db.query("UPDATE ai_agent_schedules SET status = 'removed' WHERE title <> 'Synthetic' OR id = (SELECT MAX(id) FROM ai_agent_schedules WHERE title = 'Synthetic')");
        const last = await schedules.createSchedule(db, { ...who(people.manager), input: { agentId: own.id, ...RULE } });
        assert.equal((await schedules.createSchedule(db, { ...who(people.manager), input: { agentId: own.id, ...RULE } })).id, last.id);
    });

    await t.test('only an agent this person may give work to, and only with the right to create tasks', async () => {
        const secret = await newAgent(people.otherManager);
        const open = await newAgent(people.otherManager, { acceptsFrom: 'business' });
        const foreign = { id: 2147480000 };
        const words = [];
        for (const agent of [secret, foreign]) await assert.rejects(plan(people.manager, agent), error => { words.push([error.code, error.statusCode, error.message]); return true; });
        assert.deepEqual(words[0], words[1], 'a private agent and no agent look the same');
        await refused(plan(people.waiter, open), 'forbidden');
        await refused(schedules.createSchedule(db, { ...who(people.foreignDirector), input: { agentId: open.id, ...RULE } }), 'forbidden');
        await refused(schedules.createSchedule(db, { ...who(people.bothDirector, 'dar'), input: { agentId: open.id, ...RULE } }), 'agent_work_disabled');
        assert.equal((await plan(people.manager, open)).agent.name, open.name);
        await agents.setAgentStatus(db, { ...who(people.otherManager), id: open.id, status: 'paused' });
        await refused(plan(people.manager, open), 'agent_unavailable');
    });

    await t.test('somebody else neither sees nor touches it; a manager of agents may stop it, never use it', async () => {
        const shared = await newAgent(people.otherManager, { acceptsFrom: 'business' });
        const rule = await plan(people.manager, shared, { title: 'Таємна назва' });
        for (const person of [people.otherManager, people.accountant, people.waiter]) {
            assert.deepEqual(await schedules.listSchedules(db, who(person)), [], person.key);
            await refused(change(person, rule), 'schedule_not_found', person.key);
            for (const next of ['active', 'paused', 'removed']) await refused(status(person, rule, next), 'schedule_not_found', `${person.key} ${next}`);
        }
        await refused(status(people.foreignDirector, rule, 'removed'), 'forbidden');
        const [seen] = await schedules.listSchedules(db, who(people.director));
        assert.deepEqual([seen.id, seen.mine, seen.owner.name], [rule.id, false, people.manager.name]);
        // Another title or another agent would be an order with the rights of the person it works for.
        await refused(change(people.director, seen, { title: 'Інше' }), 'schedule_not_found');
        await status(people.director, rule, 'paused');
        assert.deepEqual(await tick(MON, '09:00'), []);
        await refused(status(people.director, rule, 'active'), 'schedule_not_found');
        const resumed = await status(people.manager, rule, 'active', at(MON, '10:00'));
        assert.deepEqual([resumed.status, kyiv(resumed.nextAt)], ['active', `${TUE} 09:00`]);
        assert.deepEqual(await tick(TUE, '09:00'), ['started']);
        // That it works is seen by the manager; which work it is, only by the people of that work.
        assert.deepEqual((await schedules.listSchedules(db, who(people.director)))[0].last, { day: TUE, label: 'агент почав роботу', workId: null });
        assert.equal(await status(people.director, rule, 'removed'), null);
        assert.deepEqual([await schedules.listSchedules(db, who(people.manager)), await tick(WED, '09:00'), await journal(rule)], [[], [], ['created', 'paused', 'resumed', 'removed']]);
        await finish(rule);
        await refused(change(people.manager, rule), 'schedule_not_found');
        for (const id of ['x', -1, 0, 2147483648, null]) await refused(status(people.manager, { id }, 'paused'), 'schedule_not_found', String(id));
        await refused(status(people.manager, rule, 'finished'), 'bad_schedule');
    });

    await t.test('the other business: its director reaches no schedule of the Park, a person of both only the one they have open', async () => {
        const rule = await plan(people.bothDirector, await newAgent(people.bothDirector));
        await settings.saveSettings(db, { ...who(people.foreignDirector, 'dar'), mode: 'on' });
        for (const person of [people.foreignDirector, people.bothDirector]) {
            assert.deepEqual(await schedules.listSchedules(db, who(person, 'dar')), [], person.key);
            assert.deepEqual((await views.overview(db, who(person, 'dar'))).schedules, [], person.key);
            const input = { agentId: rule.agent.id, ...RULE, version: rule.version };
            await refused(schedules.createSchedule(db, { ...who(person, 'dar'), input }), 'agent_not_found', person.key);
            await refused(schedules.updateSchedule(db, { ...who(person, 'dar'), id: rule.id, input }), 'schedule_not_found', person.key);
            for (const next of ['active', 'paused', 'removed']) await refused(schedules.setScheduleStatus(db, { ...who(person, 'dar'), id: rule.id, status: next }), 'schedule_not_found', `${person.key} ${next}`);
        }
        // Off in the other business says nothing about this one, and the work begins where the schedule is.
        await settings.saveSettings(db, { ...who(people.foreignDirector, 'dar'), mode: 'off' });
        assert.deepEqual(await tick(MON, '09:00'), ['started']);
        const [work] = await worksOf(rule);
        assert.deepEqual(await one('SELECT work.business_context, task.business_context AS task FROM ai_agent_delegations work JOIN tasks task ON task.id = work.task_id WHERE work.id = $1', [work.id]), { business_context: PARK, task: PARK });
        await finish(rule);
    });

    /** The hour has come and the server has read its list, or has already checked everything (`late`); then this happens, and only then the work begins. */
    const startAfter = async (rule, act, { late = false } = {}) => {
        let done = false;
        const slow = { connect: () => db.connect(), query: async (...args) => {
            const answer = await db.query(...args);
            if (!done && (late ? args[1]?.[2] === 'schedule' : answer.rows.some(line => line.id === rule.id && line.next_run_at))) { done = true; await act(); }
            return answer;
        } };
        const outcomes = (await schedules.startDue(slow, { now: at(MON, '09:00') })).map(([, outcome]) => outcome);
        assert.equal(done, true);
        return outcomes;
    };
    await t.test('changed in the very second of the start: it begins at the new hour, once', async () => {
        const rule = await plan(people.manager, own);
        assert.deepEqual(await startAfter(rule, () => change(people.manager, rule, { title: 'Нова назва', time: '15:00' })), ['schedule_changed']);
        assert.deepEqual([await worksOf(rule), kyiv((await row(rule)).next_run_at), (await row(rule)).last_outcome], [[], `${MON} 15:00`, null]);
        assert.deepEqual(await tick(MON, '15:00'), ['started']);
        assert.deepEqual([(await worksOf(rule)).map(work => work.title), kyiv((await row(rule)).next_run_at)], [['Нова назва'], `${TUE} 15:00`]);
        await finish(rule);
    });

    await t.test('stopped or taken away in the very second of the start, by its person or by a manager: nothing begins', async () => {
        for (const late of [false, true]) {
            for (const [person, next] of [[people.manager, 'paused'], [people.manager, 'removed'], [people.director, 'paused'], [people.director, 'removed']]) {
                const rule = await plan(people.manager, own);
                assert.deepEqual(await startAfter(rule, () => status(person, rule, next), { late }), ['schedule_changed'], `${person.key} ${next}`);
                assert.deepEqual([await worksOf(rule), (await row(rule)).status], [[], next]);
            }
        }
        // Another agent takes the work of the next start, and an agent with less rights waits until the person has looked.
        const [first, second] = [await newAgent(people.manager), await newAgent(people.manager)];
        const moved = await plan(people.manager, first);
        assert.deepEqual(await startAfter(moved, () => change(people.manager, moved, { agentId: second.id })), ['schedule_changed']);
        assert.equal((await worksOf(moved)).length, 0);
        const narrowed = await plan(people.manager, first);
        assert.deepEqual(await startAfter(narrowed, () => agents.updateAgent(db, { ...who(people.manager), id: first.id, input: { grants: first.grants.slice(1) } }), { late: true }), ['schedule_changed']);
        assert.deepEqual(await tick(MON, '09:01'), ['grant_changed']);
        assert.deepEqual([await worksOf(narrowed), (await row(narrowed)).status_reason], [[], 'grant_changed']);
    });

    await t.test('a pause that is being written holds the start until it is written', async () => {
        const rule = await plan(people.manager, own);
        const client = await db.connect();
        await client.query('BEGIN');
        await client.query("UPDATE ai_agent_schedules SET status = 'paused', next_run_at = NULL, version = version + 1 WHERE id = $1", [rule.id]);
        let over = false;
        const start = tick(MON, '09:00').then(outcomes => { over = true; return outcomes; });
        await new Promise(resolve => { setTimeout(resolve, 400); });
        const waited = !over;
        await client.query('COMMIT');
        client.release();
        assert.deepEqual([await start, waited, await worksOf(rule)], [['schedule_changed'], true, []]);
    });

    await t.test('two windows: the older one does not overwrite the newer, a pause of the person stays a pause', async () => {
        const rule = await plan(people.manager, own);
        const first = await change(people.manager, rule, { title: 'Перша правка' });
        await refused(change(people.manager, rule, { title: 'Стара сторінка' }), 'stale');
        await refused(change(people.manager, { ...rule, version: undefined }, {}), 'stale');
        await status(people.manager, rule, 'paused');
        const paused = await change(people.manager, { ...first, version: first.version + 1 }, { title: 'На паузі' });
        assert.deepEqual([paused.status, paused.nextAt, paused.title], ['paused', null, 'На паузі']);
        assert.deepEqual(await tick(MON, '09:00'), []);
    });

    await t.test('a request cannot say that it is a schedule or an event', async () => {
        const rule = await plan(people.manager, own);
        const send = (source, bySchedule) => delegations.delegate(db, { ...who(people.manager), agentId: own.id, source, bySchedule, task: { title: 'Підміна', date: MON }, idempotencyKey: `fake-${source.kind}` });
        for (const kind of ['schedule', 'event', 'agent']) {
            const source = { kind, id: String(rule.id) };
            await refused(delegations.preview(db, { ...who(people.manager), source }), 'bad_source', kind);
            // Whatever a request writes there is not the function the schedule itself brings.
            for (const sign of [undefined, true, 'yes', {}]) await refused(send(source, sign), 'bad_source', `${kind} ${sign}`);
        }
        // And that function opens nothing else.
        await refused(send({ kind: 'agents_page' }, () => null), 'bad_source');
        assert.deepEqual(await worksOf(rule), []);
    });

    await t.test('switched off or stopped for all: nothing begins and nothing is lost', async () => {
        const rule = await plan(people.manager, own);
        await settings.saveSettings(db, { ...who(people.director), halted: true });
        assert.deepEqual(await tick(MON, '09:00'), []);
        await settings.saveSettings(db, { ...who(people.director), mode: 'off', halted: false });
        assert.deepEqual(await tick(MON, '10:00'), []);
        assert.equal((await row(rule)).last_outcome, null);
        await settings.saveSettings(db, { ...who(people.director), mode: 'on' });
        assert.deepEqual(await tick(MON, '11:00'), ['started']);
        await finish(rule);
    });

    await t.test('a pause of the agent leaves the day out, an agent that is gone stops the schedule', async () => {
        const agent = await newAgent(people.manager);
        const rule = await plan(people.manager, agent);
        await agents.setAgentStatus(db, { ...who(people.manager), id: agent.id, status: 'paused' });
        assert.deepEqual(await tick(MON, '09:00'), ['agent_unavailable']);
        assert.equal((await row(rule)).status, 'active');
        await agents.setAgentStatus(db, { ...who(people.manager), id: agent.id, status: 'revoked' });
        assert.deepEqual(await tick(TUE, '09:00'), ['agent_revoked']);
        const after = await row(rule);
        assert.deepEqual([after.status, after.status_reason, after.next_run_at, await worksOf(rule)], ['paused', 'agent_revoked', null, []]);
        assert.deepEqual(await tick(WED, '09:00'), [], 'it does not ask every day');
        await refused(status(people.manager, rule, 'active'), 'agent_unavailable');
    });

    await t.test('less rights of the agent: the person looks again before the next start', async () => {
        const agent = await newAgent(people.manager, { grants: ['tasks.read', 'stock.snapshot'] });
        const rule = await plan(people.manager, agent);
        await agents.updateAgent(db, { ...who(people.manager), id: agent.id, input: { grants: ['tasks.read'] } });
        assert.deepEqual(await tick(MON, '09:00'), ['grant_changed']);
        const [told] = await schedules.listSchedules(db, who(people.manager));
        assert.deepEqual([told.status, told.reason], ['paused', 'Права агента змінилися. Перегляньте їх і продовжте розклад.']);
        // Saving after a look goes on; so would «Продовжити».
        const saved = await change(people.manager, told, {}, at(MON, '10:00'));
        assert.deepEqual([saved.status, saved.reason, kyiv(saved.nextAt)], ['active', null, `${TUE} 09:00`]);
        assert.deepEqual(await tick(TUE, '09:00'), ['started']);
        await finish(rule);
        // An agent that takes work only from its owner now.
        const lent = await newAgent(people.otherManager, { acceptsFrom: 'business' });
        await plan(people.manager, lent);
        await agents.updateAgent(db, { ...who(people.otherManager), id: lent.id, input: { acceptsFrom: 'owner' } });
        assert.deepEqual(await tick(MON, '09:00'), ['agent_closed']);
    });

    await t.test('the person has lost a right: nothing begins, and they are told', async () => {
        const shared = await newAgent(people.manager, { acceptsFrom: 'business' });
        const rule = await plan(people.accountant, shared);
        await f.setRole(people.accountant, 'waiter');
        assert.deepEqual(await tick(MON, '09:00'), ['person_no_right']);
        assert.deepEqual(await worksOf(rule), []);
        const waiting = async person => (await views.attention(db, who(person))).items.filter(item => item.type === 'schedule');
        assert.deepEqual((await waiting(people.accountant)).map(item => [item.scheduleId, item.title, item.summary, item.task]), [[rule.id, 'Звірити запас', 'Людина, для якої працює розклад, більше не може створювати задачі.', null]]);
        for (const person of [people.director, people.manager, people.otherManager]) assert.deepEqual(await waiting(person), [], `${person.key} is not the one to look`);
        await refused(status(people.accountant, rule, 'active'), 'forbidden');

        await collectCards(db, 'agent_work', { now: at(MON, '08:59').getTime() });
        const cards = async () => (await db.query("SELECT user_id, subject_key FROM chat_personal_cards WHERE subject_key LIKE 'schedule:%' ORDER BY user_id")).rows;
        assert.deepEqual(await cards(), [], 'it can wait until people work');
        for (let time = 0; time < 2; time += 1) await collectCards(db, 'agent_work', { now: at(MON, '09:05').getTime() });
        const [card, ...others] = await cards();
        assert.deepEqual([card.user_id, others.length], [people.accountant.id, 0]);
        const view = async () => KINDS.agent_work.view(db, await loadPerson(db, people.accountant.id, PARK), card);
        assert.deepEqual(await view(), { state: 'open', type: 'schedule', title: 'Розклад агента спинився', agentName: shared.name, risk: false, task: { id: null, title: 'Звірити запас' },
            text: 'Людина, для якої працює розклад, більше не може створювати задачі.', url: `/agents?schedule=${rule.id}` });
        await new Promise(resolve => setTimeout(resolve, 1100));   // One answer is shared for a second.
        await status(people.accountant, rule, 'removed');
        assert.deepEqual(await view(), { state: 'over', title: 'Розклад агента спинився' });
        await f.setRole(people.accountant, 'accountant');
    });

    await t.test('the person has left: a manager of agents is told, and can only take it away', async () => {
        const leaver = await f.addPerson('leaver', 'manager');
        const shared = await newAgent(people.manager, { acceptsFrom: 'business' });
        const rule = await plan(leaver, shared);
        await db.query('UPDATE users SET is_active = FALSE WHERE id = $1', [leaver.id]);
        assert.deepEqual(await tick(MON, '09:00'), ['person_no_section']);
        assert.deepEqual(await worksOf(rule), []);
        const [item] = (await views.attention(db, who(people.director))).items.filter(one_ => one_.type === 'schedule');
        assert.deepEqual([item.scheduleId, item.by], [rule.id, leaver.name]);
        assert.deepEqual((await views.attention(db, who(people.manager))).items.filter(one_ => one_.type === 'schedule'), []);
        await refused(status(people.director, rule, 'active'), 'schedule_not_found');
        await status(people.director, rule, 'removed');
        assert.deepEqual((await views.attention(db, who(people.director))).items.filter(one_ => one_.type === 'schedule'), []);
        // The account is erased: the schedule stays without a person and still starts nothing.
        const orphan = await plan(people.manager, shared);
        await db.query('UPDATE ai_agent_schedules SET owner_user_id = NULL WHERE id = $1', [orphan.id]);
        assert.deepEqual([await tick(MON, '09:00'), (await schedules.listSchedules(db, who(people.director)))[0].owner], [['person_no_section'], null]);
    });

    await t.test('the pilot: a person taken off the list has no schedule that works', async () => {
        const rule = await plan(people.manager, own);
        await settings.saveSettings(db, { ...who(people.director), mode: 'pilot', pilotUserIds: [people.director.id] });
        assert.deepEqual(await tick(MON, '09:00'), ['person_no_section']);
        await settings.saveSettings(db, { ...who(people.director), mode: 'on' });
        assert.deepEqual(await worksOf(rule), []);
    });

    await t.test('the agent does no more than its person may at that moment', async () => {
        await f.addStock('Капці синтетичні', 40);
        const agent = await newAgent(people.director, { acceptsFrom: 'business', grants: ['tasks.read', 'stock.snapshot'] });
        const run = async (rule, day) => {
            assert.deepEqual(await tick(day, '09:00'), ['started']);
            let answers;
            await dispatcher.drain(db, { executorFor: () => ({ run: async ({ tools }) => { answers = [await tools.call('tasks.read'), await tools.call('stock.snapshot', { query: 'капці' })]; return { type: 'submit', summary: 'Готово' }; } }) });
            await finish(rule);
            return answers.map(answer => (answer.ok ? 'ok' : answer.code));
        };
        const rule = await plan(people.otherManager, agent);
        assert.deepEqual(await run(rule, MON), ['ok', 'ok']);
        // An art director still creates tasks, but does not open the warehouse. The schedule was made by a manager.
        await f.setRole(people.otherManager, 'art_director');
        assert.deepEqual(await run(rule, TUE), ['ok', 'initiator_no_right']);
        await f.setRole(people.otherManager, 'manager');
    });

    await t.test('one broken schedule does not hold the others and begins a minute later', async () => {
        const first = await plan(people.manager, own);
        const second = await schedules.createSchedule(db, { ...who(people.director), now: at(MON, '08:00'), input: { agentId: (await newAgent(people.director)).id, ...RULE, title: 'Друга' } });
        let broken = 1;
        const flaky = { query: (...args) => db.query(...args), connect: () => (broken-- > 0 ? Promise.reject(new Error('synthetic: no connection')) : db.connect()) };
        assert.deepEqual((await schedules.startDue(flaky, { now: at(MON, '09:00') })).map(([id, outcome]) => [id, outcome]), [[second.id, 'started']]);
        assert.deepEqual(await tick(MON, '09:01'), ['started']);
        assert.deepEqual([(await worksOf(first)).length, (await worksOf(second)).length], [1, 1]);
        await finish(first);
        await finish(second);
    });

    await t.test('«Закупівлі» on a schedule asks nothing that is already written in it', async () => {
        const agent = await newAgent(people.director, { roleKey: 'procurement', grants: ['tasks.read', 'stock.snapshot', 'procurement.open_items'] });
        const rule = await plan(people.director, agent, { title: 'Капці синтетичні: має бути 300 пар', dueDays: 3 });
        assert.deepEqual(await tick(MON, '09:00'), ['started']);
        await dispatcher.drain(db);
        const [work] = await worksOf(rule);
        const open = () => views.openWork(db, { ...who(people.director), id: work.id });
        let opened = await open();
        if (!purchasesOpen) {
            // The section «Закупівлі» is closed in the Park: what is on the way is the one thing the agent cannot see.
            assert.match(opened.question.text, /^Скільки вже замовлено/);
            await decisions.answerQuestion(db, { ...who(people.director), questionId: opened.question.id, answer: '0' });
            await dispatcher.drain(db);
            opened = await open();
        }
        assert.equal(opened.state, 'ready_for_review', JSON.stringify(opened.question));
        assert.deepEqual(opened.reports[0].facts.slice(0, 2).map(fact => [fact.label, fact.value]), [['Має бути', '300 пар до 13.03.2031'], ['Залишок', '40 пар']]);
        assert.match(opened.reports[0].summary, /треба докупити 260 пар/);
    });

    await t.test('the minute job starts it, and off is one short query', async () => {
        const rule = await plan(people.manager, own, {}, new Date());
        await db.query("UPDATE ai_agent_schedules SET next_run_at = NOW() - INTERVAL '1 minute', weekdays = '{1,2,3,4,5,6,7}', minute_of_day = 0 WHERE id = $1", [rule.id]);
        assert.deepEqual(await dispatcher.checkAgentWork(db), { on: true });
        assert.equal((await worksOf(rule)).length, 1);
        assert.equal((await row(rule)).last_outcome, 'started');
        await finish(rule);
        await settings.saveSettings(db, { ...who(people.director), mode: 'off' });
        assert.deepEqual(await dispatcher.checkAgentWork(db), { on: false });
    });
});
