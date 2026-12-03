'use strict';

const express = require('express');
const QRCode = require('qrcode');
const { buildCertificateCheckUrl } = require('../services/certificates');
const orders = require('../services/certificatePrintOrders');

function createCertificatePrinterRouter(pool, env = process.env) {
    const router = express.Router({ caseSensitive: true, strict: true });
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' });
    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        const target = orders.getPrintTarget(env);
        if (!target) return res.sendStatus(404);
        if (!orders.authenticatePrinter(req.get('authorization'), target)) return res.sendStatus(401);
        req.certificatePrinterTarget = target;
        next();
    });

    router.post('/:deviceId/claim', async (req, res, next) => {
        const target = req.certificatePrinterTarget;
        if (req.params.deviceId !== target.deviceId) return res.sendStatus(404);
        let job;
        try {
            job = await orders.claim(pool, target);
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
            if (job) await orders.finish(pool, target, job.id, 'failed').catch(() => {});
            return next(error);
        }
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
