'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const library = require('../services/locationConsoleAnnouncementLibrary');
const imports = require('../services/locationConsoleAnnouncementImport');
const { createLocationConsoleAudioDeviceRouter } = require('../services/locationConsoleAudioDeviceRouter');
const telegram = require('../services/locationConsoleTelegram');
const { createLocationConsoleTelegramLibrary, importText, IMPORT_WARNING } = require('../services/locationConsoleTelegramLibrary');
const { pcmToWav } = require('../services/locationConsoleAnnouncementGenerator');
const { useLocationConsoleAuth } = require('../middleware/locationConsoleAuth');
const { getCertificateTestDatabase } = require('./helpers/certificate-test-database');

const {
    IMPORT_TTL_MS, ACTIVE, planImport, pollField, statusView, readCompleteReport, readUploadHeaders,
    createAnnouncementImportService, createPgAnnouncementImportStore,
} = imports;
const sha = data => createHash('sha256').update(data).digest('hex');
const MAX = 10 * 1024 * 1024;
const EXTENSIONS = ['mp3', 'wav', 'm4a', 'aac'];
const mp3 = Buffer.from('ID3-fixture-mp3-bytes');
const m4a = Buffer.from('fixture-m4a-bytes');

// ── In-memory twins on the same pure decisions ─────────────────────────────────

function memoryLibrary() {
    const scopes = new Map();
    return {
        scopes,
        async view(scopeId) {
            const row = scopes.get(scopeId);
            return row ? { revision: row.revision, items: row.pins.map(pin => ({ ...library.manifestItem(pin), soundId: pin.soundId })) } : null;
        },
        async summary(scopeId) {
            const row = scopes.get(scopeId);
            return row ? { revision: row.revision, count: row.pins.length } : null;
        },
        turnOn(scopeId, pins) {
            const sorted = [...pins].sort((a, b) => a.slot - b.slot);
            scopes.set(scopeId, { revision: library.libraryRevision(sorted), pins: sorted });
            return scopes.get(scopeId).revision;
        },
    };
}

// Memory import store with the PG store's interface and rules.
function memoryImports({ lib, clock }) {
    const rows = new Map();
    const files = new Map();
    let next = 0;
    let nextSound = 500;
    const expire = () => {
        for (const row of rows.values()) {
            if (ACTIVE.has(row.state) && row.expiresAt <= clock()) {
                Object.assign(row, { state: 'expired', reason: 'expired' });
                files.delete(row.id);
            }
        }
    };
    const check = (scopeId, deviceId, importId) => {
        expire();
        const row = rows.get(importId);
        if (!row || row.scopeId !== scopeId) return { status: 'unknown' };
        if (row.deviceId !== deviceId) return { status: 'wrong_device' };
        if (!ACTIVE.has(row.state)) return { status: row.state === 'expired' ? 'expired' : 'closed' };
        return { status: 'ok', row };
    };
    const activeOf = scopeId => [...rows.values()].find(row => row.scopeId === scopeId && ACTIVE.has(row.state)) ?? null;
    const store = {
        rows, files, creates: 0,
        async create({ scopeId, deviceId, requestId, actorId, actorName }) {
            store.creates += 1;
            const same = [...rows.values()].find(row => row.scopeId === scopeId && row.requestId === requestId);
            if (same) return { status: 'ok', importId: same.id, reused: true };
            expire();
            if (await lib.view(scopeId)) return { status: 'library_on' };
            const active = activeOf(scopeId);
            if (active) return { status: 'busy', importId: active.id };
            const id = `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;
            rows.set(id, { id, scopeId, deviceId, requestId, actorId, actorName, state: 'requested', slots: [], expiresAt: clock() + IMPORT_TTL_MS });
            files.set(id, new Map());
            return { status: 'ok', importId: id };
        },
        async active(scopeId) {
            expire();
            const row = activeOf(scopeId);
            return row ? { importId: row.id, deviceId: row.deviceId, state: row.state } : null;
        },
        async pollField(scopeId, deviceId) {
            expire();
            const row = activeOf(scopeId);
            return row && row.deviceId === deviceId ? pollField(row.id) : null;
        },
        async status(scopeId, importId) {
            expire();
            const row = rows.get(importId);
            if (!row || row.scopeId !== scopeId) return null;
            return statusView({
                id: row.id, device_id: row.deviceId, state: row.state, result_slots: row.slots, revision: row.revision ?? null,
                failure_reason: row.reason ?? null, expires_at: row.expiresAt,
            }, files.get(row.id)?.size ?? 0);
        },
        async precheck(scopeId, deviceId, importId) { return { status: check(scopeId, deviceId, importId).status }; },
        async upload({ scopeId, deviceId, importId, slot, name, sha256, contentType, ext, data }) {
            const checked = check(scopeId, deviceId, importId);
            if (checked.status !== 'ok') return { status: checked.status };
            files.get(importId).set(slot, { slot, name, sha256, size: data.length, contentType, ext, data });
            checked.row.state = 'uploading';
            return { status: 'ok' };
        },
        async complete({ scopeId, deviceId, importId, report }) {
            const checked = check(scopeId, deviceId, importId);
            if (checked.status !== 'ok') return { status: checked.status };
            const plan = planImport(report, [...files.get(importId).values()]);
            files.delete(importId);
            if (!plan.toImport.length) {
                Object.assign(checked.row, { state: 'failed', reason: 'nothing_uploaded', slots: plan.slots });
                return { status: 'failed', reason: 'nothing_uploaded', slots: plan.slots };
            }
            if (await lib.view(scopeId)) {
                const slots = imports.failedSlots(plan.slots, 'import_failed');
                Object.assign(checked.row, { state: 'failed', reason: 'library_on', slots });
                return { status: 'failed', reason: 'library_on', slots };
            }
            const revision = lib.turnOn(scopeId, plan.toImport.map(file => ({
                slot: file.slot, soundId: nextSound++, name: file.name, sha256: file.sha256, size: file.size,
                contentType: file.contentType, ext: file.ext, durationMs: null,
            })));
            Object.assign(checked.row, { state: 'completed', slots: plan.slots, revision });
            return { status: 'completed', revision, slots: plan.slots };
        },
    };
    return store;
}

const DEVICES = [
    { deviceId: 'pc-1', machineName: 'WORCPC', online: true },
    { deviceId: 'pc-2', machineName: 'WIN-RESERVE', online: true },
    { deviceId: 'pc-3', machineName: 'OLD-PC', online: false },
];

function world({ executor = 'pc-1', devices = DEVICES } = {}) {
    let now = Date.parse('2026-12-11T10:00:00Z');
    const clock = () => now;
    const lib = memoryLibrary();
    const store = memoryImports({ lib, clock });
    const routing = {
        devices,
        async playbackView() {
            return { status: 'confirmed', executor: executor ? { deviceId: executor, generation: 3, slots: [] } : null, devices: routing.devices };
        },
    };
    const service = createAnnouncementImportService({ store, routing, library: lib });
    return { lib, store, routing, service, clock, advance: ms => { now += ms; } };
}

async function listen(t, app) {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port;
}

// Raw HTTP so an early refusal (before the body is read) is still observed.
function send(origin, method, url, { headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const defined = Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined));
        const request = http.request(origin + url, { method, headers: defined }, response => {
            const chunks = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                try { json = JSON.parse(text); } catch { /* Not JSON. */ }
                resolve({ status: response.statusCode, headers: response.headers, json });
            });
        });
        request.on('error', error => (request.res ? undefined : reject(error)));
        if (body !== undefined) request.end(body); else request.end();
    });
}

// ── Device routes ──────────────────────────────────────────────────────────────

async function startDevice(t, w, { importer = w.store } = {}) {
    const playback = { status: 'confirmed', executor: { deviceId: 'pc-1' }, devices: [] };
    const router = createLocationConsoleAudioDeviceRouter({
        importer,
        authenticateDevice(req, res, next) {
            const match = /^Bearer (loc-[a-z]):(pc-\d)$/.exec(req.get('authorization') || '');
            if (!match) return res.sendStatus(401);
            req.locationAudioDevice = { scopeId: match[1], deviceId: match[2] };
            return next();
        },
        routing: {
            async heartbeat() { return { status: 'ok' }; },
            async playbackView() { return { ...playback, resumeExecutorId: null }; },
            async claim() { return null; }, async claimMusicControl() { return null; }, async claimAnnouncement() { return null; },
        },
    });
    const app = express();
    app.use(express.json({ limit: '1mb' }));
    app.use('/audio-device', router);
    const origin = await listen(t, app);
    const auth = (who = 'loc-a:pc-1') => ({ authorization: 'Bearer ' + who });
    return {
        playback,
        poll: async (who = 'loc-a:pc-1') => (await send(origin, 'POST', '/audio-device/poll', {
            headers: { ...auth(who), 'content-type': 'application/json' },
            body: JSON.stringify({ deviceId: who.split(':')[1], canClaim: true }),
        })).json,
        put: (importId, slot, data, { who, name = 'Відкриття парку', ext = 'mp3', hash = sha(data), headers = {} } = {}) =>
            send(origin, 'PUT', `/audio-device/announcement-import/${importId}/slots/${slot}`, {
                headers: {
                    ...auth(who), 'content-type': 'audio/mpeg', 'x-slot-name': encodeURIComponent(name),
                    'x-content-sha256': hash, 'x-file-ext': ext, 'content-length': String(data.length), ...headers,
                },
                body: data,
            }),
        complete: (importId, slots, who) => send(origin, 'POST', `/audio-device/announcement-import/${importId}/complete`, {
            headers: { ...auth(who), 'content-type': 'application/json' }, body: JSON.stringify({ slots }),
        }),
    };
}

test('pure rules: headers, completion report and the import plan', () => {
    const headers = values => readUploadHeaders(name => values[name]);
    const good = { 'x-file-ext': 'MP3', 'x-slot-name': encodeURIComponent('  Каса  '), 'x-content-sha256': sha(mp3) };
    assert.deepEqual(headers(good), { ext: 'mp3', name: 'Каса', sha256: sha(mp3), contentType: 'audio/mpeg' });
    assert.deepEqual(headers({ ...good, 'x-file-ext': 'ogg' }), { code: 'AUDIO_IMPORT_BAD_EXT' });
    assert.deepEqual(headers({ ...good, 'x-file-ext': undefined }), { code: 'AUDIO_IMPORT_BAD_EXT' });
    for (const name of ['', '%E0%A4%A', encodeURIComponent('Д'.repeat(65)), encodeURIComponent('a\u0007b'), undefined])
        assert.deepEqual(headers({ ...good, 'x-slot-name': name }), { code: 'AUDIO_IMPORT_BAD_NAME' }, String(name));
    assert.equal(headers({ ...good, 'x-slot-name': encodeURIComponent('Д'.repeat(64)) }).name.length, 64);
    assert.deepEqual(headers({ ...good, 'x-content-sha256': sha(mp3).toUpperCase() }), { code: 'AUDIO_IMPORT_SHA_MISMATCH' });
    assert.deepEqual(headers({ ...good, 'content-length': String(MAX + 1) }), { code: 'AUDIO_IMPORT_TOO_LARGE' });
    assert.equal(headers({ ...good, 'x-file-ext': 'm4a' }).contentType, 'audio/mp4');

    assert.equal(readCompleteReport({}), null);
    assert.equal(readCompleteReport({ slots: [{ slot: 1, state: 'uploaded' }, { slot: 1, state: 'skipped' }] }), null, 'duplicate slot');
    assert.equal(readCompleteReport({ slots: [{ slot: 100, state: 'uploaded' }] }), null);
    assert.equal(readCompleteReport({ slots: [{ slot: 1, state: 'done' }] }), null);
    assert.deepEqual(readCompleteReport({ slots: [
        { slot: 3, name: 'Пісня', state: 'skipped', reason: 'unsupported_format' }, { slot: 1, name: 'Відкриття', state: 'uploaded' },
        { slot: 2, state: 'skipped', reason: 'Bad Reason!' },
    ] }), [
        { slot: 1, name: 'Відкриття', state: 'uploaded' }, { slot: 2, name: null, state: 'skipped', reason: 'unknown' },
        { slot: 3, name: 'Пісня', state: 'skipped', reason: 'unsupported_format' },
    ]);

    const file = (slot, name) => ({ slot, name, sha256: sha(name), size: 3, contentType: 'audio/mpeg', ext: 'mp3', data: Buffer.from(name) });
    const plan = planImport([
        { slot: 1, name: 'Звіт', state: 'uploaded' }, { slot: 2, name: 'Не дійшов', state: 'uploaded' },
        { slot: 4, name: 'Пісня', state: 'skipped', reason: 'too_large' },
    ], [file(1, 'Відкриття'), file(7, 'Зайвий')]);
    assert.deepEqual(plan.toImport.map(entry => entry.slot), [1]);
    assert.deepEqual(plan.slots, [
        { slot: 1, name: 'Відкриття', state: 'imported' },
        { slot: 2, name: 'Не дійшов', state: 'skipped', reason: 'upload_missing' },
        { slot: 4, name: 'Пісня', state: 'skipped', reason: 'too_large' },
        { slot: 7, name: 'Зайвий', state: 'skipped', reason: 'not_reported' },
    ]);
    assert.deepEqual(pollField('x'), { id: 'x', maxBytes: MAX, extensions: EXTENSIONS });
});

test('poll: announcementImport only for the source PC while the import is active; old polls unchanged', async t => {
    const w = world();
    const device = await startDevice(t, w);
    const before = await device.poll();
    assert.deepEqual(before, { command: null, playback: device.playback }, 'no import: the poll is exactly as before');

    const { importId } = await w.service.start({ scopeId: 'loc-a', deviceId: 'pc-1', requestId: 'r-1', actorId: 44 });
    assert.deepEqual((await device.poll()).announcementImport, { id: importId, maxBytes: MAX, extensions: EXTENSIONS });
    assert.deepEqual(await device.poll('loc-a:pc-2'), before, 'another PC of the location does not see the import');
    assert.deepEqual(await device.poll('loc-b:pc-1'), before, 'the same device id at another location does not see it');

    assert.equal((await device.put(importId, 1, mp3)).status, 200);
    assert.deepEqual((await device.poll()).announcementImport.id, importId, 'still offered while uploading');
    const done = await device.complete(importId, [{ slot: 1, name: 'Відкриття парку', state: 'uploaded' }]);
    assert.equal(done.json.state, 'completed');
    assert.deepEqual(await device.poll(), before, 'gone after completion');

    // An expired import is not offered either, and a failing import lookup never breaks the poll.
    const w2 = world();
    const device2 = await startDevice(t, w2);
    await w2.service.start({ scopeId: 'loc-a', deviceId: 'pc-1', requestId: 'r-2', actorId: 44 });
    w2.advance(IMPORT_TTL_MS);
    assert.deepEqual(await device2.poll(), before);
    const broken = await startDevice(t, w2, { importer: { ...w2.store, pollField: async () => { throw new Error('db down'); } } });
    assert.deepEqual(await broken.poll(), before);
});

test('PUT validation: sha, size, extension, name, slot, device, unknown and expired imports', async t => {
    const w = world();
    const device = await startDevice(t, w);
    const { importId } = await w.service.start({ scopeId: 'loc-a', deviceId: 'pc-1', requestId: 'r-1', actorId: 44 });
    const code = async response => [(await response).status, (await response).json?.code];

    assert.deepEqual(await code(device.put(importId, 1, mp3, { hash: sha('other') })), [400, 'AUDIO_IMPORT_SHA_MISMATCH']);
    assert.deepEqual(await code(device.put(importId, 1, mp3, { hash: 'nothex' })), [400, 'AUDIO_IMPORT_SHA_MISMATCH']);
    assert.deepEqual(await code(device.put(importId, 1, mp3, { ext: 'ogg' })), [400, 'AUDIO_IMPORT_BAD_EXT']);
    assert.deepEqual(await code(device.put(importId, 1, mp3, { name: '' })), [400, 'AUDIO_IMPORT_BAD_NAME']);
    assert.deepEqual(await code(device.put(importId, 1, mp3, { name: 'Я'.repeat(65) })), [400, 'AUDIO_IMPORT_BAD_NAME']);
    assert.deepEqual(await code(device.put(importId, 1, mp3, { headers: { 'x-slot-name': '%E0%A4' } })), [400, 'AUDIO_IMPORT_BAD_NAME']);
    assert.deepEqual(await code(device.put(importId, 0, mp3)), [400, 'AUDIO_IMPORT_INVALID']);
    assert.deepEqual(await code(device.put(importId, 100, mp3)), [400, 'AUDIO_IMPORT_INVALID']);
    assert.deepEqual(await code(device.put('not-a-uuid', 1, mp3)), [400, 'AUDIO_IMPORT_INVALID']);
    assert.deepEqual(await code(device.put(importId, 1, Buffer.alloc(0))), [400, 'AUDIO_IMPORT_EMPTY']);
    assert.deepEqual(await code(device.put(importId, 1, mp3, { who: 'loc-a:pc-2' })), [400, 'AUDIO_IMPORT_WRONG_DEVICE']);
    assert.deepEqual(await code(device.put(importId, 1, mp3, { who: 'loc-b:pc-1' })), [404, 'AUDIO_IMPORT_UNKNOWN']);
    assert.deepEqual(await code(device.put(randomUUID(), 1, mp3)), [404, 'AUDIO_IMPORT_UNKNOWN']);
    assert.equal((await device.put(importId, 1, mp3, { who: 'nobody' })).status, 401);

    // Oversize: refused from the declared length before reading, and from the bytes when chunked.
    const declared = await device.put(importId, 1, Buffer.from('x'), { headers: { 'content-length': String(MAX + 1) } });
    assert.deepEqual([declared.status, declared.json.code, declared.headers.connection], [400, 'AUDIO_IMPORT_TOO_LARGE', 'close']);
    const big = Buffer.alloc(MAX + 1, 1);
    const chunked = await device.put(importId, 1, big, { headers: { 'content-length': undefined, 'transfer-encoding': 'chunked' } });
    assert.deepEqual([chunked.status, chunked.json.code], [400, 'AUDIO_IMPORT_TOO_LARGE']);
    assert.equal(w.store.files.get(importId).size, 0, 'nothing refused was stored');

    const exact = Buffer.alloc(MAX, 2);
    const stored = await device.put(importId, 2, exact, { name: 'Рівно 10 МБ', ext: 'wav' });
    assert.deepEqual([stored.status, stored.json], [200, { status: 'ok', slot: 2, sha256: sha(exact), size: MAX }]);
    const cyrillic = await device.put(importId, 1, mp3, { name: 'Загублена дитина — рецепція' });
    assert.equal(cyrillic.status, 200);
    assert.equal(w.store.files.get(importId).get(1).name, 'Загублена дитина — рецепція');
    assert.equal((await device.put(importId, 1, m4a, { ext: 'm4a' })).status, 200, 'a retry replaces the slot');
    assert.equal(w.store.files.get(importId).get(1).sha256, sha(m4a));
    assert.equal(w.store.files.get(importId).get(1).contentType, 'audio/mp4');

    assert.deepEqual(await code(device.complete(importId, [{ slot: 1, state: 'uploaded' }, { slot: 1, state: 'uploaded' }])),
        [400, 'AUDIO_IMPORT_INVALID']);
    assert.deepEqual(await code(device.complete(importId, [{ slot: 1, state: 'uploaded' }], 'loc-a:pc-2')), [400, 'AUDIO_IMPORT_WRONG_DEVICE']);

    w.advance(IMPORT_TTL_MS + 1);
    assert.deepEqual(await code(device.put(importId, 3, mp3)), [410, 'AUDIO_IMPORT_EXPIRED']);
    assert.deepEqual(await code(device.complete(importId, [{ slot: 1, state: 'uploaded' }])), [410, 'AUDIO_IMPORT_EXPIRED']);
    assert.equal(w.store.files.has(importId), false, 'an expired import dropped its pending files');
    assert.equal((await w.service.status('loc-a', importId)).state, 'expired');
});

test('complete: zero uploaded fails and leaves the library off; a finished import refuses uploads', async t => {
    const w = world();
    const device = await startDevice(t, w);
    const { importId } = await w.service.start({ scopeId: 'loc-a', deviceId: 'pc-1', requestId: 'r-1', actorId: 44 });
    const result = await device.complete(importId, [
        { slot: 1, name: 'Пісня', state: 'skipped', reason: 'unsupported_format' },
        { slot: 2, name: 'Концерт', state: 'skipped', reason: 'too_large' },
    ]);
    assert.deepEqual([result.status, result.json.state, result.json.reason], [200, 'failed', 'nothing_uploaded']);
    assert.equal(await w.lib.view('loc-a'), null, 'the library stays off');
    assert.deepEqual((await w.service.status('loc-a', importId)).slots.map(entry => [entry.slot, entry.state, entry.reason]),
        [[1, 'skipped', 'unsupported_format'], [2, 'skipped', 'too_large']]);
    const late = await device.put(importId, 1, mp3);
    assert.deepEqual([late.status, late.json.code], [410, 'AUDIO_IMPORT_CLOSED']);
    assert.equal((await w.service.start({ scopeId: 'loc-a', deviceId: 'pc-1', requestId: 'r-2', actorId: 44 })).status, 'ok',
        'a failed import does not block the next one');
});

// ── Web routes ─────────────────────────────────────────────────────────────────

const fixture = JSON.stringify({ deviceId: 'desk-test', locationId: 'loc-a', locationName: 'ПАРК · тест', operatorIds: ['42'] });
const WEB = '/api/location-console/session/web-audio/';

async function startWeb(t, w) {
    const { userHasAnyRole } = require('../middleware/auth');
    const principals = {
        'Bearer admin': { id: 44, role: 'admin', username: 'admin44' },
        'Bearer director': { id: 45, role: 'director' },
        'Bearer creator': { id: 46, role: 'creator' },
        'Bearer manager': { id: 47, role: 'manager' },
        'Bearer operator': { id: 42, role: 'animator' },
    };
    const app = express();
    app.use(express.json({ limit: '1mb' }));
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
            routing: w.routing, announcementLibrary: w.lib, announcementImporter: w.service,
            resolvePermissions: user => user.id === 42 ? { canSelect: true, canPlay: true } : null,
        },
        isAudioAnnouncer: user => userHasAnyRole(user, ['admin', 'manager', 'senior_manager', 'vice_director', 'director']),
        isAudioLibraryManager: user => userHasAnyRole(user, ['admin', 'director']),
    });
    const origin = await listen(t, app);
    return {
        get: (url, who) => fetch(origin + WEB + url, { headers: { authorization: 'Bearer ' + who } }),
        post: (url, who, body) => fetch(origin + WEB + url, {
            method: 'POST', headers: { authorization: 'Bearer ' + who, 'content-type': 'application/json' }, body: JSON.stringify(body),
        }),
    };
}

test('web import: rights 403, library on 409, offline device 409, busy 409, idempotent request, status', async t => {
    const w = world();
    const web = await startWeb(t, w);
    const call = async (who, body) => {
        const response = await web.post('library/import', who, body);
        return [response.status, await response.json()];
    };

    for (const who of ['manager', 'operator']) {
        assert.deepEqual(await call(who, { requestId: 'r-0', deviceId: 'pc-1' }), [403, { code: 'AUDIO_LIBRARY_FORBIDDEN' }], who);
        const view = await (await web.get('library', who)).json();
        assert.equal('importAvailable' in view || 'activeImport' in view, false, 'non-managers see the old library shape');
    }
    assert.equal(w.store.creates, 0);
    for (const body of [{ deviceId: 'pc-1' }, { requestId: 'r', deviceId: 5 }, { requestId: 'r' }, { requestId: 'a b', deviceId: 'pc-1' }])
        assert.equal((await web.post('library/import', 'admin', body)).status, 400, JSON.stringify(body));
    assert.deepEqual(await call('admin', { requestId: 'r-1', deviceId: 'pc-3' }), [409, { code: 'AUDIO_DEVICE_OFFLINE' }]);
    assert.deepEqual(await call('admin', { requestId: 'r-1', deviceId: 'pc-9' }), [409, { code: 'AUDIO_DEVICE_OFFLINE' }], 'not a PC of this location');

    const library0 = await (await web.get('library', 'admin')).json();
    assert.deepEqual([library0.importAvailable, library0.activeImport], [true, null]);
    const [status, started] = await call('admin', { requestId: 'r-1', deviceId: 'pc-2' });
    assert.equal(status, 200);
    assert.deepEqual(started, { status: 'ok', importId: started.importId, deviceId: 'pc-2' });
    assert.deepEqual(await call('admin', { requestId: 'r-1', deviceId: 'pc-2' }), [200, started], 'a repeated request reuses the import');
    assert.deepEqual(await call('director', { requestId: 'r-2', deviceId: 'pc-1' }),
        [409, { code: 'AUDIO_IMPORT_BUSY', importId: started.importId }], 'one active import per location');
    assert.deepEqual((await (await web.get('library', 'creator')).json()).activeImport,
        { importId: started.importId, deviceId: 'pc-2', state: 'requested' });

    const progress = await (await web.get('library/import/' + started.importId, 'admin')).json();
    assert.deepEqual([progress.state, progress.slots, progress.uploaded, progress.deviceId], ['requested', [], 0, 'pc-2']);
    assert.equal((await web.get('library/import/' + started.importId, 'manager')).status, 403);
    assert.equal((await web.get('library/import/' + randomUUID(), 'admin')).status, 404);
    assert.equal((await web.get('library/import/not-an-id', 'admin')).status, 404);

    const file = { slot: 1, name: 'Каса', sha256: sha(mp3), contentType: 'audio/mpeg', ext: 'mp3', data: mp3 };
    await w.store.upload({ scopeId: 'loc-a', deviceId: 'pc-2', importId: started.importId, ...file });
    const done = await w.store.complete({ scopeId: 'loc-a', deviceId: 'pc-2', importId: started.importId,
        report: [{ slot: 1, name: 'Каса', state: 'uploaded' }, { slot: 2, name: 'Шум', state: 'skipped', reason: 'missing_file' }] });
    const final = await (await web.get('library/import/' + started.importId, 'admin')).json();
    assert.deepEqual(final, {
        importId: started.importId, state: 'completed', deviceId: 'pc-2', revision: done.revision, expiresAt: final.expiresAt,
        slots: [{ slot: 1, name: 'Каса', state: 'imported' }, { slot: 2, name: 'Шум', state: 'skipped', reason: 'missing_file' }],
    });
    assert.deepEqual(await call('admin', { requestId: 'r-3', deviceId: 'pc-1' }), [409, { code: 'AUDIO_LIBRARY_ALREADY_ON' }]);
    const libraryOn = await (await web.get('library', 'admin')).json();
    assert.deepEqual([libraryOn.enabled, libraryOn.items.map(item => [item.slot, item.name])], [true, [[1, 'Каса']]]);

    // A server without the importer keeps the old answers.
    const old = world();
    const oldWeb = await startWeb(t, { ...old, service: undefined });
    assert.equal('importAvailable' in await (await oldWeb.get('library', 'admin')).json(), false);
    assert.equal((await oldWeb.post('library/import', 'admin', { requestId: 'r', deviceId: 'pc-1' })).status, 503);
});

// ── Bot ────────────────────────────────────────────────────────────────────────

const admin = { senderId: '7001', chatId: '-7002' };
const announcer = { senderId: '7003', chatId: '-7002' };

function botWorld(options) {
    const w = world(options);
    const outgoing = [];
    const timers = [];
    let messageId = 900;
    const grants = { [admin.senderId]: { operatorId: '44', canManageLibrary: true }, [announcer.senderId]: { operatorId: '47', canManageLibrary: false } };
    const lookupBinding = async (identity, locationId) => {
        const grant = grants[identity.senderId];
        return grant && identity.chatId === admin.chatId && locationId === 'loc-a'
            ? { operatorId: grant.operatorId, canPlay: true, canManageLibrary: grant.canManageLibrary, revision: 'r1', actorName: 'user' + grant.operatorId }
            : null;
    };
    const telegramRequest = async (method, payload) => {
        outgoing.push({ method, ...payload });
        return method === 'sendMessage' ? { message_id: ++messageId } : true;
    };
    const schedule = (work, ms) => { const timer = { work, ms, active: true }; timers.push(timer); return timer; };
    const cancel = timer => { timer.active = false; };
    const generator = {
        configured: true, slotCapacity: 10,
        async view(scopeId) {
            const current = await w.lib.view(scopeId);
            return { revision: current?.revision ?? null, enabled: Boolean(current), items: current?.items ?? [] };
        },
    };
    const bot = createLocationConsoleTelegramLibrary({
        lookupBinding, generator, importer: w.service, telegramRequest, clock: w.clock, schedule, cancel,
    });
    const panel = telegram.createLocationConsoleTelegram({
        lookupBinding, getSlots: async () => [{ number: 1, name: 'Слот 1', ready: true }], clock: w.clock,
        dispatch: async () => ({ status: 'accepted', peerId: 'pc-1' }), playbackStatus: async () => ({ status: 'played' }),
    });
    const handle = telegram.createLocationConsoleTelegramUpdateHandler({
        panel, listLocations: async () => [{ id: 'loc-a', name: 'Парк' }], telegramRequest, botUsername: 'TestBot',
        clock: w.clock, library: bot,
    });
    let queryId = 0;
    const press = (data, who = admin, message = {}) => handle({ callback_query: {
        id: 'q' + ++queryId, data, from: { id: Number(who.senderId) }, message: { chat: { id: Number(who.chatId) }, ...message } } });
    const say = (text, who = admin) => handle({ message: {
        text, from: { id: Number(who.senderId) }, chat: { id: Number(who.chatId), type: 'group' } } });
    async function openMenu(who = admin) {
        await say('/pult', who);
        await press(outgoing.at(-1).reply_markup.inline_keyboard[0][0].callback_data, who);
        return outgoing.at(-1).reply_markup.inline_keyboard;
    }
    const buttonOf = (keyboard, label) => keyboard.flat().find(entry => entry.text.includes(label))?.callback_data;
    const runTimers = async () => {
        for (const timer of timers.splice(0)) if (timer.active) timer.work();
        await bot.idle();
    };
    return { ...w, outgoing, timers, bot, press, openMenu, buttonOf, runTimers };
}

test('bot: «⤴ Перенести слоти з ПК» for library managers while the library is off, with live progress and result', async () => {
    const b = botWorld();
    const rows = await b.openMenu();
    assert.deepEqual(rows.map(row => row.map(entry => entry.text)),
        [['Слот 1'], ['➕ Нове оголошення', '🗑 Очистити слот'], ['⤴ Перенести слоти з ПК']]);
    assert.ok(rows.flat().every(entry => Buffer.byteLength(entry.callback_data) <= 64));
    assert.deepEqual((await b.openMenu(announcer)).map(row => row.map(entry => entry.text)), [['Слот 1']], 'announcers get no import');

    await b.press(b.buttonOf(rows, 'Перенести слоти'), announcer);
    assert.match(b.outgoing.at(-1).text, /іншому оператору/);
    await b.press(b.buttonOf(rows, 'Перенести слоти'));
    const confirm = b.outgoing.findLast(entry => entry.method === 'sendMessage');
    assert.equal(confirm.text, `Перенести слоти з ПК WORCPC?\n\n⚠️ ${IMPORT_WARNING}`);
    assert.equal(b.store.creates, 0, 'nothing starts before the confirmation');
    const yes = b.buttonOf(confirm.reply_markup.inline_keyboard, 'Так, перенести');
    await b.press(yes, admin, { message_id: 77 });
    const [importId] = b.store.rows.keys();
    assert.equal(b.store.rows.get(importId).deviceId, 'pc-1', 'the executing PC is the default source');
    assert.equal(b.store.rows.get(importId).actorId, 44);
    const edits = () => b.outgoing.filter(entry => entry.method === 'editMessageText' && entry.message_id === 77).map(entry => entry.text);
    assert.deepEqual(edits(), ['⤴ Перенесення слотів з ПК WORCPC…\nЧекаю, поки ПК надішле файли.']);
    await b.press(yes, admin, { message_id: 77 });
    assert.equal(b.store.creates, 1, 'the confirmation button works once');

    await b.store.upload({ scopeId: 'loc-a', deviceId: 'pc-1', importId, slot: 1, name: 'Відкриття', sha256: sha(mp3), contentType: 'audio/mpeg', ext: 'mp3', data: mp3 });
    await b.runTimers();
    assert.equal(edits().at(-1), '⤴ Перенесення слотів з ПК WORCPC…\nПК надіслав файлів: 1.');
    const count = edits().length;
    await b.runTimers();
    assert.equal(edits().length, count, 'an unchanged status is not edited again');

    await b.store.complete({ scopeId: 'loc-a', deviceId: 'pc-1', importId, report: [
        { slot: 1, name: 'Відкриття', state: 'uploaded' }, { slot: 3, name: 'Пісня', state: 'skipped', reason: 'unsupported_format' },
    ] });
    await b.runTimers();
    assert.equal(edits().at(-1), [
        '✅ Слоти з ПК WORCPC перенесено в CRM: 1 з 2.',
        '✅ 1 · Відкриття',
        '⏭ 3 · Пісня — формат не підтримується (лише MP3, WAV, M4A, AAC)',
        '',
        'ПК перейдуть на слоти з CRM за кілька секунд.',
    ].join('\n'));
    assert.equal(b.timers.length, 0, 'watching stops at the final state');
    assert.deepEqual((await b.openMenu()).map(row => row.map(entry => entry.text)),
        [['Слот 1'], ['➕ Нове оголошення', '🗑 Очистити слот']], 'no import row once the library is on');
});

test('bot: offline PC, busy import, failure and expiry messages', async () => {
    const offline = botWorld({ executor: null });
    await offline.press(offline.buttonOf(await offline.openMenu(), 'Перенести слоти'));
    assert.match(offline.outgoing.findLast(entry => entry.method === 'sendMessage').text, /Немає аудіо-ПК на зв’язку/);

    const b = botWorld();
    const rows = await b.openMenu();
    await b.press(b.buttonOf(rows, 'Перенести слоти'));
    const confirm = b.outgoing.findLast(entry => entry.method === 'sendMessage');
    await b.service.start({ scopeId: 'loc-a', deviceId: 'pc-2', requestId: 'web-1', actorId: 45 });
    await b.press(b.buttonOf(confirm.reply_markup.inline_keyboard, 'Так, перенести'), admin, { message_id: 80 });
    assert.equal(b.outgoing.at(-2).text, 'Перенесення слотів уже триває. Дочекайтеся його завершення.');

    const b2 = botWorld();
    await b2.press(b2.buttonOf(await b2.openMenu(), 'Перенести слоти'));
    b2.routing.devices = DEVICES.map(device => ({ ...device, online: false }));
    await b2.press(b2.buttonOf(b2.outgoing.findLast(entry => entry.method === 'sendMessage').reply_markup.inline_keyboard, 'Так'), admin, { message_id: 81 });
    assert.equal(b2.outgoing.at(-2).text, 'ПК WORCPC зараз не на зв’язку. Спробуйте, коли він буде онлайн.');

    assert.equal(importText('PC', { state: 'failed', reason: 'nothing_uploaded', slots: [{ slot: 2, name: 'Шоу', state: 'skipped', reason: 'too_large' }] }),
        '❌ Не вдалося перенести слоти з ПК PC: ПК не надіслав жодного придатного файлу.\nБібліотеку не увімкнено, ПК грають свої слоти.\n⏭ 2 · Шоу — файл більший за 10 МБ');
    assert.equal(importText('PC', { state: 'expired', slots: [] }),
        '❌ Не вдалося перенести слоти з ПК PC: ПК не завершив перенесення за 10 хвилин.\nБібліотеку не увімкнено, ПК грають свої слоти.');
    const many = importText('PC', { state: 'completed', slots: Array.from({ length: 99 }, (_, index) => ({ slot: index + 1, name: 'Н'.repeat(64), state: 'imported' })) });
    assert.ok(many.length < 4096 && many.includes('… і ще 59'), 'a long result fits one Telegram message');

    const b3 = botWorld();
    await b3.press(b3.buttonOf(await b3.openMenu(), 'Перенести слоти'));
    await b3.press(b3.buttonOf(b3.outgoing.findLast(entry => entry.method === 'sendMessage').reply_markup.inline_keyboard, 'Так'), admin, { message_id: 82 });
    b3.advance(IMPORT_TTL_MS + 1);
    await b3.runTimers();
    assert.match(b3.outgoing.findLast(entry => entry.method === 'editMessageText').text, /не завершив перенесення за 10 хвилин/);
    assert.equal(b3.timers.length, 0);
});

// ── PostgreSQL (runs only against a disposable test database) ──────────────────

const database = process.env.CERTIFICATE_TEST_DATABASE_URL ? getCertificateTestDatabase() : null;

test('PostgreSQL import: one transaction creates sounds, pins and the revision; failures pin nothing; expiry cleans up',
    { skip: !database }, async t => {
        const { Pool } = require('pg');
        const schema = 'ann_imp_test_' + randomUUID().replaceAll('-', '');
        const adminPool = new Pool({ connectionString: database.url.href });
        const pool = new Pool({ connectionString: database.url.href, options: `-c search_path=${schema}` });
        t.after(async () => {
            await pool.end();
            try { await adminPool.query(`DROP SCHEMA ${schema} CASCADE`); } finally { await adminPool.end(); }
        });
        await adminPool.query(`CREATE SCHEMA ${schema}`);
        await pool.query(`
            CREATE TABLE users (id serial PRIMARY KEY);
            CREATE TABLE sounds (id serial PRIMARY KEY, name text NOT NULL, filename text NOT NULL, file_path text NOT NULL,
                url text, category varchar(20) NOT NULL DEFAULT 'general'
                    CHECK (category IN ('quest','atmosphere','effects','music','general','announcement')),
                duration real, file_size integer, uploaded_by text, created_at timestamptz NOT NULL DEFAULT now(),
                storage_provider text, storage_bucket text, storage_key text, storage_url text, storage_migrated_at timestamptz);
            CREATE TABLE sound_upload_blobs (id serial PRIMARY KEY, sound_id integer REFERENCES sounds(id) ON DELETE CASCADE,
                storage_key text NOT NULL UNIQUE, original_name text, content_type text NOT NULL, file_size integer NOT NULL,
                data bytea NOT NULL, checksum_sha256 text NOT NULL, created_by_username text,
                created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
        `);
        const migration = name => readFileSync(path.resolve(__dirname, '../db/migrations', name), 'utf8');
        await pool.query(migration('439_location_console_audio_routes.sql'));
        await pool.query(migration('464_location_console_announcement_library.sql'));
        await pool.query(migration('465_location_console_announcement_import.sql'));
        await pool.query(migration('465_location_console_announcement_import.sql'));
        await pool.query('INSERT INTO users (id) VALUES (44)');
        await pool.query(`INSERT INTO location_console_audio_routes (scope_id, state) VALUES ('loc-a', '{}'), ('loc-b', '{}'), ('loc-c', '{}'), ('loc-d', '{}')`);

        let now = Date.parse('2026-12-11T10:00:00Z');
        const lib = library.createPgAnnouncementLibrary(pool);
        const store = createPgAnnouncementImportStore(pool, { library: lib, clock: () => now, pollTtlMs: 0 });
        const routing = { async playbackView() { return { executor: { deviceId: 'pc-1' }, devices: DEVICES }; } };
        const service = createAnnouncementImportService({ store, routing, library: lib });
        const device = await startDevice(t, { store });
        const count = async sql => (await pool.query(sql)).rows[0].n;
        const start = (scopeId, requestId) => service.start({ scopeId, deviceId: 'pc-1', requestId, actorId: 44, actorName: 'admin44' });

        // One active import per location, even for concurrent requests; a repeated request reuses it.
        const raced = await Promise.all([start('loc-a', 'r-1'), start('loc-a', 'r-2')]);
        assert.deepEqual(raced.map(result => result.status).sort(), ['busy', 'ok']);
        const { importId } = raced.find(result => result.status === 'ok');
        assert.equal((await start('loc-a', raced.find(result => result.status === 'ok') === raced[0] ? 'r-1' : 'r-2')).importId, importId);
        assert.deepEqual(await start('loc-a', 'r-3'), { status: 'busy', importId });
        assert.deepEqual((await device.poll()).announcementImport, { id: importId, maxBytes: MAX, extensions: EXTENSIONS });
        assert.equal((await device.poll('loc-a:pc-2')).announcementImport, undefined);

        const wav = pcmToWav(Buffer.alloc(4_800, 3));
        assert.equal((await device.put(importId, 1, mp3, { name: 'Відкриття парку' })).status, 200);
        assert.equal((await device.put(importId, 4, wav, { name: 'Загублена дитина', ext: 'wav' })).status, 200);
        assert.deepEqual([(await device.put(importId, 2, mp3, { who: 'loc-a:pc-2' })).json.code], ['AUDIO_IMPORT_WRONG_DEVICE']);
        assert.deepEqual([(await device.put(importId, 2, mp3, { hash: sha(wav) })).json.code], ['AUDIO_IMPORT_SHA_MISMATCH']);
        const progress = await service.status('loc-a', importId);
        assert.deepEqual([progress.state, progress.uploaded], ['uploading', 2]);
        assert.equal(await count('SELECT count(*)::int AS n FROM sounds'), 0, 'uploads are pending, not sounds yet');

        const done = await device.complete(importId, [
            { slot: 1, name: 'Відкриття парку', state: 'uploaded' }, { slot: 3, name: 'Пісня', state: 'skipped', reason: 'unsupported_format' },
            { slot: 4, name: 'Загублена дитина', state: 'uploaded' }, { slot: 6, name: 'Шоу', state: 'uploaded' },
        ]);
        assert.equal(done.status, 200);
        assert.equal(done.json.state, 'completed');
        assert.deepEqual(done.json.slots, [
            { slot: 1, name: 'Відкриття парку', state: 'imported' }, { slot: 3, name: 'Пісня', state: 'skipped', reason: 'unsupported_format' },
            { slot: 4, name: 'Загублена дитина', state: 'imported' }, { slot: 6, name: 'Шоу', state: 'skipped', reason: 'upload_missing' },
        ]);
        const manifest = await lib.manifest('loc-a');
        assert.equal(manifest.revision, done.json.revision);
        assert.deepEqual(manifest.items.map(item => [item.slot, item.name, item.sha256, item.ext, item.contentType, item.durationMs]), [
            [1, 'Відкриття парку', sha(mp3), 'mp3', 'audio/mpeg', null], [4, 'Загублена дитина', sha(wav), 'wav', 'audio/wav', 100],
        ]);
        const { rows: sounds } = await pool.query('SELECT id, name, category, storage_provider, storage_key, uploaded_by FROM sounds ORDER BY id');
        assert.deepEqual(sounds.map(row => [row.name, row.category, row.storage_provider, row.uploaded_by]),
            [['Відкриття парку', 'announcement', 'postgres', 'admin44'], ['Загублена дитина', 'announcement', 'postgres', 'admin44']]);
        assert.equal(manifest.revision, library.libraryRevision(manifest.items.map((item, index) => ({ ...item, soundId: sounds[index].id }))));
        assert.deepEqual((await lib.file('loc-a', sha(wav))).data, wav, 'the PCs can download the imported files');
        const { rows: audit } = await pool.query('SELECT slot_number, action, revision, actor_user_id FROM location_console_announcement_pin_audit ORDER BY id');
        assert.deepEqual(audit.map(row => [row.slot_number, row.action, row.revision, row.actor_user_id]),
            [[1, 'import', done.json.revision, 44], [4, 'import', done.json.revision, 44]]);
        assert.equal(await count('SELECT count(*)::int AS n FROM location_console_announcement_import_files'), 0, 'pending files dropped');
        assert.deepEqual(await lib.summary('loc-a'), { revision: done.json.revision, count: 2 });
        assert.equal((await device.poll()).announcementImport, undefined);
        assert.equal((await service.status('loc-a', importId)).revision, done.json.revision);
        assert.deepEqual([(await device.put(importId, 2, mp3)).status], [410]);
        assert.deepEqual(await start('loc-a', 'r-4'), { status: 'library_on' });

        // Zero uploaded: failed, library stays off, nothing created.
        const zero = await start('loc-b', 'z-1');
        const zeroDone = await device.complete(zero.importId, [{ slot: 1, name: 'Пісня', state: 'skipped', reason: 'too_large' }], 'loc-b:pc-1');
        assert.deepEqual([zeroDone.json.state, zeroDone.json.reason], ['failed', 'nothing_uploaded']);
        assert.equal(await lib.manifest('loc-b'), null);
        assert.equal(await count('SELECT count(*)::int AS n FROM sounds'), 2);

        // A failure inside the transaction (the library was turned on meanwhile) pins nothing.
        const clash = await start('loc-c', 'c-1');
        assert.equal((await device.put(clash.importId, 1, m4a, { who: 'loc-c:pc-1', ext: 'm4a', name: 'Каса' })).status, 200);
        const manual = await lib.pin('loc-c', 44, { slot: 9, soundId: sounds[0].id, expectedRevision: null });
        assert.equal(manual.status, 'ok');
        const clashed = await device.complete(clash.importId, [{ slot: 1, name: 'Каса', state: 'uploaded' }], 'loc-c:pc-1');
        assert.deepEqual([clashed.json.state, clashed.json.reason, clashed.json.slots],
            ['failed', 'library_on', [{ slot: 1, name: 'Каса', state: 'skipped', reason: 'import_failed' }]]);
        assert.deepEqual((await lib.manifest('loc-c')).items.map(item => item.slot), [9], 'only the manual pin exists');
        assert.equal(await count('SELECT count(*)::int AS n FROM sounds'), 2, 'the rolled-back sound was not kept');
        assert.equal(await count('SELECT count(*)::int AS n FROM sound_upload_blobs'), 2);
        assert.equal(await count('SELECT count(*)::int AS n FROM location_console_announcement_import_files'), 0);

        // Expiry: uploads are refused with 410 and the pending files are dropped.
        const late = await start('loc-d', 'd-1');
        assert.equal((await device.put(late.importId, 1, mp3, { who: 'loc-d:pc-1' })).status, 200);
        now += IMPORT_TTL_MS;
        const expired = await device.put(late.importId, 2, mp3, { who: 'loc-d:pc-1' });
        assert.deepEqual([expired.status, expired.json.code], [410, 'AUDIO_IMPORT_EXPIRED']);
        assert.equal((await service.status('loc-d', late.importId)).state, 'expired');
        assert.equal(await count('SELECT count(*)::int AS n FROM location_console_announcement_import_files'), 0);
        assert.equal((await device.poll('loc-d:pc-1')).announcementImport, undefined);
        assert.equal((await start('loc-d', 'd-2')).status, 'ok', 'an expired import frees the location');
        const { rows: states } = await pool.query('SELECT scope_id, state FROM location_console_announcement_imports ORDER BY created_at, scope_id');
        assert.deepEqual(states.map(row => row.state).sort(), ['completed', 'expired', 'failed', 'failed', 'requested']);
    });
