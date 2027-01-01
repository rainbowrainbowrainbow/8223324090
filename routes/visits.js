'use strict';

/**
 * Visits of a mobile party agency: addresses, roads, zones. Who sees what: docs/specs/agency-mode.md and
 * docs/access-decisions/ACCESS-2027-01-01-agency-visits.md. Without the agency mode there is nothing here.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { logAdminAction } = require('../services/adminAudit');
const { validateDate } = require('../services/booking');
const { DEFAULT_BUSINESS_CONTEXT } = require('../services/businessContext');
const { isAgency } = require('../services/operatingProfile');
const { requireTimelineContext, requireTimelineView, timelineContextFromRequest } = require('../services/timelineContext');
const visits = require('../services/bookingVisits');

const log = createLogger('VisitsAPI');

router.use(authenticateToken);
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
router.use((req, res, next) => {
    const context = timelineContextFromRequest(req);
    if (context !== DEFAULT_BUSINESS_CONTEXT || !isAgency(context)) return res.status(404).json({ error: 'Не знайдено.' });
    return requireTimelineContext(req, res, context) ? next() : undefined;
});

const wrap = handler => async (req, res) => {
    try {
        await handler(req, res);
    } catch (error) {
        if (error.publicMessage) return res.status(error.statusCode).json({ error: error.publicMessage, code: error.code });
        log.error('Visits request failed', { code: error?.code, message: error?.message });
        return res.status(500).json({ error: 'Не вдалося. Спробуйте ще раз.' });
    }
};
const withDate = handler => wrap(async (req, res) => {
    const date = String(req.query.date || '');
    return validateDate(date) ? handler(req, res, date) : res.status(400).json({ error: 'Вкажіть дату.' });
});
const contacts = requireAction('bookings.contacts.view');
const timeline = (req, res, next) => (requireTimelineView(req, res, DEFAULT_BUSINESS_CONTEXT) ? next() : undefined);

router.get('/mine', withDate(async (req, res, date) => res.json(await visits.ownRoute(pool, req.user, date))));

router.get('/day', contacts, timeline, withDate(async (req, res, date) => res.json({ lines: await visits.dayVisits(pool, req.user, date) })));

router.get('/booking/:id', contacts, timeline, wrap(async (req, res) => {
    const found = await visits.bookingVisit(pool, req.user, req.params.id);
    return found ? res.json(found) : res.status(404).json({ error: 'Бронювання не знайдено.' });
}));

router.get('/booking/:id/overpaid', requireAction('view_revenue'), timeline, wrap(async (req, res) => {
    res.json({ overpaid: await visits.partyOverpaid(pool, req.params.id) });
}));

router.get('/zones', contacts, wrap(async (req, res) => {
    const zones = await visits.loadZones(pool);
    res.json({ zones: visits.seesFee(req.user) ? zones : zones.map(({ name, minutes }) => ({ name, minutes })) });
}));

// The editor shows the fees, so it takes both rights.
router.put('/zones', requireAction('manage_settings'), requireAction('view_revenue'), wrap(async (req, res) => {
    const zones = await visits.saveZones(pool, req.body?.zones);
    logAdminAction('travel_zones_update', 'settings', {
        username: req.user?.username, target: visits.ZONES_KEY, details: { zones }, ip: req.ip, requestId: req.headers['x-request-id']
    });
    res.json({ zones });
}));

module.exports = router;
