'use strict';

const express = require('express');
const { toOperatorAudioState } = require('./locationConsoleAudioStateView');
const { AnnouncementGeneratorError } = require('./locationConsoleAnnouncementGenerator');

// CRM web pult for one location. Rights come from resolveRights(req):
//   canSelect  - hand playback to another PC;
//   canMusic   - pause/resume/next/previous/volume/mute;
//   canAnnounce - start an announcement slot or library item on the confirmed PC;
//   canManageLibrary - pin and unpin the location's announcement library, generate a
//                      new announcement into a free slot (Gemini TTS, when configured), and
//                      copy a PC's own slots into the library while it is off (import).
// The executor, generation, music instance and slot revision are resolved here from the
// current route, so the browser never sends stale device data. Web announcements use the
// existing 'windows' origin, which the executors already accept unchanged.
const MUSIC_ACTIONS = new Set(['pause-music', 'resume-music', 'next-track', 'previous-track', 'volume-music', 'mute-music']);
const INSTANCE_BOUND = new Set(['next-track', 'previous-track']);
const REVISION = /^[a-f0-9]{64}$/;

const SELECT_READY_RETRIES = 4;
const SELECT_READY_RETRY_MS = 500;

function createLocationConsoleAudioWebRouter({
    routing, scopeId, locationName, resolveRights, audit, library, generator, importer, clock = Date.now, silent = false,
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)),
}) {
    if (typeof resolveRights !== 'function') throw new TypeError('Audio rights resolver is required.');
    const router = express.Router({ caseSensitive: true, strict: true });
    router.use((_req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        next();
    });
    router.use(async (req, res, next) => {
        try {
            const rights = await resolveRights(req);
            if (rights === 'inactive') return res.status(401).json({ code: 'CRM_SESSION_INACTIVE' });
            if (!rights || !(rights.canSelect || rights.canMusic || rights.canAnnounce || rights.canManageLibrary))
                return res.status(403).json({ code: 'AUDIO_WEB_FORBIDDEN' });
            req.webAudio = { actorId: String(req.user.id), ...rights, canManageLibrary: rights.canManageLibrary === true };
            return next();
        } catch (error) {
            return next(error);
        }
    });
    // Announcement text (500 characters of Cyrillic) needs more room than the 1 kB commands.
    const smallJson = express.json({ limit: '1kb' });
    const textJson = express.json({ limit: '8kb' });
    router.post('*', (req, res, next) => req.is('application/json') ? next() : res.status(415).json({ code: 'AUDIO_WEB_JSON_REQUIRED' }),
        (req, res, next) => (req.path === '/library/generate' ? textJson : smallJson)(req, res, next));

    router.get('/state', handle(async req => {
        const { canSelect, canMusic, canAnnounce } = req.webAudio;
        const summary = library ? await library.summary(scopeId) : null;
        const playback = summary ? await routing.playbackView(scopeId, { library: summary }) : await routing.playbackView(scopeId);
        const items = summary ? (await library.view(scopeId))?.items ?? [] : [];
        return toOperatorAudioState(playback, {
            locationName, canSelect, canMusic, canAnnounce, silent, now: clock(), libraryItems: items,
        });
    }));

    router.get('/library', handle(async req => {
        const current = library ? await library.view(scopeId) : null;
        const playback = current
            ? await routing.playbackView(scopeId, { library: { revision: current.revision, count: current.items.length } })
            : null;
        return {
            revision: current?.revision ?? null,
            enabled: Boolean(current),
            items: current?.items ?? [],
            devices: Array.isArray(playback?.devices)
                ? playback.devices.map(device => ({ deviceId: device.deviceId, library: device.library ?? null }))
                : [],
            canManageLibrary: req.webAudio.canManageLibrary,
            ...(generator && { generatorConfigured: Boolean(generator.configured), slotCapacity: generator.slotCapacity }),
            // Stage 3b: managers may copy a PC's own slots while the library is off.
            ...(importer && req.webAudio.canManageLibrary && {
                importAvailable: true, activeImport: await importer.active(scopeId),
            }),
        };
    }));

    // Copy the slots of one online PC into the CRM library (library off, one import at a time).
    router.post('/library/import', handle(async req => {
        if (!req.webAudio.canManageLibrary) return forbidden('AUDIO_LIBRARY_FORBIDDEN');
        if (!library || !importer) return unavailable();
        const { requestId, deviceId } = req.body ?? {};
        if (!validId(requestId) || !validId(deviceId)) return invalid('AUDIO_IMPORT_INVALID');
        const result = await importer.start({
            scopeId, deviceId, requestId, actorId: Number(req.webAudio.actorId), actorName: req.user?.username ?? null,
        });
        if (result.status === 'ok') return { status: 'ok', importId: result.importId, deviceId: result.deviceId };
        if (result.status === 'library_on') return conflict('AUDIO_LIBRARY_ALREADY_ON');
        if (result.status === 'device_offline') return conflict('AUDIO_DEVICE_OFFLINE');
        if (result.status === 'busy')
            return { httpStatus: 409, code: 'AUDIO_IMPORT_BUSY', details: result.importId ? { importId: result.importId } : {} };
        return invalid('AUDIO_IMPORT_INVALID');
    }));

    router.get('/library/import/:importId', handle(async req => {
        if (!req.webAudio.canManageLibrary) return forbidden('AUDIO_LIBRARY_FORBIDDEN');
        if (!library || !importer) return unavailable();
        const status = await importer.status(scopeId, req.params.importId);
        return status ?? notFound('AUDIO_IMPORT_UNKNOWN');
    }));

    // Generate a voice announcement and put it into the lowest free slot, or into `slot`
    // (a replacement the user picked). The browser starts it afterwards by itemId.
    router.post('/library/generate', handle(async req => {
        if (!req.webAudio.canManageLibrary) return forbidden('AUDIO_LIBRARY_FORBIDDEN');
        if (!library || !generator) return unavailable();
        if (!generator.configured) return { httpStatus: 503, code: 'AUDIO_GENERATOR_NOT_CONFIGURED' };
        const { requestId, text, name, slot, expectedRevision } = req.body ?? {};
        if (!validId(requestId) || typeof text !== 'string' || (name !== undefined && name !== null && typeof name !== 'string')
            || (slot !== undefined && !validSlot(slot))
            || !(expectedRevision === undefined || expectedRevision === null
                || (typeof expectedRevision === 'string' && REVISION.test(expectedRevision))))
            return itemInvalid('request');
        try {
            const result = await generator.generateAnnouncement({
                scopeId, actorId: Number(req.webAudio.actorId), actorName: req.user?.username ?? null,
                text, name: name ?? undefined, slot, expectedRevision,
            });
            if (result.status === 'full')
                return { httpStatus: 409, code: 'AUDIO_LIBRARY_FULL', details: { revision: result.revision, slots: result.slots } };
            if (result.status === 'conflict') return conflict('AUDIO_LIBRARY_CONFLICT');
            if (result.status !== 'ok') return itemInvalid(result.reason ?? 'request');
            const { soundId, slot: placedSlot, itemId, revision, sha256, url, name: placedName, firstPin } = result;
            return { status: 'ok', soundId, slot: placedSlot, itemId, revision, sha256, url, name: placedName, firstPin };
        } catch (error) {
            if (!(error instanceof AnnouncementGeneratorError)) throw error;
            return generatorFailure(error);
        }
    }));

    router.post('/library/pin', handle(async req => {
        if (!req.webAudio.canManageLibrary) return forbidden('AUDIO_LIBRARY_FORBIDDEN');
        if (!library) return unavailable();
        const { requestId, slot, soundId, name, expectedRevision } = req.body ?? {};
        if (!validId(requestId) || !validSlot(slot) || !Number.isSafeInteger(soundId) || soundId < 1
            || (name !== undefined && name !== null && typeof name !== 'string')
            || !(expectedRevision === null || (typeof expectedRevision === 'string' && REVISION.test(expectedRevision))))
            return itemInvalid('request');
        const result = await library.pin(scopeId, Number(req.webAudio.actorId), { slot, soundId, name, expectedRevision });
        return libraryResult(result);
    }));

    router.post('/library/unpin', handle(async req => {
        if (!req.webAudio.canManageLibrary) return forbidden('AUDIO_LIBRARY_FORBIDDEN');
        if (!library) return unavailable();
        const { requestId, slot, expectedRevision } = req.body ?? {};
        if (!validId(requestId) || !validSlot(slot) || typeof expectedRevision !== 'string' || !REVISION.test(expectedRevision))
            return itemInvalid('request');
        const result = await library.unpin(scopeId, Number(req.webAudio.actorId), { slot, expectedRevision });
        return libraryResult(result);
    }));

    router.post('/select', handle(async req => {
        if (!req.webAudio.canSelect) return forbidden('AUDIO_SELECT_FORBIDDEN');
        const { requestId, targetId } = req.body ?? {};
        if (!validId(requestId) || !validId(targetId)) return invalid('AUDIO_SELECT_INVALID');
        const ask = () => routing.request(scopeId, {
            requestId, targetId, actorId: req.webAudio.actorId, expiresAt: clock() + 30_000,
        });
        let result = await ask();
        // A PC that has just started polls with ready=false for about half a second; a refused
        // request leaves no receipt, so retry briefly instead of failing the switch.
        for (let attempt = 0; attempt < SELECT_READY_RETRIES && result.reason === 'target_unavailable'; attempt += 1) {
            await wait(SELECT_READY_RETRY_MS);
            result = await ask();
        }
        await record(req, 'select', targetId, requestId, result);
        return { status: result.status, reason: result.reason ?? null };
    }));

    router.post('/music', handle(async req => {
        if (!req.webAudio.canMusic) return forbidden('AUDIO_CONTROL_FORBIDDEN');
        const { requestId, action, value } = req.body ?? {};
        if (!validId(requestId) || !MUSIC_ACTIONS.has(action)
            || (action === 'volume-music' && (!Number.isFinite(value) || value < 0 || value > 1))
            || (action === 'mute-music' && value !== 0 && value !== 1)
            || (!['volume-music', 'mute-music'].includes(action) && value !== undefined))
            return invalid('AUDIO_CONTROL_INVALID');
        if (silent && ((action === 'volume-music' && value !== 0) || (action === 'mute-music' && value === 0)))
            return forbidden('AUDIO_CONTROL_SILENT');
        const executor = (await routing.playbackView(scopeId))?.executor;
        if (!executor) return conflict('AUDIO_NO_EXECUTOR');
        const result = await routing.queueMusicControl(scopeId, {
            requestId, actorId: req.webAudio.actorId, executorId: executor.deviceId, generation: executor.generation,
            action, value, expectedInstance: INSTANCE_BOUND.has(action) ? executor.musicInstance ?? undefined : undefined,
            expiresAt: clock() + 8_000,
        });
        await record(req, action, executor.deviceId, requestId, result, value);
        return { status: result.status };
    }));

    router.post('/announce', handle(async req => {
        if (!req.webAudio.canAnnounce) return forbidden('AUDIO_ANNOUNCEMENT_FORBIDDEN');
        const { requestId, itemId } = req.body ?? {};
        let { slot } = req.body ?? {};
        const byItem = itemId !== undefined;
        if (!validId(requestId) || (byItem ? slot !== undefined || !validId(itemId) : !validSlot(slot)))
            return invalid('AUDIO_ANNOUNCEMENT_INVALID');
        // A library item resolves to its pinned slot and content hash; the PC must already
        // report that exact file in that slot.
        const item = byItem ? (library ? await library.findItem(scopeId, itemId) : null) : null;
        if (byItem && !item) return notFound('AUDIO_ITEM_UNKNOWN');
        if (item) slot = item.slot;
        const executor = (await routing.playbackView(scopeId))?.executor;
        if (!executor) return conflict('AUDIO_NO_EXECUTOR');
        const entry = Array.isArray(executor.slots) ? executor.slots.find(record => record.number === slot) : null;
        if (item && entry?.sha256 !== item.sha256) return conflict('AUDIO_ITEM_NOT_ON_PC');
        if (!entry) return conflict('AUDIO_SLOT_UNAVAILABLE');
        const result = await routing.queueAnnouncement(scopeId, {
            requestId, actorId: req.webAudio.actorId, origin: 'windows', expiresAt: clock() + 15_000,
            slot, executorId: executor.deviceId, expectedGeneration: executor.generation,
            ...(typeof entry.revision === 'string' && { expectedRevision: entry.revision }),
        });
        await record(req, 'announce', executor.deviceId, requestId, result, slot);
        return { status: result.status, reason: result.reason ?? null };
    }));

    router.get('/announce/:requestId', handle(async req => {
        if (!req.webAudio.canAnnounce) return forbidden('AUDIO_ANNOUNCEMENT_FORBIDDEN');
        if (!validId(req.params.requestId)) return invalid('AUDIO_ANNOUNCEMENT_INVALID');
        const result = await routing.windowsAnnouncementStatus(scopeId, req.webAudio.actorId, req.params.requestId);
        return { status: result.status, reason: result.reason ?? null };
    }));

    return router;

    async function record(req, action, target, requestId, result, value) {
        if (!audit) return;
        await audit.record({
            scopeId, actorId: req.webAudio.actorId, action, target, requestId,
            value: Number.isFinite(value) ? value : null, status: String(result?.status ?? 'unknown'),
            reason: typeof result?.reason === 'string' ? result.reason : null,
        });
    }
}

function handle(work) {
    return async (req, res, next) => {
        try {
            const body = await work(req);
            if (body?.httpStatus) {
                return res.status(body.httpStatus).json({
                    code: body.code, ...(body.reason ? { reason: body.reason } : {}), ...(body.details ?? {}),
                });
            }
            return res.json(body);
        } catch (error) {
            return next(error);
        }
    };
}

const forbidden = code => ({ httpStatus: 403, code });
const invalid = code => ({ httpStatus: 400, code });
const notFound = code => ({ httpStatus: 404, code });
const conflict = code => ({ httpStatus: 409, code });
const itemInvalid = reason => ({ httpStatus: 400, code: 'AUDIO_LIBRARY_ITEM_INVALID', reason });
const unavailable = () => ({ httpStatus: 503, code: 'AUDIO_LIBRARY_UNAVAILABLE' });

const GENERATOR_HTTP = {
    not_configured: [503, 'AUDIO_GENERATOR_NOT_CONFIGURED'], text_invalid: [400, 'AUDIO_GENERATOR_TEXT_INVALID'],
    name_invalid: [400, 'AUDIO_GENERATOR_TEXT_INVALID'], busy: [429, 'AUDIO_GENERATOR_BUSY'],
    rate_limited: [429, 'AUDIO_GENERATOR_BUSY'], timeout: [504, 'AUDIO_GENERATOR_TIMEOUT'],
    too_large: [413, 'AUDIO_GENERATOR_TOO_LARGE'],
};

function generatorFailure(error) {
    const [httpStatus, code] = GENERATOR_HTTP[error.code] ?? [502, 'AUDIO_GENERATOR_FAILED'];
    return { httpStatus, code, reason: error.code, details: { message: error.message } };
}

function libraryResult(result) {
    if (result.status === 'ok') return { status: 'ok', revision: result.revision };
    if (result.status === 'conflict') return conflict('AUDIO_LIBRARY_CONFLICT');
    return itemInvalid(result.reason ?? 'request');
}

function validId(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

function validSlot(value) {
    return Number.isInteger(value) && value >= 1 && value <= 99;
}

// Durable log of web pult actions. One row per accepted or refused request.
function createPgAudioWebAudit(pool) {
    return {
        async record({ scopeId, actorId, action, target, requestId, value, status, reason }) {
            await pool.query(`
                INSERT INTO location_console_audio_web_actions
                    (scope_id, actor_user_id, action, target_id, request_id, value, result_status, result_reason)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (scope_id, request_id, action) DO NOTHING
            `, [scopeId, Number(actorId), action, target, requestId, value, status, reason]);
        },
    };
}

module.exports = { createLocationConsoleAudioWebRouter, createPgAudioWebAudit };
