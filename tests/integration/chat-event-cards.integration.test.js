'use strict';

// Shared event cards against the running app and real PostgreSQL. Spec: docs/specs/chat-booking-card.md
// Who sees what: docs/access-decisions/ACCESS-2026-12-28-chat-event-card.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const ROLES = ['waiter', 'animator', 'cook', 'cleaning', 'manager', 'admin', 'art_director', 'security', 'reception'];
const SECRET = Object.freeze({
    program: 'SYNTHETIC_PROGRAM', child: 'SYNTHETIC_CHILD', customer: 'SYNTHETIC_CUSTOMER', phone: '+380000000777', menu: 'SYNTHETIC_PIZZA', sum: '12 500'
});
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, label, ms = 15_000) {
    const end = Date.now() + ms;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > end) assert.fail('Timed out: ' + label);
        await pause(100);
    }
}

test('event cards of the chat', { skip: !enabled }, async t => {
    const f = await createParkWorkFixture([...ROLES, 'waiter', 'animator']);
    const { db, root, api, origin } = f;
    const cards = require('../../services/chatCards/cards');
    const { queueChange } = require('../../services/bookingNotifications');
    const { kyivClock } = require('../../services/dashboardPeople');
    const people = Object.fromEntries(ROLES.map((role, index) => [role, f.actors[index]]));
    people.offShift = f.actors[ROLES.length];
    people.freelancer = f.actors[ROLES.length + 1];
    const { today } = kyivClock();
    const future = '2031-05-10';
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });

    const general = (await db.query("SELECT id FROM chat_channels WHERE linked_entity_type = 'business' AND linked_entity_key = 'event_genix' LIMIT 1")).rows[0]
        || (await db.query(`INSERT INTO chat_channels (slug, name, linked_entity_type, linked_entity_key, is_default, type)
            VALUES ($1, 'Synthetic general', 'business', 'event_genix', false, 'general') RETURNING id`, ['cards-general-' + f.suffix])).rows[0];
    const join = (channelId, person) => db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [channelId, person.id]);
    for (const person of [root, ...f.actors]) await join(general.id, person);

    await db.query('UPDATE staff SET is_freelance = true WHERE id = $1', [people.freelancer.staffId]);
    for (const date of [today, future]) {
        for (const person of f.actors.filter(item => ![people.offShift, people.manager, people.admin, people.art_director].includes(item))) {
            await db.query(`INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status) VALUES ($1, $2, '09:00', '21:00', 'working')`,
                [person.staffId, date]);
        }
    }
    const { rows: [customer] } = await db.query(
        `INSERT INTO customers (business_context, name, phone, child_name) VALUES ('event_genix', $1, $2, $3) RETURNING id`,
        [SECRET.customer, SECRET.phone, SECRET.child]);
    const menu = quantity => ({ bookingPackage: { menuPositions: [{ id: 'm1', title: SECRET.menu, quantity, servingTime: '15:00' }] } });
    let number = 0;
    const addBooking = async (values = {}) => {
        const row = { date: future, time: '14:00', line: 'nobody', extra: menu(3), ...values };
        const id = `BK-CARD-${++number}-${f.suffix}`;
        await db.query(`INSERT INTO bookings (id, business_context, date, time, duration, line_id, status, room, room_resource_id, program_name, kids_count, price, customer_id, extra_data)
            VALUES ($1, 'event_genix', $2, $3, 120, $4, 'confirmed', 'ROOM_A', 'synthetic-room', $5, 12, 12500, $6, $7)`,
        [id, row.date, row.time, row.line, SECRET.program, customer.id, JSON.stringify(row.extra)]);
        return id;
    };
    const addEventChat = async (bookingId, members) => {
        const { rows: [channel] } = await db.query(`INSERT INTO chat_channels (slug, name, is_default, type, linked_booking_id)
            VALUES ($1, 'Synthetic event', false, 'booking', $2) RETURNING id`, ['cards-' + bookingId.toLowerCase(), bookingId]);
        for (const person of members) await join(channel.id, person);
        return channel.id;
    };
    // Exactly what the booking routes do: the row, then queueChange in the same transaction. The app relays the event.
    const change = async (id, set, actor = people.manager) => {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            const { rows: [before] } = await client.query('SELECT * FROM bookings WHERE id = $1 FOR UPDATE', [id]);
            const keys = Object.keys(set);
            const { rows: [after] } = await client.query(`UPDATE bookings SET ${keys.map((key, i) => `${key} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
                [id, ...Object.values(set)]);
            await queueChange(client, before, after, { id: actor.id, username: actor.username });
            await client.query('COMMIT');
        } finally { client.release(); }
    };
    const relayed = bookingId => until(async () => (await db.query(
        "SELECT 1 FROM outbox_events o LEFT JOIN event_queue q ON q.idempotency_key = o.idempotency_key WHERE o.aggregate_id = $1 AND (q.id IS NULL OR q.status = 'pending')", [bookingId]
    )).rows.length === 0, 'events of ' + bookingId);
    const openCards = async (bookingId, kind = 'booking_change') => (await db.query(
        'SELECT * FROM chat_event_cards WHERE booking_id = $1 AND kind = $2 ORDER BY id', [bookingId, kind])).rows;
    const cardOf = async (bookingId, kind) => (await openCards(bookingId, kind)).at(-1);
    const see = async (person, id) => (await api(person, 'GET', `/api/chat-cards?ids=${id}`)).data.cards[0];
    const feed = async (person, channelId) => (await api(person, 'GET', `/api/chat/channels/${channelId}/messages`)).data;
    const hasCard = (messages, id) => Array.isArray(messages) && messages.some(message => Number(message.metadata?.card?.id) === Number(id));
    const rule = async (code, active) => assert.equal((await api(root, 'PATCH', '/api/chat-cards/rules/' + code, { active })).status, 200);
    const listen = async person => {
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const events = [];
        socket.on('message', data => events.push(JSON.parse(String(data))));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: person.token }));
        await until(() => events.some(event => event.type === 'auth:success'), 'socket of ' + person.role);
        return events;
    };

    await t.test('everything is off after the migration and only settings managers switch it', async () => {
        const rules = await api(root, 'GET', '/api/chat-cards/rules');
        assert.deepEqual(rules.data.rules.map(item => item.active), [false, false, false]);
        assert.equal((await api(people.waiter, 'GET', '/api/chat-cards/rules')).status, 403);
        assert.equal((await api(people.waiter, 'PATCH', '/api/chat-cards/rules/chat_card_booking_changed', { active: true })).status, 403);
        assert.equal((await api(root, 'PATCH', '/api/chat-cards/rules/chat_booking_changed', { active: true })).status, 400, 'other rules are out of reach');
        const id = await addBooking();
        await change(id, { room: 'ROOM_B' });
        await relayed(id);
        assert.deepEqual(await openCards(id), []);
    });

    for (const code of ['chat_card_booking_changed', 'chat_card_unseen_task', 'chat_card_kitchen_ready']) await rule(code, true);

    let mainCard;
    let mainBooking;
    let eventChat;
    await t.test('each role sees its own fields; nobody else learns about the card', async () => {
        const events = Object.fromEntries(await Promise.all(['waiter', 'cleaning', 'security', 'offShift', 'manager']
            .map(async name => [name, await listen(people[name])])));
        mainBooking = await addBooking();
        eventChat = await addEventChat(mainBooking, [people.manager, people.admin, people.art_director, people.reception, people.waiter]);
        await change(mainBooking, { time: '16:00', price: 13000, program_name: 'SYNTHETIC_NEXT', extra_data: JSON.stringify(menu(5)) });
        mainCard = await until(async () => { const card = await cardOf(mainBooking); return card?.synced_at && card; }, 'the card');
        const expected = {
            waiter: ['time', 'program', 'menu', 'sum'], animator: ['time', 'program'], reception: ['time', 'program'],
            cook: ['time', 'menu'], cleaning: ['time'], manager: ['time', 'program', 'menu', 'sum'],
            admin: ['time', 'program', 'menu', 'sum'], art_director: ['time', 'program', 'menu', 'sum']
        };
        for (const [name, fields] of Object.entries(expected)) {
            const card = await see(people[name], mainCard.id);
            assert.deepEqual(card?.changes?.map(item => item.key), fields, name);
        }
        for (const name of ['security', 'offShift', 'freelancer']) assert.equal(await see(people[name], mainCard.id), undefined, name);

        // The event chat stays closed to the shift: they get the same card in the general chat, once.
        assert.equal((await api(people.waiter, 'GET', `/api/chat/channels/${eventChat}/messages`)).status, 403);
        for (const name of ['waiter', 'animator', 'cook', 'cleaning']) assert.ok(hasCard(await feed(people[name], general.id), mainCard.id), name);
        for (const name of ['security', 'offShift', 'freelancer', 'manager', 'reception']) assert.ok(!hasCard(await feed(people[name], general.id), mainCard.id), name);
        assert.ok(hasCard(await feed(people.manager, eventChat), mainCard.id));

        const { rows: [limited] } = await db.query('SELECT message_id FROM chat_event_card_messages WHERE card_id = $1 AND limited', [mainCard.id]);
        for (const [name, allowed] of [['waiter', true], ['security', false]]) {
            const person = people[name];
            const channel = (await api(person, 'GET', '/api/chat/channels')).data.find(item => Number(item.id) === Number(general.id));
            const label = what => `${name}: ${what}`;
            assert.equal(channel.lastMessageContent === 'Зміна у святі', allowed, label('preview'));
            assert.equal(Number(channel.unreadCount) > 0, allowed, label('unread in the list'));
            const unread = (await api(person, 'GET', '/api/chat/unread')).data.channels[general.id];
            assert.equal(Number(unread || 0) > 0, allowed, label('badge'));
            const found = (await api(person, 'GET', '/api/chat/search?q=' + encodeURIComponent('Зміна у святі'))).data;
            assert.equal(found.some(item => Number(item.id) === limited.message_id), allowed, label('search'));
            const later = (await api(person, 'GET', `/api/chat/channels/${general.id}/changes?afterSeq=0`)).data;
            assert.equal(hasCard(later.messages, mainCard.id), allowed, label('catch-up'));
            assert.equal(hasCard((await api(person, 'GET', `/api/chat/channels/${general.id}/messages/after/0`)).data, mainCard.id), allowed, label('gap fill'));
            assert.equal((await api(person, 'GET', `/api/chat/messages/${limited.message_id}/thread`)).status, allowed ? 200 : 404, label('thread'));
            const reaction = await api(person, 'POST', `/api/chat/messages/${limited.message_id}/reactions`, { emoji: '👍' });
            assert.equal(reaction.status === 404, !allowed, label('reaction'));
        }
        for (const query of Object.values(SECRET)) {
            assert.deepEqual((await api(people.manager, 'GET', '/api/chat/search?q=' + encodeURIComponent(query))).data
                .filter(item => item.metadata?.card), [], 'no field text is searchable: ' + query);
        }
        // A forwarded card is its neutral text: the copy is no card and carries no event.
        const forward = person => api(person, 'POST', `/api/chat/channels/${general.id}/messages`,
            { content: 'forged', metadata: { forwarded: { fromMessageId: limited.message_id }, card: { id: Number(mainCard.id), kind: 'booking_change' } } });
        for (const person of [people.waiter, people.security]) {
            const { status, data } = await forward(person);
            assert.equal(status, 201, JSON.stringify(data));
            const { rows: [copy] } = await db.query('SELECT content, metadata FROM chat_messages WHERE user_id = $1 ORDER BY id DESC LIMIT 1', [person.id]);
            assert.equal(copy.metadata?.card, undefined);
            assert.equal(copy.content.includes('Зміна у святі'), person === people.waiter, person.role + ' forward');
            assert.equal(Boolean(copy.metadata?.forwarded), person === people.waiter);
        }
        await db.query('INSERT INTO chat_pinned (channel_id, message_id, pinned_by) VALUES ($1, $2, $3)', [general.id, limited.message_id, root.id]);
        assert.ok(!hasCard((await api(people.security, 'GET', `/api/chat/channels/${general.id}/pinned`)).data, mainCard.id));

        await until(() => events.waiter.some(event => event.type === 'chat:message' && event.payload.message.metadata?.card), 'live card of the waiter');
        await pause(500);
        for (const name of ['security', 'offShift']) {
            assert.deepEqual(events[name].filter(event => event.type.startsWith('chat:') && /card/i.test(JSON.stringify(event))), [], name + ' live');
        }
        for (const [name, list] of Object.entries(events)) {
            const wire = JSON.stringify(list.filter(event => event.type.startsWith('chat:')));
            for (const value of [...Object.values(SECRET), 'SYNTHETIC_NEXT', 'ROOM_A', '16:00']) assert.ok(!wire.includes(value), `${name}: ${value} is not in a live event`);
        }
        const { rows: stored } = await db.query("SELECT content, metadata FROM chat_messages WHERE metadata ? 'card'");
        assert.ok(stored.length);
        assert.ok(stored.every(row => ['Зміна у святі', 'Кухня готова'].includes(row.content) && Object.keys(row.metadata).join() === 'card'
            && Object.keys(row.metadata.card).sort().join() === 'id,kind'));
    });

    await t.test('the sheet and the header are cut the same way', async () => {
        const allowed = {
            manager: ['program', 'child', 'customer', 'phone', 'menu', 'sum'], admin: ['program', 'child', 'customer', 'phone', 'menu', 'sum'],
            art_director: ['program', 'child', 'customer', 'phone', 'menu', 'sum'], waiter: ['program', 'child', 'menu', 'sum'],
            animator: ['program', 'child'], reception: ['program', 'child'], cook: ['menu'], cleaning: []
        };
        const probes = { ...SECRET, program: 'SYNTHETIC_NEXT', sum: '13 000' };
        for (const [name, groups] of Object.entries(allowed)) {
            const { status, data } = await api(people[name], 'GET', `/api/chat-cards/${mainCard.id}/event`);
            assert.equal(status, 200, name);
            const text = JSON.stringify(data);
            for (const [key, value] of Object.entries(probes)) assert.equal(text.includes(value), groups.includes(key), `${name}: ${key}`);
            assert.ok(text.includes('16:00') && text.includes('ROOM_A'), name + ': time and room');
            assert.equal(Boolean(data.event.url), ['manager', 'admin', 'art_director', 'reception'].includes(name), name + ': link to the booking');
        }
        for (const name of ['security', 'offShift', 'freelancer']) {
            assert.equal((await api(people[name], 'GET', `/api/chat-cards/${mainCard.id}/event`)).status, 404, name);
        }
        assert.equal((await api(people.manager, 'GET', '/api/chat-cards/channel/' + eventChat)).data.event.state, 'active');
        assert.equal((await api(people.waiter, 'GET', '/api/chat-cards/channel/' + eventChat)).data.event, null, 'the card opens no chat');
        assert.equal((await api(people.waiter, 'GET', '/api/chat/booking-channel/' + mainBooking + '/options')).status, 404, 'and no booking');
        assert.equal((await fetch(origin + '/api/chat-cards?ids=' + mainCard.id)).status, 401);
        assert.notEqual((await api(people.waiter, 'GET', '/api/chat-cards?ids=' + mainCard.id, undefined, 'dar')).status, 200, 'another business');
    });

    await t.test('«Бачив»: double press, two phones, an old revision, names only for the event team', async () => {
        const card = await see(people.waiter, mainCard.id);
        assert.equal(card.canPress, true);
        assert.equal(card.people, undefined);
        assert.equal((await see(people.manager, mainCard.id)).canPress, false, 'the author only watches');
        const presses = await Promise.all([1, 2, 3].map(() => api(people.waiter, 'POST', `/api/chat-cards/${mainCard.id}/seen`, { revision: card.revision })));
        assert.deepEqual(presses.map(item => item.status), [200, 200, 200]);
        assert.equal(new Set(presses.map(item => item.data.card.seenAt)).size, 1);
        assert.equal((await see(people.cook, mainCard.id)).seen, 1);
        assert.ok((await see(people.manager, mainCard.id)).people.some(item => item.seenAt));
        assert.equal((await api(people.security, 'POST', `/api/chat-cards/${mainCard.id}/seen`, { revision: card.revision })).status, 404);

        // Several edits in a row: one card, «Бачив» starts again.
        await change(mainBooking, { room: 'ROOM_C' });
        await until(async () => (await cardOf(mainBooking)).revision > card.revision, 'the merged change');
        assert.equal((await openCards(mainBooking)).length, 1);
        const stale = await api(people.waiter, 'POST', `/api/chat-cards/${mainCard.id}/seen`, { revision: card.revision });
        assert.equal(stale.status, 409);
        assert.ok(stale.data.card.changes.some(item => item.after === 'ROOM_C'), 'the newer change comes back with the refusal');
        assert.equal(stale.data.card.seenAt, null);
    });

    await t.test('one task per person, closed by «Бачив» and by a cancellation, never for the author', async () => {
        const id = await addBooking({ line: String(people.freelancer.staffId) });
        await change(id, { room: 'ROOM_B' });
        const card = await until(async () => { const row = await cardOf(id); return row?.synced_at && row; }, 'the card');
        assert.ok(await see(people.freelancer, card.id), 'a freelancer sees the event they are on');
        const tasks = async () => (await db.query("SELECT * FROM tasks WHERE source_id LIKE $1 ORDER BY id", [`event-card:${id}:%`])).rows;
        await cards.checkChatEventCards({ pool: db });
        assert.equal((await tasks()).length, 0, 'not before two hours');
        assert.equal(Math.round((new Date(card.due_at) - new Date(card.changed_at)) / 60_000), 120);
        await db.query("UPDATE chat_event_cards SET due_at = NOW() - interval '1 minute' WHERE id = $1", [card.id]);
        await cards.checkChatEventCards({ pool: db });
        await cards.checkChatEventCards({ pool: db });
        const created = await tasks();
        assert.equal(new Set(created.map(task => task.owner_user_id)).size, created.length, 'one each');
        assert.ok(created.some(task => task.owner_user_id === people.waiter.id) && !created.some(task => task.owner_user_id === people.manager.id));
        assert.ok(!created.some(task => [people.security.id, people.offShift.id].includes(task.owner_user_id)));
        for (const value of Object.values(SECRET)) assert.ok(!JSON.stringify(created).includes(value));

        const press = await api(people.waiter, 'POST', `/api/chat-cards/${card.id}/seen`, { revision: card.revision });
        assert.equal(press.status, 200);
        assert.equal((await tasks()).find(task => task.owner_user_id === people.waiter.id).status, 'done');
        await cards.checkChatEventCards({ pool: db });
        assert.equal((await tasks()).length, created.length, 'nothing comes back');

        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [id]);
        await cards.checkChatEventCards({ pool: db });
        assert.ok((await tasks()).every(task => ['done', 'cancelled'].includes(task.status)));
        assert.deepEqual(await see(people.cook, card.id), { id: Number(card.id), kind: 'booking_change', revision: card.revision, state: 'cancelled' });
        assert.deepEqual((await api(people.waiter, 'GET', `/api/chat-cards/${card.id}/event`)).data, { event: { state: 'cancelled' } });
    });

    await t.test('a later change keeps what somebody has not seen; a change put back disappears', async () => {
        const id = await addBooking();
        await change(id, { room: 'ROOM_B' });
        const first = await until(async () => { const row = await cardOf(id); return row?.synced_at && row; }, 'the first card');
        await db.query("UPDATE chat_event_cards SET changed_at = changed_at - interval '40 minutes' WHERE id = $1", [first.id]);
        await change(id, { time: '15:00' });
        const second = await until(async () => { const row = await cardOf(id); return row.id !== first.id && row.synced_at && row; }, 'the second card');
        assert.deepEqual(Object.keys(second.changes).sort(), ['room', 'time']);
        assert.equal((await see(people.waiter, first.id)).state, 'superseded');
        assert.equal((await see(people.waiter, first.id)).canPress, false);
        await change(id, { time: '14:00', room: 'ROOM_A' });
        await until(async () => (await cardOf(id)).close_reason === 'reverted', 'the closed card');
        assert.equal((await see(people.waiter, second.id)).state, 'reverted');
    });

    await t.test('without an event chat nothing is created and the shift gets the card in the general one', async () => {
        const id = await addBooking();
        await change(id, { room: 'ROOM_B' });
        const card = await until(async () => { const row = await cardOf(id); return row?.synced_at && row; }, 'the card');
        const { rows } = await db.query('SELECT channel_id, limited FROM chat_event_card_messages WHERE card_id = $1', [card.id]);
        assert.deepEqual(rows, [{ channel_id: general.id, limited: true }]);
        assert.equal((await db.query('SELECT 1 FROM chat_channels WHERE linked_booking_id = $1', [id])).rows.length, 0);
        assert.ok(hasCard(await feed(people.manager, general.id), card.id), 'the author can follow it');
        assert.ok(!hasCard(await feed(people.admin, general.id), card.id), 'an admin off the shift does not get it');
        // Somebody loses the shift: the same message says nothing any more.
        await db.query("UPDATE staff_schedule SET status = 'dayoff' WHERE staff_id = $1 AND date = $2", [people.waiter.staffId, future]);
        assert.equal((await see(people.waiter, card.id)).state, 'closed');
        assert.equal((await see(people.waiter, card.id)).changes, undefined);
        await db.query("UPDATE staff_schedule SET status = 'working' WHERE staff_id = $1 AND date = $2", [people.waiter.staffId, future]);
    });

    await t.test('kitchen «Готово»: one state for the queue and the chat, two phones, taking it back', async () => {
        const id = await addBooking({ date: today, time: '14:00' });
        const queue = async person => (await api(person, 'GET', '/api/kitchen-queue?date=' + today)).data;
        const mine = data => data.servings.find(item => item.items.some(entry => entry.title === SECRET.menu));
        const serving = mine(await queue(people.cook));
        assert.equal((await queue(people.cook)).canMarkReady, true);
        assert.ok(!JSON.stringify(serving).includes(id), 'the kitchen gets no booking id');
        const press = (person, ready, key = serving.key) => api(person, 'PUT', '/api/kitchen-queue/ready', { date: today, key, ready });
        assert.equal((await press(people.waiter, true)).status, 403);
        assert.equal((await press(people.cook, true, 'f'.repeat(24))).status, 404);
        assert.deepEqual((await Promise.all([press(people.cook, true), press(people.cook, true)])).map(item => item.status), [200, 200]);
        const card = await until(async () => { const row = await cardOf(id, 'kitchen_ready'); return row?.synced_at && row; }, 'the kitchen card');
        await relayed(id);
        assert.equal((await openCards(id, 'kitchen_ready')).length, 1);
        assert.equal((await db.query("SELECT 1 FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'booking.kitchen_ready'", [id])).rows.length, 1);
        assert.ok(mine(await queue(people.cook)).readyAt);
        const view = await see(people.waiter, card.id);
        assert.deepEqual([view.state, view.servingTime, view.room], ['ready', '15:00', 'ROOM_A']);
        assert.equal((await see(people.animator, card.id)).state, 'ready');
        assert.equal(await see(people.cleaning, card.id), undefined);
        assert.equal(await see(people.security, card.id), undefined);

        const back = await api(people.cook, 'GET', '/api/chat/channels/' + general.id + '/messages');
        assert.ok(!hasCard(back.data, card.id), 'the kitchen does not write to itself');
        assert.equal((await press(people.cook, false)).status, 200);
        assert.equal((await see(people.waiter, card.id)).state, 'withdrawn');

        // The sheet of the event chat uses the same state.
        const chat = await addEventChat(id, [people.manager, people.reception]);
        const header = await api(people.manager, 'GET', '/api/chat-cards/channel/' + chat);
        assert.deepEqual(header.data.event.servings.map(item => [item.key, item.canPress, item.readyAt]), [[serving.key, true, null]]);
        assert.equal((await api(people.reception, 'PUT', `/api/chat-cards/channel/${chat}/ready`, { key: serving.key, ready: true })).status, 403);
        assert.equal((await api(people.cook, 'PUT', `/api/chat-cards/channel/${chat}/ready`, { key: serving.key, ready: true })).status, 404, 'not in this chat');
        assert.equal((await api(people.manager, 'PUT', `/api/chat-cards/channel/${chat}/ready`, { key: serving.key, ready: true })).status, 200);
        assert.ok(mine(await queue(people.cook)).readyAt);
        await relayed(id);
        assert.equal((await press(people.cook, false)).status, 200);

        await db.query('UPDATE bookings SET kids_count = 13 WHERE id = $1', [id]);
        await press(people.cook, true);
        const manager = mine(await queue(people.manager));
        const moved = await api(people.manager, 'PATCH', '/api/kitchen-queue/' + manager.bookingId, { from: '15:00', to: '15:20', version: manager.version });
        assert.equal(moved.status, 200, JSON.stringify(moved.data));
        const after = mine(await queue(people.cook));
        assert.deepEqual([after.time, Boolean(after.readyAt)], ['15:20', true]);
        assert.equal((await see(people.waiter, card.id)).servingTime, '15:20');
    });

    await t.test('an event of another business never becomes a card', async () => {
        const id = `BK-CARD-FOREIGN-${f.suffix}`;
        await db.query(`INSERT INTO bookings (id, business_context, date, time, duration, line_id, status, room) VALUES ($1, 'dar', $2, '14:00', 60, 'x', 'confirmed', 'ROOM_A')`, [id, future]);
        await change(id, { room: 'ROOM_B' });
        assert.deepEqual((await db.query("SELECT 1 FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'booking.card_changed'", [id])).rows, []);
    });
});
