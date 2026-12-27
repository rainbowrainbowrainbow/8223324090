'use strict';

/**
 * routes/job-instructions.js — job instructions per profession.
 * /mine is personal: rows come only from the caller's own staff card.
 * /manage needs hr.staff.manage inside the Park business.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const instructions = require('../services/jobInstructions');

const log = createLogger('JobInstructions');

function handle(action) {
    return async (req, res) => {
        try {
            res.set('Cache-Control', 'private, no-store');
            res.json({ success: true, data: await action(req) });
        } catch (error) {
            if (error.status) {
                return res.status(error.status).json({ success: false, code: error.code, error: error.message });
            }
            log.error('Job instructions request failed', error);
            return res.status(500).json({ success: false, error: 'Internal server error' });
        }
    };
}

function requireManage(req, res, next) {
    if (!instructions.canManageJobInstructions(req, { write: !['GET', 'HEAD'].includes(req.method) })) {
        return res.status(403).json({ success: false, code: 'JOB_INSTRUCTION_MANAGE_DENIED', error: 'Недостатньо прав' });
    }
    return next();
}

router.get('/mine', handle(req => instructions.getOwnInstructions(pool, req)));
router.post('/mine/:key/acknowledge', handle(async req => {
    await instructions.acknowledgeInstruction(pool, req, req.params.key, req.body?.versionId);
    return instructions.getOwnInstructions(pool, req);
}));

router.use('/manage', requireManage);
router.get('/manage', handle(() => instructions.listInstructions(pool)));
router.get('/manage/:key', handle(req => instructions.getManagedInstruction(pool, req.params.key)));
router.put('/manage/:key/draft', handle(req => instructions.saveDraft(pool, req, req.params.key, req.body)));
router.post('/manage/:key/publish', handle(req => instructions.publishDraft(pool, req, req.params.key, req.body?.revision)));

module.exports = router;
