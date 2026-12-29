'use strict';

require('./helpers/forbid-real-db');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const express = require('express');
const { createLocationConsoleAudioRouting } = require('../services/locationConsoleAudioRouting');
const { createLocationConsoleTelegramWebhook } = require('../services/locationConsoleTelegramWebhook');
const { readParkRozvagPilot } = require('../services/locationConsoleParkRozvagPilot');

const chatId = -701002;
const senderId = 701001;
const location = { locationId: 'fixture-location', locationName: 'Тестова локація' };
const env = { NODE_ENV: 'test', EVENT_GENIX_WINDOWS_TELEGRAM_WEBHOOK_CHAT_ID: String(chatId) };

test('the shared Telegram webhook pilot is opt-in and accepts only an exact group ID', () => {
    const stagingAudio = {};
    assert.equal(createLocationConsoleTelegramWebhook({ env: { ...env, NODE_ENV: 'production' }, stagingAudio }), null);
    assert.equal(createLocationConsoleTelegramWebhook({ env: { NODE_ENV: 'test' }, stagingAudio }), null);
    assert.equal(createLocationConsoleTelegramWebhook({ env }), null);
    assert.throws(() => createLocationConsoleTelegramWebhook({
        env: { NODE_ENV: 'test', EVENT_GENIX_WINDOWS_TELEGRAM_WEBHOOK_CHAT_ID: '701001' }, stagingAudio,
    }), /exact group chat ID/);
});

test('the production rollout requires its own exact configuration and fixes the Windows scope', () => {
    const setting = 'EVENT_GENIX_PARKROZVAG_AUDIO_PILOT';
    const data = {
        chatId: String(chatId), senderId: String(senderId), operatorId: '42',
        stateKey: Buffer.alloc(32, 1).toString('base64url'),
        primaryTokenSha256: '1'.repeat(64), reserveTokenSha256: '2'.repeat(64),
    };
    assert.equal(readParkRozvagPilot({ ...env, NODE_ENV: 'production' }), null);
    assert.equal(readParkRozvagPilot({ ...env, [setting]: JSON.stringify(data) }), null);
    const enabled = additions => readParkRozvagPilot({
        NODE_ENV: 'production', [setting]: JSON.stringify({ ...data, ...additions }),
    });
    assert.throws(() => enabled({ chatId: '1' }), /PARKROZVAG_PILOT_CONFIG_INVALID/);
    assert.throws(() => enabled({ senderId: '0' }), /PARKROZVAG_PILOT_CONFIG_INVALID/);
    assert.throws(() => enabled({ operatorId: '2147483648' }), /PARKROZVAG_PILOT_CONFIG_INVALID/);
    assert.throws(() => enabled({ reserveTokenSha256: data.primaryTokenSha256 }), /PARKROZVAG_PILOT_CONFIG_INVALID/);
    assert.throws(() => enabled({ locationId: 'other' }), /PARKROZVAG_PILOT_CONFIG_INVALID/);
    assert.equal(createLocationConsoleTelegramWebhook({ env: { NODE_ENV: 'production' }, parkRozvagPilot: enabled(), stagingAudio: {} }), null);
    assert.equal(enabled().login.locationId, 'parkrozvag-audio-pilot');
    assert.deepEqual([...enabled().login.operatorIds], ['42']);
});

test('the existing webhook keeps legacy commands and limits /pult to the verified chat, operator and current PC', async t => {
    let state;
    let now = 1_000;
    const routing = createLocationConsoleAudioRouting({
        async initialize(_id, initial) { state = structuredClone(initial); },
        async transact(_id, change) {
            const draft = structuredClone(state);
            const result = change(draft);
            state = draft;
            return result;
        },
    }, { clock: () => now });
    const scope = location.locationId;
    await routing.initialize(scope, { primaryId: 'main', reserveId: 'reserve', ownerId: 'reserve' });
    const playing = { ready: true, active: true, playing: true, announcementActive: false };
    await routing.heartbeat(scope, 'main', { ...playing, active: false, playing: false });
    const reserveHeartbeat = { ...playing, slots: [{ number: 1, name: 'Оголошення', revision: '1'.repeat(64) }] };
    await routing.heartbeat(scope, 'reserve', reserveHeartbeat);

    const databaseCalls = [];
    const pool = {
        async query(sql, params) {
            sql = sql.replace(/\s+/g, ' ').trim();
            databaseCalls.push({ sql, params });
            if (/^INSERT INTO (telegram_known_chats|telegram_known_threads|team_pulse) /.test(sql)) return { rows: [] };
            if (sql.startsWith('SELECT mode,bot_username ')) return { rows: [{ mode: 'write' }] };
            if (sql.startsWith('SELECT user_id FROM telegram_crm_bindings ')) {
                assert.deepEqual(params, [String(senderId)]);
                return { rows: [{ user_id: 42 }] };
            }
            if (sql.includes('telegram_crm_bindings binding')) return { rows: [] };
            assert.deepEqual(params, [42]);
            if (sql.startsWith('SELECT * FROM users ')) return { rows: [{ id: 42, is_active: true }] };
            if (sql.startsWith('SELECT * FROM telegram_crm_bindings ')) {
                return { rows: [{ pilot_enabled: true, telegram_user_id: senderId, verified_at: '2026-12-05', version: 1 }] };
            }
            assert.fail('Unexpected query: ' + sql);
        },
    };
    const dbId = require.resolve('../db');
    require.cache[dbId] = { id: dbId, filename: dbId, loaded: true, exports: { pool } };
    t.after(() => { delete require.cache[dbId]; });
    const legacyCommands = [];
    t.mock.method(require('../services/bot'), 'handleBotCommand', async (...args) => { legacyCommands.push(args); });

    let username = 'Other_bot';
    const pilotToken = '123456:parkrozvag-fixture-token';
    const telegramCalls = [];
    const telegram = require('../services/telegram');
    t.mock.method(telegram, 'getConfiguredChatId', async () => String(chatId));
    t.mock.method(telegram, 'telegramRequest', async (method, payload, options) => {
        telegramCalls.push({ method, payload, options });
        assert(['getMe', 'sendMessage', 'answerCallbackQuery'].includes(method));
        return { ok: true, result: method === 'getMe' ? { username: options?.ownedToken === pilotToken ? username : 'OmniInbox_bot', is_bot: true } : true };
    });
    let grant = 7;
    const app = express();
    app.use(express.json());
    app.locals.locationConsoleTelegramWebhook = createLocationConsoleTelegramWebhook({
        env: { NODE_ENV: 'production', TELEGRAM_BOT_TOKEN: pilotToken },
        parkRozvagPilot: { chatId: String(chatId), senderId: String(senderId), operatorId: '42' },
        pool, location, telegramRequest: telegram.telegramRequest, clock: () => now,
        stagingAudio: {
            routing,
            telegramBinding: { async read() { return { enabled: true, chatId: String(chatId), senderId: String(senderId), revision: 1 }; } },
            async playbackGrantRevision(user, id) {
                assert.equal(user.id, 42);
                assert.equal(id, scope);
                return grant;
            },
        },
    });
    app.use('/api/telegram', require('../routes/telegram'));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');

    const groupMessage = { chat: { id: chatId, type: 'supergroup' }, message_thread_id: 17 };
    const message = (text, from = senderId, id = chatId) => ({
        message: { ...groupMessage, chat: { ...groupMessage.chat, id }, text, from: { id: from } },
    });
    const callback = (data, from = senderId, id = 'fixture-callback') => ({
        callback_query: { id, from: { id: from }, data, message: groupMessage },
    });
    const send = async (update, secret = telegram.WEBHOOK_SECRET) => {
        const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/telegram/webhook', {
            method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
            body: JSON.stringify(update),
        });
        await response.text();
        assert.equal(response.status, secret === telegram.WEBHOOK_SECRET ? 200 : 403);
    };
    await send(message('/pult'), 'invalid-fixture-secret');
    assert.equal(databaseCalls.length, 0);
    assert.equal(telegramCalls.length, 0);

    await send(message('/help'));
    await send(message('/pult@Other_bot'));
    await send(message('/pult', senderId, chatId - 1));
    assert.equal(telegramCalls.length, 0);
    await send(callback('pulse:3'));
    assert(databaseCalls.some(call => call.sql.startsWith('INSERT INTO team_pulse ') && call.params[1] === 3));
    assert.equal(telegramCalls.at(-1).method, 'answerCallbackQuery');

    await send(message('/pult'));
    assert.equal(telegramCalls.at(-1).method, 'getMe');
    assert.deepEqual(legacyCommands.map(call => call[2]), ['/help', '/pult@Other_bot', '/pult', '/pult']);

    username = 'MySuperReport_bot';
    const callsBeforeOtherOperator = telegramCalls.length;
    await send(message('/pult', senderId + 1));
    assert.equal(telegramCalls.length, callsBeforeOtherOperator);
    await send(message('/pult@MySuperReport_bot'));
    const menu = telegramCalls.at(-1).payload;
    assert.equal(String(menu.chat_id), String(chatId));
    assert.equal(menu.message_thread_id, 17);
    await send(callback(menu.reply_markup.inline_keyboard[0][0].callback_data));
    const panel = telegramCalls.at(-1).payload;
    assert.equal(panel.message_thread_id, 17);
    const button = panel.reply_markup.inline_keyboard[0][0].callback_data;
    await send(callback(button, senderId + 1));
    assert.equal(await routing.claimAnnouncement(scope, 'reserve'), null);
    await send(callback(button));
    assert.equal(await routing.claimAnnouncement(scope, 'main'), null);
    const command = await routing.claimAnnouncement(scope, 'reserve');
    assert.equal(command.targetId, 'reserve');
    assert.equal(command.slot, 1);
    assert.equal(command.actorId, '42');
    assert.equal(command.origin, 'telegram');
    assert.equal((await routing.acknowledgeAnnouncement(scope, 'reserve', { ...command, status: 'playing' })).status, 'playing');
    assert.equal((await routing.acknowledgeAnnouncement(scope, 'reserve', { ...command, status: 'played' })).status, 'played');
    await send(callback(button));
    assert.equal(await routing.claimAnnouncement(scope, 'reserve'), null);

    async function openPlayButton() {
        await send(message('/pult'));
        await send(callback(telegramCalls.at(-1).payload.reply_markup.inline_keyboard[0][0].callback_data));
        return telegramCalls.at(-1).payload.reply_markup.inline_keyboard[0][0].callback_data;
    }
    const revokedButton = await openPlayButton();
    grant = 0;
    await send(callback(revokedButton));
    assert.equal(await routing.claimAnnouncement(scope, 'reserve'), null);
    grant = 7;

    const expiredButton = await openPlayButton();
    now += 45_001;
    await routing.heartbeat(scope, 'reserve', reserveHeartbeat);
    await send(callback(expiredButton));
    assert.match(telegramCalls.at(-1).payload.text, /кнопка прострочена/i);

    const offlineButton = await openPlayButton();
    now += 15_001;
    await send(callback(offlineButton));
    assert.match(telegramCalls.at(-1).payload.text, /поза мережею/);
    await routing.heartbeat(scope, 'reserve', reserveHeartbeat);
    await send(callback(offlineButton));
    assert.equal(await routing.claimAnnouncement(scope, 'reserve'), null);

    const priorityButton = await openPlayButton();
    await routing.heartbeat(scope, 'reserve', { ...reserveHeartbeat, announcementActive: true });
    await send(callback(priorityButton));
    assert.match(telegramCalls.at(-1).payload.text, /Триває оголошення/);
    await routing.heartbeat(scope, 'reserve', reserveHeartbeat);
    assert.equal(await routing.claimAnnouncement(scope, 'reserve'), null);

    const queuedBeforePriority = await openPlayButton();
    await send(callback(queuedBeforePriority));
    assert.match(telegramCalls.at(-1).payload.text, /Команду прийнято/);
    // Windows can report a local announcement without claiming a remote command.
    await routing.heartbeat(scope, 'reserve', { ...reserveHeartbeat, announcementActive: true });
    await routing.heartbeat(scope, 'reserve', reserveHeartbeat);
    assert.equal(await routing.claimAnnouncement(scope, 'reserve'), null);
    await send(callback(queuedBeforePriority));
    assert.match(telegramCalls.at(-1).payload.text, /Команду відхилено/);

    const queuedButton = await openPlayButton();
    await send(callback(queuedButton));
    assert.match(telegramCalls.at(-1).payload.text, /Команду прийнято/);
    now += 15_001;
    await routing.heartbeat(scope, 'reserve', reserveHeartbeat);
    assert.equal(await routing.claimAnnouncement(scope, 'reserve'), null);
    await send(callback(queuedButton));
    assert.match(telegramCalls.at(-1).payload.text, /Аудіо-ПК не отримав команду/);

    const assignedButton = await openPlayButton();
    await send(callback(assignedButton));
    const pollId = 'a'.repeat(32);
    const assigned = await routing.claimAnnouncement(scope, 'reserve', pollId);
    assert.ok(assigned);
    now += 15_001;
    await routing.heartbeat(scope, 'reserve', reserveHeartbeat);
    assert.equal(await routing.claimAnnouncement(scope, 'reserve', pollId), null);
    await send(callback(assignedButton));
    assert.match(telegramCalls.at(-1).payload.text, /не підтвердив результат/);
    assert.equal((await routing.acknowledgeAnnouncement(scope, 'reserve', { ...assigned, status: 'played' })).status, 'played');
    const repeat = callback(assignedButton, senderId, 'fixture-repeat-after-finish');
    await send(repeat);
    const repeated = await routing.claimAnnouncement(scope, 'reserve');
    assert(repeated);
    assert.notEqual(repeated.requestId, assigned.requestId);
    assert.equal(repeated.slot, assigned.slot);
    assert.equal(repeated.origin, 'telegram');
    assert.equal((await routing.acknowledgeAnnouncement(scope, 'reserve', { ...repeated, status: 'played' })).status, 'played');
    await send(repeat);
    assert.equal(await routing.claimAnnouncement(scope, 'reserve'), null);
    assert.equal(legacyCommands.length, 5);
    assert.equal(telegramCalls[0].options, undefined);
    assert(telegramCalls.slice(1).every(call => call.options?.ownedToken === pilotToken));
});
