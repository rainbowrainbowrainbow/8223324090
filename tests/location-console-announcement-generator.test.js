'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const express = require('express');
const library = require('../services/locationConsoleAnnouncementLibrary');
const generatorModule = require('../services/locationConsoleAnnouncementGenerator');
const {
    pcmToWav, readWav, toWav, pickFreeSlot, slotChoices, normalizeAnnouncementText, announcementName,
    createGeminiSynthesizer, createAnnouncementGenerator, createRateLimiter, AnnouncementGeneratorError,
} = generatorModule;
const telegram = require('../services/locationConsoleTelegram');
const { createLocationConsoleTelegramLibrary, FIRST_PIN_WARNING, LAST_SLOT_WARNING } = require('../services/locationConsoleTelegramLibrary');
const { useLocationConsoleAuth } = require('../middleware/locationConsoleAuth');
const { getCertificateTestDatabase } = require('./helpers/certificate-test-database');

const sha = data => createHash('sha256').update(data).digest('hex');
const SECRET = 'fixture-gemini-key-never-printed';

// ── Fixtures ─────────────────────────────────────────────────────────────────

function jsonResponse(payload, { status = 200, headers = {} } = {}) {
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function interactionsAudio(buffer, mimeType) {
    return { steps: [{ type: 'thinking' }, { type: 'model_output', content: [
        { type: 'audio', data: buffer.toString('base64'), ...(mimeType && { mime_type: mimeType }) },
    ] }] };
}

function fakeFetch(handler) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        return handler(url, init, calls.length);
    };
    return { fetchImpl, calls };
}

// In-memory library on the same pure decisions; sounds come from the fake sound store.
function memoryWorld({ capacity = 10, limiter = { acquire: () => () => {} } } = {}) {
    const sounds = new Map();
    let nextSound = 100;
    const scopes = new Map();
    const at = scopeId => scopes.get(scopeId) ?? { library: null, pins: [] };
    const store = {
        removed: [],
        async store({ audio, name, durationMs, uploadedBy }) {
            const id = nextSound++;
            sounds.set(id, {
                id, name, filename: `announcement-${id}.wav`, storage_provider: 'postgres', storage_key: `sounds/generated/a-${id}.wav`,
                duration: durationMs / 1000, blob_file_size: audio.length, blob_checksum_sha256: sha(audio),
                blob_content_type: 'audio/wav', uploadedBy, data: audio,
            });
            return { soundId: id, sha256: sha(audio), url: `/uploads/sounds/sounds/generated/a-${id}.wav` };
        },
        async remove(soundId) { store.removed.push(soundId); sounds.delete(soundId); },
    };
    const lib = {
        pinCalls: [],
        failNextPin: null,
        async pin(scopeId, actorId, input) {
            lib.pinCalls.push({ scopeId, actorId, ...input });
            if (lib.failNextPin) { const status = lib.failNextPin; lib.failNextPin = null; return status; }
            const { library: row, pins } = at(scopeId);
            const plan = library.planPin(row, pins, input, sounds.get(input.soundId));
            if (plan.status !== 'ok') return plan;
            scopes.set(scopeId, { library: { revision: plan.revision }, pins: plan.pins });
            lib.lastPinned = plan.pin;
            return { status: 'ok', revision: plan.revision };
        },
        async unpin(scopeId, actorId, input) {
            const { library: row, pins } = at(scopeId);
            const plan = library.planUnpin(row, pins, input);
            if (plan.status !== 'ok') return plan;
            scopes.set(scopeId, { library: plan.off ? null : { revision: plan.revision }, pins: plan.pins });
            return { status: 'ok', revision: plan.revision };
        },
        async view(scopeId) {
            const { library: row, pins } = at(scopeId);
            return row ? { revision: row.revision, items: pins.map(pin => ({
                ...library.manifestItem(pin), soundId: pin.soundId, soundName: sounds.get(pin.soundId)?.name ?? null,
            })) } : null;
        },
    };
    const executor = { deviceId: 'pc-1', generation: 7, slots: [] };
    const routing = {
        queued: [],
        statuses: new Map(),
        views: 0,
        executor,
        async playbackView() { routing.views += 1; routing.onView?.(); return { executor: routing.executor }; },
        async queueAnnouncement(scopeId, command) {
            routing.queued.push({ scopeId, ...command });
            routing.statuses.set(command.requestId, 'accepted');
            return { status: routing.nextStatus ?? 'accepted', peerId: command.executorId };
        },
        async announcementStatus(_scope, _peer, requestId) { return { status: routing.statuses.get(requestId) ?? 'unknown' }; },
    };
    const synth = {
        configured: true,
        calls: [],
        fail: null,
        async synthesize(text) {
            synth.calls.push(text);
            if (synth.fail) throw new AnnouncementGeneratorError(synth.fail);
            const data = pcmToWav(Buffer.from(`pcm:${text}:${synth.calls.length}`.padEnd(64, '.')));
            return { data, durationMs: 1 };
        },
    };
    let now = 1_000_000;
    const clock = () => now;
    const generator = createAnnouncementGenerator({
        library: lib, routing, synthesizer: synth, sounds: store, slotCapacity: capacity, clock, limiter,
        wait: async ms => { now += Math.max(ms, 1); },
    });
    return { generator, lib, routing, synth, store, sounds, executor, advance: ms => { now += ms; }, clock };
}

async function fill(world, scopeId, count) {
    for (let index = 0; index < count; index += 1)
        await world.generator.generateAnnouncement({ scopeId, actorId: 44, text: `Оголошення ${index + 1}` });
}

async function listen(t, app) {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    return 'http://127.0.0.1:' + server.address().port;
}

// ── WAV ──────────────────────────────────────────────────────────────────────

test('16-bit PCM at 24 kHz mono is wrapped into a valid WAV and RIFF answers are kept', () => {
    const pcm = Buffer.alloc(48_001, 1);
    const wav = pcmToWav(pcm);
    assert.equal(wav.length, 44 + 48_000, 'an odd trailing byte is dropped');
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(4), 36 + 48_000);
    assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ');
    assert.deepEqual(readWav(wav), { audioFormat: 1, channels: 1, sampleRate: 24_000, byteRate: 48_000, bitsPerSample: 16, dataLength: 48_000 });
    assert.equal(toWav(pcm, 'audio/L16;codec=pcm;rate=24000').durationMs, 1000);
    assert.equal(readWav(toWav(pcm, 'audio/l16; rate=16000').data).sampleRate, 16_000);
    const kept = toWav(wav, 'audio/wav');
    assert.equal(kept.data, wav, 'a WAV answer is stored as is');
    assert.equal(kept.durationMs, 1000);
    assert.throws(() => toWav(Buffer.from('ID3mp3'), 'audio/mpeg'), { code: 'bad_output' });
    assert.throws(() => toWav(Buffer.from('RIFF....WAVEjunk'), 'audio/wav'), { code: 'bad_output' });
    assert.throws(() => toWav(Buffer.alloc(1), null), { code: 'bad_output' });
});

// ── Gemini ───────────────────────────────────────────────────────────────────

test('Gemini TTS: Interactions request by default, configurable model, voice and generateContent shape', async () => {
    const pcm = Buffer.alloc(4_800, 3);
    const { fetchImpl, calls } = fakeFetch(() => jsonResponse(interactionsAudio(pcm, 'audio/l16;rate=24000')));
    const synth = createGeminiSynthesizer({ env: { GEMINI_API_KEY: SECRET }, fetchImpl });
    assert.equal(synth.configured, true);
    const result = await synth.synthesize('Увага! Шоу починається.');
    assert.equal(readWav(result.data).dataLength, 4_800);
    assert.equal(result.durationMs, 100);
    const [call] = calls;
    assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.headers['x-goog-api-key'], SECRET);
    assert.ok(!call.url.includes(SECRET), 'the key never goes into the URL');
    assert.deepEqual(call.body, {
        model: 'gemini-3.8-flash-tts',
        input: [{ type: 'user_input', content: [{ type: 'text', text: 'Увага! Шоу починається.' }] }],
        response_format: { type: 'audio' },
        generation_config: { speech_config: [{ voice: 'Kore' }] },
    });

    const legacy = fakeFetch(() => jsonResponse({ candidates: [{ content: { parts: [{ inlineData: {
        mimeType: 'audio/L16;codec=pcm;rate=24000', data: pcm.toString('base64') } }] } }] }));
    const old = createGeminiSynthesizer({
        env: { GEMINI_API_KEY: SECRET, GEMINI_TTS_MODEL: 'gemini-2.5-flash-preview-tts', GEMINI_TTS_VOICE: 'Puck', GEMINI_TTS_API: 'generateContent' },
        fetchImpl: legacy.fetchImpl,
    });
    assert.equal(readWav((await old.synthesize('Текст')).data).dataLength, 4_800);
    assert.equal(legacy.calls[0].url,
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent');
    assert.deepEqual(legacy.calls[0].body.generationConfig, {
        responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } },
    });
    const sanitized = createGeminiSynthesizer({ env: { GEMINI_API_KEY: SECRET, GEMINI_TTS_MODEL: '../x?y', GEMINI_TTS_VOICE: 'a b' }, fetchImpl });
    await sanitized.synthesize('x');
    assert.equal(calls.at(-1).body.model, 'gemini-3.8-flash-tts');
    assert.deepEqual(calls.at(-1).body.generation_config.speech_config, [{ voice: 'Kore' }]);
});

test('Gemini TTS errors: no key, HTTP errors, timeout, oversize and unusable answers never leak the key', async () => {
    let fetched = 0;
    const none = createGeminiSynthesizer({ env: {}, fetchImpl: async () => { fetched += 1; } });
    assert.equal(none.configured, false);
    await assert.rejects(none.synthesize('x'), { code: 'not_configured', message: 'Генератор голосу не налаштовано.' });
    assert.equal(createGeminiSynthesizer({ env: { GEMINI_API_KEY: '   ' } }).configured, false);
    assert.equal(fetched, 0);

    const expectations = [[401, 'upstream_auth'], [403, 'upstream_auth'], [429, 'upstream_quota'], [400, 'upstream_rejected'], [500, 'upstream']];
    for (const [status, code] of expectations) {
        const synth = createGeminiSynthesizer({ env: { GEMINI_API_KEY: SECRET },
            fetchImpl: async () => jsonResponse({ error: { message: 'API key ' + SECRET + ' invalid' } }, { status }) });
        const error = await synth.synthesize('x').catch(failure => failure);
        assert.equal(error.code, code, String(status));
        assert.ok(!error.message.includes(SECRET));
        assert.ok(!JSON.stringify(error).includes(SECRET));
    }

    const network = createGeminiSynthesizer({ env: { GEMINI_API_KEY: SECRET },
        fetchImpl: async url => { throw new TypeError('fetch failed for ' + url + ' key ' + SECRET); } });
    const networkError = await network.synthesize('x').catch(failure => failure);
    assert.equal(networkError.code, 'upstream');
    assert.ok(!networkError.message.includes(SECRET) && !String(networkError.stack).includes(SECRET));

    const slow = createGeminiSynthesizer({ env: { GEMINI_API_KEY: SECRET }, timeoutMs: 20,
        fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))) });
    // AbortSignal.timeout does not keep the event loop alive on its own.
    const keepAlive = setInterval(() => {}, 1_000);
    try { await assert.rejects(slow.synthesize('x'), { code: 'timeout' }); } finally { clearInterval(keepAlive); }

    const huge = createGeminiSynthesizer({ env: { GEMINI_API_KEY: SECRET },
        fetchImpl: async () => jsonResponse(interactionsAudio(Buffer.alloc(library.MAX_ITEM_BYTES, 1), 'audio/l16;rate=24000')) });
    await assert.rejects(huge.synthesize('x'), { code: 'too_large' });
    const declared = createGeminiSynthesizer({ env: { GEMINI_API_KEY: SECRET },
        fetchImpl: async () => new Response('{}', { headers: { 'content-length': String(64 * 1024 * 1024) } }) });
    await assert.rejects(declared.synthesize('x'), { code: 'too_large' });

    for (const payload of ['not json', JSON.stringify({ steps: [] }), JSON.stringify(interactionsAudio(Buffer.from('ID3'), 'audio/mpeg'))]) {
        const bad = createGeminiSynthesizer({ env: { GEMINI_API_KEY: SECRET }, fetchImpl: async () => new Response(payload) });
        await assert.rejects(bad.synthesize('x'), { code: 'bad_output' });
    }
});

// ── Text, slots and placement ────────────────────────────────────────────────

test('text is 1..500 characters, the name defaults to the start of the text (<= 64)', () => {
    assert.equal(normalizeAnnouncementText('  Увага,\t\tгості!  \r\n\r\n  Шоу о 15:00 \u0007'), 'Увага, гості!\nШоу о 15:00');
    for (const bad of ['', '   ', null, 5, 'я'.repeat(501)]) assert.equal(normalizeAnnouncementText(bad), null);
    assert.equal(normalizeAnnouncementText('я'.repeat(500)).length, 500);
    assert.equal(announcementName(undefined, 'Короткий текст'), 'Короткий текст');
    assert.equal(announcementName('', 'Перший рядок\nДругий'), 'Перший рядок Другий');
    assert.equal(announcementName(undefined, 'д'.repeat(80)).length, 64);
    assert.equal(announcementName('  Моя назва ', 'текст'), 'Моя назва');
    assert.equal(announcementName('x'.repeat(65), 'текст'), null);
});

test('the lowest free slot 1..capacity is used; a full library lists the slots instead', () => {
    assert.equal(pickFreeSlot([], 10), 1);
    assert.equal(pickFreeSlot([{ slot: 1 }, { slot: 2 }, { slot: 4 }, { slot: 40 }], 10), 3);
    assert.equal(pickFreeSlot([{ slot: 1 }, { slot: 2 }], 2), null);
    assert.deepEqual(slotChoices([{ slot: 2, name: 'Б', itemId: '2-x' }], 3),
        [{ slot: 1, name: null, itemId: null }, { slot: 2, name: 'Б', itemId: '2-x' }, { slot: 3, name: null, itemId: null }]);
});

test('generate stores a WAV sound, pins it to the free slot and reports the first pin', async () => {
    const world = memoryWorld({ capacity: 3 });
    const first = await world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, actorName: 'admin', text: 'Вітаємо в парку!' });
    assert.equal(first.status, 'ok');
    assert.equal(first.slot, 1);
    assert.equal(first.firstPin, true);
    assert.equal(first.name, 'Вітаємо в парку!');
    assert.match(first.revision, /^[a-f0-9]{64}$/);
    assert.equal(first.itemId, `1-${first.sha256.slice(0, 16)}`);
    const stored = world.sounds.get(first.soundId);
    assert.equal(stored.uploadedBy, 'admin');
    assert.equal(sha(stored.data), first.sha256);
    assert.equal(world.lib.pinCalls[0].expectedRevision, null);

    const second = await world.generator.generateAnnouncement({ scopeId: 'park', actorId: 45, text: 'Друге', name: 'Своя назва' });
    assert.deepEqual([second.slot, second.firstPin, second.name], [2, false, 'Своя назва']);
    await world.generator.unpin('park', 44, { slot: 1, expectedRevision: second.revision });
    const third = await world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: 'Третє' });
    assert.equal(third.slot, 1, 'a cleared slot is reused first');
    await world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: 'Четверте' });

    const callsBefore = world.synth.calls.length;
    const full = await world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: 'Зайве' });
    assert.equal(full.status, 'full');
    assert.deepEqual(full.slots.map(choice => [choice.slot, choice.name]), [[1, 'Третє'], [2, 'Своя назва'], [3, 'Четверте']]);
    assert.equal(world.synth.calls.length, callsBefore, 'a full library does not call Gemini');

    const replaced = await world.generator.generateAnnouncement({
        scopeId: 'park', actorId: 44, text: 'Заміна', slot: 2, expectedRevision: full.revision });
    assert.deepEqual([replaced.status, replaced.slot], ['ok', 2]);
    const stale = await world.generator.generateAnnouncement({
        scopeId: 'park', actorId: 44, text: 'Заміна', slot: 2, expectedRevision: full.revision });
    assert.equal(stale.status, 'conflict', 'a replacement never overwrites a changed library silently');
    assert.deepEqual((await world.generator.view('park')).items.map(item => item.name), ['Третє', 'Заміна', 'Четверте']);
});

test('a failed pin removes the just-stored sound; a concurrent change retries once with a fresh free slot', async () => {
    const world = memoryWorld();
    world.lib.failNextPin = { status: 'invalid', reason: 'too_large' };
    const refused = await world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: 'Текст' });
    assert.deepEqual(refused, { status: 'invalid', reason: 'too_large' });
    assert.equal(world.store.removed.length, 1);
    world.lib.failNextPin = { status: 'conflict' };
    const retried = await world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: 'Текст' });
    assert.equal(retried.status, 'ok');
    assert.equal(world.lib.pinCalls.length, 3);
    await assert.rejects(world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: ' ' }), { code: 'text_invalid' });
    world.synth.configured = false;
    await assert.rejects(world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: 'x' }), { code: 'not_configured' });
});

test('generation is limited to one at a time and a few per minute per user', async () => {
    let now = 0;
    const limiter = createRateLimiter({ clock: () => now, perWindow: 3 });
    const release = limiter.acquire(44);
    assert.throws(() => limiter.acquire(44), { code: 'busy' });
    limiter.acquire(45)();
    release();
    limiter.acquire(44)();
    limiter.acquire(44)();
    assert.throws(() => limiter.acquire(44), { code: 'rate_limited' });
    now += 60_001;
    limiter.acquire(44)();

    // The generator applies the limiter before calling Gemini.
    const world = memoryWorld({ limiter: createRateLimiter({ clock: () => 0, perWindow: 1 }) });
    await world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: 'Перше' });
    await assert.rejects(world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: 'Друге' }), { code: 'rate_limited' });
    assert.equal(world.synth.calls.length, 1);
});

test('start now waits for the PC to report the slot with the same file, then queues it once', async () => {
    const world = memoryWorld();
    const progress = [];
    world.routing.onView = () => {
        if (world.routing.views === 3) {
            const [item] = world.lastItems;
            world.executor.slots = [{ number: item.slot, name: item.name, revision: 'e'.repeat(64), sha256: item.sha256 }];
        }
    };
    world.lastItems = [];
    const placed = await world.generator.generateAnnouncement({ scopeId: 'park', actorId: 44, text: 'Запуск' });
    world.lastItems = (await world.generator.view('park')).items;
    world.routing.views = 0;
    const started = await world.generator.startWhenReady({
        scopeId: 'park', actorId: 44, slot: placed.slot, sha256: placed.sha256, onProgress: step => progress.push(step) });
    assert.equal(started.status, 'accepted');
    assert.deepEqual(progress, ['loading']);
    assert.equal(world.routing.queued.length, 1);
    assert.deepEqual({ ...world.routing.queued[0], expiresAt: undefined, requestId: undefined }, {
        scopeId: 'park', actorId: '44', origin: 'telegram', expiresAt: undefined, requestId: undefined, slot: placed.slot,
        executorId: 'pc-1', expectedGeneration: 7, expectedRevision: 'e'.repeat(64),
    });
    assert.equal(started.requestId, world.routing.queued[0].requestId);

    world.executor.slots = [];
    const late = await world.generator.startWhenReady({ scopeId: 'park', actorId: 44, slot: placed.slot, sha256: placed.sha256 });
    assert.equal(late.status, 'not_on_pc');
    world.routing.executor = null;
    const offline = await world.generator.startWhenReady({ scopeId: 'park', actorId: 44, slot: placed.slot, sha256: placed.sha256 });
    assert.equal(offline.status, 'no_executor');
    assert.equal(world.routing.queued.length, 1);
});

// ── Web pult ─────────────────────────────────────────────────────────────────

const fixture = JSON.stringify({ deviceId: 'desk-test', locationId: 'park-test', locationName: 'ПАРК · тест', operatorIds: ['42'] });
const WEB = '/api/location-console/session/web-audio/';

async function startWeb(t, world) {
    const { userHasAnyRole } = require('../middleware/auth');
    const principals = {
        'Bearer admin': { id: 44, role: 'admin', username: 'admin44' },
        'Bearer director': { id: 45, role: 'director' },
        'Bearer creator': { id: 46, role: 'creator' },
        'Bearer manager': { id: 47, role: 'manager' },
        'Bearer operator': { id: 42, role: 'animator' },
    };
    const app = express();
    function authenticateToken(req, res, next) {
        const principal = principals[req.get('authorization')];
        if (!principal) return res.status(401).json({ error: 'fixture_invalid' });
        req.user = { sessionTokenId: 19, exp: Math.floor(Date.now() / 1000) + 3600, ...principal };
        return next();
    }
    const routing = {
        ...world.routing,
        async playbackView() { return { status: 'confirmed', executor: world.executor, devices: [] }; },
    };
    useLocationConsoleAuth(app, {
        env: { NODE_ENV: 'test', EVENT_GENIX_WINDOWS_AUTH_LOCAL: fixture }, authenticateToken, businessContext: 'event_genix',
        canReadCertificates: () => true, isCrmSessionActive: async () => true,
        audioControl: {
            routing, announcementLibrary: { ...world.lib, summary: async () => null },
            announcementGenerator: world.generator,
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

test('web generate: admins, directors and the creator generate; managers and operators get 403', async t => {
    const world = memoryWorld({ capacity: 2 });
    const web = await startWeb(t, world);
    const library0 = await (await web.get('library', 'manager')).json();
    assert.equal(library0.generatorConfigured, true);
    assert.equal(library0.slotCapacity, 2);
    assert.equal(library0.canManageLibrary, false);

    for (const who of ['manager', 'operator']) {
        const refused = await web.post('library/generate', who, { requestId: 'g-0', text: 'Текст' });
        assert.deepEqual([refused.status, await refused.json()], [403, { code: 'AUDIO_LIBRARY_FORBIDDEN' }], who);
    }
    assert.equal(world.synth.calls.length, 0);
    for (const body of [{ text: 'x' }, { requestId: 'g', text: 5 }, { requestId: 'g', text: 'x', slot: 0 },
        { requestId: 'g', text: 'x', name: 3 }, { requestId: 'g', text: 'x', expectedRevision: 'abc' }]) {
        assert.equal((await web.post('library/generate', 'admin', body)).status, 400, JSON.stringify(body));
    }
    const empty = await web.post('library/generate', 'admin', { requestId: 'g-1', text: '   ' });
    assert.deepEqual([empty.status, (await empty.json()).code], [400, 'AUDIO_GENERATOR_TEXT_INVALID']);

    const long = 'Ш'.repeat(500);
    const first = await web.post('library/generate', 'admin', { requestId: 'g-2', text: long });
    assert.equal(first.status, 200, '500 Cyrillic characters fit the request body');
    const body = await first.json();
    assert.deepEqual([body.status, body.slot, body.firstPin, body.name.length], ['ok', 1, true, 64]);
    assert.match(body.url, /^\/uploads\/sounds\//);
    assert.equal(world.sounds.get(body.soundId).uploadedBy, 'admin44');
    const second = await (await web.post('library/generate', 'director', { requestId: 'g-3', text: 'Друге', name: 'Друге' })).json();
    assert.deepEqual([second.slot, second.firstPin], [2, false]);

    const full = await web.post('library/generate', 'creator', { requestId: 'g-4', text: 'Третє' });
    const fullBody = await full.json();
    assert.equal(full.status, 409);
    assert.equal(fullBody.code, 'AUDIO_LIBRARY_FULL');
    assert.equal(fullBody.revision, second.revision);
    assert.deepEqual(fullBody.slots.map(choice => choice.slot), [1, 2]);
    const replaced = await (await web.post('library/generate', 'creator', {
        requestId: 'g-5', text: 'Третє', slot: 1, expectedRevision: fullBody.revision })).json();
    assert.deepEqual([replaced.status, replaced.slot], ['ok', 1]);
    const conflict = await web.post('library/generate', 'admin', { requestId: 'g-6', text: 'x', slot: 1, expectedRevision: fullBody.revision });
    assert.deepEqual([conflict.status, (await conflict.json()).code], [409, 'AUDIO_LIBRARY_CONFLICT']);

    world.synth.fail = 'timeout';
    const timeout = await web.post('library/generate', 'admin', { requestId: 'g-7', text: 'x', slot: 2, expectedRevision: replaced.revision });
    assert.deepEqual([timeout.status, await timeout.json()], [504, {
        code: 'AUDIO_GENERATOR_TIMEOUT', reason: 'timeout', message: 'Сервіс генерації голосу не відповів вчасно. Спробуйте ще раз.' }]);
    world.synth.fail = 'upstream_auth';
    assert.equal((await web.post('library/generate', 'admin', { requestId: 'g-8', text: 'x', slot: 2 })).status, 502);
    world.synth.fail = null;
    world.synth.configured = false;
    const off = await web.post('library/generate', 'admin', { requestId: 'g-9', text: 'x' });
    assert.deepEqual([off.status, (await off.json()).code], [503, 'AUDIO_GENERATOR_NOT_CONFIGURED']);
    assert.equal((await (await web.get('library', 'admin')).json()).generatorConfigured, false);
});

// ── Bot ──────────────────────────────────────────────────────────────────────

const admin = { senderId: '7001', chatId: '-7002' };
const announcer = { senderId: '7003', chatId: '-7002' };
const LOCATION = 'park';

function botWorld({ capacity = 10, roles } = {}) {
    const world = memoryWorld({ capacity });
    const outgoing = [];
    const audio = [];
    const timers = [];
    let messageId = 500;
    const grants = roles ?? { [admin.senderId]: { operatorId: '44', canManageLibrary: true }, [announcer.senderId]: { operatorId: '47', canManageLibrary: false } };
    const lookupBinding = async (identity, locationId) => {
        const grant = grants[identity.senderId];
        return grant && identity.chatId === admin.chatId && locationId === LOCATION
            ? { operatorId: grant.operatorId, canPlay: true, canManageLibrary: grant.canManageLibrary, revision: 'r1', actorName: 'user' + grant.operatorId }
            : null;
    };
    const telegramRequest = async (method, payload) => {
        outgoing.push({ method, ...payload });
        return method === 'sendMessage' ? { message_id: ++messageId } : true;
    };
    const schedule = (work, ms) => { const timer = { work, ms, active: true }; timers.push(timer); return timer; };
    const cancel = timer => { timer.active = false; };
    const watcher = telegram.createAnnouncementStatusWatcher({ telegramRequest, clock: world.clock, schedule, cancel });
    const bot = createLocationConsoleTelegramLibrary({
        lookupBinding, generator: world.generator, telegramRequest, statusWatcher: watcher, clock: world.clock, schedule, cancel,
        sendAudio: async (fields, file) => { audio.push({ fields, file }); return { message_id: ++messageId }; },
    });
    const panel = telegram.createLocationConsoleTelegram({
        lookupBinding, getSlots: async () => [{ number: 1, name: 'Слот 1', ready: true }], clock: world.clock,
        dispatch: async () => ({ status: 'accepted', peerId: 'pc-1' }), playbackStatus: async () => ({ status: 'played' }),
    });
    const handle = telegram.createLocationConsoleTelegramUpdateHandler({
        panel, listLocations: async () => [{ id: LOCATION, name: 'Парк' }], telegramRequest, botUsername: 'TestBot',
        clock: world.clock, library: bot, statusWatcher: watcher,
    });
    let queryId = 0;
    const press = (data, who = admin, message = {}) => handle({ callback_query: {
        id: 'q' + ++queryId, data, from: { id: Number(who.senderId) }, message: { chat: { id: Number(who.chatId) }, ...message } } });
    const say = (text, who = admin, extra = {}) => handle({ message: {
        text, from: { id: Number(who.senderId) }, chat: { id: Number(who.chatId), type: 'group' }, ...extra } });
    async function openMenu(who = admin) {
        await say('/pult', who);
        const location = outgoing.at(-1).reply_markup.inline_keyboard[0][0].callback_data;
        await press(location, who);
        return outgoing.at(-1);
    }
    const find = (text, method = 'sendMessage') => outgoing.findLast(entry => entry.method === method && entry.text?.includes(text));
    const buttonOf = (keyboard, label) => keyboard.flat().find(entry => entry.text.includes(label))?.callback_data;
    const runTimers = async () => {
        for (const timer of timers.splice(0)) if (timer.active) timer.work();
        await watcher.idle();
    };
    return { world, outgoing, audio, timers, bot, handle, press, say, openMenu, find, buttonOf, runTimers, watcher };
}

test('bot: only library managers see «Нове оголошення» and «Очистити слот»; slot rows have no «Статус»', async () => {
    const b = botWorld();
    const managerMenu = await b.openMenu(admin);
    const rows = managerMenu.reply_markup.inline_keyboard;
    assert.deepEqual(rows.map(row => row.map(entry => entry.text)), [['Слот 1'], ['➕ Нове оголошення', '🗑 Очистити слот']]);
    assert.ok(rows.flat().every(entry => Buffer.byteLength(entry.callback_data) <= 64));
    const announcerMenu = await b.openMenu(announcer);
    assert.deepEqual(announcerMenu.reply_markup.inline_keyboard.map(row => row.map(entry => entry.text)), [['Слот 1']]);

    // Someone else pressing the manager's button, and a manager who lost the role, are refused.
    const create = b.buttonOf(rows, 'Нове оголошення');
    await b.press(create, announcer);
    assert.match(b.outgoing.at(-1).text, /іншому оператору/);
    const roles = { [admin.senderId]: { operatorId: '44', canManageLibrary: false } };
    const revoked = botWorld({ roles });
    const forged = await revoked.openMenu(admin);
    assert.equal(forged.reply_markup.inline_keyboard.flat().some(entry => entry.text.includes('Нове')), false,
        'an announcer cannot generate from the bot');
    roles[admin.senderId].canManageLibrary = true;
    const later = await revoked.openMenu(admin);
    roles[admin.senderId].canManageLibrary = false;
    await revoked.press(revoked.buttonOf(later.reply_markup.inline_keyboard, 'Нове оголошення'));
    assert.match(revoked.outgoing.at(-1).text, /лише адміністратор і директор/);
    assert.equal(revoked.world.synth.calls.length, 0);
});

test('bot: new announcement captures the reply, previews the audio, places and starts it with live status', async () => {
    const b = botWorld();
    const menu = await b.openMenu();
    await b.press(b.buttonOf(menu.reply_markup.inline_keyboard, 'Нове оголошення'));
    assert.equal(b.outgoing.at(-1).text, 'Чекаю текст оголошення.');
    const prompt = b.find('Надішліть текст оголошення');
    assert.ok(prompt.text.includes(FIRST_PIN_WARNING), 'the first generation warns that the PCs switch to CRM slots');

    assert.equal(await b.say('Чужий текст', announcer), false, 'another user in the chat is not captured');
    assert.equal(await b.say('/pult@OtherBot'), false, 'commands are not captured');
    assert.equal(await b.say('Увага! Шоу о 15:00 біля фонтану.'), true);
    await b.bot.idle();
    assert.deepEqual(b.world.synth.calls, ['Увага! Шоу о 15:00 біля фонтану.']);
    assert.equal(b.audio.length, 1);
    const preview = b.audio[0];
    assert.equal(preview.file.contentType, 'audio/wav');
    assert.equal(preview.file.buffer.toString('ascii', 0, 4), 'RIFF');
    assert.equal(preview.fields.chat_id, admin.chatId);
    assert.deepEqual(preview.fields.reply_markup.inline_keyboard.map(row => row[0].text),
        ['▶ Поставити й запустити', '📌 Лише поставити', 'Скасувати']);
    assert.equal(await b.say('Ще один текст'), false, 'the capture ends after one message');

    // The PC reports the new file on the second poll; the bot then starts it and keeps the
    // status message updated: прийнято → грає → відтворено.
    b.world.routing.onView = () => {
        const pin = b.world.lib.lastPinned;
        if (b.world.routing.views >= 2 && pin) b.world.executor.slots = [{ number: pin.slot, name: pin.name, sha256: pin.sha256 }];
    };
    const placeStart = b.buttonOf(preview.fields.reply_markup.inline_keyboard, 'Поставити й запустити');
    await b.press(placeStart, admin, { message_id: 777 });
    assert.equal(b.outgoing.at(-1).text, 'Ставлю в слот…');
    await b.bot.idle();
    const loading = b.find('Завантажується на ПК…');
    assert.ok(loading, 'the bot reports that the PC is still downloading');
    assert.match(loading.text, /поставлено в слот 1/);
    assert.match(loading.text, /Бібліотеку на ПК увімкнено/);
    assert.equal(b.world.routing.queued.length, 1);
    const requestId = b.world.routing.queued[0].requestId;
    await b.watcher.idle();
    assert.match(b.find('прийнято', 'editMessageText').text, /▶ Слот 1: прийнято/);
    b.world.routing.statuses.set(requestId, 'playing');
    await b.runTimers();
    assert.match(b.outgoing.at(-1).text, /▶ Слот 1: грає$/);
    b.world.routing.statuses.set(requestId, 'played');
    await b.runTimers();
    assert.match(b.outgoing.at(-1).text, /▶ Слот 1: відтворено$/);
    assert.equal(b.watcher.size, 0, 'the watch ends on a final status');
    assert.ok(b.outgoing.some(entry => entry.method === 'editMessageReplyMarkup' && entry.message_id === 777),
        'the preview buttons are removed after the choice');
    await b.press(placeStart, admin, { message_id: 777 });
    assert.match(b.outgoing.at(-1).text, /Чернетка вже недоступна/, 'a draft is placed once');
});

test('bot: cancel and timeout end the text capture; «Лише поставити» on a full library asks which slot to replace', async () => {
    const b = botWorld({ capacity: 1 });
    let menu = await b.openMenu();
    await b.press(b.buttonOf(menu.reply_markup.inline_keyboard, 'Нове оголошення'));
    const prompt = b.find('Надішліть текст оголошення');
    const cancel = b.buttonOf(prompt.reply_markup.inline_keyboard, 'Скасувати');
    await b.press(cancel, admin, { message_id: 900 });
    assert.equal(b.outgoing.at(-1).text, 'Скасовано.');
    assert.ok(b.find('Нове оголошення скасовано', 'editMessageText'));
    assert.equal(await b.say('Текст після скасування'), false);

    menu = await b.openMenu();
    await b.press(b.buttonOf(menu.reply_markup.inline_keyboard, 'Нове оголошення'));
    assert.equal(b.bot.pendingCount, 1);
    await b.runTimers();
    assert.equal(b.bot.pendingCount, 0);
    await b.bot.idle();
    assert.ok(b.find('Час очікування тексту минув', 'editMessageText'));
    assert.equal(await b.say('Запізнілий текст'), false);

    await fill(b.world, 'park', 1);
    menu = await b.openMenu();
    await b.press(b.buttonOf(menu.reply_markup.inline_keyboard, 'Нове оголошення'));
    assert.ok(!b.find('Надішліть текст оголошення').text.includes(FIRST_PIN_WARNING), 'no warning once the library is on');
    await b.say('Нове', admin, { reply_to_message_id: undefined });
    await b.bot.idle();
    const keyboard = b.audio.at(-1).fields.reply_markup.inline_keyboard;
    await b.press(b.buttonOf(keyboard, 'Лише поставити'));
    await b.bot.idle();
    const question = b.find('Який слот замінити');
    assert.match(question.text, /Усі 1 слотів зайняті/);
    assert.deepEqual(question.reply_markup.inline_keyboard.map(row => row[0].text), ['1 · замінити «Оголошення 1»', 'Скасувати']);
    assert.equal((await b.world.generator.view('park')).items[0].name, 'Оголошення 1', 'nothing is overwritten silently');
    await b.press(b.buttonOf(question.reply_markup.inline_keyboard, 'замінити'));
    await b.bot.idle();
    assert.match(b.find('поставлено в слот 1').text, /«Нове» поставлено в слот 1\.$/);
    assert.equal((await b.world.generator.view('park')).items[0].name, 'Нове');
    assert.equal(b.world.routing.queued.length, 0, '«Лише поставити» does not start it');
    assert.equal(b.bot.draftCount, 0);
});

test('bot: generation errors are reported and the draft can be discarded', async () => {
    const b = botWorld();
    const menu = await b.openMenu();
    const create = b.buttonOf(menu.reply_markup.inline_keyboard, 'Нове оголошення');
    await b.press(create);
    await b.say('я'.repeat(501));
    await b.bot.idle();
    assert.match(b.find('символів').text, /від 1 до 500 символів/);
    await b.press(create);
    b.world.synth.fail = 'upstream_quota';
    await b.say('Текст');
    await b.bot.idle();
    assert.ok(b.find('Ліміт сервісу генерації', 'editMessageText'));
    b.world.synth.fail = null;
    await b.press(create);
    await b.say('Текст');
    await b.bot.idle();
    await b.press(b.buttonOf(b.audio.at(-1).fields.reply_markup.inline_keyboard, 'Скасувати'));
    assert.ok(b.find('у слот нічого не поставлено'));
    assert.equal((await b.world.generator.view('park')).enabled, false);
    b.world.synth.configured = false;
    await b.press(create);
    assert.equal(b.outgoing.at(-1).text, 'Генератор голосу не налаштовано.');
});

test('bot: clearing a slot confirms first and warns that the last slot turns the library off', async () => {
    const b = botWorld();
    await fill(b.world, 'park', 2);
    let menu = await b.openMenu();
    const clear = () => b.buttonOf(menu.reply_markup.inline_keyboard, 'Очистити слот');
    await b.press(clear());
    let list = b.find('Який слот очистити?');
    assert.deepEqual(list.reply_markup.inline_keyboard.map(row => row[0].text), ['1 · Оголошення 1', '2 · Оголошення 2', 'Скасувати']);
    await b.press(b.buttonOf(list.reply_markup.inline_keyboard, '2 · '), admin, { message_id: 901 });
    let confirm = b.find('Очистити слот 2', 'editMessageText');
    assert.ok(!confirm.text.includes(LAST_SLOT_WARNING));
    await b.press(b.buttonOf(confirm.reply_markup.inline_keyboard, 'Так, очистити'), admin, { message_id: 901 });
    assert.equal(b.outgoing.at(-1).text, 'Слот очищено.');
    assert.match(b.find('очищено', 'editMessageText').text, /^Слот 2 «Оголошення 2» очищено\.$/);

    menu = await b.openMenu();
    await b.press(clear());
    list = b.find('Який слот очистити?');
    await b.press(b.buttonOf(list.reply_markup.inline_keyboard, '1 · '), admin, { message_id: 902 });
    confirm = b.find('Очистити слот 1', 'editMessageText');
    assert.ok(confirm.text.includes(LAST_SLOT_WARNING));
    const yes = b.buttonOf(confirm.reply_markup.inline_keyboard, 'Так, очистити');
    await b.press(yes, admin, { message_id: 902 });
    assert.match(b.find('Бібліотеку на ПК вимкнено', 'editMessageText').text, /ПК повернуться до своїх власних слотів/);
    assert.equal((await b.world.generator.view('park')).enabled, false);
    await b.press(yes, admin, { message_id: 902 });
    assert.match(b.outgoing.at(-1).text, /прострочена/, 'a confirmation works once');
    menu = await b.openMenu();
    await b.press(clear());
    assert.match(b.outgoing.at(-1).text, /порожня/);
});

test('panel start edits the panel message with the live status; old «Статус» callbacks stay harmless', async () => {
    const b = botWorld();
    const statuses = ['accepted', 'playing', 'played'];
    let index = 0;
    const panel = telegram.createLocationConsoleTelegram({
        lookupBinding: async () => ({ operatorId: '44', canPlay: true, revision: 'r1' }),
        getSlots: async () => [{ number: 3, name: 'Вітання', ready: true }],
        dispatch: async () => ({ status: 'accepted', peerId: 'pc-1' }),
        playbackStatus: async () => ({ status: statuses[Math.min(index, 2)] }),
        clock: b.world.clock,
    });
    const handle = telegram.createLocationConsoleTelegramUpdateHandler({
        panel, listLocations: async () => [], telegramRequest: async (method, payload) => { b.outgoing.push({ method, ...payload }); },
        botUsername: 'TestBot', clock: b.world.clock, statusWatcher: b.watcher,
    });
    const content = await panel.openPanel(admin, LOCATION);
    assert.equal(JSON.stringify(content).includes('binding'), false, 'the binding is never serialized to Telegram');
    const slot = content.inline_keyboard[0][0].callback_data;
    const message = { message_id: 42, chat: { id: Number(admin.chatId) }, text: content.text, reply_markup: { inline_keyboard: content.inline_keyboard } };
    const press = data => handle({ callback_query: { id: 'q', data, from: { id: Number(admin.senderId) }, message } });
    await press(slot);
    await b.watcher.idle();
    const edits = () => b.outgoing.filter(entry => entry.method === 'editMessageText');
    assert.equal(edits().length, 1);
    assert.equal(edits()[0].text, `${content.text}\n\n▶ Вітання: прийнято, очікуємо початку`);
    assert.deepEqual(edits()[0].reply_markup, message.reply_markup, 'the slot buttons stay');
    index = 1;
    await b.runTimers();
    assert.equal(edits().at(-1).text, `${content.text}\n\n▶ Вітання: грає`);
    await b.runTimers();
    assert.equal(edits().length, 2, 'unchanged status is not edited again');
    index = 2;
    await b.runTimers();
    assert.equal(edits().at(-1).text, `${content.text}\n\n▶ Вітання: відтворено`);
    assert.equal(b.watcher.size, 0);

    const old = slot.replace('location_slot:v1:', 'location_status:v1:');
    assert.equal(await press(old), true);
    assert.match(b.outgoing.at(-1).text, /відтворено повністю/);
    assert.equal(edits().length, 3, 'an old «Статус» press does not start another watch');
    assert.equal(await press('location_status:v1:' + '0'.repeat(32)), true);
    assert.match(b.outgoing.at(-1).text, /прострочена/);
});

test('status watcher: rejection reasons, bounded watches, deadline and deleted messages', async () => {
    let now = 0;
    const timers = [];
    const sent = [];
    let failEdit = null;
    const watcher = telegram.createAnnouncementStatusWatcher({
        telegramRequest: async (method, payload) => {
            if (failEdit) { const error = new Error('x'); error.statusCode = failEdit; throw error; }
            sent.push(payload);
        },
        clock: () => now, maxWatches: 2, maxMs: 5_000,
        schedule: (work, ms) => { const timer = { work, ms, active: true }; timers.push(timer); return timer; },
        cancel: timer => { timer.active = false; },
    });
    const run = async () => { for (const timer of timers.splice(0)) if (timer.active) timer.work(); await watcher.idle(); };
    watcher.watch({ chatId: 1, messageId: 1, label: 'А', read: async () => ({ status: 'accepted' }),
        initial: { status: 'rejected', reason: 'announcement_playing' } });
    await watcher.idle();
    assert.equal(sent.at(-1).text, '\n\n▶ А: відхилено. Триває оголошення. Відкрийте /pult після завершення.');
    assert.equal(watcher.size, 0);
    for (const id of [2, 3, 4]) watcher.watch({ chatId: 1, messageId: id, label: 'Б', read: async () => ({ status: 'playing' }), initial: { status: 'accepted' } });
    await watcher.idle();
    assert.equal(watcher.size, 2, 'the oldest watch is dropped beyond the limit');
    now = 5_000;
    await run();
    assert.equal(watcher.size, 0, 'watches end at their deadline');
    watcher.watch({ chatId: 1, messageId: 9, label: 'В', read: async () => ({ status: 'playing' }), initial: { status: 'accepted' } });
    await watcher.idle();
    failEdit = 400;
    await run();
    assert.equal(watcher.size, 0, 'a deleted message ends the watch');
    assert.equal(watcher.watch({ chatId: 1, messageId: undefined, read: async () => ({}) }), false);
});

test('the existing ElevenLabs TTS route is untouched by the Gemini generator', () => {
    const music = readFileSync(path.resolve(__dirname, '../routes/music.js'), 'utf8');
    assert.match(music, /router\.post\('\/library\/generate-tts'/);
    assert.match(music, /model: 'elevenlabs\/text-to-speech-multilingual-v2'/);
    assert.doesNotMatch(music, /gemini/i);
    const generator = readFileSync(path.resolve(__dirname, '../services/locationConsoleAnnouncementGenerator.js'), 'utf8');
    assert.doesNotMatch(generator, /kie|elevenlabs|routes\/music/i);
});

// ── PostgreSQL ───────────────────────────────────────────────────────────────

const database = process.env.CERTIFICATE_TEST_DATABASE_URL ? getCertificateTestDatabase() : null;

test('PostgreSQL: a generated announcement is a stored WAV sound pinned to the free slot and served to the PC', { skip: !database }, async t => {
    const { Pool } = require('pg');
    const schema = 'ann_gen_test_' + randomUUID().replaceAll('-', '');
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
        CREATE TABLE music_log (id serial PRIMARY KEY, action text, details jsonb);
    `);
    await pool.query(readFileSync(path.resolve(__dirname, '../db/migrations/439_location_console_audio_routes.sql'), 'utf8'));
    await pool.query(readFileSync(path.resolve(__dirname, '../db/migrations/465_location_console_announcement_library.sql'), 'utf8'));
    await pool.query('INSERT INTO users (id) VALUES (44)');
    await pool.query(`INSERT INTO location_console_audio_routes (scope_id, state) VALUES ('loc-a', '{}')`);

    const pg = library.createPgAnnouncementLibrary(pool);
    let synthesized = 0;
    const generator = createAnnouncementGenerator({
        library: pg, routing: {}, slotCapacity: 2, sounds: generatorModule.createPgGeneratedSoundStore(pool),
        synthesizer: { configured: true, async synthesize(text) { synthesized += 1; return toWav(Buffer.alloc(4_800, synthesized), null); } },
    });
    const first = await generator.generateAnnouncement({ scopeId: 'loc-a', actorId: 44, actorName: 'admin', text: 'Ласкаво просимо' });
    assert.deepEqual([first.status, first.slot, first.firstPin], ['ok', 1, true]);
    const { rows: [sound] } = await pool.query('SELECT * FROM sounds WHERE id = $1', [first.soundId]);
    assert.deepEqual([sound.category, sound.storage_provider, sound.uploaded_by, sound.name], ['announcement', 'postgres', 'admin', 'Ласкаво просимо']);
    assert.match(sound.storage_key, /^sounds\/generated\/announcement-.*\.wav$/);
    assert.equal(Math.round(sound.duration * 10), 1);
    const manifest = await pg.manifest('loc-a');
    assert.deepEqual(manifest.items.map(item => [item.slot, item.ext, item.contentType, item.sha256, item.durationMs]),
        [[1, 'wav', 'audio/wav', first.sha256, 100]]);
    const file = await pg.file('loc-a', first.sha256);
    assert.equal(sha(file.data), first.sha256);
    assert.equal(file.data.toString('ascii', 0, 4), 'RIFF');
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM music_log WHERE action = 'tts'`)).rows[0].n, 1);

    await generator.generateAnnouncement({ scopeId: 'loc-a', actorId: 44, text: 'Друге' });
    const full = await generator.generateAnnouncement({ scopeId: 'loc-a', actorId: 44, text: 'Третє' });
    assert.equal(full.status, 'full');
    assert.equal(synthesized, 2);
    const stale = await generator.generateAnnouncement({ scopeId: 'loc-a', actorId: 44, text: 'Третє', slot: 1, expectedRevision: 'f'.repeat(64) });
    assert.equal(stale.status, 'conflict');
    const conflictAfterSynth = await generator.place({ scopeId: 'loc-a', actorId: 44, text: 'x', name: 'x',
        audio: toWav(Buffer.alloc(100, 9), null).data, durationMs: 1, slot: 1, expectedRevision: undefined });
    assert.equal(conflictAfterSynth.status, 'ok', 'an explicit slot without a revision replaces it');
    const { rows: [{ n: count }] } = await pool.query('SELECT count(*)::int AS n FROM sounds');
    assert.equal(count, 3, 'the replaced sound stays in the library, nothing is orphaned');
    const { rows: audit } = await pool.query('SELECT action, slot_number FROM location_console_announcement_pin_audit ORDER BY id');
    assert.deepEqual(audit.map(row => [row.action, row.slot_number]), [['pin', 1], ['pin', 2], ['pin', 1]]);

    // A pin refused after storing removes the new sound again.
    const refusing = createAnnouncementGenerator({
        library: { ...pg, view: pg.view, pin: async () => ({ status: 'invalid', reason: 'too_large' }) }, routing: {},
        sounds: generatorModule.createPgGeneratedSoundStore(pool),
        synthesizer: { configured: true, async synthesize() { return toWav(Buffer.alloc(200, 7), null); } }, slotCapacity: 9,
    });
    assert.equal((await refusing.generateAnnouncement({ scopeId: 'loc-a', actorId: 44, text: 'Відмова' })).status, 'invalid');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM sounds')).rows[0].n, 3);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM sound_upload_blobs')).rows[0].n, 3);
});
