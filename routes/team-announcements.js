/**
 * routes/team-announcements.js — internal team announcements (dashboard П-5 = C, D-06).
 *
 * GET  /api/team-announcements            live posts for my roles in the active business
 *                                         (?manage=1 for publishers: every non-archived post)
 * POST /api/team-announcements            publish (team.announcements.publish, one writable business)
 * POST /api/team-announcements/:id/archive archive (team.announcements.publish, same business)
 * POST /api/team-announcements/:id/send    personal delivery of an older post, once (same right)
 * POST /api/team-announcements/:id/remind  one more message to those who have not pressed «Ознайомився» (same right)
 */
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticateToken, canUseAction, requireAction } = require('../middleware/auth');
const { resolveBusinessScope, requireBusinessScope, requireWritableBusinessScope } = require('../services/businessContext');
const { createLogger } = require('../utils/logger');
const teamAnnouncements = require('../services/teamAnnouncements');

const log = createLogger('TeamAnnouncements');
const { PUBLISH_ACTION } = teamAnnouncements;

router.use(authenticateToken);

function sendError(res, err, fallbackMessage) {
    if (err instanceof teamAnnouncements.TeamAnnouncementError) {
        return res.status(err.status).json({ success: false, error: err.message, code: err.code, details: err.details || undefined });
    }
    log.error(fallbackMessage, { code: err?.code || 'team_announcements_failed', message: err?.message });
    return res.status(500).json({ success: false, error: fallbackMessage, code: 'TEAM_ANNOUNCEMENTS_FAILED' });
}

// Cards are made at once so the author sees how many people get the post; the messages leave in the background and
// the minute job sends whatever a restart has interrupted.
async function deliverNow() {
    const personal = require('../services/chatCards/personal');
    try {
        await personal.collectCards(pool, 'announcement');
        personal.deliverWaiting(pool).catch(err => log.warn(`Announcements will be sent by the minute job: ${err.message}`));
    } catch (err) {
        log.warn(`Announcements will be sent by the minute job: ${err.message}`);
    }
}

router.get('/', async (req, res) => {
    const businessScope = resolveBusinessScope(req);
    if (!requireBusinessScope(req, res, businessScope)) return;
    const canPublish = canUseAction(req.user, PUBLISH_ACTION);
    const manage = canPublish && ['1', 'true'].includes(String(req.query.manage || ''));
    try {
        const result = await teamAnnouncements.listAnnouncements(pool, {
            user: req.user,
            businessScope,
            manage,
            limit: req.query.limit || teamAnnouncements.LIST_LIMIT_MAX
        });
        res.set('Cache-Control', 'no-store');
        return res.json({
            success: true,
            ...result,
            items: manage ? await teamAnnouncements.withPersonalProgress(pool, result.items) : result.items,
            canPublish,
            manage,
            audienceOptions: canPublish ? teamAnnouncements.audienceOptions() : [],
            limits: { titleMax: teamAnnouncements.TITLE_MAX, bodyMax: teamAnnouncements.BODY_MAX }
        });
    } catch (err) {
        return sendError(res, err, 'Не вдалося завантажити оголошення');
    }
});

router.post('/', requireAction('team.announcements.publish'), async (req, res) => {
    const businessScope = resolveBusinessScope(req);
    if (!requireWritableBusinessScope(req, res, businessScope)) return;
    try {
        const { announcement, repeated } = await teamAnnouncements.createAnnouncement(pool, {
            businessContext: businessScope.activeContext,
            input: req.body || {},
            actorId: req.user.id
        });
        log.info(repeated ? 'Team announcement sent again by its author, nothing new' : 'Team announcement published', { id: announcement.id, businessContext: announcement.businessContext });
        await deliverNow();
        return res.status(repeated ? 200 : 201).json({ success: true, announcement });
    } catch (err) {
        return sendError(res, err, 'Не вдалося опублікувати оголошення');
    }
});

router.post('/:id/archive', requireAction('team.announcements.publish'), async (req, res) => {
    const businessScope = resolveBusinessScope(req);
    if (!requireWritableBusinessScope(req, res, businessScope)) return;
    try {
        const announcement = await teamAnnouncements.archiveAnnouncement(pool, {
            id: req.params.id,
            businessScope,
            actorId: req.user.id
        });
        log.info('Team announcement archived', { id: announcement.id, businessContext: announcement.businessContext });
        require('../services/chatCards/personal').announceSubject(pool, 'announcement', announcement.id)
            .catch(err => log.warn(`Open pages were not told about an archived announcement: ${err.message}`));
        return res.json({ success: true, announcement });
    } catch (err) {
        return sendError(res, err, 'Не вдалося архівувати оголошення');
    }
});

// Actions on one post: the same right and one writable business as publishing.
const manageAction = (handler, fallbackMessage) => async (req, res) => {
    const businessScope = resolveBusinessScope(req);
    if (!requireWritableBusinessScope(req, res, businessScope)) return undefined;
    try {
        return res.json({ success: true, ...await handler(req, businessScope) });
    } catch (err) {
        return sendError(res, err, fallbackMessage);
    }
};

router.post('/:id/send', requireAction('team.announcements.publish'), manageAction(async (req, businessScope) => {
    const id = await teamAnnouncements.requestPersonalDelivery(pool, { id: req.params.id, businessScope });
    log.info('Team announcement sent to each person', { id });
    await deliverNow();
    return { id };
}, 'Не вдалося надіслати оголошення'));

router.post('/:id/remind', requireAction('team.announcements.publish'), manageAction(async (req, businessScope) => {
    const reminded = await teamAnnouncements.remindAnnouncement(pool, { id: req.params.id, businessScope });
    log.info('Team announcement reminded', { id: req.params.id, reminded });
    return { reminded };
}, 'Не вдалося нагадати'));

module.exports = router;
