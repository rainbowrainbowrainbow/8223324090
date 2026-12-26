'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const express = require('express');
const { useLocationConsoleAuth } = require('../middleware/locationConsoleAuth');
const { test } = require('node:test');
const { createLocationConsolePilot } = require('./fixtures/location-console-pilot');
const { createLocationConsolePermissions } = require('../services/locationConsolePermissions');
const { createPgAudioRouteStore, createLocationConsoleAudioRouting } = require('../services/locationConsoleAudioRouting');
const { readConfig: readTelegramWorkerConfig, runStagingTelegram } = require('../scripts/run-location-console-staging-telegram');
const { createLocationConsoleTelegramBinding } = require('../services/locationConsoleTelegramBinding');
const { readParkRozvagPilot } = require('../services/locationConsoleParkRozvagPilot');

test('the Telegram backup checks the verified CRM identity and current location permission for each click', {
    skip: !process.env.EG_TG_TEST_DATABASE_PORT, timeout: 25_000,
}, async t => {
    const { Pool } = require('pg');
    const pool = new Pool({
        host: '127.0.0.1', port: Number(process.env.EG_TG_TEST_DATABASE_PORT),
        user: 'eg_tg_fixture', password: process.env.EG_TG_TEST_DATABASE_PASSWORD, database: 'postgres',
    });
    t.after(() => pool.end());
    const { rows: [identity] } = await pool.query('SELECT current_user AS name');
    assert.equal(identity.name, 'eg_tg_fixture');
    await pool.query('CREATE TABLE users (id integer PRIMARY KEY, is_active boolean NOT NULL); CREATE TABLE tasks (id integer PRIMARY KEY)');
    await pool.query(await fs.readFile(path.resolve(__dirname, '../db/migrations/410_telegram_crm_identity.sql'), 'utf8'));
    for (const migration of [
        '439_location_console_audio_routes.sql', '442_location_console_audio_permissions.sql',
        '443_location_console_audio_permission_management.sql', '446_location_console_telegram_binding.sql',
        '447_location_console_telegram_status.sql',
    ])
        await pool.query(await fs.readFile(path.resolve(__dirname, '../db/migrations', migration), 'utf8'));
    await pool.query(`
        INSERT INTO users VALUES (42, true), (43, true), (44, true), (45, true), (46, false);
        INSERT INTO telegram_crm_settings (mode, bot_username) VALUES ('write', 'isolated_test_bot');
        INSERT INTO telegram_crm_bindings (user_id,pilot_enabled,proposed_telegram_id) VALUES (42,true,701001);
        INSERT INTO location_console_audio_routes (scope_id,state) VALUES ('fixture-location','{}'), ('other-location','{}');
        INSERT INTO location_console_audio_permissions (user_id,scope_id,can_select,can_play) VALUES (42,'fixture-location',true,true), (43,'fixture-location',false,true), (42,'other-location',false,false);
        INSERT INTO location_console_audio_permissions (user_id,scope_id,can_manage)
            VALUES (44,'fixture-location',true), (43,'other-location',true);
    `);
    const stateDirectory = path.resolve(process.env.EG_TG_TEST_STATE_DIRECTORY);
    const scopeId = 'fixture-location';
    const primary = { id: 'fixture-main', token: randomUUID() };
    const reserve = { id: 'fixture-backup', token: randomUUID() };
    const telegramFixtureToken = randomUUID();
    const permissions = createLocationConsolePermissions({ pool });
    const rights = (id, locationId = scopeId) => permissions.resolvePermissions({ id }, { locationId });
    assert.deepEqual(await rights(42), { canSelect: true, canPlay: true });
    assert.deepEqual(await rights(43), { canSelect: false, canPlay: true });
    assert.deepEqual(await rights(44), { canSelect: false, canPlay: false });
    assert.deepEqual(await rights(42, 'other-location'), { canSelect: false, canPlay: false });
    assert.deepEqual(await rights(42, '../invalid'), { canSelect: false, canPlay: false });
    assert.deepEqual(await rights('2147483648'), { canSelect: false, canPlay: false });
    assert.deepEqual(await rights('42 OR 1=1'), { canSelect: false, canPlay: false });
    let crmReachable = true;
    const telegramAccessPool = {
        query(...args) {
            if (!crmReachable) return Promise.reject(Object.assign(new Error('Fixture connection lost'), { code: 'ECONNREFUSED' }));
            return pool.query(...args);
        },
    };
    const app = await createLocationConsolePilot({
        stateDirectory, scopeId, primary, reserve, operatorToken: randomUUID(),
        telegramFixtureToken, telegramActor: { senderId: '701001', chatId: '-701002' },
        telegramCrmAccess: { pool: telegramAccessPool, playbackGrantRevision: permissions.playbackGrantRevision },
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const origin = 'http://127.0.0.1:' + server.address().port;
    async function post(url, token, value) {
        const result = await fetch(origin + url, { method: 'POST',
            headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            body: JSON.stringify(value) });
        assert.equal(result.status, 200);
        return result.json();
    }
    const poll = result => post('/audio/poll', primary.token, {
        deviceId: primary.id, ready: true, active: true, playing: true, announcementActive: false, canClaim: true,
        pollId: randomUUID().replaceAll('-', ''), slots: [{ number: 1, name: 'Слот', revision: '1'.repeat(64) }], result,
    });
    const telegram = update => post('/fixture/telegram', telegramFixtureToken, update);
    const sender = 701001, allowedChat = -701002;
    const menu = (chat = allowedChat, actor = sender) => telegram({
        message: { from: { id: actor }, chat: { id: chat }, text: '/pult' },
    });
    const press = data => telegram({
        callback_query: { id: randomUUID(), data, from: { id: sender }, message: { chat: { id: allowedChat } } },
    });
    const reply = data => data.replies.at(-1).payload;
    const keyboard = data => reply(data).reply_markup?.inline_keyboard;
    const open = async () => {
        const home = keyboard(await menu());
        assert.equal(home.length, 1);
        return keyboard(await press(home[0][0].callback_data))[0];
    };
    const denied = async buttons => {
        for (const button of buttons) assert.match(reply(await press(button.callback_data)).text, /більше не діє/);
        assert.equal((await poll(null)).command, null);
    };
    await poll(null);
    assert.equal(keyboard(await menu()), undefined);
    await pool.query(`UPDATE telegram_crm_bindings SET telegram_user_id=701001, verified_at=NOW() WHERE user_id=42`);
    assert.equal(keyboard(await menu(-701099)), undefined);
    assert.equal(keyboard(await menu(allowedChat, 701099)), undefined);

    const beforeRevoke = await open();
    await pool.query("UPDATE location_console_audio_permissions SET can_play=false WHERE user_id=42 AND scope_id='fixture-location'");
    assert.deepEqual(await rights(42), { canSelect: true, canPlay: false });
    await denied(beforeRevoke);
    assert.equal(keyboard(await menu()), undefined);
    await pool.query("UPDATE location_console_audio_permissions SET can_play=true WHERE user_id=42 AND scope_id='fixture-location'");

    const beforeRelink = await open();
    await pool.query('UPDATE telegram_crm_bindings SET version=version+1 WHERE user_id=42');
    await denied(beforeRelink);

    const beforeDisable = await open();
    await pool.query("UPDATE telegram_crm_settings SET mode='read'");
    await denied(beforeDisable);
    assert.equal(keyboard(await menu()), undefined);
    await pool.query("UPDATE telegram_crm_settings SET mode='write'");

    const beforeDeactivate = await open();
    await pool.query('UPDATE users SET is_active=false WHERE id=42');
    assert.deepEqual(await rights(42), { canSelect: false, canPlay: false });
    await denied(beforeDeactivate);
    await pool.query('UPDATE users SET is_active=true WHERE id=42');

    const [beforeOutage] = await open();
    crmReachable = false;
    assert.match(reply(await press(beforeOutage.callback_data)).text, /CRM тимчасово не підтверджує права/);
    assert.equal(keyboard(await menu()), undefined);
    assert.doesNotMatch(reply(await menu(allowedChat, 701099)).text, /CRM тимчасово/);
    assert.equal((await poll(null)).command, null);
    crmReachable = true;

    const [play, status] = await open();
    assert.match(reply(await press(play.callback_data)).text, /Команду прийнято/);
    const { command } = await poll(null);
    assert.equal(command.action, 'announce');
    const state = path.join(stateDirectory, 'route-state.json');
    const recorded = JSON.parse(await fs.readFile(state, 'utf8')).route.announcements;
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].actorId, '42');
    assert.equal(recorded[0].origin, 'telegram');
    const result = { commandId: command.commandId, requestId: command.requestId, generation: command.generation,
        kind: 'announcement', status: 'playing', active: true, playing: true };
    await poll(result);
    await poll({ ...result, status: 'played' });
    assert.match(reply(await press(status.callback_data)).text, /відтворено повністю/);
    assert.match(reply(await press(play.callback_data)).text, /відтворено повністю/);
    assert.equal((await poll(null)).command, null);
    assert.equal(JSON.parse(await fs.readFile(state, 'utf8')).route.announcements.length, 1);

    const operatorActions = [];
    const windows = express();
    windows.use(express.json());
    const resolveAuthorization = value => async (locationId, body) => {
        operatorActions.push([value, locationId, body.actorId]);
        return { status: 'accepted' };
    };
    useLocationConsoleAuth(windows, {
        env: {
            NODE_ENV: 'test',
            EVENT_GENIX_WINDOWS_AUTH_LOCAL: JSON.stringify({
                deviceId: primary.id, locationId: scopeId, locationName: 'Тест', operatorIds: ['42', '43', '44'],
            }),
        },
        authenticateToken(req, res, next) {
            const match = /^Bearer crm-fixture-(42|43|44)$/.exec(req.get('authorization') || '');
            if (!match) return res.sendStatus(401);
            req.user = { id: Number(match[1]), sessionTokenId: Number(match[1]), exp: Math.floor(Date.now() / 1000) + 600 };
            return next();
        },
        canReadCertificates: () => true,
        isCrmSessionActive: async (userId, sessionId) => userId === sessionId,
        businessContext: 'event_genix',
        audioControl: {
            routing: { request: resolveAuthorization('select'), queueAnnouncement: resolveAuthorization('announce') },
            resolvePermissions: permissions.resolvePermissions,
            managePermissions: permissions.managePermissions,
        },
    });
    const windowsServer = windows.listen(0, '127.0.0.1');
    await once(windowsServer, 'listening');
    t.after(() => { windowsServer.closeAllConnections(); windowsServer.close(); });
    const windowsOrigin = 'http://127.0.0.1:' + windowsServer.address().port;
    const sessionPath = windowsOrigin + '/api/location-console/session/';
    async function createOperatorSession(operatorId) {
        const callback = 'http://127.0.0.1:51125/event-genix/operator/callback';
        const verifier = 'W'.repeat(43);
        const parameters = new URLSearchParams({
            response_type: 'code', prompt: 'select_account', code_challenge_method: 'S256',
            code_challenge: createHash('sha256').update(verifier).digest('base64url'),
            state: 'S'.repeat(43), redirect_uri: callback, device_id: primary.id, location_id: scopeId,
        });
        const page = await fetch(sessionPath + 'authorize?' + parameters);
        const ticket = (await page.text()).match(/data-ticket="([^"]+)"/)[1];
        const approval = await fetch(sessionPath + 'authorize', {
            method: 'POST', headers: { origin: windowsOrigin, 'content-type': 'application/json',
                authorization: 'Bearer crm-fixture-' + operatorId },
            body: JSON.stringify({ ticket, action: 'approve', operatorId }),
        });
        assert.equal(approval.status, 200);
        const code = new URL((await approval.json()).callback).searchParams.get('code');
        const exchange = await fetch(sessionPath + 'exchange', {
            method: 'POST', body: new URLSearchParams({
                grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: callback,
                device_id: primary.id, location_id: scopeId,
            }),
        });
        assert.equal(exchange.status, 200);
        return (await exchange.json()).accessToken;
    }
    const a = await createOperatorSession('42');
    const b = await createOperatorSession('43');
    const manager = await createOperatorSession('44');
    const permission = (target, token, change) => fetch(sessionPath + 'audio/operators/' + target + '/permissions', {
        method: change ? 'PUT' : 'GET', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: change ? JSON.stringify(change) : undefined,
    });
    const grant = { canSelect: true, canPlay: false, expectedRevision: 0 };
    assert.equal((await permission(45, b)).status, 403);
    assert.equal((await permission(45, b, grant)).status, 403);
    assert.equal((await permission(45, 'invalid', grant)).status, 401);
    assert.equal((await permission(46, manager)).status, 404);
    assert.equal((await permission(999, manager, grant)).status, 404);
    assert.equal((await permission(45, manager, { ...grant, canManage: true })).status, 400);
    assert.equal((await permission(45, manager, { ...grant, scopeId: 'other-location' })).status, 400);
    assert.equal((await permission(2147483648, manager)).status, 400);
    const before = await permission(45, manager);
    assert.equal(before.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await before.json(), { canSelect: false, canPlay: false, revision: 0 });
    const race = await Promise.all([permission(45, manager, grant), permission(45, manager, grant)]);
    assert.deepEqual(race.map(response => response.status).sort(), [200, 409]);
    assert.deepEqual(await race.find(response => response.status === 200).json(), { canSelect: true, canPlay: false, revision: 1 });
    assert.deepEqual(await rights(45, 'other-location'), { canSelect: false, canPlay: false });
    const edits = await Promise.all([
        permission(45, manager, { canSelect: false, canPlay: true, expectedRevision: 1 }),
        permission(45, manager, { canSelect: false, canPlay: true, expectedRevision: 1 }),
    ]);
    assert.deepEqual(edits.map(response => response.status).sort(), [200, 409]);
    assert.deepEqual(await (await permission(45, manager)).json(), { canSelect: false, canPlay: true, revision: 2 });
    const control = (action, token, payload) => fetch(sessionPath + 'audio/' + action, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(payload),
    });
    const switchRequest = { requestId: 'fixture-switch', targetId: reserve.id, actorId: '44', scopeId: 'other-location' };
    const announcement = { requestId: 'fixture-launch', executorId: primary.id, generation: 0, slot: 1, revision: '1'.repeat(64) };
    assert.equal((await control('select', a, switchRequest)).status, 200);
    assert.equal((await control('select', b, switchRequest)).status, 403);
    assert.equal((await control('announcements', b, announcement)).status, 200);
    assert.equal((await control('announcements', manager, announcement)).status, 403);
    const alreadyIssued = await open();
    assert.deepEqual(await (await permission(42, manager, { canSelect: true, canPlay: false, expectedRevision: 1 })).json(),
        { canSelect: true, canPlay: false, revision: 2 });
    assert.equal((await control('announcements', a, announcement)).status, 403);
    assert.equal((await control('select', a, switchRequest)).status, 200);
    for (const button of alreadyIssued) assert.match(reply(await press(button.callback_data)).text, /більше не діє/);
    assert.deepEqual(operatorActions, [
        ['select', scopeId, '42'], ['announce', scopeId, '43'], ['select', scopeId, '42'],
    ]);
    const restored = await permission(42, manager, { canSelect: true, canPlay: true, expectedRevision: 2 });
    assert.deepEqual(await restored.json(), { canSelect: true, canPlay: true, revision: 3 });
    await denied(alreadyIssued);
    const [newPlay] = await open();
    assert.match(reply(await press(newPlay.callback_data)).text, /Команду прийнято/);
    assert.equal((await poll(null)).command.action, 'announce');
    await pool.query('UPDATE users SET is_active=false WHERE id=43');
    assert.deepEqual(await rights(43), { canSelect: false, canPlay: false });
    assert.deepEqual(await (await permission(43, manager)).json(), { canSelect: false, canPlay: true, revision: 1 });
    const deniedEscalation = await permission(43, manager, { canSelect: true, canPlay: false, expectedRevision: 1 });
    assert.equal(deniedEscalation.status, 422);
    assert.deepEqual(await deniedEscalation.json(), { code: 'AUDIO_OPERATOR_INACTIVE' });
    assert.deepEqual(await (await permission(43, manager, { canSelect: false, canPlay: false, expectedRevision: 1 })).json(),
        { canSelect: false, canPlay: false, revision: 2 });
    await pool.query('UPDATE users SET is_active=true WHERE id=43');
    assert.deepEqual(await rights(43), { canSelect: false, canPlay: false });
    assert.equal(await permissions.playbackGrantRevision({ id: 43 }, scopeId), null);
    assert.equal((await control('announcements', b, announcement)).status, 403);
    const { rows: audit } = await pool.query(`
        SELECT scope_id, target_user_id, revision, actor_user_id, can_select, can_play
        FROM location_console_audio_permission_audit ORDER BY target_user_id, revision
    `);
    assert.deepEqual(audit, [
        { scope_id: scopeId, target_user_id: 42, revision: 2, actor_user_id: 44, can_select: true, can_play: false },
        { scope_id: scopeId, target_user_id: 42, revision: 3, actor_user_id: 44, can_select: true, can_play: true },
        { scope_id: scopeId, target_user_id: 43, revision: 2, actor_user_id: 44, can_select: false, can_play: false },
        { scope_id: scopeId, target_user_id: 45, revision: 1, actor_user_id: 44, can_select: true, can_play: false },
        { scope_id: scopeId, target_user_id: 45, revision: 2, actor_user_id: 44, can_select: false, can_play: true },
    ]);
    await pool.query('UPDATE users SET is_active=false WHERE id=44');
    assert.equal((await permission(42, manager)).status, 403);
    await pool.query('UPDATE users SET is_active=true WHERE id=44');
    await pool.query(`ALTER TABLE location_console_audio_permission_audit ADD CONSTRAINT fixture_audit_failure
        CHECK (target_user_id <> 45 OR revision < 3)`);
    assert.equal((await permission(45, manager, { canSelect: true, canPlay: false, expectedRevision: 2 })).status, 500);
    assert.deepEqual(await (await permission(45, manager)).json(), { canSelect: false, canPlay: true, revision: 2 });
    t.diagnostic('Location manager API tested through personal CRM sessions, concurrent revisions, atomic audit and immediate Windows/Telegram revocation.');

    await t.test('PostgreSQL preserves a pending handoff and its deduplication across coordinator restart', async () => {
        const scope = 'other-location';
        const config = { primaryId: 'pg-main', reserveId: 'pg-reserve', ownerId: 'pg-main' };
        const playing = { ready: true, active: true, playing: true, announcementActive: false };
        const idle = { ...playing, active: false, playing: false };
        const options = { clock: () => 1000 };
        const coordinator = createLocationConsoleAudioRouting(createPgAudioRouteStore(pool), options);
        assert.equal(await coordinator.initialize(scope, config), true);
        await coordinator.heartbeat(scope, config.primaryId, playing);
        await coordinator.heartbeat(scope, config.reserveId, idle);
        const selection = { requestId: randomUUID(), targetId: config.reserveId, actorId: '42', expiresAt: 30_000 };
        assert.equal((await coordinator.request(scope, selection)).status, 'accepted');
        await coordinator.heartbeat(scope, config.reserveId, idle);
        const pollId = randomUUID().replaceAll('-', '');
        const stop = await coordinator.claim(scope, config.primaryId, pollId);
        assert.equal(stop.action, 'stop');

        const secondPool = new Pool(pool.options);
        try {
            const restarted = createLocationConsoleAudioRouting(createPgAudioRouteStore(secondPool), options);
            assert.equal(await restarted.initialize(scope, config), false);
            await assert.rejects(restarted.initialize(scope, { ...config, reserveId: 'other-reserve' }),
                /different device pair/);
            assert.equal(await restarted.claim(scope, config.reserveId), null);
            assert.deepEqual(await restarted.claim(scope, config.primaryId, pollId), stop);
            const stopped = { ...stop, status: 'stopped', active: false, playing: false };
            assert.equal((await restarted.acknowledge(scope, config.primaryId, stopped)).status, 'start_pending');
            const start = await restarted.claim(scope, config.reserveId);
            assert.equal(start.action, 'start');
            assert.equal(await coordinator.claim(scope, config.reserveId), null);
            const started = { ...start, status: 'started', active: true, playing: true };
            assert.equal((await restarted.acknowledge(scope, config.reserveId, started)).status, 'completed');
            assert.equal((await coordinator.status(scope)).ownerId, config.reserveId);
            assert.equal((await coordinator.request(scope, selection)).status, 'duplicate');
        } finally {
            await secondPool.end();
        }
    });

    await t.test('the enabled single-group production pilot uses the Windows binding and PostgreSQL audio queue', async subtest => {
        const scope = 'parkrozvag-audio-pilot';
        const main = 'parkrozvag-console';
        const reserve = 'parkrozvag-reserve';
        const chat = { id: -701003, type: 'supergroup' };
        const from = { id: 701001 };
        const fixtureToken = '123456:fixture-only';
        const replies = [];
        subtest.mock.method(require('../services/telegram'), 'telegramRequest', async (method, payload, options) => {
            assert.equal(options.ownedToken, fixtureToken);
            if (method === 'getMe') return { ok: true, result: { username: 'MySuperReport_bot', is_bot: true } };
            assert(['sendMessage', 'answerCallbackQuery'].includes(method));
            replies.push(payload);
            return { ok: true };
        });

        const staging = express();
        const env = {
            NODE_ENV: 'production',
            TELEGRAM_BOT_TOKEN: fixtureToken,
            EVENT_GENIX_PARKROZVAG_OPERATOR_AUDIT: '1',
            EVENT_GENIX_PARKROZVAG_AUDIO_PILOT: JSON.stringify({
                chatId: String(chat.id), senderId: String(from.id), operatorId: '42',
                stateKey: Buffer.alloc(32, 1).toString('base64url'),
                primaryTokenSha256: 'a'.repeat(64), reserveTokenSha256: 'b'.repeat(64),
            }),
        };
        useLocationConsoleAuth(staging, {
            env, parkRozvagPilot: readParkRozvagPilot(env),
            authenticateToken(_req, res) { res.sendStatus(401); },
            canReadCertificates: () => false,
            loginStateDb: pool,
        });
        const handle = staging.locals.locationConsoleTelegramWebhook;
        assert.equal(typeof handle, 'function');
        assert.equal(await handle({ message: { chat, from: { id: 701099 }, text: '/pult' } }), false);
        assert.equal(await handle({ message: { chat: { ...chat, id: -701004 }, from, text: '/pult' } }), false);
        const routing = createLocationConsoleAudioRouting(createPgAudioRouteStore(pool));
        await routing.initialize(scope, { primaryId: main, reserveId: reserve, ownerId: reserve });
        const reserveHeartbeat = { ready: true, active: true, playing: true, announcementActive: false,
            slots: [{ number: 1, name: 'Запис на Reserve', revision: '1'.repeat(64) }] };
        await routing.heartbeat(scope, reserve, reserveHeartbeat);
        await pool.query('INSERT INTO location_console_audio_permissions (scope_id,user_id,can_play,can_manage) VALUES ($1,42,true,true)', [scope]);
        const binding = createLocationConsoleTelegramBinding(pool, { webhookChatId: String(chat.id) });
        await binding.seed(scope, { enabled: true, senderId: String(from.id), chatId: String(chat.id) });
        assert.equal(await binding.readForManager(scope, '43'), null);
        const configured = await binding.readForManager(scope, '42');
        assert.equal(configured.botStatus, 'webhook-configured');
        const mismatched = await binding.replace(scope, '42', { ...configured, chatId: '-701004' });
        assert.equal(mismatched.status, 'ok');
        assert.equal(mismatched.binding.botStatus, 'webhook-chat-mismatch');
        assert.equal((await binding.readForManager(scope, '42')).botStatus, 'webhook-chat-mismatch');
        const restored = await binding.replace(scope, '42', { ...mismatched.binding, chatId: String(chat.id) });
        assert.equal(restored.binding.botStatus, 'webhook-configured');

        assert.equal(await handle({ message: { chat, from, text: '/pult@MySuperReport_bot' } }), true);
        const [locationButton] = replies.at(-1).reply_markup.inline_keyboard[0];
        const click = data => handle({ callback_query: { id: randomUUID(), data, from, message: { chat } } });
        assert.equal(await click(locationButton.callback_data), true);
        const [play] = replies.at(-1).reply_markup.inline_keyboard[0];
        assert.equal(await click(play.callback_data), true);
        assert.equal(await routing.claimAnnouncement(scope, main), null);
        const announcement = await routing.claimAnnouncement(scope, reserve);
        assert.equal(announcement.actorId, '42');
        assert.equal(announcement.origin, 'telegram');
        assert.equal(announcement.targetId, reserve);
        await routing.acknowledgeAnnouncement(scope, reserve, { ...announcement, status: 'playing' });
        await routing.acknowledgeAnnouncement(scope, reserve, { ...announcement, status: 'played' });
        assert.equal(await click(play.callback_data), true);
        assert.match(replies.at(-1).text, /Команду прийнято/);
        const repeated = await routing.claimAnnouncement(scope, reserve);
        assert.notEqual(repeated.requestId, announcement.requestId);
        assert.equal(repeated.targetId, reserve);
        await routing.acknowledgeAnnouncement(scope, reserve, { ...repeated, status: 'playing' });
        await routing.acknowledgeAnnouncement(scope, reserve, { ...repeated, status: 'played' });

        await handle({ message: { chat, from, text: '/pult' } });
        await click(replies.at(-1).reply_markup.inline_keyboard[0][0].callback_data);
        const [waiting] = replies.at(-1).reply_markup.inline_keyboard[0];
        await click(waiting.callback_data);
        assert.match(replies.at(-1).text, /Команду прийнято/);
        const { rows: [persisted] } = await pool.query('SELECT state FROM location_console_audio_routes WHERE scope_id=$1', [scope]);
        persisted.state.peers.find(peer => peer.id === reserve).receivedAt = Date.now() - 20_000;
        await pool.query('UPDATE location_console_audio_routes SET state=$2 WHERE scope_id=$1', [scope, JSON.stringify(persisted.state)]);
        const reopened = createLocationConsoleAudioRouting(createPgAudioRouteStore(pool));
        await reopened.heartbeat(scope, reserve, reserveHeartbeat);
        assert.equal(await reopened.claimAnnouncement(scope, reserve), null);
        await click(waiting.callback_data);
        assert.match(replies.at(-1).text, /Аудіо-ПК не отримав команду/);
    });

    await t.test('the separate Telegram worker uses the selected PostgreSQL executor and owns the bot exclusively', async () => {
        const scopeId = 'other-location';
        const config = readTelegramWorkerConfig({
            NODE_ENV: 'test', EVENT_GENIX_STAGING_TELEGRAM_SCOPE: scopeId,
            EVENT_GENIX_STAGING_TELEGRAM_NAME: 'Тестовий Reserve', EVENT_GENIX_STAGING_TELEGRAM_SENDER: '701001',
            EVENT_GENIX_STAGING_TELEGRAM_CHAT: '-701002', EVENT_GENIX_STAGING_TELEGRAM_BOT_TOKEN: '123456:' + 'a'.repeat(25),
            EVENT_GENIX_STAGING_TELEGRAM_BOT_USERNAME: 'isolated_test_bot',
        });
        assert.throws(() => readTelegramWorkerConfig({ NODE_ENV: 'production' }), /requires test mode/);
        const routing = createLocationConsoleAudioRouting(createPgAudioRouteStore(pool));
        const binding = createLocationConsoleTelegramBinding(pool);
        await pool.query('UPDATE location_console_audio_permissions SET can_play=true, can_manage=true WHERE user_id=42 AND scope_id=$1', [scopeId]);
        const wrongBotMethods = [];
        const wrongBot = async method => {
            wrongBotMethods.push(method);
            return { id: 123456, username: 'unapproved_test_bot' };
        };
        await assert.rejects(runStagingTelegram({ pool, config, request: wrongBot, signal: new AbortController().signal }),
            /bot-mismatch/);
        assert.deepEqual(wrongBotMethods, ['getMe']);
        assert.equal((await binding.readForManager(scopeId, '42')).botStatus, 'access-denied');
        const selected = 'pg-reserve';
        await routing.heartbeat(scopeId, selected, { ready: true, active: true, playing: true, announcementActive: false,
            slots: [{ number: 1, name: 'Слот Reserve', revision: '1'.repeat(64) }] });
        await pool.query('UPDATE location_console_audio_permissions SET can_play=true, can_manage=true WHERE user_id=42 AND scope_id=$1', [scopeId]);
        const controller = new AbortController();
        const replies = [];
        let reads = 0;
        const from = { id: 701001 }, chat = { id: -701002 };
        const message = actor => ({ message: { from: actor, chat, text: '/pult' } });
        const click = data => ({ callback_query: { id: randomUUID(), data, from, message: { chat } } });
        let action;
        let fixtureError;
        async function request(method, payload) {
            if (method === 'getMe') return { id: 123456, username: 'isolated_test_bot' };
            if (method === 'getWebhookInfo') return { url: '' };
            if (method === 'getChat') return chat;
            if (method !== 'getUpdates') { replies.push(payload); return {}; }
            try {
                reads++;
                assert.equal(payload.offset, reads === 1 ? undefined : reads);
                let update;
                if (reads === 1) {
                    await assert.rejects(runStagingTelegram({ pool, config, request, signal: controller.signal }),
                        /already has a worker/);
                    update = message({ id: 701099 });
                } else if (reads === 2) {
                    assert.equal(replies.at(-1).reply_markup, undefined);
                    assert.equal((await binding.readForManager(scopeId, '42')).botStatus, 'receiving');
                    update = message(from);
                } else if (reads === 3) {
                    update = click(replies.at(-1).reply_markup.inline_keyboard[0][0].callback_data);
                } else if (reads === 4) {
                    assert.match(replies.at(-1).text, /pg-reserve/);
                    action = replies.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
                    update = click(action);
                } else if (reads === 5) {
                    assert.match(replies.at(-1).text, /Команду прийнято/);
                    assert.equal(await routing.claimAnnouncement(scopeId, 'pg-main'), null);
                    const command = await routing.claimAnnouncement(scopeId, selected);
                    assert.ok(command);
                    const receipt = { ...command, status: 'playing', active: true, playing: true };
                    await routing.acknowledgeAnnouncement(scopeId, selected, receipt);
                    await routing.acknowledgeAnnouncement(scopeId, selected, { ...receipt, status: 'played' });
                    update = click(action);
                } else if (reads === 6) {
                    assert.match(replies.at(-1).text, /відтворено повністю/);
                    assert.equal(await routing.claimAnnouncement(scopeId, selected), null);
                    const { rows: [stored] } = await pool.query(
                        'SELECT state FROM location_console_audio_routes WHERE scope_id=$1', [scopeId]);
                    assert.equal(stored.state.announcements.length, 1);
                    assert.equal(stored.state.announcements[0].actorId, '42');
                    assert.equal(stored.state.announcements[0].origin, 'telegram');
                    const saved = await binding.read(scopeId);
                    assert.equal((await binding.replace(scopeId, '42', { ...saved, enabled: false })).status, 'ok');
                    assert.equal((await binding.readForManager(scopeId, '42')).botStatus, 'connecting');
                    update = click(action);
                } else {
                    assert.match(replies.at(-1).text, /більше не діє/);
                    controller.abort();
                    return [];
                }
                return [{ update_id: reads, ...update }];
            } catch (error) {
                fixtureError = error;
                controller.abort();
                throw error;
            }
        }
        await runStagingTelegram({ pool, config, request, signal: controller.signal });
        if (fixtureError) throw fixtureError;
        assert.equal(reads, 7);
        assert.equal((await binding.readForManager(scopeId, '42')).botStatus, 'offline');
        await runStagingTelegram({ pool, config, request, signal: controller.signal });
    });
});
