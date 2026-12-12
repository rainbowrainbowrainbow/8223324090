'use strict';

const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const {
    MAX_ITEM_BYTES, defaultDisplayName, normalizeDisplayName, libraryItemId,
} = require('./locationConsoleAnnouncementLibrary');

// Generated announcements (stage 4): text -> Google Gemini TTS -> WAV -> a normal sound in
// the sound library (Postgres blob) -> pinned to the lowest free slot of the location's
// announcement library through the library service (same revision, locking and audit).
// Only CRM roles with canManageLibrary reach this service; callers check rights.

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
// Current recommended TTS model and the Interactions API, per the official speech
// generation docs. GEMINI_TTS_API=generateContent keeps the older request shape usable.
const DEFAULT_MODEL = 'gemini-3.8-flash-tts';
const DEFAULT_VOICE = 'Kore';
const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const PCM_RATE = 24_000;
const MAX_TEXT_LENGTH = 500;
const DEFAULT_SLOT_CAPACITY = 10;
const START_WAIT_MS = 60_000;
const START_POLL_MS = 1_500;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 4;
const GLOBAL_CONCURRENCY = 3;
const TEXT_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

const GENERATOR_MESSAGES = Object.freeze({
    not_configured: 'Генератор голосу не налаштовано.',
    text_invalid: `Текст має містити від 1 до ${MAX_TEXT_LENGTH} символів.`,
    name_invalid: 'Назва має містити від 1 до 64 символів.',
    busy: 'Попередня генерація ще триває. Дочекайтеся її завершення.',
    rate_limited: 'Забагато генерацій поспіль. Спробуйте за хвилину.',
    upstream_auth: 'Сервіс генерації голосу відхилив ключ доступу.',
    upstream_quota: 'Ліміт сервісу генерації голосу вичерпано. Спробуйте пізніше.',
    upstream_rejected: 'Сервіс генерації голосу відхилив текст.',
    upstream: 'Сервіс генерації голосу відповів помилкою. Спробуйте ще раз.',
    timeout: 'Сервіс генерації голосу не відповів вчасно. Спробуйте ще раз.',
    too_large: 'Згенерований файл більший за 10 МБ. Скоротіть текст.',
    bad_output: 'Сервіс генерації повернув порожній або непридатний звук.',
});

class AnnouncementGeneratorError extends Error {
    constructor(code, { status } = {}) {
        super(GENERATOR_MESSAGES[code] ?? GENERATOR_MESSAGES.upstream);
        this.name = 'AnnouncementGeneratorError';
        this.code = code;
        if (status !== undefined) this.upstreamStatus = status;
    }
}

function readSlotCapacity(env = process.env) {
    const value = Number(env.EVENT_GENIX_ANNOUNCEMENT_SLOTS);
    return Number.isInteger(value) && value >= 1 && value <= 99 ? value : DEFAULT_SLOT_CAPACITY;
}

// Text for the voice: single spaces inside lines, control characters dropped, 1..500
// UTF-16 units. Returns null when nothing usable is left.
function normalizeAnnouncementText(value) {
    if (typeof value !== 'string') return null;
    const text = value.replace(/\r\n?/g, '\n').replace(TEXT_CONTROL, ' ')
        .split('\n').map(line => line.replace(/[\t ]+/g, ' ').trim()).filter(Boolean).join('\n');
    if (!text || text.length > MAX_TEXT_LENGTH) return null;
    return text;
}

// Display name: the given one when present, else the start of the text (<= 64 chars).
function announcementName(name, text) {
    if (name === undefined || name === null || (typeof name === 'string' && !name.trim()))
        return defaultDisplayName(String(text ?? '').replace(/\n/g, ' '));
    return normalizeDisplayName(name);
}

function pickFreeSlot(items, capacity = DEFAULT_SLOT_CAPACITY) {
    const taken = new Set((items ?? []).map(item => item.slot));
    for (let slot = 1; slot <= capacity; slot += 1) if (!taken.has(slot)) return slot;
    return null;
}

function slotChoices(items, capacity = DEFAULT_SLOT_CAPACITY) {
    const bySlot = new Map((items ?? []).map(item => [item.slot, item]));
    const choices = [];
    for (let slot = 1; slot <= capacity; slot += 1) {
        const item = bySlot.get(slot);
        choices.push({ slot, name: item?.name ?? null, itemId: item?.itemId ?? null });
    }
    return choices;
}

// ── WAV ────────────────────────────────────────────────────────────────────────

function pcmToWav(pcm, { sampleRate = PCM_RATE, channels = 1, bitsPerSample = 16 } = {}) {
    const blockAlign = channels * bitsPerSample / 8;
    const length = pcm.length - (pcm.length % blockAlign);
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + length, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(channels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * blockAlign, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(bitsPerSample, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(length, 40);
    return Buffer.concat([header, pcm.subarray(0, length)]);
}

// Minimal RIFF/WAVE reader: PCM format chunk and the data chunk length. Null when the
// buffer is not a usable PCM WAV.
function readWav(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF'
        || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
    let offset = 12;
    let format = null;
    while (offset + 8 <= buffer.length) {
        const id = buffer.toString('ascii', offset, offset + 4);
        const size = buffer.readUInt32LE(offset + 4);
        const body = offset + 8;
        if (id === 'fmt ' && size >= 16 && body + 16 <= buffer.length) {
            format = {
                audioFormat: buffer.readUInt16LE(body), channels: buffer.readUInt16LE(body + 2),
                sampleRate: buffer.readUInt32LE(body + 4), byteRate: buffer.readUInt32LE(body + 8),
                bitsPerSample: buffer.readUInt16LE(body + 14),
            };
        } else if (id === 'data') {
            if (!format || format.audioFormat !== 1 || !format.channels || !format.sampleRate || !format.byteRate) return null;
            const dataLength = Math.min(size, buffer.length - body);
            return { ...format, dataLength };
        }
        offset = body + size + (size % 2);
    }
    return null;
}

function wavDurationMs(info) {
    return info && info.byteRate ? Math.max(1, Math.round(info.dataLength * 1000 / info.byteRate)) : null;
}

// ── Gemini ─────────────────────────────────────────────────────────────────────

function readGeminiConfig(env = process.env) {
    const apiKey = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
    const model = /^[A-Za-z0-9._-]{1,100}$/.test(env.GEMINI_TTS_MODEL ?? '') ? env.GEMINI_TTS_MODEL : DEFAULT_MODEL;
    const voice = /^[A-Za-z]{2,40}$/.test(env.GEMINI_TTS_VOICE ?? '') ? env.GEMINI_TTS_VOICE : DEFAULT_VOICE;
    const api = env.GEMINI_TTS_API === 'generateContent' ? 'generateContent' : 'interactions';
    return { configured: apiKey.length > 0, apiKey, model, voice, api };
}

function geminiRequest(config, text) {
    if (config.api === 'generateContent') {
        return {
            url: `${GEMINI_BASE}/models/${encodeURIComponent(config.model)}:generateContent`,
            body: {
                contents: [{ parts: [{ text }] }],
                generationConfig: {
                    responseModalities: ['AUDIO'],
                    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.voice } } },
                },
            },
        };
    }
    return {
        url: `${GEMINI_BASE}/interactions`,
        body: {
            model: config.model,
            input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
            response_format: { type: 'audio' },
            generation_config: { speech_config: [{ voice: config.voice }] },
        },
    };
}

// Audio part of either response shape: Interactions (steps[].content[] of type audio) or
// generateContent (candidates[].content.parts[].inlineData).
function findAudioPart(payload) {
    for (const step of Array.isArray(payload?.steps) ? payload.steps : []) {
        for (const item of Array.isArray(step?.content) ? step.content : []) {
            if (item?.type === 'audio' && typeof item.data === 'string')
                return { data: item.data, mimeType: item.mime_type ?? item.mimeType ?? null };
        }
    }
    for (const candidate of Array.isArray(payload?.candidates) ? payload.candidates : []) {
        for (const part of Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []) {
            const inline = part?.inlineData ?? part?.inline_data;
            if (typeof inline?.data === 'string') return { data: inline.data, mimeType: inline.mimeType ?? inline.mime_type ?? null };
        }
    }
    return null;
}

// Decoded audio -> WAV. A RIFF answer is kept when it is PCM; headerless 16-bit PCM
// (audio/L16, the generateContent default) is wrapped at the reported rate.
function toWav(audio, mimeType) {
    if (audio.toString('ascii', 0, 4) === 'RIFF') {
        const info = readWav(audio);
        if (!info || info.dataLength < 2) throw new AnnouncementGeneratorError('bad_output');
        return { data: audio, durationMs: wavDurationMs(info) };
    }
    const mime = String(mimeType ?? '').toLowerCase();
    if (mime && !/l16|pcm/.test(mime)) throw new AnnouncementGeneratorError('bad_output');
    const rate = Number(/rate=(\d{4,6})/.exec(mime)?.[1]) || PCM_RATE;
    if (audio.length < 2) throw new AnnouncementGeneratorError('bad_output');
    const data = pcmToWav(audio, { sampleRate: rate });
    return { data, durationMs: wavDurationMs(readWav(data)) };
}

async function readBounded(response, limit) {
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > limit) throw new AnnouncementGeneratorError('too_large');
    if (!response.body?.getReader) return Buffer.from(await response.arrayBuffer());
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > limit) {
            await reader.cancel().catch(() => {});
            throw new AnnouncementGeneratorError('too_large');
        }
        chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
}

function createGeminiSynthesizer({ env = process.env, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const config = () => readGeminiConfig(env);
    return {
        get configured() { return config().configured; },
        async synthesize(text) {
            const current = config();
            if (!current.configured) throw new AnnouncementGeneratorError('not_configured');
            const { url, body } = geminiRequest(current, text);
            let response;
            let raw;
            const signal = AbortSignal.timeout(timeoutMs);
            try {
                response = await fetchImpl(url, {
                    method: 'POST', redirect: 'error', signal,
                    headers: { 'content-type': 'application/json', 'x-goog-api-key': current.apiKey },
                    body: JSON.stringify(body),
                });
                if (!response.ok) {
                    await response.body?.cancel?.().catch(() => {});
                    const status = response.status;
                    if (status === 401 || status === 403) throw new AnnouncementGeneratorError('upstream_auth', { status });
                    if (status === 429) throw new AnnouncementGeneratorError('upstream_quota', { status });
                    if (status === 400) throw new AnnouncementGeneratorError('upstream_rejected', { status });
                    throw new AnnouncementGeneratorError('upstream', { status });
                }
                raw = await readBounded(response, MAX_RESPONSE_BYTES);
            } catch (error) {
                if (error instanceof AnnouncementGeneratorError) throw error;
                // Never pass the transport error on: keep secrets and URLs out of logs.
                if (signal.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError')
                    throw new AnnouncementGeneratorError('timeout');
                throw new AnnouncementGeneratorError('upstream');
            }
            let payload;
            try { payload = JSON.parse(raw.toString('utf8')); } catch { throw new AnnouncementGeneratorError('bad_output'); }
            const part = findAudioPart(payload);
            if (!part) throw new AnnouncementGeneratorError('bad_output');
            const audio = Buffer.from(part.data, 'base64');
            const wav = toWav(audio, part.mimeType);
            if (wav.data.length > MAX_ITEM_BYTES) throw new AnnouncementGeneratorError('too_large');
            return wav;
        },
    };
}

// ── Sound storage ──────────────────────────────────────────────────────────────

// Stores a generated WAV as a normal sound-library record (category announcement) with
// its bytes in sound_upload_blobs, the same way the upload route does.
function createPgGeneratedSoundStore(pool) {
    const { prepareSoundUploadBlob, storeSoundUploadBlob, makeAudioFilename, removeAudioObject } = require('./audioStorage');
    async function transaction(work) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            try { await client.query('ROLLBACK'); } catch { /* Preserve the original error. */ }
            throw error;
        } finally {
            client.release();
        }
    }
    return {
        async store({ audio, name, durationMs, uploadedBy, text }) {
            const filename = makeAudioFilename('announcement', name || 'announcement', 'wav');
            const prepared = prepareSoundUploadBlob(audio, filename, { contentType: 'audio/wav', folder: 'sounds/generated' });
            return transaction(async client => {
                const { rows: [row] } = await client.query(`
                    INSERT INTO sounds (
                        name, filename, file_path, url, category, duration, file_size, uploaded_by,
                        storage_provider, storage_bucket, storage_key, storage_url, storage_migrated_at
                    ) VALUES ($1, $2, $3, $4, 'announcement', $5, $6, $7, $8, $9, $10, $11, NOW())
                    RETURNING id
                `, [name, prepared.filename, prepared.publicUrl, prepared.publicUrl,
                    durationMs ? durationMs / 1000 : null, audio.length, uploadedBy || null,
                    prepared.provider, prepared.bucket, prepared.key, prepared.publicUrl]);
                await storeSoundUploadBlob(client, prepared, filename, { soundId: row.id, uploadedBy: uploadedBy || null });
                await client.query('INSERT INTO music_log (action, details) VALUES ($1, $2)', ['tts', JSON.stringify({
                    sound_id: row.id, provider: 'gemini', stored: true, characters: String(text ?? '').length,
                })]);
                return { soundId: Number(row.id), sha256: prepared.checksum, url: prepared.publicUrl };
            });
        },
        // Removes a just-generated record that could not be pinned; refused while pinned.
        async remove(soundId) {
            await transaction(async client => {
                const { rows: [sound] } = await client.query('SELECT storage_key FROM sounds WHERE id = $1 FOR UPDATE', [soundId]);
                if (!sound) return;
                const { rows: pinned } = await client.query(
                    'SELECT 1 FROM location_console_announcement_pins WHERE sound_id = $1 LIMIT 1', [soundId]);
                if (pinned.length) return;
                if (sound.storage_key) await removeAudioObject(sound.storage_key, { query: client });
                await client.query('DELETE FROM sounds WHERE id = $1', [soundId]);
            });
        },
    };
}

// ── Generator ──────────────────────────────────────────────────────────────────

function createRateLimiter({ clock, perWindow = RATE_LIMIT, windowMs = RATE_WINDOW_MS, global = GLOBAL_CONCURRENCY }) {
    const active = new Set();
    const history = new Map();
    return {
        acquire(actorId) {
            const key = String(actorId);
            const now = clock();
            const recent = (history.get(key) ?? []).filter(at => now - at < windowMs && now >= at);
            if (active.has(key)) throw new AnnouncementGeneratorError('busy');
            if (recent.length >= perWindow || active.size >= global) throw new AnnouncementGeneratorError('rate_limited');
            recent.push(now);
            history.set(key, recent);
            for (const [other, stamps] of history) {
                if (!stamps.some(at => now - at < windowMs)) history.delete(other);
            }
            active.add(key);
            return () => active.delete(key);
        },
    };
}

function createAnnouncementGenerator({
    library, routing, synthesizer, sounds, slotCapacity = DEFAULT_SLOT_CAPACITY, clock = Date.now,
    wait = ms => sleep(ms), newRequestId = () => randomUUID().replaceAll('-', ''), limiter,
}) {
    if (!library || !synthesizer || !sounds) throw new TypeError('Library, synthesizer and sound store are required.');
    const limits = limiter ?? createRateLimiter({ clock });

    async function view(scopeId) {
        const current = await library.view(scopeId);
        return { revision: current?.revision ?? null, enabled: Boolean(current), items: current?.items ?? [] };
    }

    // Validates the request without calling Gemini. Returns the normalized text and name.
    function prepare({ text, name }) {
        const cleanText = normalizeAnnouncementText(text);
        if (!cleanText) throw new AnnouncementGeneratorError('text_invalid');
        const cleanName = announcementName(name, cleanText);
        if (!cleanName) throw new AnnouncementGeneratorError('name_invalid');
        return { text: cleanText, name: cleanName };
    }

    async function synthesize({ actorId, text }) {
        if (!synthesizer.configured) throw new AnnouncementGeneratorError('not_configured');
        const release = limits.acquire(actorId);
        try {
            return await synthesizer.synthesize(text);
        } finally {
            release();
        }
    }

    // Stores the audio and pins it. Without `slot` the lowest free slot 1..capacity is
    // used; when there is none the answer is { status: 'full' } and nothing is stored.
    async function place({ scopeId, actorId, actorName, text, name, audio, durationMs, slot, expectedRevision }) {
        let current = await view(scopeId);
        if (expectedRevision !== undefined && expectedRevision !== current.revision) return { status: 'conflict' };
        let target = slot ?? pickFreeSlot(current.items, slotCapacity);
        if (!target) return { status: 'full', revision: current.revision, slots: slotChoices(current.items, slotCapacity) };
        const stored = await sounds.store({ audio, name, durationMs, uploadedBy: actorName, text });
        let result = await library.pin(scopeId, Number(actorId), { slot: target, soundId: stored.soundId, name, expectedRevision: current.revision });
        if (result.status === 'conflict' && slot === undefined && expectedRevision === undefined) {
            // Someone changed the library meanwhile: look for a free slot once more.
            current = await view(scopeId);
            target = pickFreeSlot(current.items, slotCapacity);
            result = target
                ? await library.pin(scopeId, Number(actorId), { slot: target, soundId: stored.soundId, name, expectedRevision: current.revision })
                : { status: 'full', revision: current.revision, slots: slotChoices(current.items, slotCapacity) };
        }
        if (result.status !== 'ok') {
            await sounds.remove(stored.soundId).catch(() => {});
            return result.status === 'full' ? result : { status: result.status, reason: result.reason };
        }
        return {
            status: 'ok', soundId: stored.soundId, slot: target, sha256: stored.sha256, url: stored.url, name,
            itemId: libraryItemId({ slot: target, sha256: stored.sha256 }), revision: result.revision,
            firstPin: current.revision === null,
        };
    }

    // Queues a placed item once the playing PC reports that slot with the same file.
    // onProgress('loading') is called once while the PC is still downloading.
    async function startWhenReady({ scopeId, actorId, slot, sha256, origin = 'telegram', requestId = newRequestId(),
        timeoutMs = START_WAIT_MS, onProgress = () => {} }) {
        const deadline = clock() + timeoutMs;
        let reported = false;
        let lastExecutor = null;
        for (;;) {
            const executor = (await routing.playbackView(scopeId))?.executor ?? null;
            lastExecutor = executor;
            const entry = Array.isArray(executor?.slots) ? executor.slots.find(record => record.number === slot) : null;
            if (executor && entry?.sha256 === sha256) {
                const result = await routing.queueAnnouncement(scopeId, {
                    requestId, actorId: String(actorId), origin, expiresAt: clock() + 15_000,
                    slot, executorId: executor.deviceId, expectedGeneration: executor.generation,
                    ...(typeof entry.revision === 'string' && { expectedRevision: entry.revision }),
                });
                return { ...result, requestId, peerId: result.peerId ?? executor.deviceId };
            }
            if (clock() >= deadline) return { status: lastExecutor ? 'not_on_pc' : 'no_executor', requestId };
            if (!reported) {
                reported = true;
                try { await onProgress('loading'); } catch { /* Progress is best effort. */ }
            }
            await wait(Math.min(START_POLL_MS, Math.max(0, deadline - clock())));
        }
    }

    async function generateAnnouncement({ scopeId, actorId, actorName, text, name, slot, expectedRevision, startNow = false, onProgress }) {
        const clean = prepare({ text, name });
        if (slot === undefined) {
            const current = await view(scopeId);
            if (expectedRevision !== undefined && expectedRevision !== current.revision) return { status: 'conflict' };
            if (!pickFreeSlot(current.items, slotCapacity))
                return { status: 'full', revision: current.revision, slots: slotChoices(current.items, slotCapacity) };
        }
        const audio = await synthesize({ actorId, text: clean.text });
        const placed = await place({
            scopeId, actorId, actorName, ...clean, audio: audio.data, durationMs: audio.durationMs, slot, expectedRevision,
        });
        if (placed.status !== 'ok' || !startNow) return placed;
        const start = await startWhenReady({ scopeId, actorId, slot: placed.slot, sha256: placed.sha256, onProgress });
        return { ...placed, start };
    }

    return {
        slotCapacity,
        get configured() { return Boolean(synthesizer.configured); },
        view, prepare, synthesize, place, startWhenReady, generateAnnouncement,
        unpin: (scopeId, actorId, input) => library.unpin(scopeId, Number(actorId), input),
        announcementStatus: (scopeId, peerId, requestId) => routing.announcementStatus(scopeId, peerId, requestId),
    };
}

module.exports = {
    MAX_TEXT_LENGTH, DEFAULT_SLOT_CAPACITY, DEFAULT_MODEL, DEFAULT_VOICE, GENERATOR_MESSAGES,
    AnnouncementGeneratorError, readSlotCapacity, readGeminiConfig, normalizeAnnouncementText, announcementName,
    pickFreeSlot, slotChoices, pcmToWav, readWav, toWav, findAudioPart,
    createGeminiSynthesizer, createPgGeneratedSoundStore, createRateLimiter, createAnnouncementGenerator,
};
