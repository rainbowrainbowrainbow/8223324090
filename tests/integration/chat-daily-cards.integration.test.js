'use strict';

// Cards of the day against the running app and real PostgreSQL. Spec: docs/specs/chat-daily-cards.md
// Who sees what: docs/access-decisions/ACCESS-2026-12-29-chat-daily-cards.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createEventCardFixture, SECRET, until } = require('../helpers/chat-event-cards-fixture');
const { recordBreakage } = require('../helpers/checklist-breakage');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const ROLES = ['manager', 'admin', 'waiter', 'hr', 'director'];
const SUMMARY = 'chat_daily_summary';
const HANDOVER = 'chat_daily_handover';

test('cards of the day', { skip: !enabled }, async t => {
    const f = await createEventCardFixture([...ROLES, 'manager'], { offDuty: ROLES.map((_, index) => index).concat(5) });
    const { db, root, api, origin, addBooking, general } = f;
    const daily = require('../../services/chatCards/daily');
    const { addCalendarDays, kyivClock } = require('../../services/dashboardPeople');
    const { kyivWallTimeToUtc } = require('../../services/taskScheduling');
    const { companyDay, loadCompanyWorkingHours } = require('../../services/companyWorkingHours');
    const people = Object.fromEntries(ROLES.map((role, index) => [role, f.actors[index]]));
    const foreigner = f.actors[5];
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });
    await db.query('UPDATE business_memberships SET business_id = $2 WHERE user_id = $1', [foreigner.id, f.dar.id]);

    const addChat = async (name, members, extra = {}) => {
        const { rows: [chat] } = await db.query(`INSERT INTO chat_channels (slug, name, is_default, type, linked_booking_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [`daily-${name}-${f.suffix}`, 'Synthetic ' + name, extra.isDefault || false, extra.type || 'general', extra.booking || null]);
        for (const person of members) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [chat.id, person.id]);
        return chat.id;
    };
    // The foreign account stands in the member list on purpose: the membership alone opens nothing.
    const leaders = await addChat('leaders', [root, people.manager, people.admin, people.waiter, foreigner]);
    const other = await addChat('other', [root]);

    // The job of the running app looks at the real clock and the rules are switched on after it, so only these calls send.
    const { today } = kyivClock();
    const day = addCalendarDays(today, 2);
    const at = (minutes, date = day) => kyivWallTimeToUtc(date, minutes);
    const run = now => daily.checkDailyCards({ pool: db, now });
    const cards = async kind => (await db.query('SELECT *, day::text AS day FROM chat_daily_cards WHERE kind = $1 ORDER BY id', [kind])).rows;
    const messages = async channelId => (await db.query("SELECT * FROM chat_messages WHERE channel_id = $1 AND metadata ? 'dailyCard' ORDER BY id", [channelId])).rows;
    const view = async (person, id, context) => (await api(person, 'GET', `/api/chat-daily/cards?ids=${id}`, undefined, context)).data?.cards?.[0];
    const rulesOf = async (person, channelId) => api(person, 'GET', `/api/chat-daily/channel/${channelId}/rules`);
    const rule = (code, active, channelId = leaders, person = root) => api(person, 'PATCH', `/api/chat-daily/channel/${channelId}/rules/${code}`, { active });
    const addTask = async (title, values = {}) => {
        const row = { title, date: today, status: 'todo', owner_user_id: people.waiter.id, assigned_to: people.waiter.username, visibility: 'team', business_context: 'event_genix', created_by: 'synthetic', ...values };
        const keys = Object.keys(row);
        return (await db.query(`INSERT INTO tasks (${keys.join(', ')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING id`, Object.values(row))).rows[0].id;
    };
    const titles = list => list.items.map(item => item.title);

    await t.test('both cards are off after the migration and nothing is sent', async () => {
        const { data } = await rulesOf(root, leaders);
        assert.deepEqual(data.rules, [{ code: SUMMARY, active: false, elsewhere: false }, { code: HANDOVER, active: false, elsewhere: false }]);
        assert.equal(await run(at(9 * 60 + 5)), 0);
        assert.deepEqual(await cards('morning_summary'), []);
    });

    await t.test('only a reader with the right to settings switches, and only in a chat of the team', async () => {
        assert.equal((await rulesOf(people.waiter, leaders)).status, 403);
        assert.equal((await rule(SUMMARY, true, leaders, people.waiter)).status, 403);
        const booking = await addBooking();
        for (const id of [general.id, await addChat('open', [root], { isDefault: true }), await addChat('event', [root], { type: 'booking', booking }), await addChat('closed', [people.manager])]) {
            assert.deepEqual((await rulesOf(root, id)).data.rules, []);
            assert.equal((await rule(SUMMARY, true, id)).status, 400);
        }
        assert.equal((await rule('chat_card_booking_changed', true)).status, 400);
        assert.equal((await rule(SUMMARY, 'yes')).status, 400);
        assert.equal((await db.query("SELECT 1 FROM rule_definitions WHERE code LIKE 'chat_daily_%' AND is_active")).rows.length, 0);
    });

    await t.test('switched on after the hour of today, it starts with the next one', async () => {
        assert.equal((await rule(SUMMARY, true)).status, 200);
        await db.query("UPDATE rule_definitions SET updated_at = $2::timestamptz WHERE code = $1", [SUMMARY, at(10 * 60)]);
        assert.equal(await run(at(11 * 60)), 0);
        await db.query("UPDATE rule_definitions SET updated_at = NOW() WHERE code = $1", [SUMMARY]);
    });

    await t.test('a quiet day still gets its summary, once, whatever is started again', async () => {
        assert.equal(await run(at(8 * 60 + 59)), 0, 'not before nine');
        const sent = await Promise.all([run(at(9 * 60)), run(at(9 * 60)), run(at(9 * 60 + 1))]);
        assert.equal(sent.reduce((sum, count) => sum + count, 0), 1);
        await run(at(12 * 60));
        const [message, ...rest] = await messages(leaders);
        assert.deepEqual(rest, []);
        assert.equal(message.content, 'Ранковий підсумок');
        const [card] = await cards('morning_summary');
        assert.deepEqual(message.metadata, { dailyCard: { id: Number(card.id), kind: 'morning_summary' } });
        const seen = await view(root, card.id);
        assert.deepEqual([seen.events, seen.repairs, seen.tasks], [0, { total: 0, hidden: false, items: [] }, { total: 0, hidden: false, items: [] }]);
        const listed = (await api(root, 'GET', `/api/chat/channels/${leaders}/messages`)).data;
        assert.equal((listed.messages || listed).find(item => item.id === message.id).displayName, 'CRM');
    });

    await t.test('moving the switch does not send the same day twice', async () => {
        assert.equal((await rule(SUMMARY, true, other)).status, 200);
        assert.equal((await rulesOf(root, leaders)).data.rules[0].elsewhere, true);
        assert.equal((await rule(SUMMARY, false, leaders)).status, 200, 'switching off here does not touch the other chat');
        assert.equal((await rulesOf(root, other)).data.rules[0].active, true);
        assert.equal(await run(at(13 * 60)), 0);
        assert.deepEqual(await messages(other), []);
        assert.equal((await rule(SUMMARY, true)).status, 200);
    });

    const next = addCalendarDays(day, 1);
    await t.test('the summary tells about yesterday without sums, and each reader gets only their own', async () => {
        await addBooking({ date: day, room: 'Зал 1' });
        await addBooking({ date: day });
        const cancelled = await addBooking({ date: day });
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [cancelled]);
        await recordBreakage(f, { title: 'SYNTHETIC_REPAIR', owner: people.waiter, recordedAt: at(15 * 60) });
        // «ai» inside a word is not the mark of the assistant; the marks themselves still count.
        await addTask('SYNTHETIC_MAINTENANCE', { date: day, source_module: 'maintenance' });
        await addTask('SYNTHETIC_AI_DRAFT', { date: day, source_module: 'tasks_ai_draft_commit' });
        await addTask('SYNTHETIC_ATTENDANCE', { date: day, source_module: 'attendance_review' });
        await addTask('SYNTHETIC_HERMES', { date: day, source_type: 'hermes' });
        await addTask('SYNTHETIC_UNDONE', { date: day });
        await addTask('SYNTHETIC_OF_MANAGER', { date: day, owner_user_id: people.manager.id, assigned_to: people.manager.username });
        await addTask('SYNTHETIC_DONE', { date: day, status: 'done', workflow_state: 'done' });
        await addTask('SYNTHETIC_PRIVATE', { date: day, visibility: 'private', owner_user_id: root.id, assigned_to: root.username });
        await addTask('SYNTHETIC_FOREIGN', { date: day, business_context: 'dar' });
        await addTask('SYNTHETIC_ROUND_TEST', { date: day, source_type: 'location_round' });
        assert.equal(await run(at(9 * 60 + 2, next)), 1);
        const card = (await cards('morning_summary')).at(-1);
        assert.equal(card.day, next);
        const boss = await view(root, card.id);
        assert.equal(boss.about, day);
        assert.equal(boss.events, 2);
        assert.deepEqual(titles(boss.repairs), ['Поломка · SYNTHETIC_REPAIR']);
        assert.deepEqual(titles(boss.tasks).sort().filter(title => title !== 'SYNTHETIC_ROUND_TEST'), ['SYNTHETIC_MAINTENANCE', 'SYNTHETIC_OF_MANAGER', 'SYNTHETIC_UNDONE']);
        const waiter = await view(people.waiter, card.id);
        const own = JSON.stringify(waiter);
        assert.ok(!own.includes('SYNTHETIC_OF_MANAGER') && !own.includes('SYNTHETIC_PRIVATE'), own);
        assert.equal(waiter.tasks === null || waiter.tasks.hidden, true, 'the card says that there is more');
        const manager = await view(people.manager, card.id);
        assert.deepEqual(manager.repairs.items, [{ title: 'Поломка · SYNTHETIC_REPAIR', state: 'open' }], 'everybody in the chat reads a breakage; the executor and the link need the right to the task');
        for (const person of [root, people.manager, people.admin, people.waiter]) {
            const said = JSON.stringify(await view(person, card.id));
            for (const secret of [SECRET.customer, SECRET.phone, SECRET.sum, SECRET.child, '12500', '₴', 'SYNTHETIC_PRIVATE', 'SYNTHETIC_FOREIGN', 'SYNTHETIC_DONE']) assert.ok(!said.includes(secret), `${person.role}: ${secret}`);
        }
        assert.doesNotMatch(JSON.stringify(card.items), /SYNTHETIC/, 'the row keeps only numbers');
    });

    await t.test('a person outside the chat and another company get nothing', async () => {
        const card = (await cards('morning_summary')).at(-1);
        for (const person of [people.hr, people.director, foreigner]) assert.equal(await view(person, card.id), undefined, person.role);
        assert.equal(await view(foreigner, card.id, 'dar'), undefined);
        assert.equal(await view(root, card.id, 'dar'), undefined, 'the active company is another one');
        await db.query('UPDATE chat_channels SET is_archived = true WHERE id = $1', [leaders]);
        assert.equal(await view(people.manager, card.id), undefined);
        await db.query('UPDATE chat_channels SET is_archived = false WHERE id = $1', [leaders]);
    });

    let shift;
    const closing = async date => companyDay(await loadCompanyWorkingHours(db), date).closesAt.getTime();
    await t.test('the handover comes half an hour before closing with what is left', async () => {
        assert.equal((await rule(HANDOVER, true)).status, 200);
        await addBooking({ date: addCalendarDays(next, 1), time: '11:00', room: 'Зал 2' });
        await addBooking({ date: addCalendarDays(next, 2), time: '11:00', room: 'Зал 9' });
        await addBooking({ date: next, time: '10:00', room: 'Зал 8' });
        const due = await closing(next) - 30 * 60_000;
        await run(new Date(due - 60_000));
        assert.deepEqual(await cards('shift_handover'), []);
        await Promise.all([run(new Date(due)), run(new Date(due))]);
        shift = (await cards('shift_handover'))[0];
        assert.equal((await messages(leaders)).filter(item => item.metadata.dailyCard.kind === 'shift_handover').length, 1);
        const seen = await view(root, shift.id);
        assert.deepEqual(titles(seen.repairs), ['Поломка · SYNTHETIC_REPAIR']);
        assert.ok(titles(seen.tasks).includes('SYNTHETIC_UNDONE'));
        assert.equal(seen.events.total, 1);
        assert.equal(seen.events.items[0].room, 'Зал 2');
        assert.ok(seen.canHandOver && !seen.canAccept);
        await db.query("UPDATE tasks SET status = 'done', workflow_state = 'done' WHERE title = 'Поломка · SYNTHETIC_REPAIR'");
        assert.equal((await view(root, shift.id)).repairs.items[0].state, 'done', 'the card is alive');
    });

    const press = (person, path, body) => api(person, 'POST', `/api/chat-daily/cards/${shift.id}/${path}`, body);
    await t.test('«Передав» and «Прийняв» count once, from two people of this chat', async () => {
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const events = [];
        socket.on('message', data => events.push(JSON.parse(String(data))));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: people.manager.token }));
        await until(() => events.some(event => event.type === 'auth:success'), 'socket');
        socket.send(JSON.stringify({ type: 'CHAT_JOIN', channelId: leaders }));
        await until(() => events.some(event => event.type === 'chat:joined'), 'the open chat');

        assert.equal((await press(people.hr, 'hand-over', { note: 'x' })).status, 404);
        assert.equal((await press(foreigner, 'hand-over', { note: 'x' })).status >= 403, true);
        assert.equal((await press(people.admin, 'accept')).status, 409, 'nothing to accept yet');
        assert.equal((await press(people.admin, 'hand-over', { note: 'x'.repeat(1001) })).status, 400);
        assert.equal((await press(people.admin, 'hand-over', { note: { a: 1 } })).status, 400);
        const both = await Promise.all([press(people.admin, 'hand-over', { note: ' SYNTHETIC_NOTE ' }), press(people.waiter, 'hand-over', { note: 'SYNTHETIC_LATE' })]);
        assert.deepEqual(both.map(item => item.status).sort(), [200, 409]);
        const [row] = await cards('shift_handover');
        const first = Number(row.handed_by_user_id) === people.admin.id ? people.admin : people.waiter;
        assert.equal((await press(first, 'accept')).status, 409, 'nobody takes over from themselves');
        const accepted = await press(people.manager, 'accept');
        assert.equal(accepted.status, 200);
        assert.ok(accepted.data.card.acceptedBy && accepted.data.card.note.startsWith('SYNTHETIC_'));
        assert.equal((await press(root, 'accept')).status, 409);
        const live = await until(() => events.find(event => event.type === 'chat:card-changed'), 'live card');
        assert.deepEqual(live.payload, { channelId: leaders, dailyCardId: Number(shift.id) });
    });

    await t.test('the operations center shows the note to the readers of the chat only', async () => {
        const notes = async (person, context = 'event_genix') => (await api(person, 'GET', '/api/center/operations/today?businessContext=' + context, undefined, context)).data?.handoverNotes;
        assert.match(JSON.stringify(await notes(root)), /SYNTHETIC_/);
        assert.doesNotMatch(JSON.stringify(await notes(people.director) || []), /SYNTHETIC_/);
        assert.doesNotMatch(JSON.stringify(await notes(root, 'dar') || []), /SYNTHETIC_/);
    });

    await t.test('switched off, nothing more comes; a card nobody handed over closes with the next one', async () => {
        const later = addCalendarDays(next, 1);
        assert.equal(await run(new Date(await closing(later) - 10 * 60_000)), 2);
        shift = (await cards('shift_handover')).at(-1);
        assert.equal((await view(people.waiter, shift.id)).canHandOver, true);
        for (const code of [SUMMARY, HANDOVER]) assert.equal((await rule(code, false)).status, 200);
        const last = addCalendarDays(later, 1);
        const evening = new Date(await closing(last) - 10 * 60_000);
        assert.equal(await run(evening), 0);
        assert.equal((await messages(leaders)).length, 5, 'three summaries and two handovers');
        assert.equal((await rule(HANDOVER, true)).status, 200);
        assert.equal(await run(evening), 1);
        const old = await view(people.waiter, shift.id);
        assert.deepEqual([old.state, old.canHandOver], ['past', false]);
        assert.equal((await press(people.waiter, 'hand-over', { note: 'late' })).status, 409);
    });
});
