'use strict';

// Personal «CRM» conversation against the running app and real PostgreSQL. Spec: docs/specs/crm-personal-chat.md
// Who sees what: docs/access-decisions/ACCESS-2026-12-29-crm-personal-chat.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createEventCardFixture, SECRET, pause, until } = require('../helpers/chat-event-cards-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const ROLES = ['hr', 'animator', 'waiter', 'manager', 'cook', 'admin', 'security'];
const MINUTE = 60_000;

test('personal messages from the CRM', { skip: !enabled }, async t => {
    const f = await createEventCardFixture([...ROLES, 'waiter', 'waiter', 'manager'], { offDuty: ROLES.map((_, index) => index).concat(7, 8, 9) });
    const { db, root, api, origin, addBooking } = f;
    const personal = require('../../services/chatCards/personal');
    const { kyivClock } = require('../../services/dashboardPeople');
    const people = Object.fromEntries(ROLES.map((role, index) => [role, f.actors[index]]));
    const [dismissed, foreigner, secondManager] = f.actors.slice(ROLES.length);
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });
    await db.query('UPDATE users SET is_active = false WHERE id = $1', [dismissed.id]);
    await db.query('UPDATE business_memberships SET business_id = $2 WHERE user_id = $1', [foreigner.id, f.dar.id]);

    const run = now => personal.checkPersonalCards({ pool: db, now });
    const crmChat = async person => (await db.query("SELECT * FROM chat_channels WHERE type = 'crm' AND linked_entity_id = $1", [person.id])).rows;
    const cardsOf = async (person, kind) => (await db.query('SELECT * FROM chat_personal_cards WHERE user_id = $1 AND kind = $2 ORDER BY id', [person.id, kind])).rows;
    const messagesOf = async person => (await db.query(
        `SELECT cm.* FROM chat_messages cm JOIN chat_channels c ON c.id = cm.channel_id WHERE c.type = 'crm' AND c.linked_entity_id = $1 ORDER BY cm.id`, [person.id])).rows;
    const view = async (person, id) => (await api(person, 'GET', `/api/chat-personal/cards?ids=${id}`)).data.cards[0];
    const acknowledge = (person, id) => api(person, 'POST', `/api/chat-personal/cards/${id}/acknowledge`);
    const publish = async (body, person = people.hr) => (await api(person, 'POST', '/api/team-announcements', { title: 'SYNTHETIC_TITLE', body: 'SYNTHETIC_BODY', ...body })).data.announcement;
    const delivered = (person, count = 1) => until(async () => (await cardsOf(person, 'announcement')).filter(card => card.delivered_at).length >= count, 'announcement of ' + person.role);
    const managed = async id => (await api(people.hr, 'GET', '/api/team-announcements?manage=1')).data.items.find(item => item.id === id);
    const archiveAll = () => db.query('UPDATE team_announcements SET archived_at = NOW() WHERE archived_at IS NULL');
    const rule = async (code, active) => assert.equal((await api(root, 'PATCH', '/api/chat-cards/rules/' + code, { active })).status, 200);
    const noSecrets = value => {
        const text = JSON.stringify(value);
        for (const secret of [SECRET.customer, SECRET.phone, SECRET.sum, '12500', '7777', SECRET.child]) assert.ok(!text.includes(secret), 'leaks ' + secret);
    };

    await t.test('both automatic messages are off after the migration', async () => {
        const { data } = await api(root, 'GET', '/api/chat-cards/rules');
        assert.deepEqual(data.rules.filter(item => item.code.startsWith('chat_personal_')),
            [{ code: 'chat_personal_shift_start', active: false }, { code: 'chat_personal_deposit', active: false },
                { code: 'chat_personal_schedule_wishes', active: false }]);
        assert.equal((await api(people.hr, 'PATCH', '/api/chat-cards/rules/chat_personal_deposit', { active: true })).status, 403);
    });

    let first;
    let chat;
    await t.test('an announcement comes to each reader alone, in their own conversation', async () => {
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const events = [];
        socket.on('message', data => events.push(JSON.parse(String(data))));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: people.waiter.token }));
        await until(() => events.some(event => event.type === 'auth:success'), 'socket');

        first = await publish({ audienceRoles: ['waiter', 'animator', 'hr'] });
        await delivered(people.waiter);
        await delivered(people.animator);
        await Promise.all([run(), run(), run()]);
        for (const person of [people.waiter, people.animator]) {
            assert.equal((await cardsOf(person, 'announcement')).length, 1);
            assert.equal((await messagesOf(person)).length, 1, 'repeated runs send nothing more');
        }
        for (const person of [people.hr, people.cook, dismissed, foreigner]) assert.deepEqual(await cardsOf(person, 'announcement'), [], person.role);

        [chat] = await crmChat(people.waiter);
        const [message] = await messagesOf(people.waiter);
        const [card] = await cardsOf(people.waiter, 'announcement');
        assert.equal(message.content, 'Нове оголошення');
        assert.deepEqual(message.metadata, { personalCard: { id: Number(card.id), kind: 'announcement' } });
        const live = await until(() => events.find(event => JSON.stringify(event).includes('personalCard')), 'live message');
        assert.ok(!JSON.stringify([message, live]).includes('SYNTHETIC'), 'the text is only in the card');

        const row = (await api(people.waiter, 'GET', '/api/chat/channels')).data.find(item => item.type === 'crm');
        assert.equal(row.name, 'CRM');
        assert.equal(row.unreadCount, 1);
        assert.equal(row.canManage, false);
        assert.equal((await api(people.waiter, 'GET', `/api/chat/channels/${chat.id}/messages`)).data[0].displayName, 'CRM');
        const shown = await view(people.waiter, card.id);
        assert.equal(shown.title, 'SYNTHETIC_TITLE');
        assert.equal(shown.body, 'SYNTHETIC_BODY');
        assert.equal(shown.canAcknowledge, true);
    });

    await t.test('an attempt repeated after a lost answer returns the same announcement', async () => {
        const count = async title => Number((await db.query('SELECT COUNT(*) FROM team_announcements WHERE title = $1', [title])).rows[0].count);
        const body = { title: 'SYNTHETIC_ONCE', body: 'x', audienceRoles: ['cook'], requestKey: 'announcement-attempt-1' };
        const send = (person, extra = {}) => api(person, 'POST', '/api/team-announcements', { ...body, ...extra });
        const answers = await Promise.all([send(people.hr), send(people.hr), send(people.hr)]);
        const [{ data: { announcement } }] = answers;
        assert.deepEqual(answers.map(item => item.data.announcement.id), [announcement.id, announcement.id, announcement.id]);
        assert.deepEqual(answers.map(item => item.status).sort(), [200, 200, 201]);
        await delivered(people.cook);
        assert.equal((await send(people.hr)).data.announcement.id, announcement.id);
        await run();
        assert.equal(await count('SYNTHETIC_ONCE'), 1);
        assert.equal((await messagesOf(people.cook)).length, 1);
        // A key belongs to its author, and a new attempt is a new announcement.
        assert.notEqual((await send(root)).data.announcement.id, announcement.id);
        assert.equal((await send(people.hr, { requestKey: 'announcement-attempt-2' })).status, 201);
        assert.equal(await count('SYNTHETIC_ONCE'), 3);
        assert.equal((await send(people.hr, { requestKey: 'bad key' })).status, 400);
        await db.query("UPDATE team_announcements SET archived_at = NOW() WHERE title = 'SYNTHETIC_ONCE'");
        await db.query("DELETE FROM chat_personal_cards WHERE user_id = $1", [people.cook.id]);
        await db.query('DELETE FROM chat_messages WHERE channel_id = $1', [(await crmChat(people.cook))[0].id]);
    });

    await t.test('nobody else opens the conversation or the card, chat managers included', async () => {
        const [card] = await cardsOf(people.waiter, 'announcement');
        // Even a membership row written by mistake opens nothing.
        await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [chat.id, people.admin.id]);
        for (const person of [root, people.admin, people.animator, people.hr]) {
            assert.equal((await api(person, 'GET', `/api/chat/channels/${chat.id}/messages`)).status, 403, person.role);
            assert.equal((await api(person, 'POST', `/api/chat/channels/${chat.id}/join`)).status, 403, person.role);
            assert.ok(!(await api(person, 'GET', '/api/chat/channels')).data.some(item => Number(item.id) === chat.id), person.role);
            assert.equal(await view(person, card.id), undefined, person.role);
            assert.equal((await acknowledge(person, card.id)).status, 404, person.role);
            const found = JSON.stringify((await api(person, 'GET', '/api/chat/search?q=' + encodeURIComponent('оголошення'))).data);
            assert.ok(!found.includes(`"channelId":${chat.id},`), person.role);
        }
        await db.query('DELETE FROM chat_channel_members WHERE channel_id = $1 AND user_id = $2', [chat.id, people.admin.id]);
        assert.equal((await api(foreigner, 'GET', `/api/chat-personal/cards?ids=${card.id}`)).status, 403);
        assert.ok([401, 403].includes((await api(dismissed, 'GET', `/api/chat-personal/cards?ids=${card.id}`)).status));
        assert.equal((await api(root, 'POST', `/api/chat/channels/${chat.id}/members`, { userId: people.admin.id })).status, 403);
    });

    await t.test('only the CRM writes there, whatever way of sending is tried', async () => {
        const [message] = await messagesOf(people.waiter);
        const base = `/api/chat/channels/${chat.id}`;
        // A person may send one message a second, so a hurried attempt waits.
        const send = async (path, body) => {
            for (;;) {
                const result = await api(people.waiter, 'POST', path, body);
                if (result.status !== 429) return result;
                await pause(400);
            }
        };
        const upload = async channelId => {
            const file = new FormData();
            file.append('file', new Blob(['x'], { type: 'text/plain' }), 'x.txt');
            const response = await fetch(`${origin}/api/chat/channels/${channelId}/upload`, { method: 'POST', headers: f.headers(people.waiter), body: file });
            return { status: response.status, data: await response.json() };
        };
        const own = (await upload(f.general.id)).data;
        const attempts = {
            message: [`${base}/messages`, { content: 'x' }],
            thread: [`/api/chat/messages/${message.id}/thread`, { content: 'x' }],
            ephemeral: [`${base}/ephemeral`, { content: 'x', expiresInMinutes: 5 }],
            schedule: [`${base}/schedule`, { content: 'x', scheduledAt: new Date(Date.now() + 60 * MINUTE).toISOString() }],
            poll: [`${base}/poll`, { question: 'x', options: ['a', 'b'] }],
            forward: [`/api/chat/messages/${own.id}/forward`, { channelId: chat.id }]
        };
        for (const [name, [path, body]] of Object.entries(attempts)) {
            const result = await send(path, body);
            assert.deepEqual([result.status, result.data?.code], [403, 'chat_read_only'], name + ': ' + JSON.stringify(result.data));
        }
        const refused = await upload(chat.id);
        assert.deepEqual([refused.status, refused.data.code], [403, 'chat_read_only']);
        assert.equal((await api(people.waiter, 'DELETE', `${base}/members/${people.waiter.id}`)).status, 403, 'nobody leaves');
        assert.equal((await messagesOf(people.waiter)).length, 1);
        assert.equal((await send(`/api/chat/channels/${f.general.id}/messages`,
            { content: 'forged', metadata: { personalCard: { id: 1, kind: 'deposit' } } })).data.metadata, null, 'a client cannot make a card');
    });

    await t.test('«Ознайомився», the author sees who has not, and the reminder goes only to them', async () => {
        const [card] = await cardsOf(people.waiter, 'announcement');
        const pressed = await acknowledge(people.waiter, card.id);
        assert.equal(pressed.status, 200);
        assert.ok(pressed.data.card.acknowledgedAt);
        assert.equal((await acknowledge(people.waiter, card.id)).data.card.acknowledgedAt, pressed.data.card.acknowledgedAt, 'a repeated press keeps the time');

        const progress = (await managed(first.id)).personal;
        assert.equal(progress.total, 2);
        assert.equal(progress.acknowledged, 1);
        assert.deepEqual(progress.waiting, ['Synthetic work animator']);
        const reader = (await api(people.waiter, 'GET', '/api/team-announcements?manage=1')).data;
        assert.ok(!JSON.stringify(reader).includes('"waiting"'), 'names are for publishers');

        const remind = () => api(people.hr, 'POST', `/api/team-announcements/${first.id}/remind`);
        assert.equal((await remind()).status, 409, 'not right after the message');
        assert.equal((await api(people.waiter, 'POST', `/api/team-announcements/${first.id}/remind`)).status, 403);
        await db.query("UPDATE chat_personal_cards SET delivered_at = NOW() - interval '11 minutes'");
        assert.deepEqual((await Promise.all([remind(), remind()])).map(item => item.status).sort(), [200, 409], 'a double press reminds once');
        assert.deepEqual((await messagesOf(people.animator)).map(item => item.content), ['Нове оголошення', 'Нагадування: оголошення чекає на тебе']);
        assert.equal((await messagesOf(people.waiter)).length, 1);

        await db.query('UPDATE business_memberships SET is_active = false WHERE user_id = $1', [people.animator.id]);
        await db.query("UPDATE chat_personal_cards SET delivered_at = NOW() - interval '1 hour', reminded_at = NOW() - interval '1 hour' WHERE user_id = $1", [people.animator.id]);
        assert.equal((await remind()).status, 409, 'who has left is not reminded');
        assert.deepEqual((await managed(first.id)).personal.waiting, []);
        await db.query('UPDATE business_memberships SET is_active = true WHERE user_id = $1', [people.animator.id]);
    });

    await t.test('scheduled, archived and older announcements', async () => {
        const later = await publish({ title: 'SYNTHETIC_LATER', audienceRoles: ['cook'], startsAt: new Date(Date.now() + 60 * MINUTE).toISOString() });
        await run();
        assert.deepEqual(await cardsOf(people.cook, 'announcement'), []);
        await db.query("UPDATE team_announcements SET starts_at = NOW() - interval '1 second' WHERE id = $1", [later.id]);
        await run();
        assert.equal((await cardsOf(people.cook, 'announcement')).length, 1);

        assert.equal((await api(people.hr, 'POST', `/api/team-announcements/${later.id}/archive`)).status, 200);
        const [card] = await cardsOf(people.cook, 'announcement');
        assert.deepEqual(await view(people.cook, card.id), { id: Number(card.id), kind: 'announcement', state: 'withdrawn' }, 'its words are gone');
        assert.equal((await acknowledge(people.cook, card.id)).status, 409);

        // Published by the previous version: nobody is written to until somebody asks, and it is not lost.
        await archiveAll();
        const { rows: [old] } = await db.query(`INSERT INTO team_announcements (business_context, title, body, audience_roles, created_by)
            VALUES ('event_genix', 'SYNTHETIC_OLD', '', '{security}', $1) RETURNING id`, [root.id]);
        await run();
        assert.deepEqual(await cardsOf(people.security, 'announcement'), []);
        assert.deepEqual(await crmChat(people.security), []);
        const list = (await api(people.security, 'GET', '/api/chat/channels')).data;
        assert.ok(list.some(item => item.type === 'crm'), 'the conversation is there to read the old one');
        assert.deepEqual((await api(people.security, 'GET', '/api/team-announcements')).data.items.map(item => item.title), ['SYNTHETIC_OLD']);
        assert.equal((await api(people.security, 'POST', `/api/team-announcements/${old.id}/send`)).status, 403);
        assert.equal((await api(people.hr, 'POST', `/api/team-announcements/${old.id}/send`)).status, 200);
        assert.equal((await api(people.hr, 'POST', `/api/team-announcements/${old.id}/send`)).status, 409, 'once');
        await delivered(people.security);
        assert.equal((await messagesOf(people.security)).length, 1);
        assert.equal((await api(root, 'POST', '/api/team-announcements', { title: 'x' }, 'dar')).status >= 400, true, 'no chat, no announcement');
    });

    await t.test('an interrupted message is sent later and once; a person who has left does not get it', async () => {
        const post = await db.query(`INSERT INTO team_announcements (business_context, title, audience_roles, created_by, personal_requested_at)
            VALUES ('event_genix', 'SYNTHETIC_RETRY', '{admin}', $1, NOW()) RETURNING id`, [root.id]);
        await personal.collectCards(db, 'announcement');
        await assert.doesNotReject(personal.deliverWaiting(db, { sendBotMessage: async () => { throw new Error('synthetic'); } }));
        assert.equal((await messagesOf(people.admin)).length, 0);
        await db.query('UPDATE users SET is_active = false WHERE id = $1', [people.admin.id]);
        await run();
        assert.equal((await messagesOf(people.admin)).length, 0);
        await db.query('UPDATE users SET is_active = true WHERE id = $1', [people.admin.id]);
        await Promise.all([run(), run()]);
        assert.equal((await messagesOf(people.admin)).length, 1);
        assert.ok(post.rows[0].id);
    });

    // Every time of one scenario is counted from one moment: the minute, or the day, may change while the test runs.
    const clock = (moment, offset) => kyivClock(new Date(moment.getTime() + offset * MINUTE));
    const hhmm = (moment, offset) => clock(moment, offset).nowTime.slice(0, 5);
    const plan = async (moment, person, from, to, status = 'working') => {
        await db.query('DELETE FROM staff_schedule WHERE staff_id = $1', [person.staffId]);
        await db.query('INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status) VALUES ($1, $2, $3, $4, $5)',
            [person.staffId, clock(moment, from).today, hhmm(moment, from), hhmm(moment, to), status]);
    };

    await t.test('start of the shift: once, at the arrival or the planned start', async () => {
        const started = new Date();
        await plan(started, people.animator, -10, 240);
        await plan(started, people.waiter, 90, 400);
        await plan(started, people.cook, -200, 240);
        await plan(started, people.security, -10, 240, 'vacation');
        await plan(started, dismissed, -10, 240);
        await plan(started, foreigner, -10, 240);
        await run();
        for (const person of f.actors) assert.deepEqual(await cardsOf(person, 'shift_start'), [], 'switched off');

        await rule('chat_personal_shift_start', true);
        const date = clock(started, -10).today;
        const bookingId = await addBooking({ date, time: '14:00', line: String(people.animator.staffId) });
        await addBooking({ date, time: '16:00', line: 'nobody', program: 'SYNTHETIC_FOREIGN_EVENT' });
        for (const [title, day, owner] of [['SYNTHETIC_TASK', date, people.animator], ['SYNTHETIC_OLD_TASK', '2026-01-10', people.animator], ['SYNTHETIC_OTHER_TASK', date, people.waiter]]) {
            await db.query(`INSERT INTO tasks (title, date, status, owner_user_id, assigned_to, business_context, created_by) VALUES ($1, $2, 'todo', $3, $4, 'event_genix', 'synthetic')`,
                [title, day, owner.id, owner.username]);
        }
        await Promise.all([run(), run()]);
        const cards = await cardsOf(people.animator, 'shift_start');
        assert.equal(cards.length, 1);
        assert.equal(cards[0].subject_key, date);
        for (const person of [people.waiter, people.cook, people.security, dismissed, foreigner]) assert.deepEqual(await cardsOf(person, 'shift_start'), [], person.role);

        const card = await view(people.animator, cards[0].id);
        assert.equal(card.state, 'open');
        assert.equal(card.until, hhmm(started, 240));
        assert.equal(card.events.length, 1);
        assert.equal(card.events[0].program, SECRET.program);
        assert.ok(!card.events[0].url || card.events[0].url.includes(bookingId));
        assert.deepEqual(card.tasks.items.map(item => item.title).sort(), ['SYNTHETIC_OLD_TASK', 'SYNTHETIC_TASK']);
        assert.equal(card.tasks.items[0].overdue, true, 'overdue first');
        assert.ok(card.scheduleUrl && card.tasks.items[0].url);
        noSecrets(card);

        // An early arrival sends it before the plan; the planned start later adds nothing. Seen from the noon of tomorrow:
        // near midnight the two plans would be shifts of different days, and the app itself is not looking at tomorrow yet.
        const { rows: [{ noon }] } = await db.query("SELECT ($1::date + 1 + time '12:00') AT TIME ZONE 'Europe/Kyiv' AS noon", [clock(started, 0).today]);
        await plan(noon, people.waiter, 90, 400);
        await run(noon);
        assert.deepEqual(await cardsOf(people.waiter, 'shift_start'), [], 'neither arrived nor planned yet');
        await db.query(`INSERT INTO hr_time_records (staff_id, record_date, clock_in, business_context) VALUES ($1, $2, $3, 'event_genix')`,
            [people.waiter.staffId, clock(noon, 90).today, noon]);
        await run(noon);
        assert.equal((await cardsOf(people.waiter, 'shift_start')).length, 1);
        await plan(noon, people.waiter, -5, 300);
        await run(noon);
        assert.equal((await cardsOf(people.waiter, 'shift_start')).length, 1);
        await rule('chat_personal_shift_start', false);
    });

    const addDeposit = async (bookingId, values = {}) => (await db.query(
        `INSERT INTO banquet_deposits (business_context, primary_booking_id, lead_id, manager_reported_by, amount, paid_amount, payment_method, status, accounting_status, client_name_snapshot)
         VALUES ($1, $2, $3, $4, 7777, 7777, 'cash', 'manager_reported', 'Не перевірено', $5) RETURNING id`,
        [values.context || 'event_genix', bookingId, values.leadId || null, values.reportedBy || null, SECRET.customer])).rows[0].id;
    const confirm = id => require('../../services/banquetDeposits').verifyDepositAccounting({ depositId: id, businessContext: 'event_genix',
        accountingStatus: 'Підтверджено', paidAmount: 7777, paymentMethod: 'cash', verifiedBy: root.id });
    const depositCards = async id => (await db.query("SELECT * FROM chat_personal_cards WHERE kind = 'deposit' AND subject_key = $1", [String(id)])).rows;

    await t.test('deposit: the manager of the event is told once, without a sum', async () => {
        const authorOf = (id, person) => db.query('UPDATE bookings SET created_by = $2 WHERE id = $1', [id, person.username]);
        const booking = await addBooking();
        await authorOf(booking, secondManager);
        const { rows: [lead] } = await db.query(`INSERT INTO leads (client_name, phone, assigned_to, booking_id, business_context) VALUES ($1, $2, $3, $4, 'event_genix') RETURNING id`,
            [SECRET.customer, SECRET.phone, people.manager.id, booking]);
        const before = await addDeposit(booking, { leadId: lead.id });
        await confirm(before);
        await run();
        assert.deepEqual(await depositCards(before), [], 'switched off');
        await rule('chat_personal_deposit', true);
        await run();
        assert.deepEqual(await depositCards(before), [], 'money from before the switch-on is not told');

        const deposit = await addDeposit(booking, { leadId: lead.id });
        await run();
        assert.deepEqual(await depositCards(deposit), [], 'reported is not confirmed');
        await confirm(deposit);
        await Promise.all([run(), run(), run()]);
        await confirm(deposit);
        await db.query("UPDATE leads SET assigned_to = $2 WHERE id = $1", [lead.id, secondManager.id]);
        await run();
        const cards = await depositCards(deposit);
        assert.deepEqual(cards.map(card => card.user_id), [people.manager.id], 'one person, also after a new manager and a second confirmation');
        const messages = await messagesOf(people.manager);
        assert.equal(messages.length, 1);
        const card = await view(people.manager, cards[0].id);
        assert.equal(card.state, 'open');
        assert.ok(card.url.includes(booking));
        noSecrets([messages, card]);
        assert.ok(!/amount|paid|sum|method/i.test(Object.keys(card).join()), 'no money field');
        const queue = (await db.query("SELECT payload::text FROM event_queue WHERE event_type ILIKE '%deposit%' OR payload::text ILIKE '%personal%'")).rows;
        assert.deepEqual(queue, [], 'the event queue knows nothing');

        // Without a manager: the author of the booking. A manager who has left does not count.
        const orphan = await addBooking();
        await authorOf(orphan, secondManager);
        const second = await addDeposit(orphan);
        await confirm(second);
        const left = await addBooking();
        await authorOf(left, secondManager);
        await db.query('UPDATE leads SET booking_id = $2, assigned_to = $3 WHERE id = $1', [lead.id, left, dismissed.id]);
        const third = await addDeposit(left);
        await confirm(third);
        // Nobody who may read the booking: nobody is told.
        const silent = await addBooking();
        await authorOf(silent, foreigner);
        const fourth = await addDeposit(silent, { reportedBy: people.cook.id });
        await confirm(fourth);
        const cancelled = await addBooking();
        await authorOf(cancelled, secondManager);
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [cancelled]);
        const fifth = await addDeposit(cancelled);
        await confirm(fifth);
        await run();
        assert.deepEqual((await depositCards(second)).map(item => item.user_id), [secondManager.id]);
        assert.deepEqual((await depositCards(third)).map(item => item.user_id), [secondManager.id]);
        assert.deepEqual(await depositCards(fourth), []);
        assert.deepEqual(await depositCards(fifth), []);

        await db.query("UPDATE banquet_deposits SET accounting_status = 'Скасовано / повернено' WHERE id = $1", [deposit]);
        assert.equal((await view(people.manager, cards[0].id)).state, 'withdrawn');
        await rule('chat_personal_deposit', false);
    });

    await t.test('a channel somebody named like the personal one does not take its place', async () => {
        await db.query("INSERT INTO chat_channels (slug, name) VALUES ($1, 'Synthetic squatter')", [`crm-personal-${secondManager.id + 900000}`]);
        const { rows: [user] } = await db.query(`INSERT INTO users (id, username, password_hash, name, role) VALUES ($1, $2, 'x', 'Synthetic late', 'waiter') RETURNING id`,
            [secondManager.id + 900000, 'late.' + f.suffix]);
        const ids = await Promise.all([personal.ensurePersonalChannel(db, user.id), personal.ensurePersonalChannel(db, user.id)]);
        assert.equal(ids[0], ids[1]);
        assert.equal((await crmChat(user)).length, 1);
    });
});
