'use strict';

const express = require('express');

function createLocationConsoleAudioDeviceRouter({ routing, authenticateDevice, ingestDiagnostics, ingestOperatorAudit }) {
    if (typeof authenticateDevice !== 'function') throw new TypeError('Device authentication middleware is required.');
    const router = express.Router();
    router.use((_req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        next();
    });
    router.post('/poll', authenticateDevice, express.json({ limit: '64kb' }), async (req, res, next) => {
        try {
            const { scopeId, deviceId } = req.locationAudioDevice ?? {};
            if (typeof scopeId !== 'string' || !scopeId || typeof deviceId !== 'string' || !deviceId)
                return res.status(403).json({ code: 'AUDIO_DEVICE_REQUIRED' });

            const body = req.body;
            if (!body || body.deviceId !== deviceId || typeof body.canClaim !== 'boolean'
                || (body.pollId != null && (typeof body.pollId !== 'string' || !/^[a-f0-9]{32}$/.test(body.pollId)))
                || (body.result != null && !validResult(body.result))) {
                return res.status(400).json({ code: 'AUDIO_POLL_INVALID' });
            }

            const heartbeat = await routing.heartbeat(scopeId, deviceId, body);
            if (heartbeat.status === 'unregistered') return res.status(403).json({ code: 'AUDIO_DEVICE_UNKNOWN' });
            if (heartbeat.status !== 'ok') return res.status(400).json({ code: 'AUDIO_HEARTBEAT_INVALID' });

            let validAck = true;
            if (body.result) {
                const result = body.result;
                const interrupted = result.kind === 'announcement' && result.status === 'rejected' && result.interrupted === true;
                const ack = result.kind === 'announcement'
                    ? await routing.acknowledgeAnnouncement(scopeId, deviceId, interrupted ? { ...result, status: 'interrupted' } : result)
                    : result.kind === 'music-control' ? await routing.acknowledgeMusicControl(scopeId, deviceId, result)
                        : await routing.acknowledge(scopeId, deviceId, result);
                validAck = ack.status !== 'mismatch';
            }
            const { resumeExecutorId, ...playback } = await routing.playbackView(scopeId);
            if (!validAck || !body.canClaim) return res.json({ command: null, playback });

            let command = await routing.claim(scopeId, deviceId, body.pollId);
            if (!command) command = await routing.claimMusicControl(scopeId, deviceId);
            if (!command) {
                const announcement = await routing.claimAnnouncement(scopeId, deviceId, body.pollId);
                if (announcement) command = { ...announcement, action: 'announce' };
            }
            return res.json({
                command, playback,
                ...(body.resumeOnStartup === true ? { resumeAllowed: !command && resumeExecutorId === deviceId } : {}),
            });
        } catch (error) {
            return next(error);
        }
    });
    if (ingestDiagnostics) {
        router.post('/diagnostics', authenticateDevice, express.json({ limit: '8kb' }), async (req, res, next) => {
            try {
                const { scopeId, deviceId } = req.locationAudioDevice ?? {};
                if (typeof scopeId !== 'string' || !scopeId || typeof deviceId !== 'string' || !deviceId)
                    return res.status(403).json({ code: 'AUDIO_DEVICE_REQUIRED' });
                const result = await ingestDiagnostics({ scopeId, deviceId }, req.body);
                if (!result) return res.status(400).json({ code: 'AUDIO_DIAGNOSTICS_INVALID' });
                return res.json(result);
            } catch (error) {
                return next(error);
            }
        });
    }
    if (ingestOperatorAudit) {
        router.post('/operator-audit', authenticateDevice, express.json({ limit: '24kb' }), async (req, res, next) => {
            try {
                const { scopeId, deviceId } = req.locationAudioDevice ?? {};
                if (typeof scopeId !== 'string' || !scopeId || typeof deviceId !== 'string' || !deviceId)
                    return res.status(403).json({ code: 'AUDIO_DEVICE_REQUIRED' });
                const result = await ingestOperatorAudit({ scopeId, deviceId }, req.body);
                if (!result) return res.status(400).json({ code: 'OPERATOR_AUDIT_INVALID' });
                if (result.conflict) return res.status(409).json({ code: 'OPERATOR_AUDIT_ID_CONFLICT' });
                return res.json(result);
            } catch (error) {
                return next(error);
            }
        });
    }
    return router;
}

function validResult(result) {
    if (typeof result.commandId !== 'string' || typeof result.requestId !== 'string'
        || !Number.isSafeInteger(result.generation) || result.generation < 0
        || typeof result.active !== 'boolean' || typeof result.playing !== 'boolean'
        || (result.playing && !result.active)) return false;
    if (result.kind === 'music-control') return ['applied', 'rejected'].includes(result.status);
    if (result.kind === 'announcement') return ['playing', 'played', 'rejected', 'slot_changed'].includes(result.status);
    return result.kind === 'handoff' && ['started', 'stopped', 'rejected'].includes(result.status);
}

module.exports = { createLocationConsoleAudioDeviceRouter };
