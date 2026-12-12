'use strict';

const router = require('express').Router();
const { pool } = require('../db');
const { authenticateToken, canUseAction } = require('../middleware/auth');
const { createLogger } = require('../utils/logger');
const { logAdminAction } = require('../services/adminAudit');
const {
    timelineContextFromRequest,
    requireTimelineView,
    requireTimelineAction,
    canUseTimelineAction
} = require('../services/timelineContext');
const {
    normalizeResourceType,
    listTimelineResources,
    findTimelineResource,
    upsertTimelineResource,
    deleteTimelineResource,
    countFutureActiveBookingsForTimelineResource,
    timelineResourceAvailability
} = require('../services/timelineResources');
const { validateDate, validateTime } = require('../services/booking');
const { listPromotions, savePromotion } = require('../services/timelinePromotions');
const { businessScopeWriteGuard } = require('../middleware/businessScopeGuard');
const { filterGameZoneResources, loadGameZoneAccess } = require('../services/gameZoneAccess');

const log = createLogger('TimelineResources');

// AC-22: the timeline "+" (add a resource line) uses timeline.resources.manage, the
// same right that shows the button. Holders of the timeline 'settings' action keep
// full upsert; everyone else may only add a new resource, not overwrite one.
async function authorizeTimelineResourceCreate(req, res, context) {
    if (canUseTimelineAction(req.user, context, 'settings')) return true;
    if (!requireTimelineView(req, res, context)) return false;
    if (!canUseTimelineAction(req.user, context, 'create')
        || !canUseAction(req.user, 'timeline.resources.manage')) {
        res.status(403).json({ success: false, error: 'Timeline action is not available for this user' });
        return false;
    }
    const body = req.body || {};
    const requestedId = body.resourceId || body.resource_id || body.id;
    if (requestedId && await findTimelineResource(pool, context, String(requestedId), { includeInactive: true })) {
        res.status(403).json({ success: false, error: 'Only timeline settings can change an existing resource' });
        return false;
    }
    return true;
}

router.use(authenticateToken);
router.use(loadGameZoneAccess);

router.get('/promotions', async (req, res) => {
    const context = timelineContextFromRequest(req);
    if (!requireTimelineView(req, res, context)) return;
    try {
        const promotions = await listPromotions(pool, context, req.query.from, req.query.to);
        res.json({ context, promotions });
    } catch (error) {
        if (!error.statusCode) log.error('List promotions error', error);
        res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Не вдалося завантажити акції' });
    }
});

async function handlePromotionWrite(req, res) {
    const context = timelineContextFromRequest(req);
    if (!requireTimelineAction(req, res, context, 'settings')) return;
    try {
        const item = await savePromotion(pool, context, req.params.id, req.body || {}, req.user.username);
        res.status(req.params.id ? 200 : 201).json({ success: true, item });
    } catch (error) {
        if (!error.statusCode) log.error('Save promotion error', error);
        res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Не вдалося зберегти акцію' });
    }
}

router.post('/promotions', businessScopeWriteGuard, handlePromotionWrite);
router.patch('/promotions/:id', businessScopeWriteGuard, handlePromotionWrite);

router.get('/resources', async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        if (!requireTimelineView(req, res, context)) return;
        const type = req.query.type ? normalizeResourceType(req.query.type) : null;
        const includeInactive = req.query.includeInactive === 'true' || req.query.include_inactive === 'true';
        const resources = await listTimelineResources(pool, {
            context,
            type,
            includeInactive
        });
        res.json({ context, type, resources: filterGameZoneResources(req.user, context, resources) });
    } catch (err) {
        log.error('GET /timeline/resources error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/resources', async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        if (!await authorizeTimelineResourceCreate(req, res, context)) return;
        const resource = await upsertTimelineResource(pool, context, req.body || {});
        logAdminAction('timeline_resource_upsert', 'timeline_resources', {
            username: req.user?.username,
            target: resource.resourceId,
            details: { context, type: resource.type, name: resource.name },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.status(201).json({ success: true, context, resource });
    } catch (err) {
        log.error('POST /timeline/resources error', err);
        res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal server error' });
    }
});

router.put('/resources/:resourceId', async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        if (!requireTimelineAction(req, res, context, 'settings')) return;
        const resource = await upsertTimelineResource(pool, context, {
            ...(req.body || {}),
            resourceId: req.params.resourceId
        });
        logAdminAction('timeline_resource_update', 'timeline_resources', {
            username: req.user?.username,
            target: resource.resourceId,
            details: { context, type: resource.type, name: resource.name, isActive: resource.isActive },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json({ success: true, context, resource });
    } catch (err) {
        log.error('PUT /timeline/resources/:resourceId error', err);
        res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Internal server error' });
    }
});

router.delete('/resources/:resourceId', async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        if (!requireTimelineAction(req, res, context, 'settings')) return;
        const current = await findTimelineResource(pool, context, req.params.resourceId, {
            includeInactive: true
        });
        if (!current) return res.status(404).json({ error: 'Resource not found' });
        const confirmFutureBookings = req.query.confirmFutureBookings === 'true'
            || req.query.confirm_future_bookings === 'true';
        const futureBookingCount = current.type === 'room'
            ? await countFutureActiveBookingsForTimelineResource(pool, context, current)
            : 0;
        if (futureBookingCount > 0 && !confirmFutureBookings) {
            return res.status(409).json({
                error: 'Resource has future active bookings',
                code: 'RESOURCE_HAS_FUTURE_BOOKINGS',
                futureBookingCount,
                resourceId: current.resourceId,
                resourceName: current.name
            });
        }
        const resource = await deleteTimelineResource(pool, context, req.params.resourceId);
        logAdminAction('timeline_resource_disable', 'timeline_resources', {
            username: req.user?.username,
            target: resource.resourceId,
            details: { context, type: resource.type, name: resource.name, futureBookingCount },
            ip: req.ip,
            requestId: req.headers['x-request-id']
        });
        res.json({ success: true, context, resource });
    } catch (err) {
        log.error('DELETE /timeline/resources/:resourceId error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/resources/availability', async (req, res) => {
    try {
        const context = timelineContextFromRequest(req);
        if (!requireTimelineView(req, res, context)) return;
        const { date, time } = req.query;
        if (!validateDate(String(date || ''))) return res.status(400).json({ error: 'Invalid date' });
        if (!validateTime(String(time || ''))) return res.status(400).json({ error: 'Invalid time' });
        const payload = await timelineResourceAvailability(pool, {
            actor: req.user,
            context,
            type: req.query.type || 'cabinet',
            date,
            time,
            duration: req.query.duration || 60,
            capacity: req.query.capacity || req.query.attendees || req.query.kidsCount
        });
        res.json(payload);
    } catch (err) {
        log.error('GET /timeline/resources/availability error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;
