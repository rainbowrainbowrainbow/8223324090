'use strict';

// An event chat that archives itself and the question to the team, against the running app and real PostgreSQL.
// Spec: docs/specs/chat-event-finish.md. Who reads answers: docs/access-decisions/ACCESS-2026-12-29-event-feedback.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createEventCardFixture, pause, until } = require('../helpers/chat-event-cards-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const ROLES = ['waiter', 'animator', 'cook', 'manager', 'admin', 'art_director', 'security', 'reception', 'cleaning'];
const DAY = 86_400_000;
const ARCHIVE = 'chat_event_archive';
const FEEDBACK = 'chat_card_feedback';
const SECRET_LINE = 'SYNTHETIC_TROUBLE';
const kyiv = at => {
    const [date, time] = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' }).format(at).split(' ');
    return { date, time };
};
/** A booking that ended `ms` ago; bookings of the fixture last two hours. */
const endedAgo = ms => kyiv(new Date(Date.now() - ms - 2 * 3_600_000));

test('the chat of a past event and the question to the team', { skip: !enabled }, async t => {
    const f = await createEventCardFixture(ROLES);
    const { db, root, api, origin, general, addBooking, addEventChat, rule } = f;
    const { archivePastEventChats, countDueChannels } = require('../../services/eventChatArchive');
    const { askAboutEvents } = require('../../services/chatCards/eventFeedback');
    const people = Object.fromEntries(ROLES.map((role, index) => [role, f.actors[index]]));
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });
    const isArchived = async id => (await db.query('SELECT is_archived FROM chat_channels WHERE id = $1', [id])).rows[0].is_archived === true;
    const rulesNow = async () => Object.fromEntries((await api(root, 'GET', '/api/chat-cards/rules')).data.rules.map(item => [item.code, item]));
    const team = [root, people.manager, people.admin];
    const pastChat = async (ms, members = team) => {
        const bookingId = await addBooking(endedAgo(ms));
        return { bookingId, channelId: await addEventChat(bookingId, members) };
    };

    await t.test('off after the release: nothing is archived, and switching on needs the number seen first', async () => {
        const rules = await rulesNow();
        assert.equal(rules[ARCHIVE].active, false);
        assert.equal(rules[FEEDBACK].active, false);
        assert.equal(rules[FEEDBACK].backlog, undefined);
        const old = [await pastChat(8 * DAY), await pastChat(40 * DAY)];
        assert.deepEqual(await archivePastEventChats(db), []);
        assert.equal((await rulesNow())[ARCHIVE].backlog, 2);
        assert.equal(await countDueChannels(db), 2);
        for (const backlog of [undefined, 0, 1, '2', null]) {
            const refused = await api(root, 'PATCH', '/api/chat-cards/rules/' + ARCHIVE, { active: true, backlog });
            assert.equal(refused.status, 409, String(backlog));
            assert.equal(refused.data.rules.find(item => item.code === ARCHIVE).backlog, 2);
        }
        assert.equal((await rulesNow())[ARCHIVE].active, false);
        assert.equal((await api(people.waiter, 'PATCH', '/api/chat-cards/rules/' + ARCHIVE, { active: true, backlog: 2 })).status, 403);
        for (const { channelId } of old) assert.equal(await isArchived(channelId), false);
        await db.query('UPDATE chat_channels SET is_archived = true WHERE id = ANY($1::int[])', [old.map(item => item.channelId)]);
    });

    await t.test('7 days after the date the event has now: once, and one press returns it for good', async () => {
        const due = await pastChat(7 * DAY + 60_000);
        const early = await pastChat(7 * DAY - 10 * 60_000);
        const cancelled = await pastChat(9 * DAY);
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [cancelled.bookingId]);
        const moved = await pastChat(9 * DAY);
        await db.query("UPDATE bookings SET date = '2031-05-10' WHERE id = $1", [moved.bookingId]);
        const cancelledAhead = await pastChat(9 * DAY);
        await db.query("UPDATE bookings SET date = '2031-05-10', status = 'cancelled' WHERE id = $1", [cancelledAhead.bookingId]);
        const talking = await pastChat(9 * DAY);
        assert.equal((await api(people.manager, 'POST', `/api/chat/channels/${talking.channelId}/messages`, { content: 'SYNTHETIC_TALK' })).status, 201);
        const ordinary = (await db.query("INSERT INTO chat_channels (slug, name, type) VALUES ($1, 'Synthetic other', 'general') RETURNING id", ['other-' + f.suffix])).rows[0].id;
        const messages = (await db.query('SELECT COUNT(*)::int AS count FROM chat_messages')).rows[0].count;

        assert.equal((await rulesNow())[ARCHIVE].backlog, 2);
        assert.equal((await api(root, 'PATCH', '/api/chat-cards/rules/' + ARCHIVE, { active: true, backlog: 2 })).status, 200);
        await Promise.all([archivePastEventChats(db), archivePastEventChats(db)]);
        await until(async () => await isArchived(due.channelId) && await isArchived(cancelled.channelId), 'two chats in the archive');
        for (const [name, item] of Object.entries({ early, moved, cancelledAhead, talking })) assert.equal(await isArchived(item.channelId), false, name);
        assert.equal(await isArchived(ordinary), false);
        assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM chat_messages')).rows[0].count, messages, 'nothing is deleted and nothing is written');

        const listed = (await api(people.admin, 'GET', '/api/chat/archived-channels')).data.find(item => item.id === due.channelId);
        assert.deepEqual([listed.canRestore, listed.afterEvent], [true, true]);
        assert.ok(!(await api(people.manager, 'GET', '/api/chat/channels')).data.some(item => Number(item.id) === due.channelId));
        assert.equal((await api(people.manager, 'POST', `/api/chat/channels/${due.channelId}/restore`)).status, 403, 'the right to restore is the right to archive, chat.channels.manage');
        const restored = await api(people.admin, 'POST', `/api/chat/channels/${due.channelId}/restore`);
        assert.deepEqual([restored.status, restored.data.restored], [200, true]);
        await archivePastEventChats(db);
        assert.equal(await isArchived(due.channelId), false, 'a returned chat stays');
        await pause(520);
        assert.equal((await api(people.manager, 'POST', `/api/chat/channels/${due.channelId}/messages`, { content: 'SYNTHETIC_AGAIN' })).status, 201);
        await db.query("UPDATE chat_messages SET created_at = NOW() - interval '30 days' WHERE channel_id = ANY($1::int[])", [[due.channelId, talking.channelId]]);
        await archivePastEventChats(db);
        assert.equal(await isArchived(due.channelId), false, 'also when the new talk is over');
        await until(() => isArchived(talking.channelId), 'the talk is over: this chat was never hidden before');
    });

    await t.test('a chat archived by hand and returned: before the event it does not count, after the event it does', async () => {
        const before = await pastChat(8 * DAY);
        const after = await pastChat(8 * DAY + 60_000);
        await db.query(`INSERT INTO chat_event_archive_marks (channel_id, restored_at) VALUES ($1, NOW() - interval '20 days'), ($2, NOW() - interval '1 day')`, [before.channelId, after.channelId]);
        await archivePastEventChats(db);
        await until(() => isArchived(before.channelId), 'returned before the event');
        assert.equal(await isArchived(after.channelId), false);
        const byHand = await pastChat(3 * DAY);
        assert.equal((await api(people.admin, 'DELETE', '/api/chat/channels/' + byHand.channelId)).status, 200);
        const listed = (await api(people.admin, 'GET', '/api/chat/archived-channels')).data.find(item => item.id === byHand.channelId);
        assert.equal(listed.afterEvent, undefined);
        assert.equal((await api(people.admin, 'POST', `/api/chat/channels/${byHand.channelId}/restore`)).status, 200);
        await db.query('UPDATE bookings SET date = $2 WHERE id = $1', [byHand.bookingId, kyiv(new Date(Date.now() - 8 * DAY)).date]);
        await archivePastEventChats(db);
        assert.equal(await isArchived(byHand.channelId), false);
    });

    await t.test('the rule never cuts off a guest: a live link and a fresh guest talk both postpone the archive', async () => {
        const guestCall = async (guest, method, url, body) => {
            const response = await fetch(origin + url, { method, headers: { ...(guest ? { cookie: guest.cookie } : {}), 'content-type': 'application/json', 'x-guest-chat': '1' }, body: body && JSON.stringify(body) });
            return { status: response.status, data: await response.json().catch(() => null), cookie: response.headers.get('set-cookie')?.split(';')[0] };
        };
        const link = async (channelId, termDays) => {
            const reply = await api(root, 'POST', `/api/event-guest-chat/${channelId}/invites`, { termDays });
            assert.equal(reply.status, 201, JSON.stringify(reply.data));
            return reply.data;
        };
        const enter = async channelId => {
            const { token, invite } = await link(channelId, 30);
            const joined = await guestCall(null, 'POST', '/api/guest-chat/join', { token, name: 'Synthetic guest' });
            assert.equal(joined.status, 201);
            assert.equal((await api(root, 'POST', `/api/event-guest-chat/${channelId}/invites/${invite.id}/confirm`, {})).status, 200);
            return { cookie: joined.cookie, base: '/api/guest-chat/' + invite.id };
        };
        const write = guest => guestCall(guest, 'POST', guest.base + '/messages', { text: 'SYNTHETIC_GUEST_TALK' });
        const invitesOf = async id => (await db.query('SELECT revoked_at, revoke_reason FROM event_guest_invites WHERE channel_id = $1', [id])).rows;
        const aged = async (channelId, sql) => { await db.query(sql, [channelId]); await archivePastEventChats(db); };
        const expire = "UPDATE event_guest_invites SET created_at = NOW() - interval '9 days', expires_at = NOW() - interval '1 minute' WHERE channel_id = $1";

        // Set up while the rule is off, so the job of the app does not run in between.
        await rule(ARCHIVE, false);
        const talking = await pastChat(8 * DAY);
        const guest = await enter(talking.channelId);
        assert.equal((await write(guest)).status, 201);
        const quiet = await pastChat(8 * DAY);
        const quietGuest = await enter(quiet.channelId);
        const unused = await pastChat(8 * DAY);
        await link(unused.channelId, 7);
        const plain = await pastChat(8 * DAY);
        assert.equal((await rulesNow())[ARCHIVE].backlog, 1, 'the number does not promise chats that wait for a guest');
        assert.equal((await api(root, 'PATCH', '/api/chat-cards/rules/' + ARCHIVE, { active: true, backlog: 1 })).status, 200);
        await archivePastEventChats(db);
        await until(() => isArchived(plain.channelId), 'a chat without guests');
        for (const [name, item] of Object.entries({ talking, quiet, unused })) {
            assert.equal(await isArchived(item.channelId), false, name);
            assert.deepEqual(await invitesOf(item.channelId), [{ revoked_at: null, revoke_reason: null }], name);
        }
        assert.equal((await write(guest)).status, 201, 'the guest goes on writing');
        assert.equal((await guestCall(quietGuest, 'GET', quietGuest.base + '/messages')).status, 200, 'a silent guest may still read');

        // The term of the link is over: the fresh talk still counts for a day, exactly like a message of the team.
        await aged(talking.channelId, expire);
        assert.equal(await isArchived(talking.channelId), false, 'a guest talk of the last 24 hours');
        await aged(talking.channelId, "UPDATE event_guest_messages SET created_at = NOW() - interval '25 hours' WHERE channel_id = $1");
        await until(() => isArchived(talking.channelId), 'nothing is left to cut off');
        // A person ended the access: nothing to wait for.
        await aged(quiet.channelId, "UPDATE event_guest_invites SET revoked_at = NOW(), revoke_reason = 'manager' WHERE channel_id = $1");
        await until(() => isArchived(quiet.channelId), 'the link was taken back by a person');
        await aged(unused.channelId, expire);
        await until(() => isArchived(unused.channelId), 'an unused link is over');
    });

    await t.test('a link made while the job runs is never lost', async () => {
        const { createInvite } = require('../../services/eventGuestChat');
        await rule(ARCHIVE, false);
        const chats = [];
        for (let i = 0; i < 25; i += 1) chats.push((await pastChat(8 * DAY, [root])).channelId);
        await db.query('UPDATE rule_definitions SET is_active = true WHERE code = $1', [ARCHIVE]);
        const made = await Promise.all(chats.map((channelId, i) => pause(i % 5).then(() => createInvite(db, { channelId, termDays: 7, userId: root.id })))
            .concat(archivePastEventChats(db), archivePastEventChats(db)));
        for (const [i, channelId] of chats.entries()) {
            assert.equal(await isArchived(channelId), !made[i].invite, 'either the link or the archive');
            if (made[i].invite) assert.equal((await db.query('SELECT revoked_at FROM event_guest_invites WHERE channel_id = $1', [channelId])).rows[0].revoked_at, null);
        }
        await db.query('UPDATE chat_channels SET is_archived = true WHERE id = ANY($1::int[])', [chats]);
    });

    // ---- The question to the team ----
    const see = async (person, messageId) => (await api(person, 'GET', '/api/chat-cards/records?messages=' + messageId)).data.cards[0];
    const answer = (person, messageId, body) => api(person, 'POST', `/api/chat-cards/records/${messageId}/feedback`, body);
    const questions = async bookingId => (await db.query("SELECT message_id FROM chat_record_cards WHERE kind = 'event_feedback' AND record_id = $1", [bookingId])).rows.map(row => row.message_id);
    const asked = async messageId => (await db.query('SELECT user_id FROM chat_record_card_people WHERE message_id = $1 ORDER BY user_id', [messageId])).rows.map(row => row.user_id);
    const ids = names => names.map(name => people[name].id).sort((a, b) => a - b);
    const work = (name, profession) => db.query(`INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status, profession_key)
        SELECT $1, day, '00:00', '23:59', 'working', $3 FROM unnest($2::text[]) day
        ON CONFLICT (staff_id, date) DO UPDATE SET shift_start = '00:00', shift_end = '23:59', profession_key = EXCLUDED.profession_key`,
    [people[name].staffId, [...new Set([kyiv(new Date(Date.now() - DAY)).date, kyiv(new Date()).date])], profession]);
    const finish = async (values = {}) => {
        const id = await addBooking({ ...kyiv(new Date(Date.now() - 119 * 60_000)), line: String(people.animator.staffId), room: 'ROOM_F', ...values });
        // Two hours minus one minute ago: the event ends in a minute, so it is moved back to have ended just now.
        await db.query('UPDATE bookings SET duration = 119 WHERE id = $1', [id]);
        return id;
    };
    const live = {};
    for (const name of ['waiter', 'manager', 'security', 'cook']) {
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const events = live[name] = [];
        socket.on('message', data => events.push(JSON.parse(String(data))));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: people[name].token }));
        await until(() => events.some(event => event.type === 'auth:success'), 'socket of ' + name);
        socket.send(JSON.stringify({ type: 'CHAT_JOIN', channelId: general.id }));
        await until(() => events.some(event => event.type === 'chat:joined'), 'the open chat of ' + name);
    }

    let bookingId;
    let messageId;
    await t.test('switched on: older events are never asked about; a new end brings one card to the three professions', async () => {
        await work('waiter', 'waiter');
        await work('admin', 'admin');
        await work('cook', 'cook');
        const old = await finish();
        await askAboutEvents(db);
        assert.deepEqual(await questions(old), [], 'off');
        await rule(FEEDBACK, true);
        await askAboutEvents(db);
        assert.deepEqual(await questions(old), [], 'an event from before the switch');

        // The rule was switched on a while ago, the event ended after that.
        await db.query("UPDATE rule_definitions SET updated_at = NOW() - interval '30 minutes' WHERE code = $1", [FEEDBACK]);
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [old]);
        const { rows: [customer] } = await db.query('SELECT customer_id FROM bookings WHERE id = $1', [old]);
        bookingId = await finish();
        const preliminary = await finish();
        await db.query("UPDATE bookings SET status = 'preliminary' WHERE id = $1", [preliminary]);
        const qa = await finish({ extra: { disposableQa: true } });
        const longer = await finish();
        const part = await addBooking({ ...kyiv(new Date(Date.now() - 60 * 60_000)), line: 'nobody' });
        await db.query('UPDATE bookings SET linked_to = $2 WHERE id = $1', [part, longer]);
        await Promise.all([askAboutEvents(db), askAboutEvents(db)]);
        await askAboutEvents(db);
        const cards = await until(async () => { const found = await questions(bookingId); return found.length && found; }, 'the question');
        assert.equal(cards.length, 1, 'one card, also when jobs run together');
        [messageId] = cards;
        assert.deepEqual(await asked(messageId), ids(['animator', 'admin', 'waiter']));
        for (const id of [old, preliminary, qa, longer, part]) assert.deepEqual(await questions(id), [], id);
        assert.ok(customer.customer_id);
    });

    await t.test('only the people asked have the message; the words in it are neutral', async () => {
        for (const name of ['animator', 'admin', 'waiter']) {
            const card = await see(people[name], messageId);
            assert.deepEqual([card.kind, card.state, card.room, card.answer, card.canPress], ['event_feedback', 'open', 'ROOM_F', null, true], name);
            const message = (await api(people[name], 'GET', `/api/chat/channels/${general.id}/messages`)).data.find(item => item.id === messageId);
            assert.equal(message.content, 'Як пройшло свято?');
            assert.deepEqual({ ...message.metadata }, { recordCard: { kind: 'event_feedback' } });
        }
        for (const name of ['manager', 'cook', 'security', 'reception', 'art_director', 'cleaning']) {
            const person = people[name];
            assert.equal(await see(person, messageId), undefined, name);
            assert.ok(!(await api(person, 'GET', `/api/chat/channels/${general.id}/messages`)).data.some(item => item.id === messageId), name + ': feed');
            assert.ok(!(await api(person, 'GET', '/api/chat/search?q=' + encodeURIComponent('Як пройшло'))).data.some(item => Number(item.id) === messageId), name + ': search');
            const channel = (await api(person, 'GET', '/api/chat/channels')).data.find(item => Number(item.id) === Number(general.id));
            assert.notEqual(channel.lastMessageContent, 'Як пройшло свято?', name + ': list');
            assert.equal((await answer(person, messageId, { outcome: 'good' })).status, 404, name + ': answer');
        }
        const { canSeeCardMessage } = require('../../services/chatCards/visibility');
        assert.deepEqual([await canSeeCardMessage(db, people.waiter.id, messageId), await canSeeCardMessage(db, people.manager.id, messageId)], [true, false], 'the push asks this');
    });

    const rows = async () => (await db.query('SELECT user_id, outcome, comment FROM event_shift_feedback WHERE booking_id = $1 ORDER BY user_id', [bookingId])).rows;
    await t.test('one answer per person, whatever is pressed twice; it can be changed', async () => {
        const twice = await Promise.all([1, 2, 3].map(() => answer(people.waiter, messageId, { outcome: 'problem' })));
        assert.deepEqual(twice.map(item => item.status), [200, 200, 200], JSON.stringify(twice.map(item => item.data)));
        const written = await answer(people.waiter, messageId, { outcome: 'problem', comment: `  ${SECRET_LINE}\n <b>тісно</b> ` });
        assert.equal(written.data.card.answer.comment, `${SECRET_LINE} <b>тісно</b>`);
        await answer(people.waiter, messageId, { outcome: 'problem' });
        assert.deepEqual(await rows(), [{ user_id: people.waiter.id, outcome: 'problem', comment: `${SECRET_LINE} <b>тісно</b>` }], 'a repeated press keeps the text');
        assert.equal((await answer(people.animator, messageId, { outcome: 'good' })).status, 200);
        assert.equal((await rows()).length, 2);
        for (const body of [{}, { outcome: 'bad' }, { outcome: 'good', comment: 5 }, { outcome: 'good', comment: 'я'.repeat(501) }]) {
            assert.equal((await answer(people.admin, messageId, body)).status, 400, JSON.stringify(body).slice(0, 40));
        }
        assert.equal((await rows()).length, 2);
        const other = await see(people.animator, messageId);
        assert.equal(other.answer.outcome, 'good');
        assert.ok(!JSON.stringify(other).includes(SECRET_LINE), 'a colleague sees only their own answer');
        await until(() => live.waiter.some(event => event.type === 'chat:card-changed' && Number(event.payload.messageId) === messageId), 'the other phone of the same person');
        await pause(300);
        for (const [name, events] of Object.entries(live)) assert.ok(!JSON.stringify(events).includes(SECRET_LINE), name + ': live');
        for (const name of ['manager', 'security', 'cook']) {
            assert.ok(!live[name].some(event => Number(event.payload?.messageId) === messageId || Number(event.payload?.message?.id) === messageId), name + ': live');
        }
        const queues = JSON.stringify([(await db.query('SELECT * FROM event_queue')).rows, (await db.query('SELECT * FROM outbox_events')).rows]);
        assert.ok(!queues.includes(SECRET_LINE), 'the queue every login may read');
    });

    await t.test('answers on the booking and the customer: only with the right, only of this customer', async () => {
        const { rows: [{ customer_id: customerId }] } = await db.query('SELECT customer_id FROM bookings WHERE id = $1', [bookingId]);
        const read = (person, query, business) => api(person, 'GET', '/api/chat-cards/feedback?' + query, undefined, business);
        const { rows: [part] } = await db.query("INSERT INTO bookings (id, business_context, date, time, duration, line_id, status, room, room_resource_id, linked_to) SELECT id || '-P', business_context, date, time, 60, 'nobody', 'confirmed', room, room_resource_id, id FROM bookings WHERE id = $1 RETURNING id", [bookingId]);
        for (const name of ['manager', 'admin', 'art_director']) {
            for (const query of ['booking=' + bookingId, 'booking=' + part.id, 'customer=' + customerId]) {
                const { status, data } = await read(people[name], query);
                assert.equal(status, 200);
                assert.deepEqual(data.events.map(event => [event.bookingId, event.answers.map(item => item.outcome)]), [[bookingId, ['problem', 'good']]], `${name} ${query}`);
                assert.match(data.events[0].answers[0].comment, new RegExp(SECRET_LINE));
            }
        }
        // ACCESS-2026-12-29-event-feedback: everybody else gets an empty list, also the people who answered.
        for (const name of ['waiter', 'animator', 'cook', 'security', 'reception', 'cleaning']) {
            const { data } = await read(people[name], 'customer=' + customerId);
            assert.ok(!JSON.stringify(data).includes(SECRET_LINE), name);
            assert.deepEqual(data.events || [], [], name);
        }
        const { rows: [stranger] } = await db.query("INSERT INTO customers (business_context, name, phone) VALUES ('event_genix', 'SYNTHETIC_OTHER', '+380000000002') RETURNING id");
        assert.deepEqual((await read(people.manager, 'customer=' + stranger.id)).data.events, []);
        assert.notEqual((await read(people.manager, 'customer=' + customerId, 'dar')).status, 200, 'another business');
        for (const query of ['', 'customer=x', 'customer=1&booking=2', 'booking[]=1']) assert.equal((await read(people.manager, query)).status, 400, query);
        assert.equal((await fetch(origin + '/api/chat-cards/feedback?customer=' + customerId)).status, 401);
        await db.query('DELETE FROM bookings WHERE id = $1', [part.id]);
    });

    await t.test('moved, cancelled and old events: a state without data, and no late answers', async () => {
        const set = (columns, values) => db.query(`UPDATE bookings SET ${columns} WHERE id = $1`, [bookingId, ...values]);
        const { rows: [was] } = await db.query('SELECT date, time FROM bookings WHERE id = $1', [bookingId]);
        await set("status = 'cancelled'", []);
        assert.deepEqual(await see(people.waiter, messageId), { messageId, kind: 'event_feedback', state: 'gone' });
        assert.equal((await answer(people.waiter, messageId, { outcome: 'good' })).status, 409);
        await set("status = 'confirmed', date = '2031-05-10'", []);
        assert.deepEqual(await see(people.waiter, messageId), { messageId, kind: 'event_feedback', state: 'early' });
        const past = kyiv(new Date(Date.now() - 9 * DAY)).date;
        await db.query(`INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status) VALUES ($1, $2, '09:00', '21:00', 'working')`, [people.waiter.staffId, past]);
        await set('date = $2', [past]);
        const late = await see(people.waiter, messageId);
        assert.deepEqual([late.state, late.canPress, late.answer.outcome], ['open', false, 'problem']);
        assert.equal((await answer(people.waiter, messageId, { outcome: 'good' })).status, 409);
        assert.equal((await rows()).find(row => row.user_id === people.waiter.id).outcome, 'problem');
        await set('date = $2, time = $3', [was.date, was.time]);
    });

    await t.test('switched off: no new questions and no new archiving', async () => {
        await rule(FEEDBACK, false);
        await rule(ARCHIVE, false);
        const event = await finish();
        const chat = await pastChat(8 * DAY);
        await askAboutEvents(db);
        await archivePastEventChats(db);
        assert.deepEqual(await questions(event), []);
        assert.equal(await isArchived(chat.channelId), false);
    });
});
