'use strict';

// Wishes for the schedule against the running app and real PostgreSQL. Spec: docs/specs/schedule-wishes.md
// Who sees what: docs/access-decisions/ACCESS-2026-12-29-schedule-wishes.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createEventCardFixture, until } = require('../helpers/chat-event-cards-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const ROLES = ['animator', 'waiter', 'cook', 'art_director', 'admin', 'hr', 'security', 'animator', 'animator', 'animator', 'animator'];
const CODE = 'chat_personal_schedule_wishes';
// Far ahead, so the job of the running app never asks about the same days by the real clock.
const FROM = '2031-06-01';
const THROUGH = '2031-06-15';
const ASK = new Date('2031-05-20T12:00:00+03:00');

test('wishes for the schedule', { skip: !enabled }, async t => {
    const f = await createEventCardFixture(ROLES, { offDuty: ROLES.map((_, index) => index) });
    const { db, root, api, origin } = f;
    const personal = require('../../services/chatCards/personal');
    const [animator, waiter, cook, artDirector, admin, hr, security, second, dismissed, foreigner, ready] = f.actors;
    const noAccount = (await db.query(`INSERT INTO staff (id, name, department, position, role_type) VALUES (2000001, 'SYNTHETIC_NO_CHAT', 'admin', 'Synthetic QA', 'animator') RETURNING id`)).rows[0].id;
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });
    const fill = (staffId, from = FROM, through = THROUGH) => db.query(`INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status)
        SELECT $1, day::date::text, '10:00', '18:00', 'working' FROM generate_series($2::date, $3::date, interval '1 day') day ON CONFLICT DO NOTHING`, [staffId, from, through]);
    await db.query('UPDATE users SET is_active = false WHERE id = $1', [dismissed.id]);
    await db.query('UPDATE staff SET is_active = false WHERE id = $1', [dismissed.staffId]);
    await db.query('UPDATE business_memberships SET business_id = $2 WHERE user_id = $1', [foreigner.id, f.dar.id]);
    await fill(ready.staffId);

    const run = (now = ASK) => personal.checkPersonalCards({ pool: db, now });
    const cardsOf = async (person, from = FROM) => (await db.query(
        `SELECT card.*, message.content, message.metadata FROM chat_personal_cards card LEFT JOIN chat_messages message ON message.id = card.message_id
          WHERE card.user_id = $1 AND card.kind = 'schedule_wishes' AND card.subject_key = $2`, [person.id, from])).rows;
    const view = async (person, id) => (await api(person, 'GET', `/api/chat-personal/cards?ids=${id}`)).data.cards[0];
    const answer = (person, id, days) => api(person, 'POST', `/api/chat-personal/cards/${id}/answer`, { days });
    const wishes = async (person, context) => api(person, 'GET', `/api/schedule-wishes?from=${FROM}&to=${THROUGH}`, undefined, context);
    const peopleOf = async person => (await wishes(person)).data.periods.flatMap(period => period.people);
    const scheduleRows = async () => (await db.query('SELECT * FROM staff_schedule ORDER BY id')).rows;
    const cards = {};

    await t.test('after the migration nobody is asked, only the owner of the settings switches it on', async () => {
        assert.deepEqual((await api(root, 'GET', '/api/chat-cards/rules')).data.rules.find(rule => rule.code === CODE), { code: CODE, active: false });
        await run();
        assert.equal((await db.query('SELECT 1 FROM schedule_day_wishes')).rows.length, 0);
        assert.equal((await db.query("SELECT 1 FROM chat_personal_cards WHERE kind = 'schedule_wishes'")).rows.length, 0);
        assert.deepEqual((await wishes(root)).data, { periods: [] });
        assert.equal((await api(artDirector, 'PATCH', '/api/chat-cards/rules/' + CODE, { active: true })).status, 403);
        await f.rule(CODE, true);
    });

    await t.test('every person of the groups of the task is asked once', async () => {
        await run(new Date('2031-05-19T12:00:00+03:00'));
        await run(new Date('2031-05-20T09:30:00+03:00'));
        assert.deepEqual(await cardsOf(animator), [], 'not earlier');
        await Promise.all([run(), run(), run()]);
        await run(new Date('2031-05-21T12:00:00+03:00'));
        for (const person of [animator, second, waiter, cook]) {
            const [card, ...more] = await cardsOf(person);
            assert.ok(card?.delivered_at, person.role);
            assert.deepEqual(more, []);
            assert.equal(card.content, 'Склади побажання до графіка');
            assert.deepEqual(card.metadata, { personalCard: { id: Number(card.id), kind: 'schedule_wishes' } });
            cards[person.id] = Number(card.id);
        }
        for (const person of [hr, security, dismissed, foreigner, ready]) assert.deepEqual(await cardsOf(person), [], person.role + ' is not asked');
        const shown = await view(animator, cards[animator.id]);
        assert.deepEqual([shown.state, shown.from, shown.through, shown.label, shown.days], ['open', FROM, THROUGH, '1–15 червня', null]);
    });

    await t.test('the answer can be changed and writes nothing into the schedule; live events carry no days', async () => {
        const before = await scheduleRows();
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const events = [];
        socket.on('message', data => events.push(String(data)));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: animator.token }));
        await until(() => events.some(event => event.includes('auth:success')), 'socket');

        assert.deepEqual((await answer(animator, cards[animator.id], ['2031-06-05'])).data.card.days, ['2031-06-05']);
        const saved = await answer(animator, cards[animator.id], ['2031-06-07', '2031-06-03', '2031-06-07']);
        assert.equal(saved.status, 200);
        assert.deepEqual(saved.data.card.days, ['2031-06-03', '2031-06-07']);
        const live = await until(() => events.find(event => event.includes('chat:card-changed')), 'live event');
        assert.ok(!live.includes('2031-06'), 'only numbers of cards travel');
        assert.deepEqual((await answer(waiter, cards[waiter.id], [])).data.card.days, []);
        for (const wrong of [undefined, 'x', ['2031-06-16'], ['2031-05-31'], [null], [{ a: 1 }]]) {
            assert.equal((await answer(animator, cards[animator.id], wrong)).status, 400);
        }
        assert.deepEqual((await view(animator, cards[animator.id])).days, ['2031-06-03', '2031-06-07'], 'a wrong answer changes nothing');
        assert.deepEqual(await scheduleRows(), before);
    });

    await t.test('nobody answers or reads for somebody else', async () => {
        for (const person of [root, artDirector, second, foreigner]) {
            assert.equal((await answer(person, cards[animator.id], [])).status, person === foreigner ? 403 : 404, person.role);
        }
        assert.equal(await view(artDirector, cards[animator.id]), undefined);
        assert.deepEqual((await view(animator, cards[animator.id])).days, ['2031-06-03', '2031-06-07']);
    });

    await t.test('the wishes are read only by those who may write the schedule of that person', async () => {
        const everybody = await peopleOf(root);
        const of = person => everybody.find(item => item.staffId === person.staffId);
        assert.deepEqual([of(animator).days, of(waiter).days, of(second).days], [['2031-06-03', '2031-06-07'], [], null]);
        assert.deepEqual(everybody.find(item => item.staffId === noAccount), { staffId: noAccount, name: 'SYNTHETIC_NO_CHAT', asked: false, days: null, late: false });
        assert.equal(of(ready), undefined, 'a ready schedule needs no wishes');
        assert.equal(of(dismissed), undefined);

        const editable = async person => (await api(person, 'GET', `/api/staff/schedule?from=${FROM}&to=${THROUGH}`)).data.scheduleAccess.editableStaffIds;
        for (const person of [artDirector, admin]) {
            const allowed = await editable(person);
            const seen = (await peopleOf(person)).map(item => item.staffId);
            assert.deepEqual(seen.filter(id => allowed && !allowed.includes(id)), [], person.role);
        }
        const forAnimators = (await peopleOf(artDirector)).map(item => item.staffId);
        assert.ok(forAnimators.includes(animator.staffId) && forAnimators.includes(second.staffId));
        assert.ok(!forAnimators.includes(waiter.staffId) && !forAnimators.includes(cook.staffId));
        for (const person of [animator, waiter, cook, security, foreigner]) assert.equal((await wishes(person)).status, 403, person.role);
        assert.equal((await wishes(foreigner, 'dar')).status, 403);
        // Another company of the same account does not open the wishes of the park.
        const fromOther = await wishes(root, 'dar');
        assert.ok(fromOther.status === 403, 'root in another company: ' + fromOther.status);
        // Everybody who reads the schedule still gets no wishes with it.
        for (const person of [animator, artDirector]) {
            const text = JSON.stringify((await api(person, 'GET', `/api/staff/schedule?from=${FROM}&to=${THROUGH}`)).data);
            assert.ok(!/wish/i.test(text), person.role);
        }
        for (const query of ['', `?from=${FROM}`, '?from=2031-06-31&to=2031-07-01', `?from=${THROUGH}&to=${FROM}`]) assert.equal((await api(root, 'GET', '/api/schedule-wishes' + query)).status, 400, query);
    });

    await t.test('the right taken away closes the wishes at once', async () => {
        await db.query(`UPDATE business_memberships SET action_denylist = ARRAY['hr.schedule.manage'] WHERE user_id = $1`, [artDirector.id]);
        assert.equal((await wishes(artDirector)).status, 403);
        await db.query(`UPDATE business_memberships SET action_denylist = '{}' WHERE user_id = $1`, [artDirector.id]);
        assert.equal((await wishes(artDirector)).status, 200);
    });

    await t.test('the task «Виставити графік» shows the wishes of its own groups', async () => {
        const { rows: [task] } = await db.query(`INSERT INTO tasks (title, date, status, workflow_state, owner_user_id, assigned_to, visibility, business_context, created_by, source_module, source_id)
            VALUES ('Synthetic schedule', '2031-05-31', 'todo', 'todo', $1, $2, 'team', 'event_genix', 'fixture', 'park_schedule_deadline', $3) RETURNING id`,
        [artDirector.id, artDirector.username, FROM + ':art_director']);
        const taskOf = async person => (await api(person, 'GET', '/api/tasks/' + task.id)).data;
        const own = (await taskOf(artDirector)).scheduleWishes;
        const shown = own.people.map(item => item.staffId);
        for (const id of [animator.staffId, second.staffId, noAccount]) assert.ok(shown.includes(id));
        for (const id of [waiter.staffId, cook.staffId, ready.staffId, dismissed.staffId]) assert.ok(!shown.includes(id));
        assert.equal(own.label, '1–15 червня');
        assert.ok((await taskOf(artDirector)).scheduleProgress.total > 0, 'the readiness is still there');
        // An observer without the right to the schedule reads the task, not the wishes.
        await db.query('UPDATE tasks SET owner_user_id = $2, assigned_to = $3 WHERE id = $1', [task.id, security.id, security.username]);
        const watched = await taskOf(security);
        assert.equal(watched.id, task.id);
        assert.equal(watched.scheduleWishes, null);
    });

    await t.test('a late answer is marked, the same answer again is not', async () => {
        await db.query("UPDATE schedule_day_wishes SET asked_at = asked_at - interval '2 days', answered_at = answered_at - interval '2 days' WHERE staff_id = ANY($1)", [[animator.staffId, second.staffId]]);
        const late = async person => (await peopleOf(root)).find(item => item.staffId === person.staffId).late;
        await answer(animator, cards[animator.id], ['2031-06-03', '2031-06-07']);
        assert.equal(await late(animator), false);
        await answer(second, cards[second.id], ['2031-06-09']);
        assert.equal(await late(second), true);
    });

    await t.test('a schedule that is ready closes the answer, an open day opens it again', async () => {
        await fill(animator.staffId, FROM, '2031-06-14');
        assert.equal((await view(animator, cards[animator.id])).state, 'open');
        await fill(animator.staffId);
        const closed = await view(animator, cards[animator.id]);
        assert.deepEqual([closed.state, closed.days], ['set', ['2031-06-03', '2031-06-07']]);
        const refused = await answer(animator, cards[animator.id], []);
        assert.equal(refused.status, 409);
        assert.match(refused.data.error, /Графік уже виставлено/);
        assert.deepEqual((await peopleOf(root)).find(item => item.staffId === animator.staffId).days, ['2031-06-03', '2031-06-07'], 'the manager still sees what was asked');
        await db.query("DELETE FROM staff_schedule WHERE staff_id = $1 AND date = '2031-06-15'", [animator.staffId]);
        assert.equal((await answer(animator, cards[animator.id], [])).status, 200);
    });

    await t.test('a period that has begun is closed', async () => {
        await db.query("UPDATE schedule_day_wishes SET period_start = '2020-06-01', period_end = '2020-06-15' WHERE staff_id = $1", [cook.staffId]);
        await db.query("UPDATE chat_personal_cards SET subject_key = '2020-06-01' WHERE id = $1", [cards[cook.id]]);
        assert.equal((await view(cook, cards[cook.id])).state, 'past');
        assert.equal((await answer(cook, cards[cook.id], [])).status, 409);
    });

    await t.test('switched off, it asks nobody about the next period', async () => {
        await f.rule(CODE, false);
        await run(new Date('2031-06-03T12:00:00+03:00'));
        assert.deepEqual(await cardsOf(animator, '2031-06-16'), []);
        assert.equal((await answer(second, cards[second.id], [])).status, 200, 'an old question still takes the answer');
    });
});
