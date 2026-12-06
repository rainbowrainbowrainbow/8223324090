'use strict';

const express = require('express');
const QRCode = require('qrcode');
const { buildCertificateCheckUrl } = require('../services/certificates');
const orders = require('../services/certificatePrintOrders');
const stations = require('../services/certificatePrinterStations');
const registry = require('../services/certificatePrinterRegistry');
const { createLocationConsoleDiagnosticIngest } = require('../services/locationConsoleDiagnostics');

function createCertificatePrinterRouter(pool, env = process.env) {
    const router = express.Router({ caseSensitive: true, strict: true });
    const ingestDiagnostics = createLocationConsoleDiagnosticIngest(pool);
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' });
    router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    router.param('deviceId', async (req, res, next, deviceId) => {
        try {
            const target = await registry.findDevice(pool, deviceId, env);
            if (!target) return res.sendStatus(404);
            if (!orders.authenticatePrinter(req.get('authorization'), target)) return res.sendStatus(401);
            req.certificatePrinterTarget = target;
            return next();
        } catch (error) { return next(error); }
    });

    router.get('/:deviceId/queue', async (req, res, next) => {
        const target = req.certificatePrinterTarget;
        if (req.params.deviceId !== target.deviceId) return res.sendStatus(404);
        try {
            return res.json(await orders.waitingBatchSummary(pool, target));
        } catch (error) {
            return next(error);
        }
    });

    router.post(['/:deviceId/claim', '/:deviceId/claims/:claimId'], async (req, res, next) => {
        const target = req.certificatePrinterTarget;
        if (req.params.deviceId !== target.deviceId) return res.sendStatus(404);
        const claimId = req.params.claimId?.toLowerCase();
        if (claimId !== undefined && !orders.UUID.test(claimId)) return res.sendStatus(400);
        let job;
        try {
            job = claimId === undefined ? await orders.claim(pool, target) : await orders.claimRecoverable(pool, target, claimId);
            if (!job) return res.json({ job: null });
            const date = today.format(new Date());
            // Existing orders may still contain one of the previous batch sizes.
            const valid = [...orders.BATCH_SIZES, 5, 10, 15, 20].includes(job.certificates.length)
                && job.certificates.every(item => item.status === 'active' && /^\d{4}-\d{2}-\d{2}$/.test(item.validUntil) && item.validUntil >= date);
            if (!valid) {
                await orders.finish(pool, target, job.id, 'failed');
                return res.json({ job: null });
            }
            const certificates = await Promise.all(job.certificates.map(async ({ certCode, validUntil }) => ({
                certCode,
                validUntil,
                dataUrl: await QRCode.toDataURL(buildCertificateCheckUrl(target.publicOrigin, certCode), {
                    width: 200, margin: 1, color: { dark: '#0D47A1', light: '#FFFFFF' }
                })
            })));
            return res.json({ job: { id: job.id, certificates } });
        } catch (error) {
            if (job && claimId === undefined) await orders.finish(pool, target, job.id, 'failed').catch(() => {});
            return next(error);
        }
    });

    router.post('/:deviceId/heartbeat', async (req, res, next) => {
        const target = req.certificatePrinterTarget;
        if (req.params.deviceId !== target.deviceId) return res.sendStatus(404);
        const report = stations.normalizeHeartbeat(req.body);
        if (!report) return res.status(400).json({ error: 'invalid_station_status' });
        try {
            await stations.recordHeartbeat(pool, target, report);
            return res.sendStatus(204);
        } catch (error) { return next(error); }
    });

    router.post('/:deviceId/diagnostics', express.json({ limit: '8kb' }), async (req, res, next) => {
        const { deviceId, locationId } = req.certificatePrinterTarget;
        if (req.params.deviceId !== deviceId) return res.sendStatus(404);
        const { events } = req.body ?? {};
        if (!Array.isArray(events) || events.some(event => event?.area !== 'Application' || event.faultSource !== 'PrinterWindow')) {
            return res.status(400).json({ error: 'invalid_station_diagnostics' });
        }
        try {
            const receipt = await ingestDiagnostics({ scopeId: locationId, deviceId }, req.body);
            return receipt ? res.json(receipt) : res.status(400).json({ error: 'invalid_station_diagnostics' });
        } catch (error) { return next(error); }
    });

    router.post('/:deviceId/:id/result', async (req, res, next) => {
        const target = req.certificatePrinterTarget;
        if (req.params.deviceId !== target.deviceId) return res.sendStatus(404);
        const outcome = req.body?.outcome;
        if (!req.is('application/json') || !orders.UUID.test(req.params.id)
            || !['submitted', 'failed', 'unknown'].includes(outcome)) {
            return res.status(400).json({ error: 'invalid_print_result' });
        }
        try {
            return await orders.finish(pool, target, req.params.id, outcome)
                ? res.json({ status: outcome })
                : res.status(409).json({ error: 'print_result_conflict' });
        } catch (error) { return next(error); }
    });
    return router;
}

module.exports = { createCertificatePrinterRouter };
