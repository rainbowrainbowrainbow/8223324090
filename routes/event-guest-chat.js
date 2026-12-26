'use strict';

/**
 * Manager side of the event guest chat: links, confirmations and the conversation.
 *
 * Every route needs chat.channels.manage and access to that very event chat. Having created
 * the channel is not enough: event chats are created automatically on behalf of any employee.
 */

const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { createWriteRateLimiter } = require('../middleware/rateLimit');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { requireParkWorkModule } = require('../services/parkWorkModuleAccess');
const { loadGameZoneAccess } = require('../services/gameZoneAccess');
const { positiveId, canReadParkChatChannel } = require('../services/parkChatAccess');
const guests = require('../services/eventGuestChat');
const stream = require('../services/eventGuestStream');

const log = createLogger('EventGuestChatAPI');
const inviteLimiter = createWriteRateLimiter('event-guest-invite', { windowMs: 900_000, max: 60, methods: ['POST'] });

router.use(authenticateToken);
router.use(requireAction('chat.access'));
router.use((req, res, next) => {
    if (resolveCapability(req.user, '/chat', { type: 'page' }).allowed) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
});
router.use(requireLegacyBusinessSurface('chat'));
router.use(requireParkWorkModule('chat'));
router.use(loadGameZoneAccess);
router.use(requireAction('chat.channels.manage'));
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const wrap = handler => async (req, res, next) => {
    try {
        await handler(req, res, next);
    } catch (err) {
        log.error('Event guest chat request failed', { code: err?.code, message: err?.message });
        if (!res.headersSent) res.status(503).json({ error: 'Гостьовий чат тимчасово недоступний. Спробуйте ще раз.', code: 'event_guest_chat_unavailable' });
    }
};

const notFound = res => res.status(404).json({ error: 'Чат події не знайдено.', code: 'event_chat_not_found' });
const inviteGone = res => res.status(409).json({ error: 'Запрошення вже змінилось або завершилось. Оновіть список.', code: 'guest_invite_changed' });

router.use('/:channelId', wrap(async (req, res, next) => {
    const id = positiveId(req.params.channelId);
    if (!id || !await canReadParkChatChannel(pool, req.user, id) || !await guests.isEventChannel(pool, id)) return notFound(res);
    req.eventChannelId = Number(id);
    return next();
}));

const inviteParams = req => ({ channelId: req.eventChannelId, inviteId: positiveId(req.params.inviteId), userId: req.user.id });

router.get('/:channelId/invites', wrap(async (req, res) => {
    res.json({ terms: guests.TERM_DAYS, invites: await guests.listInvites(pool, req.eventChannelId) });
}));

// The raw link token leaves the server only here, once.
router.post('/:channelId/invites', inviteLimiter, wrap(async (req, res) => {
    const result = await guests.createInvite(pool, { channelId: req.eventChannelId, termDays: req.body?.termDays, userId: req.user.id });
    if (result.error === 'invalid_term') return res.status(400).json({ error: 'Оберіть термін: 1, 7 або 30 днів.', code: 'invalid_term' });
    if (result.error === 'too_many_invites') {
        return res.status(409).json({ error: `Уже є ${guests.MAX_OPEN_INVITES} чинних запрошень. Спершу скасуйте зайві.`, code: 'too_many_invites' });
    }
    if (result.error) return notFound(res);
    return res.status(201).json(result);
}));

router.post('/:channelId/invites/:inviteId/confirm', wrap(async (req, res) => {
    const params = inviteParams(req);
    const invite = params.inviteId && await guests.confirmInvite(pool, params);
    if (!invite) return inviteGone(res);
    stream.notifyConfirmed(invite.id);
    return res.json({ invite });
}));

router.post('/:channelId/invites/:inviteId/revoke', wrap(async (req, res) => {
    const params = inviteParams(req);
    const invite = params.inviteId && await guests.revokeInvite(pool, params);
    if (!invite) return inviteGone(res);
    stream.closeInvite(invite.id);
    return res.json({ invite });
}));

router.get('/:channelId/messages', wrap(async (req, res) => {
    const after = String(req.query.after || '0');
    if (!/^[0-9]{1,18}$/.test(after)) return res.status(400).json({ error: 'Неправильний запит.', code: 'invalid_after' });
    const rows = await guests.readMessages(pool, req.eventChannelId, { afterId: after === '0' ? 0 : after });
    res.json({ messages: rows.map(row => guests.mapStaffMessage(row, req.user.id)) });
}));

router.post('/:channelId/messages', wrap(async (req, res) => {
    const text = guests.cleanText(req.body?.text);
    if (!text) return res.status(400).json({ error: `Напишіть повідомлення до ${guests.MAX_TEXT_LENGTH} символів.`, code: 'guest_text_invalid' });
    const row = await guests.addStaffMessage(pool, { channelId: req.eventChannelId, userId: req.user.id, text });
    if (!row) return notFound(res);
    void stream.publishMessage(row);
    return res.status(201).json({ message: guests.mapStaffMessage(row, req.user.id) });
}));

module.exports = router;
