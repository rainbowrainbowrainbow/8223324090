'use strict';

const express = require('express');
const {
    UPLOAD_BODY_LIMIT, validImportId, readSlotParam, readUploadHeaders, checkUploadBody, readCompleteReport,
} = require('./locationConsoleAnnouncementImport');

const SHA256 = /^[a-f0-9]{64}$/;

// `library` (optional) serves the location's CRM announcement library. Without a library
// row for the scope the poll response stays exactly as before.
// `importer` (optional, stage 3b) is the import store: the poll carries announcementImport
// only for the PC an active import reads from, and that PC uploads its slots here.
function createLocationConsoleAudioDeviceRouter({ routing, authenticateDevice, ingestDiagnostics, library, importer }) {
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
            const summary = library ? await library.summary(scopeId) : null;
            const { resumeExecutorId, ...playback } = summary
                ? await routing.playbackView(scopeId, { library: summary })
                : await routing.playbackView(scopeId);
            const libraryField = summary ? { announcementLibrary: { revision: summary.revision, count: summary.count } } : {};
            // A failing import lookup never breaks the poll: the PC simply sees no import.
            const importOffer = importer ? await importer.pollField(scopeId, deviceId).catch(() => null) : null;
            if (importOffer) libraryField.announcementImport = importOffer;
            if (!validAck || !body.canClaim) return res.json({ command: null, playback, ...libraryField });

            let command = await routing.claim(scopeId, deviceId, body.pollId);
            if (!command) command = await routing.claimMusicControl(scopeId, deviceId);
            if (!command) {
                const announcement = await routing.claimAnnouncement(scopeId, deviceId, body.pollId);
                if (announcement) command = { ...announcement, action: 'announce' };
            }
            return res.json({
                command, playback,
                ...(body.resumeOnStartup === true ? { resumeAllowed: !command && resumeExecutorId === deviceId } : {}),
                ...libraryField,
            });
        } catch (error) {
            return next(error);
        }
    });
    if (library) {
        const deviceScope = req => {
            const { scopeId, deviceId } = req.locationAudioDevice ?? {};
            return typeof scopeId === 'string' && scopeId && typeof deviceId === 'string' && deviceId ? scopeId : null;
        };
        router.get('/announcement-library', authenticateDevice, async (req, res, next) => {
            try {
                const scopeId = deviceScope(req);
                if (!scopeId) return res.status(403).json({ code: 'AUDIO_DEVICE_REQUIRED' });
                const manifest = await library.manifest(scopeId);
                if (!manifest) return res.status(404).json({ code: 'AUDIO_LIBRARY_OFF' });
                res.set('ETag', `"${manifest.revision}"`);
                return res.json({ revision: manifest.revision, items: manifest.items });
            } catch (error) {
                return next(error);
            }
        });
        router.get('/announcement-files/:sha256', authenticateDevice, async (req, res, next) => {
            try {
                const scopeId = deviceScope(req);
                if (!scopeId) return res.status(403).json({ code: 'AUDIO_DEVICE_REQUIRED' });
                const { sha256 } = req.params;
                const file = SHA256.test(sha256) ? await library.file(scopeId, sha256) : null;
                if (!file) return res.status(404).json({ code: 'AUDIO_FILE_UNKNOWN' });
                res.set({
                    'Content-Type': file.contentType, 'Content-Length': String(file.data.length),
                    ETag: `"${sha256}"`, 'X-Content-Sha256': sha256,
                });
                return res.end(file.data);
            } catch (error) {
                return next(error);
            }
        });
    }
    if (importer) mountImportRoutes(router, { authenticateDevice, importer });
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
    return router;
}

const IMPORT_HTTP = {
    unknown: [404, 'AUDIO_IMPORT_UNKNOWN'], wrong_device: [400, 'AUDIO_IMPORT_WRONG_DEVICE'],
    expired: [410, 'AUDIO_IMPORT_EXPIRED'], closed: [410, 'AUDIO_IMPORT_CLOSED'],
};

function mountImportRoutes(router, { authenticateDevice, importer }) {
    const rawBody = express.raw({ type: () => true, limit: UPLOAD_BODY_LIMIT });
    // An early refusal leaves the body unread, so the connection is closed afterwards.
    const refuse = (res, status, code, close = false) => {
        if (close) res.set('Connection', 'close');
        return res.status(status).json({ code });
    };
    const device = req => {
        const { scopeId, deviceId } = req.locationAudioDevice ?? {};
        return typeof scopeId === 'string' && scopeId && typeof deviceId === 'string' && deviceId ? { scopeId, deviceId } : null;
    };
    const refuseState = (res, status, close) => {
        const [http, code] = IMPORT_HTTP[status] ?? [400, 'AUDIO_IMPORT_INVALID'];
        return refuse(res, http, code, close);
    };

    // PUT {deviceBase}/announcement-import/:id/slots/:n, raw body = the file bytes.
    router.put('/announcement-import/:importId/slots/:slot', authenticateDevice, async (req, res, next) => {
        try {
            const who = device(req);
            if (!who) return refuse(res, 403, 'AUDIO_DEVICE_REQUIRED', true);
            const slot = readSlotParam(req.params.slot);
            if (!validImportId(req.params.importId) || !slot) return refuse(res, 400, 'AUDIO_IMPORT_INVALID', true);
            const headers = readUploadHeaders(name => req.get(name));
            if (headers.code) return refuse(res, 400, headers.code, true);
            // Refuse before reading up to 10 MB when this is not the PC's open import.
            const checked = await importer.precheck(who.scopeId, who.deviceId, req.params.importId);
            if (checked.status !== 'ok') return refuseState(res, checked.status, true);
            req.importUpload = { ...who, slot, headers };
            return next();
        } catch (error) {
            return next(error);
        }
    }, (req, res, next) => rawBody(req, res, error => {
        if (error?.type === 'entity.too.large') return refuse(res, 400, 'AUDIO_IMPORT_TOO_LARGE', true);
        if (error) return refuse(res, 400, 'AUDIO_IMPORT_INVALID', true);
        return next();
    }), async (req, res, next) => {
        try {
            const { scopeId, deviceId, slot, headers } = req.importUpload;
            const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
            const bad = checkUploadBody(data, headers);
            if (bad) return refuse(res, 400, bad);
            const stored = await importer.upload({
                scopeId, deviceId, importId: req.params.importId, slot, name: headers.name, sha256: headers.sha256,
                contentType: headers.contentType, ext: headers.ext, data,
            });
            if (stored.status !== 'ok') return refuseState(res, stored.status);
            return res.json({ status: 'ok', slot, sha256: headers.sha256, size: data.length });
        } catch (error) {
            return next(error);
        }
    });

    // POST {deviceBase}/announcement-import/:id/complete { slots: [{ slot, name, state, reason? }] }
    router.post('/announcement-import/:importId/complete', authenticateDevice, express.json({ limit: '64kb' }), async (req, res, next) => {
        try {
            const who = device(req);
            if (!who) return refuse(res, 403, 'AUDIO_DEVICE_REQUIRED');
            const report = readCompleteReport(req.body);
            if (!validImportId(req.params.importId) || !report) return refuse(res, 400, 'AUDIO_IMPORT_INVALID');
            const pcReason = typeof req.body?.reason === 'string' && /^[a-z_]{1,40}$/.test(req.body.reason) ? req.body.reason : null;
            const result = await importer.complete({ ...who, importId: req.params.importId, report, pcReason });
            if (result.status !== 'completed' && result.status !== 'failed') return refuseState(res, result.status);
            return res.json({
                status: 'ok', state: result.status, slots: result.slots,
                ...(result.revision && { revision: result.revision }), ...(result.reason && { reason: result.reason }),
            });
        } catch (error) {
            return next(error);
        }
    });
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
