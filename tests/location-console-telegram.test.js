'use strict';

const assert = require('node:assert/strict');
const net = require('node:net');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { createLocationConsoleTelegram } = require('../services/locationConsoleTelegram');

const actor = { senderId: '701001', chatId: '-701002' };
const location = 'test-location';
const authorized = async (identity, locationId) => (
    identity.senderId === actor.senderId && identity.chatId === actor.chatId && locationId === location
        ? { operatorId: 'fixture-operator', canPlay: true } : null
);
const getSlots = async () => [{ number: 1, name: 'Тестовий слот', ready: true }];
// Panels no longer carry «Статус»; old messages still have it with the same button id.
const oldStatusData = data => data.replace('location_slot:v1:', 'location_status:v1:');
const callback = (data, sender = actor.senderId, chat = actor.chatId) => ({
    callback_query: { data, from: { id: Number(sender) }, message: { chat: { id: Number(chat) } } },
});

test('one permitted Telegram button dispatches once and reports playback from its original peer', async () => {
    let dispatches = 0;
    let expires;
    let playback = 'playing';
    const service = createLocationConsoleTelegram({
        lookupBinding: authorized, getSlots,
        async dispatch(command) {
            dispatches += 1;
            expires = new Date(command.expiresAt).getTime();
            assert.equal(command.operatorId, 'fixture-operator');
            return { status: 'accepted', peerId: 'fixture-reserve' };
        },
        async playbackStatus({ peerId }) {
            assert.equal(peerId, 'fixture-reserve');
            return { status: playback };
        },
    });
    const menu = await service.openPanel(actor, location);
    assert.equal(menu.inline_keyboard[0].length, 1, 'the slot row has no «Статус» button');
    const [playButton] = menu.inline_keyboard[0];
    const data = playButton.callback_data;
    const statusData = oldStatusData(data);
    assert(Buffer.byteLength(data) <= 64);
    assert(Buffer.byteLength(statusData) <= 64);
    assert.equal((await service.handleCallback(callback(statusData))).status, 'idle');
    assert.equal((await service.handleCallback(callback(statusData, '99'))).status, 'rejected');
    assert.equal(dispatches, 0);
    assert.equal((await service.handleCallback(callback(data, '99'))).status, 'rejected');
    assert.equal((await service.handleCallback(callback(data, actor.senderId, '88'))).status, 'rejected');
    const responses = await Promise.all([service.handleCallback(callback(data)), service.handleCallback(callback(data))]);
    assert.deepEqual(responses.map(x => x.status).sort(), ['accepted', 'playing']);
    playback = 'played';
    assert.equal((await service.handleCallback(callback(statusData))).status, 'played');
    assert.equal(dispatches, 1);
    assert(expires > Date.now());
});

test('ParkRozvag replays completed audio on a new click and deduplicates delivered callbacks', async () => {
    const requests = [];
    const statuses = new Map();
    const service = createLocationConsoleTelegram({
        lookupBinding: authorized, getSlots, repeatCompleted: true,
        async dispatch(request) {
            requests.push(request.requestId);
            statuses.set(request.requestId, 'playing');
            return { status: 'accepted', peerId: 'fixture-reserve' };
        },
        async playbackStatus({ requestId }) { return { status: statuses.get(requestId) }; },
    });
    const { inline_keyboard: [[play]] } = await service.openPanel(actor, location);
    const status = { callback_data: oldStatusData(play.callback_data) };
    const click = (id, data = play.callback_data) => {
        const update = callback(data);
        update.callback_query.id = id;
        return service.handleCallback(update);
    };

    assert.equal((await click('first')).status, 'accepted');
    assert.equal((await click('during-first')).status, 'playing');
    statuses.set(requests[0], 'played');
    assert.equal((await click('first')).status, 'played');
    assert.equal((await click('during-first')).status, 'played');
    assert.equal((await click('view-result', status.callback_data)).status, 'played');
    assert.equal(requests.length, 1);

    const simultaneous = await Promise.all([click('second'), click('second'), click('second-double-click')]);
    assert(simultaneous.some(result => result.status === 'accepted'));
    assert.equal(requests.length, 2);
    assert.notEqual(requests[0], requests[1]);
    statuses.set(requests[1], 'played');
    assert.equal((await click('second')).status, 'played');
    assert.equal((await click('second-double-click')).status, 'played');
    assert.equal((await click('first')).status, 'played');
    assert.equal(requests.length, 2);

    assert.equal((await click('third')).status, 'accepted');
    statuses.set(requests[2], 'unknown');
    assert.equal((await click('uncertain')).status, 'unknown');
    assert.equal(requests.length, 3);
});


test('revoked and expired Telegram buttons cannot dispatch, and lost acknowledgements do not retry', async () => {
    let instant = Date.now();
    let allowed = true;
    let dispatches = 0;
    const service = createLocationConsoleTelegram({
        clock: () => instant,
        lookupBinding: async (...args) => allowed ? authorized(...args) : null,
        getSlots,
        async dispatch() { dispatches += 1; throw new Error('Connection interrupted'); },
        async playbackStatus() { throw new Error('No assigned peer'); },
    });
    const data = (await service.openPanel(actor, location)).inline_keyboard[0][0].callback_data;
    allowed = false;
    assert.equal((await service.handleCallback(callback(data))).status, 'rejected');
    assert.equal(dispatches, 0);
    allowed = true;
    assert.equal((await service.handleCallback(callback(data))).status, 'unknown');
    assert.equal((await service.handleCallback(callback(data))).status, 'unknown');
    assert.equal(dispatches, 1);
    const untouched = (await service.openPanel(actor, location)).inline_keyboard[0][0].callback_data;
    instant += 45_001;
    assert.equal((await service.handleCallback(callback(untouched))).status, 'expired');
    assert.equal(dispatches, 1);
});

async function contact(peer, message) {
    const connectDeadline = Date.now() + 10_000;
    while (true) {
        try {
            return await contactOnce(peer, message);
        } catch (error) {
            if (error.code !== 'ENOENT' || error.syscall !== 'connect' || Date.now() >= connectDeadline) throw error;
            await delay(125);
        }
    }
}

function contactOnce(peer, message) {
    return new Promise((resolve, reject) => {
        const pipe = "\\\\.\\pipe\\ParkAudio_AlertOrderPrototypeStudio_" + peer + '_' + process.env.EVENT_GENIX_TEST_AUDIO_PIPES;
        const socket = net.createConnection(pipe);
        let response = '';
        socket.setEncoding('utf8');
        socket.setTimeout(12_000, () => socket.destroy(new Error('Preview pipe timed out')));
        socket.once('error', reject);
        socket.once('connect', () => socket.write(JSON.stringify({ version: 2, mode: 'test', ...message }) + '\n'));
        socket.on('data', chunk => {
            response += chunk;
            const index = response.indexOf('\n');
            if (index < 0) return;
            socket.destroy();
            try { resolve(JSON.parse(response.slice(0, index))); }
            catch (error) { reject(error); }
        });
        socket.once('end', () => reject(new Error('Preview pipe closed without a response')));
    });
}

test('synthetic Telegram callback plays on the real silent reserve executor', {
    skip: !process.env.EVENT_GENIX_TEST_AUDIO_PIPES,
    timeout: 40_000,
}, async () => {
    const route = (action, announcementId = '') => ({
        command: 'location-route', action, announcementId, requestId: 'telegram-smoke',
    });
    let primary;
    for (let i = 0; i < 48; i += 1) {
        primary = (await contact('Location', route('probe'))).data;
        if (primary?.playing) break;
        await delay(125);
    }
    assert.equal(primary?.playing, true, 'Primary playback did not start');
    const moved = await contact('Location', route('select', 'LocationReserve'));
    assert.equal(moved.data?.id, 'LocationReserve', moved.message);
    assert.equal(moved.data?.playing, true);
    const remote = await contact('LocationReserve', { command: 'snapshot' });
    assert.equal(remote.data?.forceSilent, true);
    for (let i = 0; i < 40; i += 1) {
        const snapshot = await contact('LocationReserve', { command: 'snapshot' });
        if (snapshot.data?.slots?.some(x => x.number === 1 && x.ready)) break;
        await delay(125);
    }
    let dispatches = 0;
    let peer;
    const service = createLocationConsoleTelegram({
        lookupBinding: authorized, getSlots,
        async dispatch(command) {
            dispatches += 1;
            const result = await contact('Location', { ...command, command: 'location-telegram', action: 'dispatch' });
            peer = result.data;
            return { status: result.status, peerId: result.data };
        },
        async playbackStatus({ peerId, requestId }) {
            return contact(peerId, { command: 'location-telegram', action: 'status', requestId });
        },
    });
    const data = (await service.openPanel(actor, location)).inline_keyboard[0][0].callback_data;
    assert.equal((await service.handleCallback(callback(data))).status, 'accepted');
    assert.equal(peer, 'LocationReserve');
    let status;
    for (let i = 0; i < 50; i += 1) {
        status = (await service.handleCallback(callback(data))).status;
        if (status === 'played') break;
        assert(['accepted', 'playing'].includes(status), 'Unexpected status from reserve: ' + status);
        await delay(120);
    }
    assert.equal(status, 'played');
    const finalSnapshot = await contact(peer, { command: 'snapshot' });
    assert(finalSnapshot.data.announcementHistory.some(event => event.origin === 'telegram' && event.result === 'Завершено'));
    assert.equal(dispatches, 1);
    assert.equal((await contact('Location', route('probe'))).data?.active, false);
    const expired = await contact('Location', {
        command: 'location-telegram', action: 'dispatch', slot: 1,
        expiresAt: new Date(Date.now() - 1000).toISOString(), requestId: '01f58de9234a4f6b8cffaeb4ab6a9b4c',
    });
    assert.equal(expired.status, 'expired');
});
test('an already dispatched button can show a late result without another dispatch', async () => {
    let instant = 1_000;
    let dispatches = 0;
    const service = createLocationConsoleTelegram({
        clock: () => instant,
        lookupBinding: authorized,
        getSlots,
        async dispatch() {
            dispatches += 1;
            return { status: 'accepted', peerId: 'fixture-reserve' };
        },
        async playbackStatus() { return { status: 'played' }; },
    });
    const getButton = async () => (await service.openPanel(actor, location)).inline_keyboard[0][0].callback_data;
    const dispatched = await getButton();
    const untouched = await getButton();
    assert.equal((await service.handleCallback(callback(dispatched))).status, 'accepted');
    instant += 45_001;
    assert.equal((await service.handleCallback(callback(untouched))).status, 'expired');
    assert.equal((await service.handleCallback(callback(dispatched))).status, 'played');
    assert.equal(dispatches, 1);
});

test('Telegram update handler presents only authorized locations and reports the original slot result', async () => {
    const { createLocationConsoleTelegramUpdateHandler } = require('../services/locationConsoleTelegram');
    const outgoing = [];
    const message = (text, sender = actor.senderId, chat = actor.chatId) => ({
        message: { from: { id: Number(sender) }, chat: { id: Number(chat) }, text },
    });
    let allowed = true;
    let dispatches = 0;
    let now = 1_000;
    const panel = createLocationConsoleTelegram({
        lookupBinding: (...args) => allowed ? authorized(...args) : null,
        getSlots,
        dispatch: async () => { dispatches += 1; return { status: 'accepted', peerId: 'reserve' }; },
        playbackStatus: async () => ({ status: 'played' }),
        clock: () => now,
    });
    const handle = createLocationConsoleTelegramUpdateHandler({
        panel,
        listLocations: async identity => (await authorized(identity, location)) ? [{ id: location, name: 'Тестова зала' }] : [],
        telegramRequest: async (method, payload) => { outgoing.push({ method, ...payload }); },
        botUsername: 'TestEventGenixBot',
        clock: () => now,
    });
    const press = (data, sender, chat) => {
        const update = callback(data, sender, chat);
        update.callback_query.id = 'query-' + outgoing.length;
        return handle(update);
    };

    assert.equal(await handle(message('/pult@AnotherBot')), false);
    assert.equal(await press('another-feature:1'), false);
    assert.equal(await handle(message('/pult', '99')), true);
    assert.equal(outgoing.at(-1).reply_markup, undefined);
    assert.equal(await handle(message('/pult@TestEventGenixBot')), true);
    const menu = outgoing.at(-1);
    assert.equal(menu.method, 'sendMessage');
    assert.equal(menu.chat_id, actor.chatId);
    assert.equal(menu.reply_markup.inline_keyboard[0][0].text, 'Тестова зала');
    const locationButton = menu.reply_markup.inline_keyboard[0][0].callback_data;
    assert(Buffer.byteLength(locationButton) <= 64);

    assert.equal(await press(locationButton, '99'), true);
    assert.match(outgoing.at(-1).text, /інший оператор/);
    assert.equal(await press(locationButton, actor.senderId, '99'), true);
    assert.match(outgoing.at(-1).text, /інший оператор/);
    assert.equal(await press(locationButton), true);
    assert.equal(outgoing.at(-2).method, 'answerCallbackQuery');
    const [playButton, statusButton] = outgoing.at(-1).reply_markup.inline_keyboard[0];
    assert.equal(statusButton, undefined);
    assert.match(outgoing.at(-1).text, /Статус з’явиться в цьому повідомленні/);
    const slot = playButton.callback_data;
    const status = oldStatusData(slot);
    assert.equal(await press(status), true);
    assert.match(outgoing.at(-1).text, /ще не надсилали/);
    assert.doesNotMatch(outgoing.at(-1).text, / ID /);
    assert.equal(dispatches, 0);
    assert.equal(await press(slot), true);
    assert.match(outgoing.at(-1).text, /Команду прийнято/);
    const reference = ' ID ' + slot.slice(-8).toUpperCase();
    assert.ok(outgoing.at(-1).text.endsWith(reference));
    assert.equal(await press(status), true);
    assert.match(outgoing.at(-1).text, /відтворено повністю/);
    assert.ok(outgoing.at(-1).text.endsWith(reference) && outgoing.at(-1).text.length <= 200);
    assert.equal(dispatches, 1);

    allowed = false;
    await press(locationButton);
    assert.match(outgoing.at(-1).text, /доступ до пульта не надано/);
    await press(status);
    assert.match(outgoing.at(-1).text, /більше не діє/);
    assert.doesNotMatch(outgoing.at(-1).text, / ID /);
    assert.equal(dispatches, 1);

    now += 5 * 60_000;
    await press(locationButton);
    assert.match(outgoing.at(-1).text, /Меню прострочене/);
});
