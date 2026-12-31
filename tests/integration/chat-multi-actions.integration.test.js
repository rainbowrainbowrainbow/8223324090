'use strict';

// «Прохання» with «Беру» and forwarding of several messages, against the running app and real PostgreSQL.
// Spec: docs/specs/chat-multi-actions.md. Who may do what: docs/access-decisions/ACCESS-2026-12-29-chat-requests.md
const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { createParkWorkFixture } = require('../helpers/park-work-app-fixture');
const { until, pause } = require('../helpers/chat-event-cards-fixture');

const enabled = process.env.ISOLATED_TEST_DATABASE_VERIFIED_BY_RUNNER === 'true';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('requests and several messages at once', { skip: !enabled }, async t => {
    const f = await createParkWorkFixture(['manager', 'waiter', 'cook', 'cleaning', 'instructor']);
    const { db, api, origin } = f;
    const [manager, waiter, cook, cleaner, instructor] = f.actors;
    const sockets = [];
    t.after(async () => {
        sockets.forEach(socket => socket.terminate());
        await db.end();
        await require('../../db').pool.end();
    });
    let number = 0;
    const newKey = () => `multi-${f.suffix}-${++number}`;
    const newChannel = async (members, kind = '') => {
        const { rows: [channel] } = await db.query(
            `INSERT INTO chat_channels (slug, name, is_default, type, is_announce) VALUES ($1, 'Synthetic multi', false, 'public', $2) RETURNING id`,
            [`multi-${f.suffix}-${++number}`, kind === 'announce']);
        for (const person of members) await db.query('INSERT INTO chat_channel_members (channel_id, user_id) VALUES ($1, $2)', [channel.id, person.id]);
        return Number(channel.id);
    };
    // One person may write twice a second.
    const say = async (person, channel, content, extra = {}) => {
        await pause(520);
        return api(person, 'POST', `/api/chat/channels/${channel}/messages`, { content, ...extra });
    };
    const ask = async (person, channel, content) => {
        const sent = await say(person, channel, content, { request: true, clientMessageId: newKey() });
        assert.equal(sent.status, 201, JSON.stringify(sent.data));
        return sent.data;
    };
    const press = (person, message, action) => api(person, 'POST', `/api/chat-cards/records/${message.id}/${action}`);
    const see = async (person, message) => (await api(person, 'GET', '/api/chat-cards/records?messages=' + message.id)).data.cards[0];
    const tasksOf = async message => (await db.query(
        "SELECT * FROM tasks WHERE source_type = 'chat_message' AND source_id::text = $1 ORDER BY id", [String(message.id)])).rows;
    const texts = async (person, channel) => (await api(person, 'GET', `/api/chat/channels/${channel}/messages`)).data.map(message => message.content);
    const forward = (person, channelId, messages, key = newKey()) => api(person, 'POST', '/api/chat/messages/forward',
        { channelId, messageIds: messages.map(message => message.id), clientMessageId: key });
    const listen = async (person, channelId) => {
        const socket = new WebSocket(origin.replace(/^http/, 'ws') + '/ws');
        sockets.push(socket);
        const events = [];
        socket.on('message', data => events.push(JSON.parse(String(data))));
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        socket.send(JSON.stringify({ type: 'auth', token: person.token }));
        await until(() => events.some(event => event.type === 'auth:success'), 'socket');
        socket.send(JSON.stringify({ type: 'CHAT_JOIN', channelId }));
        await until(() => events.some(event => event.type === 'chat:joined'), 'open chat');
        return events;
    };

    await t.test('a request is an ordinary message; nobody makes a task by asking', async () => {
        const channel = await newChannel([manager, waiter]);
        const key = newKey();
        const send = () => say(manager, channel, 'SYNTHETIC bring water\nto the hall', { request: true, clientMessageId: key });
        const [first, again] = [await send(), await send()];
        assert.deepEqual([first.status, again.status, again.data.id], [201, 200, first.data.id]);
        assert.equal(first.data.content, 'SYNTHETIC bring water\nto the hall');
        assert.deepEqual(first.data.metadata.recordCard, { kind: 'request' });
        assert.deepEqual(await tasksOf(first.data), []);
        assert.deepEqual(await see(waiter, first.data), { messageId: first.data.id, kind: 'request', state: 'free', canTake: true });
        const plain = (await say(manager, channel, 'SYNTHETIC plain', { metadata: { recordCard: { kind: 'request' } } })).data;
        assert.equal(await see(waiter, plain), undefined, 'the client cannot turn a message into a request by itself');
        assert.equal((await press(waiter, plain, 'take')).status, 404, 'an ordinary message cannot be taken');
        const announce = await newChannel([waiter], 'announce');
        assert.equal((await say(waiter, announce, 'SYNTHETIC', { request: true })).status, 403);
    });

    await t.test('four people and a double press at the same moment: one owner, one task', async () => {
        const channel = await newChannel([manager, waiter, cook, cleaner, instructor]);
        const events = await listen(manager, channel);
        const request = await ask(manager, channel, 'SYNTHETIC first wins');
        const team = [waiter, cook, cleaner, instructor];
        const answers = await Promise.all([...team, ...team].map(person => press(person, request, 'take')));
        const winners = new Set(answers.map((one, index) => one.status === 200 ? index % 4 : null).filter(index => index !== null));
        assert.equal(winners.size, 1, JSON.stringify(answers.map(one => [one.status, one.data])));
        const winner = team[[...winners][0]];
        assert.equal(answers.filter(one => one.status === 200).length, 2, 'the second press of the winner is a success too');
        for (const answer of answers.filter(one => one.status !== 200)) {
            assert.equal(answer.status, 409);
            assert.match(answer.data.error, /^Уже взяли: /);
            assert.equal(answer.data.card.state, 'taken');
        }
        const tasks = await tasksOf(request);
        assert.equal(tasks.length, 1);
        assert.deepEqual([tasks[0].owner_user_id, tasks[0].created_by_user_id, tasks[0].title, tasks[0].status].map(String),
            [winner.id, manager.id, 'SYNTHETIC first wins', 'todo'].map(String));
        await until(() => events.some(event => event.type === 'chat:card-changed' && Number(event.payload.messageId) === request.id), 'open pages are told');
        const live = events.find(event => event.type === 'chat:card-changed');
        assert.deepEqual(Object.keys(live.payload).sort(), ['channelId', 'messageId'], 'only numbers travel');

        const card = await see(manager, request);
        assert.equal(card.mine, false);
        assert.ok(card.by && card.at && card.url, 'the author sees who, when and the task');
        const other = await see(team.find(person => person !== winner), request);
        assert.equal(other.url, undefined);
        assert.equal((await press(manager, request, 'done')).status, 409, 'only the person who has it finishes it here');
        assert.equal((await press(manager, request, 'release')).status, 409);

        const listed = (await api(winner, 'GET', '/api/tasks?mine=1')).data;
        assert.ok((listed.tasks || listed).some(task => Number(task.id) === Number(tasks[0].id)), 'the task is in the ordinary list');
        const done = await Promise.all([press(winner, request, 'done'), press(winner, request, 'done')]);
        assert.deepEqual(done.map(one => one.status), [200, 200]);
        assert.equal(done[0].data.card.state, 'done');
        assert.equal((await tasksOf(request))[0].status, 'done');
        assert.equal((await press(cook === winner ? waiter : cook, request, 'take')).status, 409, 'what is done cannot be taken again');
        assert.equal((await tasksOf(request)).length, 1);
    });

    await t.test('«Не зможу» frees the request, the next person gets a live task', async () => {
        const channel = await newChannel([manager, waiter, cook]);
        const request = await ask(manager, channel, 'SYNTHETIC give back');
        assert.equal((await press(waiter, request, 'take')).data.card.mine, true);
        const freed = await press(waiter, request, 'release');
        assert.deepEqual([freed.status, freed.data.card.state], [200, 'free']);
        assert.equal((await press(cook, request, 'take')).data.card.mine, true);
        assert.deepEqual((await tasksOf(request)).map(task => [task.status, Number(task.owner_user_id)]), [['cancelled', waiter.id], ['todo', cook.id]]);
        assert.equal((await press(waiter, request, 'done')).status, 409);
    });

    await t.test('the right to give back is only for the task of the request', async () => {
        const task = await require('../../services/taskEngine').createTask({ title: 'SYNTHETIC other', owner_user_id: waiter.id, created_by: manager.username, created_by_user_id: manager.id },
            { skipNotifications: true });
        const refused = await api(waiter, 'POST', `/api/tasks/${task.id}/cancel`, { releasedByOwner: true });
        assert.equal(refused.status, 403, JSON.stringify(refused.data));
    });

    await t.test('what happens to the task elsewhere is on the card, and open pages are told', async () => {
        const { announceChangedRequests } = require('../../services/chatCards/requests');
        const channel = await newChannel([manager, waiter, cook]);
        const request = await ask(manager, channel, 'SYNTHETIC elsewhere');
        await press(waiter, request, 'take');
        const [task] = await tasksOf(request);
        assert.equal(await announceChangedRequests(db, request.id), 0, 'the press has already told everybody');
        const moved = await api(f.root, 'POST', `/api/tasks/${task.id}/reassign`, { ownerUserId: cook.id });
        assert.equal(moved.status, 200, JSON.stringify(moved.data));
        assert.equal(await announceChangedRequests(db, request.id), 1, 'reassigned');
        assert.equal((await see(cook, request)).mine, true);
        assert.equal((await press(waiter, request, 'done')).status, 409);
        // An owner who left: the next person gets this very task.
        await db.query('UPDATE tasks SET owner_user_id = NULL, assigned_to = NULL, owner = NULL WHERE id = $1', [task.id]);
        assert.equal((await see(waiter, request)).state, 'free');
        assert.equal((await press(waiter, request, 'take')).data.card.mine, true);
        assert.deepEqual((await tasksOf(request)).map(row => [Number(row.id), Number(row.owner_user_id)]), [[Number(task.id), waiter.id]]);
        assert.equal((await api(f.root, 'POST', `/api/tasks/${task.id}/cancel`)).status, 200);
        assert.equal(await announceChangedRequests(db, request.id), 1, 'cancelled');
        assert.equal(await announceChangedRequests(db, request.id), 0, 'nothing changed, nobody is told');
        assert.equal((await see(cook, request)).state, 'free');
    });

    await t.test('a request that is done stays done after its task goes to the archive', async () => {
        const { announceChangedRequests } = require('../../services/chatCards/requests');
        const archive = async id => {
            const answer = await api(f.root, 'POST', '/api/tasks/bulk', { ids: [Number(id)], action: 'archive' });
            assert.equal(answer.status, 200, JSON.stringify(answer.data));
            assert.equal((await db.query('SELECT status FROM tasks WHERE id = $1', [id])).rows[0].status, 'archived');
        };
        const channel = await newChannel([manager, waiter, cook]);
        const request = await ask(manager, channel, 'SYNTHETIC archived after done');
        await press(waiter, request, 'take');
        const finished = (await press(waiter, request, 'done')).data.card;
        assert.equal(finished.state, 'done');
        const [task] = await tasksOf(request);
        await archive(task.id);
        assert.equal(await announceChangedRequests(db, request.id), 0, 'nothing changed for the chat');
        const { revision: before, ...shown } = finished;
        const { revision: after, ...now } = await see(cook, request);
        assert.deepEqual(now, shown, 'the same person and time');
        const again = await press(cook, request, 'take');
        assert.deepEqual([again.status, again.data.card.state], [409, 'done']);
        assert.equal((await tasksOf(request)).length, 1);
        // Brought back from the archive, the task is open again and still has its owner.
        assert.equal((await api(f.root, 'POST', '/api/tasks/bulk', { ids: [Number(task.id)], action: 'restore' })).status, 200);
        assert.equal((await see(waiter, request)).state, 'taken');
        // Archived without being done: nobody is doing it, so the request asks again.
        await archive(task.id);
        assert.equal((await see(cook, request)).state, 'free');
        assert.equal((await press(cook, request, 'take')).data.card.mine, true);
        assert.equal((await tasksOf(request)).length, 2);
    });

    await t.test('strangers and a deleted message', async () => {
        const channel = await newChannel([manager, waiter]);
        const request = await ask(manager, channel, 'SYNTHETIC secret request');
        assert.equal(await see(cook, request), undefined);
        for (const action of ['take', 'done', 'release']) {
            const answer = await press(cook, request, action);
            assert.equal(answer.status, 404);
            assert.doesNotMatch(JSON.stringify(answer.data), /SYNTHETIC/);
        }
        assert.equal((await api(manager, 'DELETE', '/api/chat/messages/' + request.id)).status, 200);
        assert.equal((await press(waiter, request, 'take')).status, 404);
        assert.deepEqual(await tasksOf(request), []);
    });

    await t.test('the task form cannot make a second task of a request', async () => {
        const channel = await newChannel([manager, waiter]);
        const request = await ask(manager, channel, 'SYNTHETIC no form');
        const made = await api(manager, 'POST', '/api/tasks', { title: 'SYNTHETIC by form', owner_user_id: manager.id, source_type: 'chat_message', source_id: String(request.id) });
        assert.deepEqual([made.status, made.data.code], [409, 'CHAT_REQUEST_TASK'], JSON.stringify(made.data));
        assert.deepEqual(await tasksOf(request), []);
    });

    await t.test('several messages: the same order, one copy each, files too', async () => {
        const from = await newChannel([manager, waiter]);
        const to = await newChannel([waiter, cook]);
        const events = await listen(cook, to);
        const one = (await say(manager, from, 'SYNTHETIC one')).data;
        const form = new FormData();
        form.set('file', new Blob([PNG], { type: 'image/png' }), 'Схема.png');
        form.set('clientMessageId', newKey());
        const uploaded = await fetch(`${origin}/api/chat/channels/${from}/upload`, { method: 'POST', headers: { Authorization: `Bearer ${manager.token}` }, body: form });
        const file = await uploaded.json();
        assert.equal(uploaded.status, 201, JSON.stringify(file));
        const request = await ask(manager, from, 'SYNTHETIC three');
        const key = newKey();
        const picked = [request, one, file]; // chosen in another order
        const answers = await Promise.all([forward(waiter, to, picked, key), forward(waiter, to, picked, key)]);
        for (const answer of answers) {
            assert.deepEqual(answer.data.failed, [], JSON.stringify(answer.data));
            assert.deepEqual(answer.data.sent.map(item => item.messageId), [one.id, file.id, request.id]);
        }
        assert.deepEqual((await texts(cook, to)), ['SYNTHETIC one', file.content, 'SYNTHETIC three'], 'two presses, one copy of each');
        const copies = (await api(cook, 'GET', `/api/chat/channels/${to}/messages`)).data;
        assert.ok(copies.every(copy => copy.metadata.forwarded && Number(copy.userId) === waiter.id));
        assert.equal(copies[2].metadata.recordCard, undefined, 'a forwarded request is only words');
        const opened = await fetch(origin + copies[1].metadata.file.url.replace('/uploads/chat/', '/api/chat/uploads/'), { headers: { Authorization: `Bearer ${cook.token}` } });
        assert.equal(opened.status, 200);
        assert.equal(copies[1].metadata.file.name, 'Схема.png');
        await until(() => events.filter(event => event.type === 'chat:message').length === 3, 'every copy is live once');
    });

    await t.test('what a person cannot see is not forwarded and not described; the rest goes', async () => {
        const secret = await newChannel([manager]);
        const from = await newChannel([manager, waiter]);
        const to = await newChannel([waiter, cook]);
        const hidden = (await say(manager, secret, 'SYNTHETIC hidden')).data;
        const gone = (await say(manager, from, 'SYNTHETIC gone')).data;
        const fine = (await say(manager, from, 'SYNTHETIC fine')).data;
        await api(manager, 'DELETE', '/api/chat/messages/' + gone.id);
        const answer = await forward(waiter, to, [hidden, gone, fine]);
        assert.deepEqual(answer.data.failed, [{ messageId: hidden.id, code: 'not_found' }, { messageId: gone.id, code: 'not_found' }]);
        assert.doesNotMatch(JSON.stringify(answer.data), /hidden|SYNTHETIC gone/);
        assert.deepEqual(await texts(cook, to), ['SYNTHETIC fine']);
        // A card of the general chat that only some people have.
        await db.query("INSERT INTO chat_record_cards (message_id, kind, record_id, limited) VALUES ($1, 'cleaning', '1', true)", [fine.id]);
        await db.query(`UPDATE chat_messages SET metadata = '{"recordCard":{"kind":"cleaning"}}' WHERE id = $1`, [fine.id]);
        assert.deepEqual((await forward(waiter, to, [fine])).data.failed, [{ messageId: fine.id, code: 'not_found' }]);
        assert.equal((await forward(waiter, secret, [fine])).status, 403);
        assert.equal((await forward(waiter, await newChannel([waiter], 'announce'), [fine])).status, 403);
        assert.equal((await forward(waiter, to, [])).status, 400);
        assert.equal((await forward(waiter, to, Array.from({ length: 31 }, (_, i) => ({ id: i + 1 })))).data.code, 'too_many');
        assert.equal((await api(waiter, 'POST', '/api/chat/messages/forward', { channelId: to, messageIds: [fine.id] })).status, 400, 'no key, no sending');
    });

    await t.test('the limit of a minute stops the rest and a later press sends only what is missing', async () => {
        const from = await newChannel([manager, waiter]);
        const to = await newChannel([waiter, cook]);
        await db.query(`INSERT INTO chat_messages (channel_id, user_id, seq, content) SELECT $1, $2, number, 'SYNTHETIC ' || number FROM generate_series(1, 70) number`, [from, manager.id]);
        const { rows } = await db.query('SELECT id FROM chat_messages WHERE channel_id = $1 ORDER BY seq', [from]);
        assert.equal((await forward(waiter, to, rows.slice(0, 30))).data.sent.length, 30);
        const key = newKey();
        assert.equal((await forward(waiter, to, rows.slice(30, 45), key)).data.sent.length, 15);
        const rest = await forward(waiter, to, rows.slice(45, 70), newKey());
        assert.equal(rest.data.sent.length, 15);
        assert.equal(rest.data.failed.length, 10);
        assert.ok(rest.data.failed.every(item => item.code === 'rate_limited'));
        const again = await forward(waiter, to, rows.slice(30, 45), key);
        assert.equal(again.data.sent.length, 15, 'a repeated press does not count against the limit');
        assert.equal(Number((await db.query('SELECT COUNT(*) FROM chat_messages WHERE channel_id = $1', [to])).rows[0].count), 60);
    });
});
