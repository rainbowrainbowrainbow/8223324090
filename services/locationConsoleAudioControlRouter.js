'use strict';

const express = require('express');

function createLocationConsoleAudioControlRouter({ routing, authenticateOperator, clock = Date.now, managePermissions }) {
    if (typeof authenticateOperator !== 'function') throw new TypeError('Operator authentication middleware is required.');
    const router = express.Router();
    router.use((_req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        next();
    });
    router.get('/permissions', authenticateOperator, (req, res) => {
        const { scopeId, actorId, canSelect, canPlay } = req.locationAudioOperator ?? {};
        if (typeof scopeId !== 'string' || !scopeId || !validId(String(actorId ?? '')))
            return res.status(403).json({ code: 'AUDIO_PERMISSIONS_FORBIDDEN' });
        return res.json({ canSelect: canSelect === true, canPlay: canPlay === true });
    });
    if (managePermissions) {
        const operatorPermissions = router.route('/operators/:operatorId/permissions');
        operatorPermissions.get(authenticateOperator, handlePermissions('read'));
        operatorPermissions.put(authenticateOperator, express.json({ limit: '1kb' }), handlePermissions('write'));
    }
    router.post(['/select', '/recover'], authenticateOperator, express.json({ limit: '1kb' }), async (req, res, next) => {
        try {
            const { scopeId, actorId, canSelect } = req.locationAudioOperator ?? {};
            if (canSelect !== true || typeof scopeId !== 'string' || !scopeId
                || !validId(String(actorId ?? ''))) return res.status(403).json({ code: 'AUDIO_SELECT_FORBIDDEN' });

            const { requestId, targetId, confirmedOfflineStop } = req.body ?? {};
            if (!validId(requestId) || !validId(targetId)) return res.status(400).json({ code: 'AUDIO_SELECT_INVALID' });

            const operation = req.path === '/recover' ? 'recover' : 'request';
            if (confirmedOfflineStop != null && (operation !== 'recover' || !validId(confirmedOfflineStop.deviceId)
                || !Number.isSafeInteger(confirmedOfflineStop.generation) || confirmedOfflineStop.generation < 0))
                return res.status(400).json({ code: 'AUDIO_SELECT_INVALID' });
            const result = await routing[operation](scopeId, {
                requestId, targetId, actorId: String(actorId), expiresAt: clock() + 30_000,
                ...(confirmedOfflineStop != null && {
                    confirmedOfflineStop: { deviceId: confirmedOfflineStop.deviceId, generation: confirmedOfflineStop.generation },
                }),
            });
            return res.json({ status: result.status, reason: result.reason });
        } catch (error) {
            return next(error);
        }
    });
    router.get('/announcements/:requestId/status', authenticateOperator, async (req, res, next) => {
        try {
            const { scopeId, actorId, canPlay } = req.locationAudioOperator ?? {};
            if (canPlay !== true || typeof scopeId !== 'string' || !scopeId
                || !validId(String(actorId ?? ''))) return res.status(403).json({ code: 'AUDIO_ANNOUNCEMENT_FORBIDDEN' });
            if (!validId(req.params.requestId)) return res.status(400).json({ code: 'AUDIO_ANNOUNCEMENT_INVALID' });

            return res.json(await routing.windowsAnnouncementStatus(scopeId, String(actorId), req.params.requestId));
        } catch (error) {
            return next(error);
        }
    });
    router.post('/announcements', authenticateOperator, express.json({ limit: '1kb' }), async (req, res, next) => {
        try {
            const { scopeId, actorId, canPlay } = req.locationAudioOperator ?? {};
            if (canPlay !== true || typeof scopeId !== 'string' || !scopeId
                || !validId(String(actorId ?? ''))) return res.status(403).json({ code: 'AUDIO_ANNOUNCEMENT_FORBIDDEN' });

            const { requestId, executorId, generation, slot, revision } = req.body ?? {};
            if (!validId(requestId) || !validId(executorId) || !Number.isSafeInteger(generation) || generation < 0
                || !Number.isInteger(slot) || slot < 1 || slot > 99 || typeof revision !== 'string'
                || !/^[a-f0-9]{64}$/.test(revision)) {
                return res.status(400).json({ code: 'AUDIO_ANNOUNCEMENT_INVALID' });
            }

            const result = await routing.queueAnnouncement(scopeId, {
                requestId, actorId: String(actorId), origin: 'windows', expiresAt: clock() + 15_000,
                slot, executorId, expectedGeneration: generation, expectedRevision: revision,
            });
            return res.json(result);
        } catch (error) {
            return next(error);
        }
    });
    router.post('/music-control', authenticateOperator, express.json({ limit: '1kb' }), async (req, res, next) => {
        try {
            const { scopeId, actorId, canPlay } = req.locationAudioOperator ?? {};
            if (canPlay !== true || typeof scopeId !== 'string' || !scopeId || !validId(String(actorId ?? '')))
                return res.status(403).json({ code: 'AUDIO_CONTROL_FORBIDDEN' });
            const { requestId, executorId, generation, action, expectedInstance, value } = req.body ?? {};
            if (!validId(requestId) || !validId(executorId) || !Number.isSafeInteger(generation) || generation < 0
                || !['pause-music', 'resume-music', 'stop-music', 'next-track', 'previous-track', 'seek-track', 'skip-track', 'volume-music', 'mute-music'].includes(action)
                || (['stop-music', 'next-track', 'previous-track', 'seek-track', 'skip-track'].includes(action)
                    && (typeof expectedInstance !== 'string' || !/^[a-f0-9]{32}-music-[0-9]{1,20}$/.test(expectedInstance)))
                || (action === 'seek-track' && (!Number.isFinite(value) || value < 0 || value > 604800))
                || (action === 'skip-track' && value !== 10 && value !== -10)
                || (action === 'volume-music' && (!Number.isFinite(value) || value < 0 || value > 1))
                || (action === 'mute-music' && value !== 0 && value !== 1))
                return res.status(400).json({ code: 'AUDIO_CONTROL_INVALID' });
            return res.json(await routing.queueMusicControl(scopeId, {
                requestId, actorId: String(actorId), executorId, generation, action, expectedInstance, value, expiresAt: clock() + 8_000,
            }));
        } catch (error) {
            return next(error);
        }
    });
    return router;

    function handlePermissions(operation) {
        return async (req, res, next) => {
            try {
                const { status, canSelect, canPlay, revision } = await managePermissions[operation](
                    req.locationAudioOperator ?? {}, req.params.operatorId, req.body,
                );
                if (status === 'ok') return res.json({ canSelect, canPlay, revision });
                const failure = {
                    invalid: [400, 'AUDIO_GRANT_INVALID'],
                    forbidden: [403, 'AUDIO_GRANT_FORBIDDEN'],
                    missing: [404, 'AUDIO_OPERATOR_NOT_FOUND'],
                    conflict: [409, 'AUDIO_GRANT_CONFLICT'],
                    inactive: [422, 'AUDIO_OPERATOR_INACTIVE'],
                }[status];
                if (!failure) throw new Error('Unexpected audio grant result');
                return res.status(failure[0]).json({ code: failure[1] });
            } catch (error) {
                return next(error);
            }
        };
    }
}

function validId(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

module.exports = { createLocationConsoleAudioControlRouter };
