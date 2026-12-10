'use strict';

const express = require('express');
const { toOperatorAudioState } = require('./locationConsoleAudioStateView');

// CRM web pult for one location. Rights come from resolveRights(req):
//   canSelect  - hand playback to another PC;
//   canMusic   - pause/resume/next/previous/volume/mute;
//   canAnnounce - start an announcement slot on the confirmed PC.
// The executor, generation, music instance and slot revision are resolved here from the
// current route, so the browser never sends stale device data. Web announcements use the
// existing 'windows' origin, which the executors already accept unchanged.
const MUSIC_ACTIONS = new Set(['pause-music', 'resume-music', 'next-track', 'previous-track', 'volume-music', 'mute-music']);
const INSTANCE_BOUND = new Set(['next-track', 'previous-track']);

function createLocationConsoleAudioWebRouter({ routing, scopeId, locationName, resolveRights, audit, clock = Date.now, silent = false }) {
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
            if (!rights || !(rights.canSelect || rights.canMusic || rights.canAnnounce))
                return res.status(403).json({ code: 'AUDIO_WEB_FORBIDDEN' });
            req.webAudio = { actorId: String(req.user.id), ...rights };
            return next();
        } catch (error) {
            return next(error);
        }
    });
    router.post('*', (req, res, next) => req.is('application/json') ? next() : res.status(415).json({ code: 'AUDIO_WEB_JSON_REQUIRED' }),
        express.json({ limit: '1kb' }));

    router.get('/state', handle(async req => {
        const { canSelect, canMusic, canAnnounce } = req.webAudio;
        const playback = await routing.playbackView(scopeId);
        return toOperatorAudioState(playback, { locationName, canSelect, canMusic, canAnnounce, silent, now: clock() });
    }));

    router.post('/select', handle(async req => {
        if (!req.webAudio.canSelect) return forbidden('AUDIO_SELECT_FORBIDDEN');
        const { requestId, targetId } = req.body ?? {};
        if (!validId(requestId) || !validId(targetId)) return invalid('AUDIO_SELECT_INVALID');
        const result = await routing.request(scopeId, {
            requestId, targetId, actorId: req.webAudio.actorId, expiresAt: clock() + 30_000,
        });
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
        const { requestId, slot } = req.body ?? {};
        if (!validId(requestId) || !Number.isInteger(slot) || slot < 1 || slot > 99) return invalid('AUDIO_ANNOUNCEMENT_INVALID');
        const executor = (await routing.playbackView(scopeId))?.executor;
        if (!executor) return conflict('AUDIO_NO_EXECUTOR');
        const entry = Array.isArray(executor.slots) ? executor.slots.find(item => item.number === slot) : null;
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
            if (body?.httpStatus) return res.status(body.httpStatus).json({ code: body.code });
            return res.json(body);
        } catch (error) {
            return next(error);
        }
    };
}

const forbidden = code => ({ httpStatus: 403, code });
const invalid = code => ({ httpStatus: 400, code });
const conflict = code => ({ httpStatus: 409, code });

function validId(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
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
