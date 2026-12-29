'use strict';

/**
 * Wishes for the schedule, for those who compose it. Whose wishes come back is decided by the same scope as whose
 * schedule may be written. People answer in the chat, routes/chat-personal.js. Spec: docs/specs/schedule-wishes.md
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { requireStaffScheduleRead } = require('../services/parkStaffScheduleAccess');
const { requireParkStaffAccounts } = require('../services/legacyBusinessSurface');
const { loadWishes } = require('../services/scheduleWishes');

const log = createLogger('ScheduleWishes');
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const isDate = value => typeof value === 'string' && DATE.test(value) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value);

router.use(authenticateToken);

router.get('/', requireAction('hr.schedule.manage'), requireStaffScheduleRead, requireParkStaffAccounts, async (req, res) => {
    const { from, to } = req.query;
    if (!isDate(from) || !isDate(to) || from > to) return res.status(400).json({ error: 'Потрібні дати from і to.' });
    try {
        res.set('Cache-Control', 'no-store');
        return res.json({ periods: await loadWishes(pool, req, { from, to }) });
    } catch (error) {
        log.error('Schedule wishes were not loaded', { code: error?.code, message: error?.message });
        return res.status(503).json({ error: 'Побажання тимчасово недоступні.' });
    }
});

module.exports = router;
