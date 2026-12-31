'use strict';

// Shared event cards against the running app and real PostgreSQL. Spec: docs/specs/chat-booking-card.md
// Who sees what: docs/access-decisions/ACCESS-2026-12-28-chat-event-card.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createEventCardFixture, SECRET, future, menu, until, pause } = require('../helpers/chat-event-cards-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const ROLES = ['waiter', 'animator', 'cook', 'cleaning', 'manager', 'admin', 'art_director', 'security', 'reception', 'dishwasher'];

test('event cards of the chat', { skip: !enabled }, async t => {
    const f = await createEventCardFixture([...ROLES, 'waiter', 'animator'], { offDuty: ['manager', 'admin', 'art_director', ROLES.length] });
    const { db, root, api, origin, general, today, addBooking, currentDay, addDayLongBooking, addEventChat, change, relayed, openCards, cardOf, rule } = f;
    const cards = require('../../services/chatCards/cards');
    const people = Object.fromEntries(ROLES.map((role, index) => [role, f.actors[index]]));
    people.offShift = f.actors[ROLES.length];
    people.freelancer = f.actors[ROLES.length + 1];
    await db.query('UPDATE staff SET is_freelance = true WHERE id = $1', [people.freelancer.staffId]);
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });

    const see = async (person, id) => (await api(person, 'GET', `/api/chat-cards?ids=${id}`)).data.cards[0];
    const feed = async (person, channelId) => (await api(person, 'GET', `/api/chat/channels/${channelId}/messages`)).data;
    const hasCard = (messages, id) => Array.isArray(messages) && messages.some(message => Number(message.metadata?.card?.id) === Number(id));
    const listen = async (person, channelId = null) => {
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const events = [];
        socket.on('message', data => events.push(JSON.parse(String(data))));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: person.token }));
        await until(() => events.some(event => event.type === 'auth:success'), 'socket of ' + person.role);
        if (channelId) {
            socket.send(JSON.stringify({ type: 'CHAT_JOIN', channelId }));
            await until(() => events.some(event => event.type === 'chat:joined'), 'open chat of ' + person.role);
        }
        return events;
    };

    await t.test('everything is off after the migration and only settings managers switch it', async () => {
        const rules = await api(root, 'GET', '/api/chat-cards/rules');
        assert.deepEqual(rules.data.rules.map(item => item.active), [false, false, false, false, false, false, false, false, false]);
        assert.equal((await api(people.waiter, 'GET', '/api/chat-cards/rules')).status, 403);
        assert.equal((await api(people.waiter, 'PATCH', '/api/chat-cards/rules/chat_card_booking_changed', { active: true })).status, 403);
        assert.equal((await api(root, 'PATCH', '/api/chat-cards/rules/chat_booking_changed', { active: true })).status, 400, 'other rules are out of reach');
        const id = await addBooking();
        await change(id, { room: 'ROOM_B' });
        await relayed(id);
        assert.deepEqual(await openCards(id), []);
        assert.deepEqual((await db.query("SELECT event_type FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'booking.card_changed'", [id])).rows, [],
            'a switched-off card leaves no event');
        assert.deepEqual((await db.query('SELECT 1 FROM chat_event_changes WHERE booking_id = $1', [id])).rows, []);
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
            await db.query('INSERT INTO chat_mentions (message_id, user_id) VALUES ($1, $2)', [limited.message_id, person.id]);
            const channel = (await api(person, 'GET', '/api/chat/channels')).data.find(item => Number(item.id) === Number(general.id));
            const label = what => `${name}: ${what}`;
            assert.equal(channel.lastMessageContent === 'Зміна у святі', allowed, label('preview'));
            assert.equal(Number(channel.unreadCount) > 0, allowed, label('unread in the list'));
            assert.equal(channel.unreadMentions.some(item => Number(item.id) === limited.message_id), allowed, label('the «@» sign'));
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
        const today = await currentDay();
        const id = await addDayLongBooking(today, { time: '14:00' });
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
        await relayed(id);
        assert.equal((await see(people.waiter, card.id)).state, 'superseded');
        assert.equal((await see(people.waiter, (await cardOf(id, 'kitchen_ready')).id)).servingTime, '15:20');
    });

    await t.test('«Кухня готова» counts and rings for its people, not for who pressed; a change stays quiet', async () => {
        const today = await currentDay();
        const id = await addDayLongBooking(today, { time: '16:00' });
        const chat = Number(await addEventChat(id, [people.manager, people.reception, people.admin]));
        const watched = { manager: people.manager, reception: people.reception, admin: people.admin };
        const events = Object.fromEntries(await Promise.all(Object.entries(watched).map(async ([name, person]) => [name, await listen(person, chat)])));
        const unread = async () => Promise.all(Object.values(watched).map(async person =>
            (await api(person, 'GET', '/api/chat/channels')).data.find(row => Number(row.id) === chat).unreadCount));
        const serving = (await api(people.manager, 'GET', '/api/chat-cards/channel/' + chat)).data.event.servings[0];
        assert.equal((await api(people.manager, 'PUT', `/api/chat-cards/channel/${chat}/ready`, { key: serving.key, ready: true })).status, 200);
        const card = await until(async () => { const row = await cardOf(id, 'kitchen_ready'); return row?.synced_at && row; }, 'the kitchen card');
        assert.equal(Number(card.changed_by_user_id), people.manager.id);
        assert.deepEqual(await unread(), [0, 1, 0], 'pressed it, on shift, off shift');
        const { rows: [message] } = await db.query('SELECT message_id FROM chat_event_card_messages WHERE card_id = $1 AND channel_id = $2', [card.id, chat]);
        const quiet = { manager: true, reception: undefined, admin: true };
        for (const [name, person] of Object.entries(watched)) {
            const delivered = () => events[name].filter(event => event.type === 'chat:message' && Number(event.payload.message?.id) === Number(message.message_id));
            await until(() => delivered().length, 'live for ' + name);
            await pause(200);
            assert.deepEqual(delivered().map(event => event.payload.message.automatic), [quiet[name]], name + ': once, and the right one');
            assert.equal((await feed(person, chat)).find(row => row.id === message.message_id).automatic, quiet[name], name + ': the same on opening');
            const caughtUp = (await api(person, 'GET', `/api/chat/channels/${chat}/changes?afterSeq=0`)).data.messages;
            assert.equal(caughtUp.find(row => row.id === message.message_id).automatic, quiet[name], name + ': the same after a gap');
        }

        // «Бачив» stays quiet: the task reminds of it.
        await change(id, { room: 'ROOM_B' });
        await until(async () => (await cardOf(id, 'booking_change'))?.synced_at, 'the change card');
        await relayed(id);
        assert.deepEqual(await unread(), [0, 1, 0], 'the change is in the chat and in no count');

        await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [chat, root.id]);
        const removed = await api(root, 'DELETE', '/api/chat/messages/' + message.message_id);
        assert.equal(removed.status, 200, JSON.stringify(removed.data));
        assert.deepEqual(await unread(), [0, 0, 0]);
        for (const name of Object.keys(watched)) {
            const gone = await until(() => events[name].find(event => event.type === 'chat:delete' && Number(event.payload.messageId) === Number(message.message_id)), 'deleted for ' + name);
            assert.equal(gone.payload.automatic, quiet[name], name + ': only who counted it takes it off');
        }
    });

    await t.test('«Готово» taken back and pressed again rings again; a double press and a repeated event do not', async () => {
        const today = await currentDay();
        const id = await addDayLongBooking(today, { time: '17:00' });
        const chat = Number(await addEventChat(id, [people.manager, people.reception]));
        const events = await listen(people.reception, chat);
        const serving = (await api(people.manager, 'GET', '/api/chat-cards/channel/' + chat)).data.event.servings[0];
        const press = async ready => assert.equal((await api(people.manager, 'PUT', `/api/chat-cards/channel/${chat}/ready`, { key: serving.key, ready })).status, 200);
        const posted = async () => (await db.query(
            `SELECT message.message_id, card.id, card.close_reason FROM chat_event_card_messages message JOIN chat_event_cards card ON card.id = message.card_id
              WHERE card.booking_id = $1 AND card.kind = 'kitchen_ready' AND message.channel_id = $2 ORDER BY message.message_id`, [id, chat])).rows;
        const rung = () => events.filter(event => event.type === 'chat:message' && event.payload.message?.metadata?.card?.kind === 'kitchen_ready' && !event.payload.message.automatic).length;
        const unread = async () => (await api(people.reception, 'GET', '/api/chat/channels')).data.find(row => Number(row.id) === chat).unreadCount;
        const settled = async count => {
            await until(async () => (await posted()).length === count && rung() === count, `${count} kitchen messages`);
            await relayed(id);
            await pause(300);
            assert.deepEqual([(await posted()).length, rung(), await unread()], [count, count, count]);
        };
        const again = async () => {
            const { rows: [event] } = await db.query(`SELECT q.id, o.payload FROM outbox_events o JOIN event_queue q ON q.idempotency_key = o.idempotency_key
                WHERE o.aggregate_id = $1 AND o.event_type = 'booking.kitchen_ready' ORDER BY o.id LIMIT 1`, [id]);
            await require('../../services/chatCards/cards').applyKitchenReady(event.payload, event, { db });
        };
        await Promise.all([press(true), press(true)]);
        await settled(1);
        await press(true);
        await again();
        await settled(1);

        await press(false);
        await press(true);
        await settled(2);
        const [first, second] = await posted();
        assert.deepEqual([first.close_reason, second.close_reason], ['superseded', null]);
        assert.deepEqual([(await see(people.reception, first.id)).state, (await see(people.reception, second.id)).state], ['superseded', 'ready']);
        // The event of the first press comes once more after the second one.
        await again();
        await press(true);
        await settled(2);

        await press(false);
        await relayed(id);
        assert.equal((await see(people.reception, second.id)).state, 'withdrawn');
        assert.equal(rung(), 2, 'taking it back is silent');
    });

    await t.test('an event cancelled and brought back the same day has no old «Готово»', async () => {
        const today = await currentDay();
        const id = await addDayLongBooking(today, { time: '14:00', extra: menu(4, 'SYNTHETIC_RETURNED') });
        const mine = async () => (await api(people.cook, 'GET', '/api/kitchen-queue?date=' + today)).data.servings
            .find(item => item.items.some(entry => entry.title === 'SYNTHETIC_RETURNED'));
        const { key } = await mine();
        assert.equal((await api(people.cook, 'PUT', '/api/kitchen-queue/ready', { date: today, key, ready: true })).status, 200);
        assert.ok((await mine()).readyAt);
        const cancelled = await api(root, 'DELETE', '/api/bookings/' + id);
        assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
        assert.equal(await mine(), undefined);
        // The app itself refuses to restore an event, so the row is put back by hand.
        await db.query("UPDATE bookings SET status = 'confirmed' WHERE id = $1", [id]);
        assert.deepEqual([(await mine()).key, (await mine()).readyAt], [key, null]);
        assert.equal((await api(people.cook, 'PUT', '/api/kitchen-queue/ready', { date: today, key, ready: true })).status, 200);
        assert.ok((await mine()).readyAt, 'the kitchen says it again');
        // Its two kitchen cards go to the general chat too: let them land before the next test writes there.
        await until(async () => (await db.query(`SELECT 1 FROM outbox_events o LEFT JOIN event_queue q ON q.idempotency_key = o.idempotency_key
            WHERE o.aggregate_id = $1 AND o.event_type = 'booking.kitchen_ready' AND q.status IS DISTINCT FROM 'processed'`, [id])).rows.length === 0, 'the kitchen cards');
    });

    // The event queue can be read by every login, so what changed must never travel through it.
    await t.test('what changed stays in the closed tables: not in events, logs or anything else', async () => {
        const id = await addBooking();
        await change(id, { room: 'ROOM_B', price: 987654, extra_data: JSON.stringify(menu(2, 'SYNTHETIC_HIDDEN_DISH')) });
        const card = await until(async () => { const row = await cardOf(id); return row?.synced_at && row; }, 'the card');
        await relayed(id);
        const hidden = /987\s?654|SYNTHETIC_HIDDEN_DISH/;
        for (const name of ['dishwasher', 'security', 'cleaning', 'reception', 'animator', 'offShift']) {
            for (const path of ['/api/events?event_type=booking.card_changed&limit=500', '/api/events?limit=500', '/api/events/dead-letter']) {
                const answer = await api(people[name], 'GET', path);
                assert.doesNotMatch(JSON.stringify(answer.data), hidden, `${name}: ${path}`);
            }
        }
        const { rows: tables } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1");
        const holders = [];
        for (const { tablename } of tables) {
            const found = await db.query(`SELECT 1 FROM "${tablename}" AS whole_row WHERE whole_row::text ~ '987.?654|SYNTHETIC_HIDDEN_DISH' LIMIT 1`);
            if (found.rows.length) holders.push(tablename);
        }
        assert.deepEqual(holders, ['bookings', 'chat_event_cards'], 'the booking and the closed card are the only places');
        assert.equal((await see(people.waiter, card.id)).changes.length, 3, 'who may see it still does');
    });

    await t.test('a hand-made event cannot write into a card', async () => {
        const id = await addDayLongBooking(today);
        assert.equal((await api(people.dishwasher, 'POST', '/api/events/publish', { event_type: 'ticket.sla_breached', payload: {} })).status, 403,
            'publishing needs the settings right: docs/access-decisions/ACCESS-2026-12-29-data-visibility.md');
        // Even whoever manages the settings cannot write these two by hand.
        const publish = (event_type, payload) => api(root, 'POST', '/api/events/publish', { event_type, payload: { booking_id: id, ...payload } });
        for (const type of ['booking.card_changed', 'booking.kitchen_ready']) assert.equal((await publish(type, {})).status, 403, type);
        await publish('booking.card_changed', { changed_at: Date.now(), before: { room: 'ROOM_A' }, after: { room: 'SYNTHETIC_FORGED' } });
        await publish('booking.card_changed', { change_id: 999999999 });
        await publish('booking.kitchen_ready', { serving_time: '15:00' });
        await until(async () => (await db.query("SELECT 1 FROM event_queue WHERE payload->>'booking_id' = $1 AND status = 'pending'", [id])).rows.length === 0, 'hand-made events');
        assert.deepEqual(await openCards(id), []);
        assert.deepEqual(await openCards(id, 'kitchen_ready'), []);
    });

    await t.test('replies under a limited card stay with the people of the card', async () => {
        const id = await addBooking();
        await change(id, { room: 'ROOM_B' });
        const card = await until(async () => { const row = await cardOf(id); return row?.synced_at && row; }, 'the card');
        const { rows: [root] } = await db.query('SELECT message_id FROM chat_event_card_messages WHERE card_id = $1 AND limited', [card.id]);
        const live = { security: await listen(people.security), cook: await listen(people.cook) };
        // A page with the chat open listens to the channel; only then do its live events come.
        for (const socket of sockets.slice(-2)) socket.send(JSON.stringify({ type: 'CHAT_JOIN', channelId: Number(general.id) }));
        await until(() => live.cook.concat(live.security).filter(event => event.type === 'chat:joined').length === 2, 'the open chat');
        const text = `SYNTHETIC_REPLY @${people.security.username} @${people.cook.username}`;
        const reply = await api(people.waiter, 'POST', `/api/chat/messages/${root.message_id}/thread`, { content: text });
        assert.equal(reply.status, 201, JSON.stringify(reply.data));
        // A reply to that reply belongs to the same thread, whatever a hand-made request names.
        const nested = await api(people.waiter, 'POST', `/api/chat/messages/${reply.data.id}/thread`, { content: 'SYNTHETIC_REPLY nested' });
        assert.equal(nested.status, 201);
        assert.equal(nested.data.threadRootId, root.message_id);
        const quote = await api(people.security, 'POST', `/api/chat/channels/${general.id}/messages`, { content: 'quote', replyTo: reply.data.id });
        assert.equal(quote.status, 400, 'a hidden reply cannot be read by quoting it');
        await until(() => live.cook.some(event => JSON.stringify(event).includes('SYNTHETIC_REPLY')), 'the live reply');
        await pause(300);
        assert.ok(!JSON.stringify(live.security).includes('SYNTHETIC_REPLY'), 'live events');
        for (const [name, allowed] of [['cook', true], ['security', false]]) {
            const person = people[name];
            const label = what => `${name}: ${what}`;
            const channel = (await api(person, 'GET', '/api/chat/channels')).data.find(item => Number(item.id) === Number(general.id));
            assert.equal(String(channel.lastMessageContent).includes('SYNTHETIC_REPLY'), allowed, label('preview'));
            assert.equal(channel.unreadMentions.some(item => Number(item.id) === reply.data.id), allowed, label('the «@» sign'));
            assert.equal((await api(person, 'GET', '/api/chat/search?q=SYNTHETIC_REPLY')).data.length > 0, allowed, label('search'));
            for (const path of [`/messages`, `/messages/after/0`, `/changes?afterSeq=0`]) {
                const found = JSON.stringify((await api(person, 'GET', `/api/chat/channels/${general.id}${path}`)).data).includes('SYNTHETIC_REPLY');
                assert.ok(allowed || !found, label(path));
            }
            assert.equal((await api(person, 'POST', `/api/chat/messages/${reply.data.id}/reactions`, { emoji: '👍' })).status === 404, !allowed, label('reaction'));
            assert.equal((await db.query('SELECT 1 FROM chat_mentions WHERE message_id = $1 AND user_id = $2', [reply.data.id, person.id])).rows.length > 0, allowed, label('mention'));
        }
        const unread = (await api(people.security, 'GET', '/api/chat/unread')).data.channels[general.id];
        const visible = (await api(people.security, 'GET', '/api/chat/channels')).data.find(item => Number(item.id) === Number(general.id)).unreadCount;
        assert.equal(Number(unread || 0), Number(visible || 0));
    });

    await t.test('an event that is over asks nobody to look', async () => {
        const over = await addBooking({ date: new Date(Date.now() - 86_400_000 * 2).toISOString().slice(0, 10) });
        await change(over, { price: 13000 });
        await relayed(over);
        assert.deepEqual(await openCards(over), [], 'a change after the event makes no card');

        const ending = await addBooking();
        await change(ending, { room: 'ROOM_B' });
        const card = await until(async () => { const row = await cardOf(ending); return row?.synced_at && row; }, 'the card');
        // Now it is over: 90 minutes ago it started, an hour later it ended.
        await db.query(`UPDATE bookings SET duration = 60, date = to_char(NOW() AT TIME ZONE 'Europe/Kyiv' - interval '90 minutes', 'YYYY-MM-DD'),
            time = to_char(NOW() AT TIME ZONE 'Europe/Kyiv' - interval '90 minutes', 'HH24:MI') WHERE id = $1`, [ending]);
        await db.query("UPDATE chat_event_cards SET due_at = NOW() - interval '1 minute' WHERE id = $1", [card.id]);
        await cards.checkChatEventCards({ pool: db });
        assert.deepEqual((await db.query('SELECT 1 FROM tasks WHERE source_id LIKE $1', [`event-card:${ending}:%`])).rows, []);
        assert.deepEqual(await see(people.manager, card.id), { id: Number(card.id), kind: 'booking_change', revision: card.revision, state: 'past' });
    });

    await t.test('quick saves in a row keep the first «було» in any order of their events', async () => {
        for (let round = 0; round < 6; round++) {
            const id = await addBooking();
            for (const room of ['ROOM_B', 'ROOM_C', 'ROOM_D', 'ROOM_E']) await change(id, { room });
            await until(async () => (await cardOf(id))?.synced_at, 'the card');
            await relayed(id);
            assert.deepEqual((await cardOf(id)).changes, { room: { before: 'ROOM_A', after: 'ROOM_E' } }, `round ${round}`);
            assert.equal((await openCards(id)).length, 1);
            for (const room of ['ROOM_D', 'ROOM_C', 'ROOM_A']) await change(id, { room });
            await until(async () => (await cardOf(id)).close_reason === 'reverted', 'the closed card');
        }
    });

    await t.test('without an event chat the creator gets the card also off shift', async () => {
        const id = await addBooking();
        await change(id, { room: 'ROOM_B' });
        const card = await until(async () => { const row = await cardOf(id); return row?.synced_at && row; }, 'the card');
        assert.ok(hasCard(await feed(root, general.id), card.id));
        const view = await see(root, card.id);
        assert.deepEqual([view.state, view.canPress], ['open', false], 'to know, not to confirm');
        assert.ok(!view.people.some(person => person.name === root.name), 'nobody waits for the creator');
        // With a chat of the event the card is there, and the general chat stays quiet for whoever is off shift.
        const other = await addBooking();
        await addEventChat(other, [people.manager]);
        await change(other, { room: 'ROOM_B' });
        const second = await until(async () => { const row = await cardOf(other); return row?.synced_at && row; }, 'the card');
        assert.ok(!hasCard(await feed(root, general.id), second.id));
    });

    await t.test('«Готово» holds only for the dishes the kitchen has prepared', async () => {
        const today = await currentDay();
        const dish = (id, title, quantity, servingTime) => ({ id, title, quantity, servingTime });
        const extra = (...positions) => JSON.stringify({ bookingPackage: { menuPositions: positions } });
        const setMenu = (id, ...positions) => db.query('UPDATE bookings SET extra_data = $2, updated_at = clock_timestamp() WHERE id = $1', [id, extra(...positions)]);
        const serving = async (person, title, time) => (await api(person, 'GET', '/api/kitchen-queue?date=' + today)).data.servings
            .find(item => item.time === time && item.items.some(entry => entry.title === title));
        const press = async (title, time, ready = true) => {
            const { key } = await serving(people.cook, title, time);
            assert.equal((await api(people.cook, 'PUT', '/api/kitchen-queue/ready', { date: today, key, ready })).status, 200);
            return key;
        };
        const isReady = async (title, time) => Boolean((await serving(people.cook, title, time)).readyAt);
        const move = async (title, from, to) => {
            const { bookingId, version } = await serving(people.manager, title, from);
            const moved = await api(people.manager, 'PATCH', '/api/kitchen-queue/' + bookingId, { from, to, version });
            assert.equal(moved.status, 200, JSON.stringify(moved.data));
        };

        // 1. A dish is added to a serving that is ready.
        const added = await addDayLongBooking(today, { extra: {} });
        await setMenu(added, dish('a', 'SYNTHETIC_A1', 2, '15:00'));
        const staleKey = await press('SYNTHETIC_A1', '15:00');
        const card = await until(async () => { const row = await cardOf(added, 'kitchen_ready'); return row?.synced_at && row; }, 'the kitchen card');
        assert.equal((await see(people.waiter, card.id)).state, 'ready');
        await setMenu(added, dish('a', 'SYNTHETIC_A1', 2, '15:00'), dish('b', 'SYNTHETIC_A2', 1, '15:00'));
        assert.equal(await isReady('SYNTHETIC_A1', '15:00'), false, 'a dish was added');
        assert.equal((await see(people.waiter, card.id)).state, 'withdrawn', 'the card says the same');
        assert.equal((await api(people.cook, 'PUT', '/api/kitchen-queue/ready', { date: today, key: staleKey, ready: true })).status, 404,
            'an old page cannot confirm dishes the cook has not seen');
        await press('SYNTHETIC_A1', '15:00');
        assert.equal(await isReady('SYNTHETIC_A2', '15:00'), true);
        assert.equal((await see(people.waiter, card.id)).state, 'ready');
        await setMenu(added, dish('b', 'SYNTHETIC_A2', 1, '15:00'), dish('a', 'SYNTHETIC_A1', 2, '15:00'));
        assert.equal(await isReady('SYNTHETIC_A1', '15:00'), true, 'the order of dishes says nothing');
        await setMenu(added, dish('a', 'SYNTHETIC_A1', 3, '15:00'), dish('b', 'SYNTHETIC_A2', 1, '15:00'));
        assert.equal(await isReady('SYNTHETIC_A1', '15:00'), false, 'another quantity');

        // 2. A ready serving is moved to a time with other dishes.
        for (const bothReady of [false, true]) {
            const id = await addDayLongBooking(today, { extra: {} });
            const [first, second] = [`SYNTHETIC_M1_${bothReady}`, `SYNTHETIC_M2_${bothReady}`];
            await setMenu(id, dish('a', first, 1, '15:00'), dish('b', second, 1, '16:00'));
            await press(first, '15:00');
            if (bothReady) await press(second, '16:00');
            await move(first, '15:00', '16:00');
            assert.equal(await isReady(second, '16:00'), bothReady, 'ready together only when both were');
        }
        const late = await addDayLongBooking(today, { extra: {} });
        await setMenu(late, dish('a', 'SYNTHETIC_N1', 1, '15:00'), dish('b', 'SYNTHETIC_N2', 1, '16:00'));
        await press('SYNTHETIC_N2', '16:00');
        await move('SYNTHETIC_N1', '15:00', '16:00');
        assert.equal(await isReady('SYNTHETIC_N2', '16:00'), false, 'dishes that are not ready join the ready ones');

        // 3. The time is changed in the booking form, then another dish takes the old time.
        const edited = await addDayLongBooking(today, { extra: {} });
        await setMenu(edited, dish('a', 'SYNTHETIC_F1', 1, '15:00'));
        await press('SYNTHETIC_F1', '15:00');
        await setMenu(edited, dish('a', 'SYNTHETIC_F1', 1, '16:00'), dish('b', 'SYNTHETIC_F2', 1, '15:00'));
        assert.equal(await isReady('SYNTHETIC_F2', '15:00'), false, 'a new dish at the old time');

        // The same dishes on another day are another serving.
        const moved = await addBooking({ date: '2031-05-09', extra: {} });
        await setMenu(moved, dish('a', 'SYNTHETIC_D1', 1, '15:00'));
        await db.query('UPDATE bookings SET date = $2 WHERE id = $1', [moved, today]);
        await press('SYNTHETIC_D1', '15:00');
        await db.query("UPDATE bookings SET date = '2031-05-09' WHERE id = $1", [moved]);
        const other = (await api(people.cook, 'GET', '/api/kitchen-queue?date=2031-05-09')).data.servings.find(item => item.items[0].title === 'SYNTHETIC_D1');
        assert.equal(other.readyAt, null, 'another day');
    });

    await t.test('an event of another business never becomes a card', async () => {
        const id = `BK-CARD-FOREIGN-${f.suffix}`;
        await db.query(`INSERT INTO bookings (id, business_context, date, time, duration, line_id, status, room) VALUES ($1, 'dar', $2, '14:00', 60, 'x', 'confirmed', 'ROOM_A')`, [id, future]);
        await change(id, { room: 'ROOM_B' });
        assert.deepEqual((await db.query("SELECT 1 FROM outbox_events WHERE aggregate_id = $1 AND event_type = 'booking.card_changed'", [id])).rows, []);
    });
});
