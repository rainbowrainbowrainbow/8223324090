'use strict';

// Shared bookings, customers, products and rooms to clean, against the running app and real PostgreSQL.
// Spec: docs/specs/chat-record-cards.md. Who sees what: docs/access-decisions/ACCESS-2026-12-29-chat-record-cards.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createEventCardFixture, SECRET, future, until, pause } = require('../helpers/chat-event-cards-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const ROLES = ['waiter', 'animator', 'cook', 'cleaning', 'manager', 'admin', 'art_director', 'security', 'reception'];
const HOUR = 3_600_000;
const PRODUCT = { name: 'SYNTHETIC_QUEST', price: 3450 };

test('cards of records in the chat', { skip: !enabled }, async t => {
    const f = await createEventCardFixture([...ROLES, 'cleaning', 'waiter'], { offDuty: ['manager', 'admin', 'art_director', 'reception', ROLES.length + 1] });
    const { db, root, api, origin, general, today, addBooking, rule } = f;
    const { checkCleaningCards } = require('../../services/chatCards/cleaning');
    const { announceRecord, sweepRecords } = require('../../services/chatCards/records');
    const { ensureBookingCleaningTask } = require('../../services/bookingCleaningTask');
    const { createTask, updateTaskStatus } = require('../../services/taskEngine');
    const people = Object.fromEntries(ROLES.map((role, index) => [role, f.actors[index]]));
    people.cleaner2 = f.actors[ROLES.length];
    people.offShift = f.actors[ROLES.length + 1];
    await db.query("UPDATE businesses SET modules = modules || '[\"customers\", \"programs\"]'::jsonb WHERE context_key = 'event_genix'");
    const customerId = (await db.query('SELECT id FROM customers WHERE name = $1', [SECRET.customer])).rows[0].id;
    const productId = 'synthetic-' + f.suffix;
    await db.query(`INSERT INTO products (id, business_context, code, timeline_code, label, name, category, duration, price, is_active)
        VALUES ($1, 'event_genix', 'SYN', 'SYN', 'SYN', $2, 'quest', 60, $3, true)`, [productId, PRODUCT.name, PRODUCT.price]);
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });

    // One person may write twice a second.
    const say = async (person, channelId, body) => { await pause(520); return api(person, 'POST', `/api/chat/channels/${channelId}/messages`, body); };
    const share = (person, kind, id, channelId = general.id, extra = {}) => say(person, channelId, { recordCard: { kind, id }, ...extra });
    const see = async (person, messageId) => (await api(person, 'GET', '/api/chat-cards/records?messages=' + messageId)).data.cards[0];
    const feed = async (person, channelId = general.id) => (await api(person, 'GET', `/api/chat/channels/${channelId}/messages`)).data;
    const keys = card => (card.fields || []).map(field => field.key);
    const listen = async person => {
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const events = [];
        socket.on('message', data => events.push(JSON.parse(String(data))));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: person.token }));
        await until(() => events.some(event => event.type === 'auth:success'), 'socket of ' + person.role);
        socket.send(JSON.stringify({ type: 'CHAT_JOIN', channelId: general.id }));
        await until(() => events.some(event => event.type === 'chat:joined'), 'the open chat of ' + person.role);
        return events;
    };
    const changed = (events, messageId) => events.filter(event => event.type === 'chat:card-changed' && Number(event.payload.messageId) === Number(messageId)).length;
    const live = Object.fromEntries(await Promise.all(['waiter', 'cleaning', 'security', 'manager', 'offShift'].map(async name => [name, await listen(people[name])])));

    let bookingId;
    let bookingMessage;
    await t.test('a shared booking: each role gets its own fields, others a card without data', async () => {
        bookingId = await addBooking({ date: today, time: '23:00' });
        const sent = await share(people.manager, 'booking', bookingId);
        assert.equal(sent.status, 201, JSON.stringify(sent.data));
        bookingMessage = sent.data.id;
        assert.equal(sent.data.content, 'Картка бронювання');
        assert.deepEqual({ ...sent.data.metadata }, { recordCard: { kind: 'booking' } }, 'the message does not even name the booking');
        const place = ['date', 'time', 'room'];
        const program = [...place, 'program', 'child', 'kids'];
        const all = [...program, 'menu', 'sum', 'customer', 'phone'];
        const expected = { waiter: [...program, 'menu', 'sum'], animator: program, cook: [...place, 'menu'], cleaning: place, reception: program, manager: all, admin: all, art_director: all };
        for (const [name, fields] of Object.entries(expected)) {
            const card = await see(people[name], bookingMessage);
            assert.equal(card.state, 'active', name);
            assert.deepEqual(keys(card), fields, name);
            assert.equal(Boolean(card.url), ['manager', 'admin', 'art_director', 'reception'].includes(name), name + ': link');
            assert.equal((await api(people[name], 'GET', `/api/chat-cards/records/${bookingMessage}/event`)).status, 200, name + ': sheet');
        }
        for (const name of ['security', 'offShift']) {
            assert.deepEqual(await see(people[name], bookingMessage), { messageId: bookingMessage, kind: 'booking', state: 'closed' }, name);
            assert.equal((await api(people[name], 'GET', `/api/chat-cards/records/${bookingMessage}/event`)).status, 404, name);
        }
        assert.notEqual((await api(people.manager, 'GET', '/api/chat-cards/records?messages=' + bookingMessage, undefined, 'dar')).status, 200, 'another business');
        assert.equal((await fetch(origin + '/api/chat-cards/records?messages=' + bookingMessage)).status, 401);
    });

    let customerMessage;
    let productMessage;
    await t.test('a shared customer and a shared product', async () => {
        customerMessage = (await share(people.manager, 'customer', customerId)).data.id;
        productMessage = (await share(people.waiter, 'product', productId)).data.id;
        for (const name of ['manager', 'admin', 'art_director']) {
            const card = await see(people[name], customerMessage);
            assert.deepEqual(keys(card), ['name', 'children', 'phone'], name);
            assert.equal(card.url, '/customers?open=' + customerId, name);
        }
        assert.deepEqual(keys(await see(people.reception, customerMessage)), ['name', 'children'], 'reception works with customers, contacts stay closed on the card');
        for (const name of ['waiter', 'animator', 'cook', 'cleaning', 'security', 'offShift']) {
            assert.deepEqual(await see(people[name], customerMessage), { messageId: customerMessage, kind: 'customer', state: 'closed' }, name);
        }
        for (const name of [...ROLES, 'offShift']) {
            const card = await see(people[name], productMessage);
            assert.deepEqual(card.fields.slice(0, 2).map(field => field.value), [PRODUCT.name, '3 450 ₴'], name);
        }
    });

    await t.test('nobody shares what they cannot open, and a client cannot forge a card', async () => {
        assert.equal((await share(people.waiter, 'customer', customerId)).status, 404);
        assert.equal((await share(people.security, 'booking', bookingId)).status, 404);
        for (const wanted of [{ kind: 'cleaning', id: 1 }, { kind: 'constructor', id: 1 }, { kind: 'booking', id: 'BK-NONE' }, { kind: 'customer', id: "1' OR 1=1" }, { kind: 'product', id: { a: 1 } }, null]) {
            assert.equal((await say(people.manager, general.id, { recordCard: wanted, content: 'x' })).status, 404, JSON.stringify(wanted));
        }
        const { rows: [foreign] } = await db.query("INSERT INTO customers (business_context, name, phone) VALUES ('dar', 'SYNTHETIC_FOREIGN', '+380000000001') RETURNING id");
        assert.equal((await share(root, 'customer', foreign.id)).status, 404, 'a customer of another business');
        const forged = await say(people.security, general.id, { content: 'forged', metadata: { recordCard: { kind: 'booking', id: bookingId } } });
        assert.equal(forged.status, 201);
        assert.equal(forged.data.metadata, null);
        assert.equal(await see(people.manager, forged.data.id), undefined);
        const { rows: [closed] } = await db.query("INSERT INTO chat_channels (slug, name, type) VALUES ($1, 'Synthetic closed', 'general') RETURNING id", ['closed-' + f.suffix]);
        assert.equal((await share(people.manager, 'booking', bookingId, closed.id)).status, 403, 'only into a chat one belongs to');
        const key = require('node:crypto').randomUUID();
        const twice = [await share(people.manager, 'product', productId, general.id, { clientMessageId: key }), await share(people.manager, 'product', productId, general.id, { clientMessageId: key })];
        assert.deepEqual(twice.map(item => item.status), [201, 200], 'a repeated press sends one card');
        assert.equal(twice[0].data.id, twice[1].data.id);
    });

    await t.test('no field leaves through the feed, search, the list, a forward or a live event', async () => {
        const probes = [...Object.values(SECRET), PRODUCT.name, '3 450', String(PRODUCT.price), bookingId, productId];
        for (const name of ['waiter', 'security', 'manager']) {
            const person = people[name];
            const wire = JSON.stringify([await feed(person), (await api(person, 'GET', '/api/chat/channels')).data, (await api(person, 'GET', `/api/chat/channels/${general.id}/changes?afterSeq=0`)).data]);
            for (const probe of probes) assert.ok(!wire.includes(probe), `${name}: ${probe}`);
            for (const probe of [SECRET.customer, SECRET.child, PRODUCT.name]) {
                assert.deepEqual((await api(person, 'GET', '/api/chat/search?q=' + encodeURIComponent(probe))).data, [], `${name}: search ${probe}`);
            }
        }
        const forward = await say(people.security, general.id, { content: 'x', metadata: { forwarded: { fromMessageId: bookingMessage } } });
        assert.equal(forward.data.content, 'Картка бронювання');
        assert.equal(await see(people.manager, forward.data.id), undefined, 'a forwarded card is its neutral text');
        await until(() => live.security.some(event => event.type === 'chat:message' && event.payload.message.id === bookingMessage), 'the live message');
        for (const [name, events] of Object.entries(live)) {
            const wire = JSON.stringify(events.filter(event => event.type.startsWith('chat:')));
            for (const probe of probes) assert.ok(!wire.includes(probe), `${name} live: ${probe}`);
        }
    });

    await t.test('a saved record tells the open pages, ids only, and sends no message', async () => {
        const count = async () => Number((await db.query('SELECT COUNT(*) AS n FROM chat_messages')).rows[0].n);
        const before = await count();
        const seen = { customer: changed(live.waiter, customerMessage), product: changed(live.waiter, productMessage), booking: changed(live.waiter, bookingMessage) };
        const saved = await api(people.manager, 'PUT', '/api/customers/' + customerId, { name: 'SYNTHETIC_RENAMED', phone: SECRET.phone, childName: SECRET.child });
        assert.equal(saved.status, 200, JSON.stringify(saved.data));
        await until(() => changed(live.waiter, customerMessage) > seen.customer, 'the customer card');
        await until(() => changed(live.waiter, bookingMessage) > seen.booking, 'the booking card of this customer');
        assert.equal((await see(people.manager, customerMessage)).fields[0].value, 'SYNTHETIC_RENAMED');
        const { status, data: list } = await api(root, 'GET', '/api/products');
        assert.equal(status, 200, JSON.stringify(list));
        const product = list.find(item => item.id === productId);
        const edited = await api(root, 'PUT', '/api/products/' + productId, { ...product, price: 3900 });
        assert.equal(edited.status, 200, JSON.stringify(edited.data));
        await until(() => changed(live.waiter, productMessage) > seen.product, 'the product card');
        assert.equal((await see(people.cook, productMessage)).fields[1].value, '3 900 ₴');
        assert.equal(await count(), before);
        const event = live.waiter.find(item => item.type === 'chat:card-changed' && item.payload.messageId === customerMessage);
        assert.deepEqual(Object.keys(event.payload).filter(key => !['channelId', 'messageId'].includes(key)), []);
        // Saved past the routes of the customer, for example by a lead: the minute job finds it.
        await db.query('UPDATE customers SET phone = $2, updated_at = NOW() WHERE id = $1', [customerId, '+380000000778']);
        await sweepRecords(db);
        assert.ok(keys(await see(people.manager, customerMessage)).includes('phone'));
    });

    await t.test('cancelled, archived, withdrawn and deleted records show a state without data', async () => {
        await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [bookingId]);
        await announceRecord('booking', bookingId, db);
        assert.deepEqual(await see(people.manager, bookingMessage), { messageId: bookingMessage, kind: 'booking', state: 'cancelled' });
        assert.equal((await see(people.security, bookingMessage)).state, 'closed', 'and nobody else learns that it was cancelled');
        assert.equal((await api(people.manager, 'DELETE', '/api/customers/' + customerId)).status, 200);
        assert.deepEqual(await see(people.manager, customerMessage), { messageId: customerMessage, kind: 'customer', state: 'gone' });
        assert.equal((await see(people.waiter, customerMessage)).state, 'closed');
        await db.query('UPDATE products SET is_active = false WHERE id = $1', [productId]);
        assert.deepEqual(await see(people.manager, productMessage), { messageId: productMessage, kind: 'product', state: 'gone' });
        const gone = await addBooking();
        const message = (await share(people.manager, 'booking', gone)).data.id;
        await db.query('DELETE FROM bookings WHERE id = $1', [gone]);
        assert.equal((await see(people.manager, message)).state, 'closed');
        assert.equal((await api(people.manager, 'DELETE', '/api/chat/messages/' + message)).status, 200);
        assert.equal(await see(people.manager, message), undefined, 'a deleted message has no card');
    });

    await t.test('a booking number in a text uses the same card, also in messages from before it', async () => {
        const number = 'BK-2031-' + String(Date.now()).slice(-6);
        const source = await addBooking({ date: today });
        await db.query('UPDATE bookings SET id = $2 WHERE id = $1', [source, number]);
        const post = async (person, content) => (await say(person, general.id, { content })).data.id;
        const id = await post(people.manager, `Гляньте ${number}, будь ласка`);
        await until(() => changed(live.waiter, id) > 0, 'the card of the number');
        assert.deepEqual(keys(await see(people.waiter, id)), ['date', 'time', 'room', 'program', 'child', 'kids', 'menu', 'sum']);
        assert.equal((await see(people.security, id)).state, 'closed');
        const { rows: [stored] } = await db.query('SELECT content, metadata FROM chat_messages WHERE id = $1', [id]);
        assert.deepEqual(stored.metadata, { recordCard: { kind: 'booking' } });
        assert.ok(stored.content.includes(number), 'the text stays');
        const hidden = await post(people.security, `А що з ${number}?`);
        await pause(500);
        assert.equal(await see(people.manager, hidden), undefined, 'a person who cannot open the booking makes no card');

        const { rows: [old] } = await db.query(`INSERT INTO chat_messages (channel_id, user_id, seq, content, metadata)
            VALUES ($1, $2, next_chat_seq($1), 'old', $3) RETURNING id`, [general.id, people.manager.id, JSON.stringify({ bookingPreview: { id: number, date: '2020-01-01', time: '01:00', status: 'confirmed' } })]);
        assert.equal((await see(people.manager, old.id)).state, 'active');
        assert.equal((await see(people.manager, old.id)).fields.find(field => field.key === 'time').value, '14:00–16:00', 'live, not the copy from the message');
    });

    // ---- «Прибрано» ----
    const cleaningCards = async taskId => (await db.query("SELECT * FROM chat_record_cards WHERE kind = 'cleaning' AND record_id = $1", [String(taskId)])).rows;
    const work = async (list, profession) => db.query(`UPDATE staff_schedule SET shift_start = '00:00', shift_end = '23:59', profession_key = $2 WHERE date = $3 AND staff_id = ANY($1::int[])`,
        [list.map(person => person.staffId), profession, today]);
    // The real path: the task is made by the code that makes it after an event.
    const finishEvent = async (values = {}) => {
        const id = await addBooking({ date: today, time: '00:00', ...values });
        const outcome = await ensureBookingCleaningTask(require('../../db').pool, { bookingId: id, businessContext: 'event_genix', now: Date.now() + 26 * HOUR,
            fields: { title: 'Прибирання: ROOM_A', category: 'maintenance', created_by: 'rule_engine' } }, createTask);
        assert.equal(outcome.disposition, 'created', JSON.stringify(outcome));
        const { rows } = await db.query("SELECT * FROM tasks WHERE source_id = $1 AND control_meta->'bookingAction'->>'operation' = 'cleaning'", [id]);
        assert.equal(rows.length, 1);
        return { bookingId: id, task: rows[0] };
    };
    const tasksOf = async id => (await db.query("SELECT * FROM tasks WHERE source_id = $1", [id])).rows;

    await t.test('cleaning is off until it is switched on, and old tasks bring no cards', async () => {
        await work([people.cleaning, people.cleaner2], 'cleaner');
        const rules = (await api(root, 'GET', '/api/chat-cards/rules')).data.rules;
        assert.equal(rules.find(item => item.code === 'chat_card_cleaning').active, false);
        const early = await finishEvent();
        await checkCleaningCards(db);
        assert.deepEqual(await cleaningCards(early.task.id), []);
        await pause(20);
        await rule('chat_card_cleaning', true);
        await checkCleaningCards(db);
        assert.deepEqual(await cleaningCards(early.task.id), [], 'a task from before the switch stays without a card');
    });

    await t.test('the cleaners on shift get one card; «Прибрано» closes the task that already exists', async () => {
        const { bookingId: id, task } = await finishEvent({ room: 'ROOM_CLEAN' });
        await Promise.all([checkCleaningCards(db), checkCleaningCards(db)]);
        await checkCleaningCards(db);
        const cards = await cleaningCards(task.id);
        assert.equal(cards.length, 1, 'one card, also when two jobs run together');
        const messageId = cards[0].message_id;
        assert.deepEqual((await db.query('SELECT user_id FROM chat_record_card_people WHERE message_id = $1 ORDER BY user_id', [messageId])).rows.map(row => row.user_id),
            [people.cleaning.id, people.cleaner2.id].sort((a, b) => a - b));
        for (const name of ['cleaning', 'cleaner2']) {
            const card = await see(people[name], messageId);
            // Quiet: the task on the tasks page reminds of it.
            assert.equal((await feed(people[name])).find(message => message.id === messageId).automatic, true, name);
            await db.query('UPDATE chat_channel_members SET last_read_seq = (SELECT seq - 1 FROM chat_messages WHERE id = $3) WHERE channel_id = $1 AND user_id = $2', [general.id, people[name].id, messageId]);
            assert.equal((await api(people[name], 'GET', '/api/chat/channels')).data.find(item => Number(item.id) === Number(general.id)).unreadCount, 0, name + ': not counted');
            assert.deepEqual([card.kind, card.state, card.room, card.canPress], ['cleaning', 'open', 'ROOM_CLEAN', true], name);
            assert.ok((await feed(people[name])).some(message => message.id === messageId), name);
        }
        for (const name of ['waiter', 'security', 'manager', 'admin', 'offShift']) {
            const person = people[name];
            assert.equal(await see(person, messageId), undefined, name);
            assert.ok(!(await feed(person)).some(message => message.id === messageId), name + ': feed');
            const channel = (await api(person, 'GET', '/api/chat/channels')).data.find(item => Number(item.id) === Number(general.id));
            assert.notEqual(channel.lastMessageContent, 'Потрібне прибирання', name + ': list');
            assert.ok(!(await api(person, 'GET', '/api/chat/search?q=' + encodeURIComponent('Потрібне прибирання'))).data.some(item => Number(item.id) === messageId), name + ': search');
            assert.equal((await api(person, 'GET', `/api/chat/messages/${messageId}/thread`)).status, 404, name + ': thread');
            assert.equal((await api(person, 'POST', `/api/chat-cards/records/${messageId}/cleaned`)).status, 404, name + ': press');
        }
        assert.ok((await api(people.cleaning, 'GET', '/api/chat/search?q=' + encodeURIComponent('Потрібне прибирання'))).data.some(item => Number(item.id) === messageId));
        const { canSeeCardMessage, mayBeLimited } = require('../../services/chatCards/visibility');
        assert.equal(mayBeLimited({ metadata: { recordCard: { kind: 'cleaning' } } }), true, 'the push asks who may have it');
        assert.deepEqual([await canSeeCardMessage(db, people.cleaning.id, messageId), await canSeeCardMessage(db, people.waiter.id, messageId)], [true, false]);
        const reply = await api(people.cleaning, 'POST', `/api/chat/messages/${messageId}/thread`, { content: 'SYNTHETIC_REPLY' });
        assert.ok(reply.status < 300, JSON.stringify(reply.data));
        assert.equal((await say(people.cleaning, general.id, { content: 'x', replyTo: reply.data.id })).status, 400, 'a reply is not quoted into the feed');

        // Two phones at the same moment, then once more; the task may be written on a colleague.
        const presses = await Promise.all([people.cleaning, people.cleaner2, people.cleaning].map(person => api(person, 'POST', `/api/chat-cards/records/${messageId}/cleaned`)));
        assert.deepEqual(presses.map(item => item.status), [200, 200, 200], JSON.stringify(presses.map(item => item.data)));
        const after = await tasksOf(id);
        assert.deepEqual(after.map(row => [row.id, row.status]), [[task.id, 'done']], 'the same task, and no other');
        const { rows: history } = await db.query("SELECT actor_user_id, source_surface FROM task_action_history WHERE task_id = $1 AND action_type = $2", [task.id, require('../../services/taskActionHistory').TASK_ACTION_TYPES.COMPLETED]);
        assert.equal(history.length, 1);
        assert.equal(history[0].source_surface, 'chat_cleaning_card');
        const done = await see(people.cleaner2, messageId);
        assert.equal(done.state, 'done');
        assert.ok(done.doneAt && done.doneBy);
        await checkCleaningCards(db);
        assert.equal((await cleaningCards(task.id)).length, 1);
        await pause(300);
        for (const name of ['waiter', 'security', 'manager']) {
            assert.ok(!JSON.stringify(live[name]).includes('ROOM_CLEAN') && !live[name].some(event => event.payload?.message?.id === messageId), name + ' live');
        }
    });

    await t.test('closed on the tasks page or cancelled: the card follows', async () => {
        const first = await finishEvent();
        const second = await finishEvent();
        await checkCleaningCards(db);
        const [one] = await cleaningCards(first.task.id);
        const [two] = await cleaningCards(second.task.id);
        await updateTaskStatus(first.task.id, 'done', people.cleaning.username, { actor: people.cleaning });
        await db.query("UPDATE tasks SET status = 'cancelled' WHERE id = $1", [second.task.id]);
        await checkCleaningCards(db);
        assert.equal((await see(people.cleaner2, one.message_id)).state, 'done');
        assert.deepEqual(await see(people.cleaner2, two.message_id), { messageId: two.message_id, kind: 'cleaning', state: 'gone' });
        assert.equal((await api(people.cleaning, 'POST', `/api/chat-cards/records/${two.message_id}/cleaned`)).status, 409);
        assert.equal((await db.query('SELECT status FROM tasks WHERE id = $1', [second.task.id])).rows[0].status, 'cancelled');
        assert.deepEqual((await cleaningCards(first.task.id)).concat(await cleaningCards(second.task.id)).map(card => card.state), ['done', 'gone']);
        // A closed task is put into the archive: the card still says who cleaned and when. An unfinished one is gone.
        const finished = await see(people.cleaner2, one.message_id);
        const third = await finishEvent();
        await checkCleaningCards(db);
        const [three] = await cleaningCards(third.task.id);
        await db.query("UPDATE tasks SET status = 'archived', workflow_state = 'archived', archived_at = NOW() WHERE id = ANY($1::int[])", [[first.task.id, third.task.id]]);
        await checkCleaningCards(db);
        assert.deepEqual(await see(people.cleaner2, one.message_id), finished);
        assert.equal((await see(people.cleaner2, three.message_id)).state, 'gone');
    });

    await t.test('no cleaner on shift: the admins on shift; nobody at all: the card waits', async () => {
        await db.query('DELETE FROM staff_schedule WHERE date = $1 AND staff_id = ANY($2::int[])', [today, [people.cleaning.staffId, people.cleaner2.staffId]]);
        const { task } = await finishEvent();
        await db.query('UPDATE tasks SET owner_user_id = NULL WHERE id = $1', [task.id]);
        await checkCleaningCards(db);
        assert.deepEqual(await cleaningCards(task.id), [], 'nobody is on shift');
        await db.query(`INSERT INTO staff_schedule (staff_id, date, shift_start, shift_end, status, profession_key) VALUES ($1, $2, '00:00', '23:59', 'working', 'admin')`, [people.admin.staffId, today]);
        await checkCleaningCards(db);
        const [card] = await cleaningCards(task.id);
        assert.equal((await see(people.admin, card.message_id)).state, 'open');
        for (const name of ['cleaning', 'manager', 'waiter']) assert.equal(await see(people[name], card.message_id), undefined, name);
    });
    assert.ok(future > today);
});
