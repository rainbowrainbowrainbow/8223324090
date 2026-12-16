'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const express = require('express');
const library = require('../services/locationConsoleAnnouncementLibrary');
const { createLocationConsoleAudioRouting } = require('../services/locationConsoleAudioRouting');
const { createLocationConsoleAudioDeviceRouter } = require('../services/locationConsoleAudioDeviceRouter');
const { useLocationConsoleAuth } = require('../middleware/locationConsoleAuth');
const { getCertificateTestDatabase } = require('./helpers/certificate-test-database');

const { libraryRevision, libraryItemId, planPin, planUnpin, pinnableSnapshot, readLibraryReport, PIN_REASONS } = library;
const sha = text => createHash('sha256').update(text).digest('hex');
const EMPTY_REVISION = sha('eg-ann-lib-v1\n');
const bytes = { welcome: Buffer.from('welcome-mp3-bytes'), closing: Buffer.from('closing-wav-bytes') };
const sounds = {
    10: sound(10, 'Ласкаво просимо', 'welcome.mp3', bytes.welcome, { duration: 4.25, contentType: 'audio/mpeg' }),
    11: sound(11, 'Закриття', 'closing.wav', bytes.closing, { contentType: 'application/octet-stream' }),
    12: sound(12, 'Пісня', 'song.ogg', Buffer.from('ogg')),
    13: sound(13, 'Запис', 'voice.webm', Buffer.from('webm')),
    14: { ...sound(14, 'Великий', 'big.mp3', Buffer.from('x')), blob_file_size: 10 * 1024 * 1024 + 1 },
    15: { ...sound(15, 'Локальний', 'local.mp3', Buffer.from('x')), storage_provider: 'local' },
    16: { ...sound(16, 'Без файлу', 'lost.mp3', Buffer.from('x')), blob_file_size: null, blob_checksum_sha256: null },
    17: sound(17, 'Д'.repeat(70), 'long.m4a', Buffer.from('m4a')),
};

function sound(id, name, filename, data, { duration = null, contentType = 'audio/mpeg' } = {}) {
    return {
        id, name, filename, storage_provider: 'postgres', storage_key: 'sounds/manual/' + filename, duration,
        blob_file_size: data.length, blob_checksum_sha256: sha(data), blob_content_type: contentType, data,
    };
}

// In-memory twin of createPgAnnouncementLibrary built on the same pure decisions.
function memoryLibrary() {
    const scopes = new Map();
    const audit = [];
    const at = scopeId => scopes.get(scopeId) ?? { library: null, pins: [] };
    const apply = (scopeId, actorId, action, plan, pin) => {
        if (plan.status !== 'ok') return plan;
        scopes.set(scopeId, { library: plan.off ? null : { revision: plan.revision }, pins: plan.pins });
        audit.push({ scopeId, actorId, action, slot: pin.slot, revision: plan.auditRevision ?? plan.revision });
        return { status: 'ok', revision: plan.revision };
    };
    return {
        audit,
        async pin(scopeId, actorId, input) {
            const { library: row, pins } = at(scopeId);
            const plan = planPin(row, pins, input, sounds[input.soundId]);
            return apply(scopeId, actorId, 'pin', plan, plan.pin);
        },
        async unpin(scopeId, actorId, input) {
            const { library: row, pins } = at(scopeId);
            const plan = planUnpin(row, pins, input);
            return apply(scopeId, actorId, 'unpin', plan, plan.removed);
        },
        async manifest(scopeId) {
            const { library: row, pins } = at(scopeId);
            return row ? { revision: row.revision, items: pins.map(library.manifestItem) } : null;
        },
        async view(scopeId) {
            const { library: row, pins } = at(scopeId);
            return row ? {
                revision: row.revision,
                items: pins.map(pin => ({ ...library.manifestItem(pin), soundId: pin.soundId, soundName: sounds[pin.soundId].name })),
            } : null;
        },
        async findItem(scopeId, itemId) {
            return at(scopeId).pins.find(pin => libraryItemId(pin) === itemId) ?? null;
        },
        async file(scopeId, hash) {
            const pin = at(scopeId).pins.find(item => item.sha256 === hash);
            return pin ? { data: sounds[pin.soundId].data, contentType: pin.contentType, size: pin.size } : null;
        },
        async summary(scopeId) {
            const { library: row, pins } = at(scopeId);
            return row ? { revision: row.revision, count: pins.length } : null;
        },
    };
}

async function listen(t, app) {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port;
}

test('revision is deterministic, order independent and covers every pinned field', () => {
    assert.equal(libraryRevision([]), EMPTY_REVISION);
    const a = { slot: 1, soundId: 10, name: 'Вітання', sha256: 'a'.repeat(64), size: 10, ext: 'mp3' };
    const b = { slot: 7, soundId: 11, name: 'Закриття', sha256: 'b'.repeat(64), size: 20, ext: 'wav' };
    const expected = sha(`eg-ann-lib-v1\n1\t10\tВітання\t${'a'.repeat(64)}\t10\tmp3\n7\t11\tЗакриття\t${'b'.repeat(64)}\t20\twav\n`);
    assert.equal(libraryRevision([a, b]), expected);
    assert.equal(libraryRevision([b, a]), expected);
    for (const change of [{ slot: 2 }, { soundId: 12 }, { name: 'Інше' }, { sha256: 'c'.repeat(64) }, { size: 11 }, { ext: 'm4a' }])
        assert.notEqual(libraryRevision([{ ...a, ...change }, b]), expected, JSON.stringify(change));
    assert.equal(libraryItemId(a), '1-' + 'a'.repeat(16));
});

test('pin, replace and unpin follow the expected revision', () => {
    const first = planPin(null, [], { slot: 3, soundId: 10, expectedRevision: null }, sounds[10]);
    assert.equal(first.status, 'ok');
    assert.deepEqual(first.pin, {
        slot: 3, soundId: 10, name: 'Ласкаво просимо', sha256: sha(bytes.welcome), size: bytes.welcome.length,
        ext: 'mp3', contentType: 'audio/mpeg', durationMs: 4250,
    });
    assert.equal(first.revision, libraryRevision(first.pins));
    assert.equal(planPin(null, [], { slot: 3, soundId: 10, expectedRevision: EMPTY_REVISION }, sounds[10]).status, 'conflict',
        'a library that does not exist yet must be created with expectedRevision null');

    const row = { revision: first.revision };
    assert.equal(planPin(row, first.pins, { slot: 3, soundId: 11, expectedRevision: null }, sounds[11]).status, 'conflict');
    assert.equal(planPin(row, first.pins, { slot: 3, soundId: 11, expectedRevision: EMPTY_REVISION }, sounds[11]).status, 'conflict');
    const replaced = planPin(row, first.pins, { slot: 3, soundId: 11, name: '  Кінець дня  ', expectedRevision: first.revision }, sounds[11]);
    assert.equal(replaced.status, 'ok');
    assert.equal(replaced.replaced.soundId, 10);
    assert.deepEqual(replaced.pins.map(pin => [pin.slot, pin.soundId, pin.name, pin.contentType, pin.ext, pin.durationMs]),
        [[3, 11, 'Кінець дня', 'audio/wav', 'wav', null]]);

    const second = planPin({ revision: replaced.revision }, replaced.pins, { slot: 1, soundId: 10, expectedRevision: replaced.revision }, sounds[10]);
    assert.deepEqual(second.pins.map(pin => pin.slot), [1, 3]);
    assert.equal(planUnpin({ revision: second.revision }, second.pins, { slot: 1, expectedRevision: replaced.revision }).status, 'conflict');
    assert.equal(planUnpin(null, [], { slot: 1, expectedRevision: EMPTY_REVISION }).status, 'conflict');
    assert.deepEqual(planUnpin({ revision: second.revision }, second.pins, { slot: 2, expectedRevision: second.revision }),
        { status: 'invalid', reason: PIN_REASONS.slotEmpty });
    const unpinned = planUnpin({ revision: second.revision }, second.pins, { slot: 1, expectedRevision: second.revision });
    assert.equal(unpinned.status, 'ok');
    assert.equal(unpinned.revision, replaced.revision, 'removing the added item restores the previous revision');
    assert.equal(unpinned.off, false);
    const last = planUnpin({ revision: unpinned.revision }, unpinned.pins, { slot: 3, expectedRevision: unpinned.revision });
    assert.deepEqual({ ...last, removed: last.removed.slot }, {
        status: 'ok', removed: 3, pins: [], revision: null, off: true, auditRevision: EMPTY_REVISION,
    }, 'removing the last item turns the library off');
    const again = planPin(null, [], { slot: 3, soundId: 10, expectedRevision: null }, sounds[10]);
    assert.equal(again.status, 'ok', 'a library turned off can be created again with expectedRevision null');
});

test('only stored mp3, wav, m4a and aac files up to 10 MB with a valid name are pinnable', () => {
    const reason = (id, name) => planPin(null, [], { slot: 1, soundId: id, name, expectedRevision: null }, sounds[id]).reason;
    assert.equal(reason(12), 'unsupported_format');
    assert.equal(reason(13), 'unsupported_format');
    assert.equal(reason(14), 'too_large');
    assert.equal(reason(15), 'not_in_database');
    assert.equal(reason(16), 'blob_missing');
    assert.equal(reason(99), 'sound_missing');
    assert.equal(reason(10, ''), 'name_invalid');
    assert.equal(reason(10, '   '), 'name_invalid');
    assert.equal(reason(10, 'x'.repeat(65)), 'name_invalid');
    assert.equal(reason(10, 'Рядок\nдругий'), 'name_invalid');
    assert.equal(reason(10, 'x'.repeat(64)), undefined);
    const long = planPin(null, [], { slot: 1, soundId: 17, expectedRevision: null }, sounds[17]);
    assert.equal(long.pin.name, 'Д'.repeat(63) + '…', 'a long sound name is cut to 64 characters by default');
    assert.equal(long.pin.contentType, 'audio/mpeg', 'the blob content type is kept when it is an allowed audio type');
    assert.equal(pinnableSnapshot({ ...sounds[10], blob_file_size: 10 * 1024 * 1024 }).snapshot.size, 10 * 1024 * 1024);
});

test('heartbeat keeps valid library reports and slot hashes and drops malformed values', async () => {
    let saved;
    const store = {
        async initialize(_scope, state) { saved ??= structuredClone(state); },
        async transact(_scope, change) { const state = structuredClone(saved); const result = change(state); saved = state; return result; },
    };
    let now = 1_000;
    const route = createLocationConsoleAudioRouting(store, { clock: () => now, nonce: () => 'command' });
    await route.initialize('loc', { primaryId: 'A', reserveId: 'B', ownerId: 'A' });
    const base = { ready: true, active: true, playing: true, announcementActive: false };
    const revision = 'c'.repeat(64);
    const slots = [
        { number: 1, name: 'Вітання', revision: 'd'.repeat(64), sha256: 'a'.repeat(64) },
        { number: 2, name: 'Без хешу', revision: 'e'.repeat(64), sha256: 'A'.repeat(64) },
        { number: 3, name: 'Хеш-число', sha256: 42 },
    ];
    assert.deepEqual(await route.heartbeat('loc', 'A', { ...base, slots, announcementLibrary: { revision, state: 'current' } }), { status: 'ok' });
    for (const announcementLibrary of [{ revision: 'zz', state: 'current' }, { revision, state: 'done' }, 'current', [], null]) {
        assert.deepEqual(await route.heartbeat('loc', 'B', { ...base, active: false, playing: false, announcementLibrary }), { status: 'ok' });
    }

    const plain = await route.playbackView('loc');
    assert.deepEqual(plain.executor.slots.map(slot => [slot.number, slot.sha256]), [[1, 'a'.repeat(64)], [2, undefined], [3, undefined]]);
    assert.equal(plain.devices.some(device => 'library' in device), false, 'no library row: device view is unchanged');

    const view = await route.playbackView('loc', { library: { revision, count: 1 } });
    assert.deepEqual(view.devices.map(device => device.library), [
        { revision, state: 'current', current: true },
        { revision: null, state: 'offline', current: false },
    ]);
    await route.heartbeat('loc', 'B', { ...base, active: false, playing: false, announcementLibrary: { revision: null, state: 'syncing' } });
    assert.deepEqual((await route.playbackView('loc', { library: { revision: 'f'.repeat(64), count: 2 } })).devices.map(device => device.library),
        [{ revision, state: 'current', current: false }, { revision: null, state: 'syncing', current: false }]);
    assert.equal(readLibraryReport({ revision: null, state: 'failed' }).state, 'failed');
    now += 1;
});

test('a library item queued from the web that changes on the PC before the claim ends as slot_changed', async () => {
    let saved;
    const store = {
        async initialize(_scope, state) { saved ??= structuredClone(state); },
        async transact(_scope, change) { const state = structuredClone(saved); const result = change(state); saved = state; return result; },
    };
    const route = createLocationConsoleAudioRouting(store, { clock: () => 1_000, nonce: () => 'command' });
    await route.initialize('loc', { primaryId: 'A', reserveId: 'B', ownerId: 'A' });
    const base = { ready: true, active: true, playing: true, announcementActive: false };
    const slot = { number: 4, name: 'Вітання', revision: 'd'.repeat(64), sha256: 'a'.repeat(64) };
    await route.heartbeat('loc', 'A', { ...base, slots: [slot] });
    await route.heartbeat('loc', 'B', { ...base, active: false, playing: false });
    const queued = await route.queueAnnouncement('loc', {
        requestId: 'web-1', actorId: '7', slot: 4, expiresAt: 10_000, origin: 'windows',
        executorId: 'A', expectedGeneration: 0, expectedRevision: slot.revision,
    });
    assert.equal(queued.status, 'accepted');
    await route.heartbeat('loc', 'A', { ...base, slots: [{ ...slot, revision: 'e'.repeat(64), sha256: 'b'.repeat(64) }] });
    assert.equal(await route.claimAnnouncement('loc', 'A', null), null);
    assert.equal((await route.windowsAnnouncementStatus('loc', '7', 'web-1')).status, 'slot_changed');
});

test('device library endpoints serve only the authenticated location and keep old polls unchanged', async t => {
    const store = memoryLibrary();
    const playback = { status: 'confirmed', executor: { deviceId: 'pc-1' }, devices: [{ deviceId: 'pc-1' }] };
    const views = [];
    const devices = { 'Bearer loc-a': { scopeId: 'loc-a', deviceId: 'pc-1' }, 'Bearer loc-b': { scopeId: 'loc-b', deviceId: 'pc-9' } };
    const router = createLocationConsoleAudioDeviceRouter({
        library: store,
        authenticateDevice(req, res, next) {
            const device = devices[req.get('authorization')];
            if (!device) return res.sendStatus(401);
            req.locationAudioDevice = device;
            return next();
        },
        routing: {
            async heartbeat() { return { status: 'ok' }; },
            async playbackView(...args) { views.push(args); return { ...playback, resumeExecutorId: null }; },
            async claim() { return null; }, async claimMusicControl() { return null; }, async claimAnnouncement() { return null; },
        },
    });
    const app = express();
    app.use('/audio-device', router);
    const origin = await listen(t, app);
    const get = (url, token = 'loc-a', headers = {}) => fetch(origin + '/audio-device/' + url, { headers: { authorization: 'Bearer ' + token, ...headers } });
    const poll = (token = 'loc-a', deviceId = 'pc-1') => fetch(origin + '/audio-device/poll', {
        method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ deviceId, canClaim: true }),
    });

    assert.equal((await get('announcement-library', 'nobody')).status, 401);
    const off = await get('announcement-library');
    assert.equal(off.status, 404);
    assert.deepEqual(await off.json(), { code: 'AUDIO_LIBRARY_OFF' });
    assert.equal(off.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await (await poll()).json(), { command: null, playback }, 'no library row: poll response is unchanged');
    assert.deepEqual(views.at(-1), ['loc-a'], 'no library row: playback view is read the old way');

    const { revision } = await store.pin('loc-a', 1, { slot: 2, soundId: 10, expectedRevision: null });
    const manifest = await get('announcement-library');
    assert.equal(manifest.status, 200);
    assert.equal(manifest.headers.get('etag'), `"${revision}"`);
    assert.deepEqual(await manifest.json(), {
        revision,
        items: [{
            slot: 2, itemId: '2-' + sha(bytes.welcome).slice(0, 16), name: 'Ласкаво просимо', sha256: sha(bytes.welcome),
            size: bytes.welcome.length, contentType: 'audio/mpeg', ext: 'mp3', durationMs: 4250,
        }],
    });

    const file = await get('announcement-files/' + sha(bytes.welcome));
    assert.equal(file.status, 200);
    assert.equal(file.headers.get('content-type'), 'audio/mpeg');
    assert.equal(file.headers.get('content-length'), String(bytes.welcome.length));
    assert.equal(file.headers.get('etag'), `"${sha(bytes.welcome)}"`);
    assert.equal(file.headers.get('x-content-sha256'), sha(bytes.welcome));
    assert.equal(file.headers.get('cache-control'), 'private, no-store');
    const body = Buffer.from(await file.arrayBuffer());
    assert.deepEqual(body, bytes.welcome);
    assert.equal(sha(body), sha(bytes.welcome));

    for (const [url, token] of [
        ['announcement-files/' + sha(bytes.welcome), 'loc-b'],
        ['announcement-files/' + sha(bytes.closing), 'loc-a'],
        ['announcement-files/' + sha(bytes.welcome).toUpperCase(), 'loc-a'],
        ['announcement-files/..%2F' + sha(bytes.welcome), 'loc-a'],
    ]) {
        const response = await get(url, token);
        assert.equal(response.status, 404, url + ' ' + token);
        assert.deepEqual(await response.json(), { code: 'AUDIO_FILE_UNKNOWN' });
    }
    assert.equal((await get('announcement-files/' + sha(bytes.welcome), 'nobody')).status, 401);
    assert.equal((await get('announcement-library', 'loc-b')).status, 404, 'another location has no library');

    const withLibrary = await (await poll()).json();
    assert.deepEqual(withLibrary.announcementLibrary, { revision, count: 1 });
    assert.deepEqual(views.at(-1), ['loc-a', { library: { revision, count: 1 } }]);
    assert.deepEqual(await (await poll('loc-b', 'pc-9')).json(), { command: null, playback });

    assert.deepEqual(await store.unpin('loc-a', 1, { slot: 2, expectedRevision: revision }), { status: 'ok', revision: null });
    assert.deepEqual(await (await poll()).json(), { command: null, playback }, 'after the last unpin the poll is back to the old shape');
    assert.deepEqual(views.at(-1), ['loc-a']);
    assert.equal((await get('announcement-library')).status, 404);
    assert.equal((await get('announcement-files/' + sha(bytes.welcome))).status, 404);
});

test('the poll summary is memoised for about a second and reads again after a pin', async () => {
    let now = 0;
    let queries = 0;
    let row = null;
    const pool = {
        async query(sql) {
            assert.match(sql, /FROM location_console_announcement_libraries/);
            queries += 1;
            return { rows: row ? [row] : [] };
        },
    };
    const pg = library.createPgAnnouncementLibrary(pool, { clock: () => now });
    assert.equal(await pg.summary('loc'), null);
    assert.equal(await pg.summary('loc'), null);
    assert.equal(queries, 1);
    row = { revision: 'a'.repeat(64), item_count: 3 };
    now = 999;
    assert.equal(await pg.summary('loc'), null);
    now = 1_000;
    assert.deepEqual(await pg.summary('loc'), { revision: 'a'.repeat(64), count: 3 });
    assert.equal(queries, 2);
});

// --- CRM web pult ---------------------------------------------------------------------

const fixture = JSON.stringify({ deviceId: 'desk-test', locationId: 'park-test', locationName: 'ПАРК · тест', operatorIds: ['42'] });
const WEB = '/api/location-console/session/web-audio/';

async function startWeb(t) {
    const { userHasAnyRole } = require('../middleware/auth');
    const store = memoryLibrary();
    const calls = [];
    const principals = {
        'Bearer operator': { id: 42, role: 'animator' },
        'Bearer admin': { id: 44, role: 'admin' },
        'Bearer director': { id: 45, role: 'director' },
        'Bearer creator': { id: 46, role: 'creator' },
        'Bearer manager': { id: 47, role: 'manager' },
        'Bearer impersonated': { id: 44, role: 'admin', imp: true },
        'Bearer demo': { id: 48, role: 'director', isDemo: true },
    };
    const executor = {
        deviceId: 'pc-1', machineName: 'WORCPC', playing: true, generation: 5, musicState: 'playing',
        musicVolume: 0.5, musicMuted: false, slots: [],
    };
    const routing = {
        async playbackView(scopeId, options) {
            assert.equal(scopeId, 'park-test');
            return {
                status: 'confirmed', executor, error: null,
                devices: [{ deviceId: 'pc-1', machineName: 'WORCPC', online: true, ready: true, lastSeenAt: 1,
                    ...(options?.library && { library: { revision: options.library.revision, state: 'current', current: true } }) }],
            };
        },
        async queueAnnouncement(_scope, command) { calls.push(command); return { status: routing.nextStatus ?? 'accepted' }; },
        async queueMusicControl(_scope, command) { calls.push(command); return { status: 'accepted' }; },
    };
    const app = express();
    function authenticateToken(req, res, next) {
        const principal = principals[req.get('authorization')];
        if (!principal) return res.status(401).json({ error: 'fixture_invalid' });
        req.user = { sessionTokenId: 19, exp: Math.floor(Date.now() / 1000) + 3600, ...principal };
        return next();
    }
    useLocationConsoleAuth(app, {
        env: { NODE_ENV: 'test', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture }, authenticateToken, businessContext: 'event_genix',
        canReadCertificates: () => true, isCrmSessionActive: async () => true,
        audioControl: {
            routing, announcementLibrary: store,
            resolvePermissions: user => user.id === 42 ? { canSelect: true, canPlay: true } : null,
        },
        // Same predicates as server.js.
        isAudioAnnouncer: user => userHasAnyRole(user, ['admin', 'manager', 'senior_manager', 'vice_director', 'director']),
        isAudioLibraryManager: user => userHasAnyRole(user, ['admin', 'director']),
    });
    const origin = await listen(t, app);
    const get = (url, who) => fetch(origin + WEB + url, { headers: { authorization: 'Bearer ' + who } });
    const post = (url, who, body, type = 'application/json') => fetch(origin + WEB + url, {
        method: 'POST', headers: { authorization: 'Bearer ' + who, 'content-type': type }, body: JSON.stringify(body),
    });
    return { store, calls, executor, routing, get, post };
}

test('web library: admins and directors pin and unpin, managers only read and start', async t => {
    const web = await startWeb(t);
    const empty = await web.get('library', 'manager');
    assert.equal(empty.status, 200);
    assert.equal(empty.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual(await empty.json(), { revision: null, enabled: false, items: [], devices: [], canManageLibrary: false });
    assert.equal((await (await web.get('library', 'operator')).json()).canManageLibrary, false);
    for (const who of ['admin', 'director', 'creator'])
        assert.equal((await (await web.get('library', who)).json()).canManageLibrary, true, who);
    for (const who of ['impersonated', 'demo']) assert.equal((await web.get('library', who)).status, 403, who);

    const pin = { requestId: 'pin-1', slot: 1, soundId: 10, expectedRevision: null };
    for (const who of ['manager', 'operator']) {
        const refused = await web.post('library/pin', who, pin);
        assert.equal(refused.status, 403, who);
        assert.deepEqual(await refused.json(), { code: 'AUDIO_LIBRARY_FORBIDDEN' });
    }
    assert.equal((await web.post('library/pin', 'admin', pin, 'text/plain')).status, 415);
    for (const body of [{ ...pin, slot: 100 }, { ...pin, soundId: '10' }, { ...pin, expectedRevision: undefined },
        { ...pin, expectedRevision: 'x' }, { ...pin, name: 5 }, { ...pin, requestId: 'bad id' }]) {
        const response = await web.post('library/pin', 'admin', body);
        assert.equal(response.status, 400, JSON.stringify(body));
        assert.deepEqual(await response.json(), { code: 'AUDIO_LIBRARY_ITEM_INVALID', reason: 'request' });
    }
    const ogg = await web.post('library/pin', 'admin', { ...pin, soundId: 12 });
    assert.deepEqual([ogg.status, await ogg.json()], [400, { code: 'AUDIO_LIBRARY_ITEM_INVALID', reason: 'unsupported_format' }]);

    const first = await (await web.post('library/pin', 'admin', pin)).json();
    assert.equal(first.status, 'ok');
    assert.match(first.revision, /^[a-f0-9]{64}$/);
    const stale = await web.post('library/pin', 'director', { ...pin, requestId: 'pin-2', slot: 2 });
    assert.deepEqual([stale.status, await stale.json()], [409, { code: 'AUDIO_LIBRARY_CONFLICT' }]);
    const second = await (await web.post('library/pin', 'director', {
        requestId: 'pin-3', slot: 2, soundId: 11, name: 'Закриваємось', expectedRevision: first.revision,
    })).json();
    assert.equal(second.status, 'ok');

    const listed = await (await web.get('library', 'manager')).json();
    assert.equal(listed.enabled, true);
    assert.equal(listed.revision, second.revision);
    assert.deepEqual(listed.items.map(item => [item.slot, item.name, item.soundId, item.soundName]),
        [[1, 'Ласкаво просимо', 10, 'Ласкаво просимо'], [2, 'Закриваємось', 11, 'Закриття']]);
    assert.deepEqual(listed.devices, [{ deviceId: 'pc-1', library: { revision: second.revision, state: 'current', current: true } }]);

    assert.equal((await web.post('library/unpin', 'manager', { requestId: 'un-1', slot: 1, expectedRevision: second.revision })).status, 403);
    assert.equal((await web.post('library/unpin', 'admin', { requestId: 'un-1', slot: 1, expectedRevision: null })).status, 400);
    assert.equal((await web.post('library/unpin', 'admin', { requestId: 'un-1', slot: 1, expectedRevision: first.revision })).status, 409);
    const missing = await web.post('library/unpin', 'admin', { requestId: 'un-1', slot: 9, expectedRevision: second.revision });
    assert.deepEqual([missing.status, await missing.json()], [400, { code: 'AUDIO_LIBRARY_ITEM_INVALID', reason: 'slot_empty' }]);
    const removed = await (await web.post('library/unpin', 'creator', { requestId: 'un-2', slot: 1, expectedRevision: second.revision })).json();
    assert.equal(removed.status, 'ok');
    assert.match(removed.revision, /^[a-f0-9]{64}$/);

    const last = await (await web.post('library/unpin', 'admin', { requestId: 'un-3', slot: 2, expectedRevision: removed.revision })).json();
    assert.deepEqual(last, { status: 'ok', revision: null }, 'the last unpin turns the library off');
    assert.deepEqual(await (await web.get('library', 'admin')).json(),
        { revision: null, enabled: false, items: [], devices: [], canManageLibrary: true }, 'off looks like the initial state');
    const state = await (await web.get('state', 'admin')).json();
    assert.equal('library' in state.devices[0], false);
    assert.equal((await web.post('library/unpin', 'admin', { requestId: 'un-4', slot: 2, expectedRevision: removed.revision })).status, 409);
    const recreated = await (await web.post('library/pin', 'admin', { ...pin, requestId: 'pin-4' })).json();
    assert.equal(recreated.status, 'ok', 'pinning after the library was turned off creates it again');
    assert.equal((await (await web.get('library', 'manager')).json()).enabled, true);
    assert.deepEqual(web.store.audit.map(entry => [entry.actorId, entry.action, entry.slot]),
        [[44, 'pin', 1], [45, 'pin', 2], [46, 'unpin', 1], [44, 'unpin', 2], [44, 'pin', 1]]);
    assert.equal(web.store.audit[3].revision, EMPTY_REVISION);
});

test('web announce by library item checks the file on the PC before the unchanged slot queue', async t => {
    const web = await startWeb(t);
    const { revision } = await web.store.pin('park-test', 44, { slot: 3, soundId: 10, expectedRevision: null });
    const [item] = (await web.store.view('park-test')).items;
    const slotRevision = 'd'.repeat(64);

    const unknown = await web.post('announce', 'manager', { requestId: 'a-0', itemId: '3-' + '0'.repeat(16) });
    assert.deepEqual([unknown.status, await unknown.json()], [404, { code: 'AUDIO_ITEM_UNKNOWN' }]);
    assert.equal((await web.post('announce', 'manager', { requestId: 'a-0', itemId: item.itemId, slot: 3 })).status, 400);
    assert.equal((await web.post('announce', 'manager', { requestId: 'a-0', itemId: 'bad id' })).status, 400);

    for (const slots of [[], [{ number: 3, name: 'Стара', revision: slotRevision }],
        [{ number: 3, name: 'Стара', revision: slotRevision, sha256: 'b'.repeat(64) }]]) {
        web.executor.slots = slots;
        const response = await web.post('announce', 'manager', { requestId: 'a-1', itemId: item.itemId });
        assert.deepEqual([response.status, await response.json()], [409, { code: 'AUDIO_ITEM_NOT_ON_PC' }], JSON.stringify(slots));
    }
    assert.equal(web.calls.length, 0);

    web.executor.slots = [{ number: 3, name: 'Ласкаво просимо', revision: slotRevision, sha256: item.sha256, ready: true }];
    const state = await (await web.get('state', 'manager')).json();
    assert.deepEqual(state.executor.slots, [{ number: 3, name: 'Ласкаво просимо', itemId: item.itemId, sha256: item.sha256 }]);
    assert.deepEqual(state.devices[0].library, { revision, state: 'current', current: true });

    const accepted = await web.post('announce', 'manager', { requestId: 'a-2', itemId: item.itemId });
    assert.deepEqual([accepted.status, await accepted.json()], [200, { status: 'accepted', reason: null }]);
    const [command] = web.calls;
    assert.deepEqual({ ...command, expiresAt: undefined }, {
        requestId: 'a-2', actorId: '47', origin: 'windows', expiresAt: undefined, slot: 3,
        executorId: 'pc-1', expectedGeneration: 5, expectedRevision: slotRevision,
    });

    web.routing.nextStatus = 'slot_changed';
    const changed = await web.post('announce', 'admin', { requestId: 'a-3', itemId: item.itemId });
    assert.deepEqual(await changed.json(), { status: 'slot_changed', reason: null });
    web.routing.nextStatus = undefined;
    assert.equal((await web.post('announce', 'manager', { requestId: 'a-4', slot: 3 })).status, 200, 'slot announcements still work');
    assert.equal((await web.post('announce', 'operator', { requestId: 'a-5', itemId: item.itemId })).status, 200);
});

test('without a library the web state keeps its previous shape and the silent pilot keeps its limits', async t => {
    const { createLocationConsoleAudioWebRouter } = require('../services/locationConsoleAudioWebRouter');
    const executor = { deviceId: 'pc-1', generation: 1, musicState: 'playing', musicVolume: 0, musicMuted: true,
        slots: [{ number: 1, name: 'Відкриття', revision: 'f'.repeat(64) }] };
    const queued = [];
    const app = express();
    app.use((req, _res, next) => { req.user = { id: 5 }; next(); });
    app.use('/web', createLocationConsoleAudioWebRouter({
        scopeId: 'loc', locationName: 'ПАРК', silent: true, library: memoryLibrary(),
        resolveRights: async () => ({ canSelect: false, canMusic: true, canAnnounce: true, canManageLibrary: false }),
        routing: {
            async playbackView(_scope, options) {
                assert.equal(options, undefined, 'no library row: the playback view is read the old way');
                return { status: 'confirmed', executor, devices: [{ deviceId: 'pc-1', online: true }] };
            },
            async queueMusicControl(_scope, command) { queued.push(command); return { status: 'accepted' }; },
            async queueAnnouncement(_scope, command) { queued.push(command); return { status: 'accepted' }; },
        },
    }));
    const origin = await listen(t, app);
    const state = await (await fetch(origin + '/web/state')).json();
    assert.deepEqual(state.executor.slots, [{ number: 1, name: 'Відкриття' }]);
    assert.equal('library' in state.devices[0], false);
    assert.equal(JSON.stringify(state).includes('revision'), false);
    const post = body => fetch(origin + '/web/music', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const loud = await post({ requestId: 'm-1', action: 'volume-music', value: 0.4 });
    assert.deepEqual([loud.status, await loud.json()], [403, { code: 'AUDIO_CONTROL_SILENT' }]);
    assert.equal((await post({ requestId: 'm-2', action: 'mute-music', value: 0 })).status, 403);
    assert.equal((await post({ requestId: 'm-3', action: 'volume-music', value: 0 })).status, 200);
    const pin = await fetch(origin + '/web/library/pin', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: 'p', slot: 1, soundId: 10, expectedRevision: null }) });
    assert.equal(pin.status, 403);
    assert.equal(queued.length, 1);
});

test('deleting a pinned sound is refused with 409 until it is unpinned', async t => {
    const routePath = require.resolve('../routes/music');
    const dbPath = require.resolve('../db');
    const authPath = require.resolve('../middleware/auth');
    const previous = [routePath, dbPath, authPath].map(key => require.cache[key]);
    t.after(() => [routePath, dbPath, authPath].forEach((key, index) => {
        if (previous[index]) require.cache[key] = previous[index]; else delete require.cache[key];
    }));
    let pinned = true;
    const queries = [];
    const client = {
        async query(sql, params = []) {
            const text = String(sql).replace(/\s+/g, ' ').trim();
            queries.push(text);
            if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(text)) return { rows: [] };
            if (/^SELECT \* FROM sounds WHERE id=\$1 FOR UPDATE$/.test(text))
                return { rows: [{ id: Number(params[0]), storage_provider: 'postgres', storage_key: 'sounds/manual/a.mp3' }] };
            if (/FROM location_console_announcement_pins WHERE sound_id=\$1/.test(text)) return { rows: pinned ? [{ '?column?': 1 }] : [] };
            if (/^DELETE FROM sound_upload_blobs/.test(text)) return { rows: [], rowCount: 1 };
            if (/^DELETE FROM sounds/.test(text)) return { rows: [], rowCount: 1 };
            throw new Error('Unexpected SQL: ' + text);
        },
        release() {},
    };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: { connect: async () => client, query: client.query } } };
    require.cache[authPath] = {
        id: authPath, filename: authPath, loaded: true,
        exports: {
            authenticateToken: (req, _res, next) => { req.user = { id: 1, role: 'admin' }; next(); },
            requireAction: () => (_req, _res, next) => next(),
        },
    };
    delete require.cache[routePath];
    const app = express();
    app.use(express.json());
    app.use('/api/music', require('../routes/music'));
    const origin = await listen(t, app);

    const refused = await fetch(origin + '/api/music/library/8', { method: 'DELETE' });
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), { error: 'Запис закріплено на ПК локації' });
    assert.equal(queries.some(text => text.startsWith('DELETE')), false);

    pinned = false;
    const deleted = await fetch(origin + '/api/music/library/8', { method: 'DELETE' });
    assert.equal(deleted.status, 200);
    assert.deepEqual(queries.filter(text => text.startsWith('DELETE')).map(text => text.split(' WHERE')[0]),
        ['DELETE FROM sound_upload_blobs', 'DELETE FROM sounds']);
});

// --- PostgreSQL (runs only against a disposable test database) -----------------------

const database = process.env.CERTIFICATE_TEST_DATABASE_URL ? getCertificateTestDatabase() : null;

test('PostgreSQL library: pin, replace, unpin, manifest and file stay scoped and audited', { skip: !database }, async t => {
    const { Pool } = require('pg');
    const schema = 'ann_lib_test_' + randomUUID().replaceAll('-', '');
    const admin = new Pool({ connectionString: database.url.href });
    const pool = new Pool({ connectionString: database.url.href, options: `-c search_path=${schema}` });
    t.after(async () => {
        await pool.end();
        try { await admin.query(`DROP SCHEMA ${schema} CASCADE`); } finally { await admin.end(); }
    });
    await admin.query(`CREATE SCHEMA ${schema}`);
    await pool.query(`
        CREATE TABLE users (id serial PRIMARY KEY);
        CREATE TABLE sounds (id serial PRIMARY KEY, name text NOT NULL, filename text NOT NULL, duration real,
            storage_provider text, storage_key text);
        CREATE TABLE sound_upload_blobs (id serial PRIMARY KEY, sound_id integer REFERENCES sounds(id) ON DELETE CASCADE,
            storage_key text NOT NULL UNIQUE, content_type text NOT NULL, file_size integer NOT NULL, data bytea NOT NULL,
            checksum_sha256 text NOT NULL);
    `);
    await pool.query(readFileSync(path.resolve(__dirname, '../db/migrations/439_location_console_audio_routes.sql'), 'utf8'));
    const migration = readFileSync(path.resolve(__dirname, '../db/migrations/465_location_console_announcement_library.sql'), 'utf8');
    await pool.query(migration);
    await pool.query(migration);
    await pool.query(`INSERT INTO users (id) VALUES (44), (45)`);
    await pool.query(`INSERT INTO location_console_audio_routes (scope_id, state) VALUES ('loc-a', '{}'), ('loc-b', '{}')`);
    for (const id of [10, 11, 12]) {
        const item = sounds[id];
        await pool.query('INSERT INTO sounds (id, name, filename, duration, storage_provider, storage_key) VALUES ($1, $2, $3, $4, $5, $6)',
            [id, item.name, item.filename, item.duration, item.storage_provider, item.storage_key]);
        await pool.query(`INSERT INTO sound_upload_blobs (sound_id, storage_key, content_type, file_size, data, checksum_sha256)
            VALUES ($1, $2, $3, $4, $5, $6)`, [id, item.storage_key, item.blob_content_type, item.data.length, item.data, sha(item.data)]);
    }

    const pg = library.createPgAnnouncementLibrary(pool);
    assert.equal(await pg.summary('loc-a'), null);
    assert.equal(await pg.manifest('loc-a'), null);
    assert.deepEqual(await pg.pin('loc-a', 44, { slot: 1, soundId: 12, expectedRevision: null }), { status: 'invalid', reason: 'unsupported_format' });
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM location_console_announcement_libraries')).rows[0].n, 0);

    const concurrent = await Promise.all([
        pg.pin('loc-a', 44, { slot: 1, soundId: 10, expectedRevision: null }),
        pg.pin('loc-a', 45, { slot: 2, soundId: 11, expectedRevision: null }),
    ]);
    assert.deepEqual(concurrent.map(result => result.status).sort(), ['conflict', 'ok']);
    const { revision: first } = concurrent.find(result => result.status === 'ok');
    const manifest = await pg.manifest('loc-a');
    assert.equal(manifest.revision, first);
    assert.equal(first, libraryRevision(manifest.items.map(item => ({ ...item, soundId: item.slot === 1 ? 10 : 11, size: item.size }))));

    const replaced = await pg.pin('loc-a', 45, { slot: manifest.items[0].slot, soundId: 11, name: 'Інша', expectedRevision: first });
    assert.equal(replaced.status, 'ok');
    assert.equal((await pg.pin('loc-a', 45, { slot: 5, soundId: 10, expectedRevision: first })).status, 'conflict');
    const view = await pg.view('loc-a');
    assert.deepEqual(view.items.map(item => [item.soundId, item.name, item.soundName]), [[11, 'Інша', 'Закриття']]);
    assert.deepEqual(await pg.summary('loc-a'), { revision: replaced.revision, count: 1 });

    const file = await pg.file('loc-a', sha(bytes.closing));
    assert.deepEqual(file.data, bytes.closing);
    assert.equal(file.contentType, 'audio/wav');
    assert.equal(await pg.file('loc-b', sha(bytes.closing)), null);
    assert.equal(await pg.file('loc-a', sha(bytes.welcome)), null, 'a replaced file is no longer served');
    assert.equal((await pg.findItem('loc-a', view.items[0].itemId)).slot, view.items[0].slot);
    assert.equal(await pg.findItem('loc-b', view.items[0].itemId), null);

    await assert.rejects(pool.query('DELETE FROM sounds WHERE id = 11'), /violates foreign key/);
    const unpinned = await pg.unpin('loc-a', 44, { slot: view.items[0].slot, expectedRevision: replaced.revision });
    assert.deepEqual(unpinned, { status: 'ok', revision: null }, 'the last unpin turns the library off');
    assert.equal(await pg.manifest('loc-a'), null);
    assert.equal(await pg.view('loc-a'), null);
    assert.equal(await pg.summary('loc-a'), null);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM location_console_announcement_libraries')).rows[0].n, 0);
    assert.equal((await pg.unpin('loc-a', 44, { slot: 1, expectedRevision: replaced.revision })).status, 'conflict');
    const { rows: audit } = await pool.query('SELECT actor_user_id, action, revision FROM location_console_announcement_pin_audit ORDER BY id');
    assert.deepEqual(audit.map(row => [row.actor_user_id, row.action, row.revision]),
        [[concurrent.find(result => result.status === 'ok') === concurrent[0] ? 44 : 45, 'pin', first], [45, 'pin', replaced.revision], [44, 'unpin', EMPTY_REVISION]]);
    const recreated = await pg.pin('loc-a', 45, { slot: 4, soundId: 10, expectedRevision: null });
    assert.equal(recreated.status, 'ok', 'a library turned off can be created again');
    assert.deepEqual(await pg.summary('loc-a'), { revision: recreated.revision, count: 1 });
});

test('a web announcement while a music command is unconfirmed is rejected with music_control_pending', async t => {
    const { createLocationConsoleAudioWebRouter } = require('../services/locationConsoleAudioWebRouter');
    let saved;
    const store = {
        async initialize(_scope, state) { saved ??= structuredClone(state); },
        async transact(_scope, change) { const state = structuredClone(saved); const result = change(state); saved = state; return result; },
    };
    let now = 1_000_000;
    const routing = createLocationConsoleAudioRouting(store, { clock: () => now, nonce: () => 'command' });
    await routing.initialize('loc', { primaryId: 'A', reserveId: 'B', ownerId: 'A' });
    const slot = { number: 1, name: 'Вітання', revision: 'd'.repeat(64) };
    await routing.heartbeat('loc', 'A', { ready: true, active: true, playing: true, announcementActive: false,
        musicState: 'playing', musicVolume: 0.5, musicMuted: false, slots: [slot] });
    await routing.heartbeat('loc', 'B', { ready: true, active: false, playing: false, announcementActive: false });

    const app = express();
    app.use((req, _res, next) => { req.user = { id: 7 }; next(); });
    app.use('/web', createLocationConsoleAudioWebRouter({
        routing, scopeId: 'loc', clock: () => now,
        resolveRights: async () => ({ canSelect: false, canMusic: true, canAnnounce: true }),
    }));
    const origin = await listen(t, app);
    const post = (url, body) => fetch(origin + '/web/' + url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.deepEqual(await (await post('music', { requestId: 'm-1', action: 'pause-music' })).json(), { status: 'accepted' });
    assert.deepEqual(await (await post('announce', { requestId: 'a-1', slot: 1 })).json(),
        { status: 'rejected', reason: 'music_control_pending' });
    now += 10_000;
    assert.deepEqual(await (await post('announce', { requestId: 'a-2', slot: 1 })).json(), { status: 'accepted', reason: null },
        'once the music command expires the announcement goes through');
    const page = readFileSync(path.resolve(__dirname, '../js/sound-location-status.js'), 'utf8');
    assert.match(page, /music_control_pending: 'виконується інша команда музики'/);
});

test('switching to a PC that is still becoming ready retries briefly instead of failing', async t => {
    const { createLocationConsoleAudioWebRouter } = require('../services/locationConsoleAudioWebRouter');
    const answers = ['target_unavailable', 'target_unavailable', null];
    const requests = [];
    const waits = [];
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 5 }; next(); });
    app.use('/web', createLocationConsoleAudioWebRouter({
        scopeId: 'loc', locationName: 'ПАРК', wait: async ms => { waits.push(ms); },
        resolveRights: async () => ({ canSelect: true, canMusic: true, canAnnounce: true, canManageLibrary: false }),
        routing: {
            async request(_scope, input) {
                requests.push(input.requestId);
                const reason = answers.shift();
                return reason ? { status: 'unavailable', reason } : { status: 'accepted' };
            },
        },
    }));
    const origin = await listen(t, app);
    const select = body => fetch(origin + '/web/select', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const id = randomUUID();
    const ok = await select({ requestId: id, targetId: randomUUID() });
    assert.deepEqual(await ok.json(), { status: 'accepted', reason: null });
    assert.deepEqual(requests, [id, id, id], 'the same request id is retried');
    assert.deepEqual(waits, [500, 500]);

    answers.push(...Array(10).fill('target_unavailable'));
    requests.length = 0;
    const refused = await select({ requestId: randomUUID(), targetId: randomUUID() });
    assert.deepEqual(await refused.json(), { status: 'unavailable', reason: 'target_unavailable' });
    assert.equal(requests.length, 5, 'one request plus four short retries, then the refusal is returned');

    answers.length = 0;
    answers.push('target_active');
    requests.length = 0;
    const other = await select({ requestId: randomUUID(), targetId: randomUUID() });
    assert.equal((await other.json()).reason, 'target_active');
    assert.equal(requests.length, 1, 'other refusals are not retried');
});

test('a long default name ends with an ellipsis at a word boundary', () => {
    const { defaultDisplayName } = library;
    const words = 'Шановні гості, через десять хвилин у головній залі розпочнеться шоу мильних бульбашок';
    const name = defaultDisplayName(words);
    assert.ok(name.length <= 64, 'the name fits the Windows limit');
    assert.equal(name, 'Шановні гості, через десять хвилин у головній залі розпочнеться…');
    assert.equal(defaultDisplayName('Коротка назва'), 'Коротка назва', 'short names stay as they are');
    assert.equal(defaultDisplayName('а'.repeat(10) + ' ' + 'б'.repeat(80)), 'а'.repeat(10) + ' ' + 'б'.repeat(52) + '…',
        'a boundary that would leave less than half the room is ignored');
    assert.equal(defaultDisplayName('x'.repeat(62) + '😀😀'), 'x'.repeat(62) + '…', 'a surrogate pair is never split');
    assert.equal(defaultDisplayName('x'.repeat(64)), 'x'.repeat(64), 'exactly 64 characters are kept');
});
