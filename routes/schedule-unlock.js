'use strict';

// «Відкрити період» (Г21): ask to reopen past schedule days, and decide on such a request.
// Asking needs the schedule edit right; deciding needs hr.schedule.supervise and an own task
// for this request (the approvers list in settings narrows who is asked).
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { createWriteRateLimiter } = require('../middleware/rateLimit');
const { businessContextFromRequest } = require('../services/businessContext');
const {
    ScheduleUnlockError,
    createScheduleUnlockRequest,
    decideScheduleUnlockRequest
} = require('../services/scheduleUnlockRequests');

const log = createLogger('ScheduleUnlock');

router.use(authenticateToken);

function sendUnlockError(res, err, label) {
    if (err instanceof ScheduleUnlockError) {
        return res.status(err.status).json({ success: false, code: err.code, error: err.message, details: err.details || undefined });
    }
    log.error(`${label} error`, err);
    return res.status(500).json({ success: false, error: 'Не вдалося обробити запит на відкриття періоду.' });
}

router.post('/requests', createWriteRateLimiter('schedule-unlock-request'), requireAction('hr.schedule.manage'), async (req, res) => {
    try {
        const result = await createScheduleUnlockRequest(pool, {
            user: req.user,
            dateFrom: req.body?.dateFrom ?? req.body?.date_from,
            dateTo: req.body?.dateTo ?? req.body?.date_to,
            reason: req.body?.reason,
            businessContext: businessContextFromRequest(req),
            ip: req.ip
        });
        res.status(result.existing ? 200 : 201).json({
            success: true,
            existing: result.existing,
            request: result.request,
            approverCount: result.approvers.length
        });
    } catch (err) {
        sendUnlockError(res, err, 'POST /schedule-unlock/requests');
    }
});

router.post('/requests/:id/decision', requireAction('hr.schedule.supervise'), async (req, res) => {
    try {
        const result = await decideScheduleUnlockRequest(pool, {
            user: req.user,
            requestId: req.params.id,
            decision: req.body?.decision,
            ip: req.ip
        });
        res.json({ success: true, request: result.request });
    } catch (err) {
        sendUnlockError(res, err, 'POST /schedule-unlock/requests/:id/decision');
    }
});

module.exports = router;
