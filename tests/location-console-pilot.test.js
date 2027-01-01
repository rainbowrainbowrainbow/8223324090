'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createLocationConsolePilot, createPilotErrorJournal,
    lockPilotStateDirectory } = require('./fixtures/location-console-pilot');

test('coordinator error journal retains recent events across restarts with bounded storage', async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'event-genix-pilot-errors-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const maxBytes = 160;
    const journal = createPilotErrorJournal(directory, maxBytes);
    await Promise.all([
        journal({ source: 'crm', code: 'database-connection-lost' }),
        journal({ source: 'telegram', code: 'request-failed' }),
        journal({ source: 'request', code: 'EPERM', status: 500, operation: 'audio-poll', fileOperation: 'rename' }),
    ]);
    const read = async name => {
        const raw = await fs.readFile(path.join(directory, name), 'utf8');
        assert(Buffer.byteLength(raw) <= maxBytes);
        return raw.trim().split('\n').map(line => JSON.parse(line));
    };
    const current = 'coordinator-errors.jsonl';
    const previous = 'coordinator-errors.previous.jsonl';
    assert.equal((await read(current)).at(-1).code, 'EPERM');
    assert.equal((await read(previous)).at(-1).code, 'request-failed');
    await createPilotErrorJournal(directory, maxBytes)({ source: 'telegram', code: 'polling-conflict' });
    const [record] = await read(current);
    assert.equal(record.code, 'polling-conflict');
    assert(Number.isFinite(Date.parse(record.time)));
    assert.equal((await read(previous)).at(-1).code, 'EPERM');
});

test('one coordinator can own a pilot state directory and ownership is reusable after shutdown', {
    skip: !['win32', 'linux'].includes(process.platform),
}, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'event-genix-pilot-lock-'));
    const state = path.join(root, 'state');
    const sibling = path.join(root, 'other-state');
    const alias = path.join(root, 'alias');
    const locks = [];
    const close = lock => new Promise((resolve, reject) => lock.close(error => error ? reject(error) : resolve()));
    t.after(async () => {
        for (const lock of locks.filter(item => item.listening)) await close(lock);
        await fs.rm(root, { recursive: true, force: true });
    });
    const first = await lockPilotStateDirectory(state);
    locks.push(first, await lockPilotStateDirectory(sibling));
    await fs.symlink(state, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(lockPilotStateDirectory(alias), /Another pilot coordinator/);
    await close(first);
    locks.push(await lockPilotStateDirectory(alias));
});

test('standalone coordinator persists route progress and delivers a Telegram fixture to the selected PC', async t => {
    const stateDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'event-genix-pilot-'));
    const primary = { id: 'fixture-main', token: randomUUID() };
    const reserve = { id: 'fixture-backup', token: randomUUID() };
    const operatorToken = randomUUID();
    const telegramFixtureToken = randomUUID();
    const adminToken = randomUUID();
    const errors = [];
    const config = {
        stateDirectory, scopeId: 'fixture-location', primary, reserve, operatorToken,
        telegramFixtureToken, adminToken, telegramActor: { senderId: '701001', chatId: '701001' },
        onError: error => errors.push(error),
    };
    let server;
    const close = () => new Promise(resolve => server.close(resolve));
    t.after(async () => {
        if (server?.listening) await close();
        await fs.rm(stateDirectory, { recursive: true, force: true });
    });
    async function start() {
        const app = await createLocationConsolePilot(config);
        server = await new Promise(resolve => {
            const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
        });
    }
    function post(endpoint, token, body, method = "POST") {
        return fetch('http://127.0.0.1:' + server.address().port + endpoint, {
            method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
    }
    async function poll(device, active, result = null) {
        const response = await post('/audio/poll', device.token, {
            deviceId: device.id, ready: true, active, playing: active, announcementActive: false, canClaim: true,
            slots: active ? [{ number: 1, name: 'Тестове оголошення' }] : [], result,
        });
        assert.equal(response.status, 200);
        return response.json();
    }
    async function telegram(update) {
        const response = await post('/fixture/telegram', telegramFixtureToken, update);
        assert.equal(response.status, 200);
        return response.json();
    }
    const command = { message: { from: { id: 701001 }, chat: { id: 701001 }, text: '/pult' } };
    const button = reply => reply.replies.at(-1).payload.reply_markup.inline_keyboard[0][0].callback_data;
    const press = data => telegram({
        callback_query: { id: randomUUID(), data, from: { id: 701001 }, message: { chat: { id: 701001 } } },
    });
    const openSlots = async () => press(button(await telegram(command)));

    const diagnosticFile = path.join(stateDirectory, 'diagnostics.json');
    await fs.writeFile(diagnosticFile, JSON.stringify([{
        scope_id: config.scopeId, device_id: primary.id, event_id: randomUUID(),
        received_at: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
    }]));
    await start();
    const requestId = randomUUID().replaceAll('-', '');
    const event = { id: randomUUID(), occurredAt: new Date().toISOString(), requestId, area: 'Telegram', result: 'Playing' };
    const diagnostic = { version: '1.0.0.0', events: [{ ...event, token: 'exclude-me' }], deviceId: reserve.id };
    const upload = token => post('/audio/diagnostics', token, diagnostic);
    const invalidBody = await fetch('http://127.0.0.1:' + server.address().port + '/audio/diagnostics?hidden=query', {
        method: 'POST', headers: { authorization: 'Bearer ' + primary.token, 'content-type': 'application/json' },
        body: '{"hidden": "request payload"',
    });
    assert.equal(invalidBody.status, 400);
    assert.deepEqual(errors.pop(), { operation: 'diagnostics', status: 400, code: 'invalid-body' });
    assert.equal((await upload(operatorToken)).status, 401);
    assert.equal((await post('/audio/diagnostics', primary.token, { ...diagnostic, version: 'invalid' })).status, 400);
    const blockedFile = diagnosticFile + '.tmp';
    await fs.mkdir(blockedFile);
    try {
        assert.equal((await upload(primary.token)).status, 500);
        const logged = errors.pop();
        assert(['EISDIR', 'EPERM', 'EACCES'].includes(logged?.code));
        assert.deepEqual(logged, { operation: 'diagnostics', status: 500, code: logged.code, fileOperation: 'open' });
    } finally {
        await fs.rmdir(blockedFile);
    }
    for (const response of await Promise.all([upload(primary.token), upload(primary.token)])) {
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { acceptedIds: [event.id] });
    }
    let routeWrites = 0;
    const rename = fs.rename;
    const blockedRename = process.platform === 'win32' ? t.mock.method(fs, 'rename', async (source, destination) => {
        if (destination === path.join(stateDirectory, 'route-state.json') && ++routeWrites <= 2) {
            throw Object.assign(new Error('Temporary sharing conflict'), { code: 'EPERM', syscall: 'rename' });
        }
        return rename(source, destination);
    }) : null;
    try {
        await poll(primary, true);
        if (blockedRename) assert.equal(routeWrites, 3);
        assert.deepEqual(errors, []);
    } finally {
        blockedRename?.mock.restore();
    }
    assert.deepEqual(await (await post('/audio/select', operatorToken, {
        targetId: reserve.id, requestId: 'fixture-select-before-reserve',
    })).json(), { status: 'offline', reason: 'target_offline' });
    await poll(reserve, false);
    const duringSwitchButton = button(await openSlots());
    const switchRequest = { targetId: reserve.id, requestId: 'fixture-select' };
    assert.equal((await post('/audio/select', primary.token, switchRequest)).status, 401);
    assert.deepEqual(await (await post('/audio/select', operatorToken, switchRequest)).json(), { status: 'accepted' });
    const switchingPanel = (await openSlots()).replies.at(-1).payload;
    assert.match(switchingPanel.text, /Триває перемикання аудіо-ПК/);
    assert.equal(switchingPanel.reply_markup, undefined);
    assert.match((await press(duringSwitchButton)).replies[0].payload.text, /Триває перемикання аудіо-ПК/);
    const waiting = await poll(primary, true);
    assert.equal(waiting.playback.awaitingTarget, true);
    assert.equal(waiting.command, null);
    assert.equal((await poll(reserve, false)).command, null);
    const stop = (await poll(primary, true)).command;
    assert.equal(stop.action, 'stop');
    await poll(primary, false, { ...stop, kind: 'handoff', status: 'stopped', active: false, playing: false });
    await close();
    await start();
    assert.equal((await upload(primary.token)).status, 200);
    const diagnostics = JSON.parse(await fs.readFile(diagnosticFile, 'utf8'));
    assert.equal(diagnostics.length, 1);
    const { received_at: _received, ...savedEvent } = diagnostics[0];
    assert.deepEqual(savedEvent, {
        scope_id: config.scopeId, device_id: primary.id, app_version: diagnostic.version,
        event_id: event.id, occurred_at: event.occurredAt, area: event.area,
        outcome: event.result, request_id: requestId,
    });

    const startReserve = (await poll(reserve, false)).command;
    assert.equal(startReserve.action, 'start');
    await poll(reserve, true, { ...startReserve, kind: 'handoff', status: 'started', active: true, playing: true });
    assert.equal((await poll(primary, false)).playback.executor.deviceId, reserve.id);
    assert.equal((await post('/fixture/telegram', operatorToken, command)).status, 401);
    assert.equal((await poll(reserve, true)).command, null);
    const oldSlot = button(await openSlots());
    const bindingPath = '/audio/telegram-binding';
    const load = (token = adminToken) => post(bindingPath, token, undefined, 'GET');
    const save = payload => post(bindingPath, adminToken, payload, 'PUT');
    assert.equal((await load(operatorToken)).status, 401);
    assert.equal((await load(primary.token)).status, 401);
    const binding = await (await load()).json();
    assert.equal(binding.revision, 1);
    assert.equal((await save({ ...binding, senderId: 'not-an-id' })).status, 400);
    const disabled = await (await save({ ...binding, enabled: false })).json();
    assert.equal(disabled.enabled, false);
    assert.match((await press(oldSlot)).replies[0].payload.text, /більше не діє/);
    assert.equal((await save({ ...binding, enabled: true })).status, 409);
    const restored = await (await save({ ...disabled, enabled: true })).json();
    assert.equal(restored.revision, 3);
    assert.match((await press(oldSlot)).replies[0].payload.text, /більше не діє/);
    const slot = button(await openSlots());
    const anotherSlotButton = button(await openSlots());
    assert.match((await press(slot)).replies[0].payload.text, /Команду прийнято/);
    const pendingPanel = (await openSlots()).replies.at(-1).payload;
    assert.match(pendingPanel.text, /Попередню команду прийнято/);
    assert.equal(pendingPanel.reply_markup, undefined);
    assert.match((await press(anotherSlotButton)).replies[0].payload.text, /Попередню команду прийнято/);
    assert.equal((await poll(primary, false)).command, null);
    const announcement = (await poll(reserve, true)).command;
    assert.equal(announcement.action, 'announce');
    await poll(reserve, true, { ...announcement, kind: 'announcement', status: 'playing', active: true, playing: true });
    const playingPanel = (await openSlots()).replies.at(-1).payload;
    assert.match(playingPanel.text, /Триває оголошення/);
    assert.equal(playingPanel.reply_markup, undefined);
    await poll(reserve, true, { ...announcement, kind: 'announcement', status: 'played', active: true, playing: true });
    assert.match((await press(slot)).replies[0].payload.text, /відтворено повністю/);
    assert.equal((await poll(reserve, true)).command, null);
    const interruptedSlot = button(await openSlots());
    assert.match((await press(interruptedSlot)).replies[0].payload.text, /Команду прийнято/);
    const nextAnnouncement = (await poll(reserve, true)).command;
    assert.equal(nextAnnouncement.action, 'announce');
    const result = { ...nextAnnouncement, kind: 'announcement', active: true, playing: true };
    await poll(reserve, true, { ...result, status: 'playing' });
    await poll(reserve, true, { ...result, status: 'rejected', interrupted: true });
    assert.match((await press(interruptedSlot)).replies[0].payload.text, /Відтворення оголошення перервано/);
    assert.equal((await poll(reserve, true)).command, null);
    await close();
    await start();
    assert.deepEqual(await (await load()).json(), restored);
    const reassigned = await (await save({ ...restored, senderId: '701002', chatId: '-701003' })).json();
    assert.equal(reassigned.revision, 4);
    assert.equal((await telegram(command)).replies[0].payload.reply_markup, undefined);
    const newActor = { message: { from: { id: 701002 }, chat: { id: -701003 }, text: '/pult' } };
    assert.equal(typeof button(await telegram(newActor)), 'string');
});

test('the ParkRozvag console works on the new domain and keeps logins made on the Railway host', async t => {
    const http = require('node:http');
    const express = require('express');
    const { useLocationConsoleAuth } = require('../middleware/locationConsoleAuth');
    const { createPgLoginState } = require('../services/locationConsoleLoginState');
    const { readParkRozvagPilot } = require('../services/locationConsoleParkRozvagPilot');
    const current = 'eventgenix.app';
    const legacy = '8223324090-production.up.railway.app';
    const stateKey = Buffer.alloc(32, 1).toString('base64url');

    const rows = new Map();
    const pool = {
        async query(sql, params = []) {
            if (/^INSERT INTO location_console_login_state/.test(sql)) {
                const [scope, kind, id, , record] = params;
                rows.set([scope, kind, id].join('|'), record);
            }
            if (/^SELECT encrypted_record/.test(sql)) {
                const record = rows.get(params.slice(0, 3).join('|'));
                return { rows: record ? [{ encrypted_record: record }] : [] };
            }
            return { rows: [{ total: 0 }], rowCount: 1 };
        },
        async connect() { return { query: pool.query, release() {} }; },
    };
    const env = {
        NODE_ENV: 'production',
        EVENT_GENIX_PARKROZVAG_AUDIO_PILOT: JSON.stringify({
            chatId: '-701003', senderId: '701001', operatorId: '42', stateKey,
            primaryTokenSha256: 'a'.repeat(64), reserveTokenSha256: 'b'.repeat(64),
        }),
    };
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    useLocationConsoleAuth(app, {
        env, parkRozvagPilot: readParkRozvagPilot(env), loginStateDb: pool,
        // Reaching this stub proves that the host, origin and stored-session checks passed.
        authenticateToken: (req, res) => res.status(418).json({ authorization: req.get('authorization') || null }),
        canReadCertificates: () => true,
    });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => { server.closeAllConnections(); server.close(); });
    await new Promise(resolve => { server.once('listening', resolve); });

    const call = (host, { method = 'GET', url = '/authorize', proto = 'https', headers = {}, body } = {}) =>
        new Promise((resolve, reject) => {
            const request = http.request({
                host: '127.0.0.1', port: server.address().port, method, path: '/api/location-console/session' + url,
                headers: { host, 'x-forwarded-proto': proto, 'content-type': 'application/json', ...headers },
            }, response => {
                let text = '';
                response.on('data', chunk => { text += chunk; });
                response.on('end', () => resolve({ status: response.statusCode, text }));
            });
            request.on('error', reject);
            request.end(body);
        });
    const confirm = (host, origin) => call(host, { method: 'POST', headers: { origin }, body: '{}' });

    for (const host of [current, legacy]) {
        assert.equal((await call(host)).status, 400, host + ' reaches login validation');
        assert.equal((await call(host, { proto: 'http' })).status, 404, host + ' requires HTTPS');
        assert.equal((await confirm(host, 'https://' + host)).status, 418);
        assert.equal((await confirm(host, 'https://' + (host === current ? legacy : current))).status, 403);
        assert.equal((await confirm(host, 'https://attacker.example')).status, 403);
    }
    for (const host of ['www.eventgenix.app', 'other.up.railway.app', 'eventgenix.app.attacker.example']) {
        assert.equal((await call(host)).status, 404, host + ' stays closed');
    }

    // The exact scope used before the domain move.
    const before = createPgLoginState(pool, JSON.stringify([
        'parkrozvag-console', 'parkrozvag-audio-pilot', 'https://' + legacy,
    ]), stateKey);
    const token = 'egwin_' + 'T'.repeat(43);
    await before.save('session', token, {
        authorization: 'Bearer stored-crm', operatorId: '42', expiresAt: Date.now() + 60_000,
    }, Date.now());
    for (const host of [current, legacy]) {
        const response = await call(host, { url: '/audio/telegram-binding', headers: { authorization: 'Bearer ' + token } });
        assert.equal(response.status, 418, response.text);
        assert.equal(JSON.parse(response.text).authorization, 'Bearer stored-crm');
    }
    const unknown = await call(current, { url: '/audio/telegram-binding', headers: { authorization: 'Bearer egwin_' + 'X'.repeat(43) } });
    assert.equal(unknown.status, 401);
});
