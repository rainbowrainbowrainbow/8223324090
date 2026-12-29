'use strict';

/**
 * Event cards of the chat, cut for the person who asks. Every answer is computed from the booking at that moment.
 * Rules: services/chatCards/access.js, docs/specs/chat-booking-card.md.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { requireParkWorkModule } = require('../services/parkWorkModuleAccess');
const cards = require('../services/chatCards/cards');
const { loadRecordBooking, viewRecords } = require('../services/chatCards/records');
const { markCleaned } = require('../services/chatCards/cleaning');
const { listFeedback, saveFeedback } = require('../services/chatCards/eventFeedback');
const { finishRequest, releaseRequest, takeRequest } = require('../services/chatCards/requests');
const { setServingReady } = require('../services/chatCards/kitchenReady');

const log = createLogger('ChatEventCardsAPI');

router.use(authenticateToken);
router.use(requireAction('chat.access'));
router.use((req, res, next) => {
    if (resolveCapability(req.user, '/chat', { type: 'page' }).allowed) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
});
router.use(requireLegacyBusinessSurface('chat'));
router.use(requireParkWorkModule('chat'));
router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

const wrap = handler => async (req, res) => {
    try {
        await handler(req, res);
    } catch (error) {
        log.error('Event card request failed', { code: error?.code, message: error?.message });
        if (!res.headersSent) res.status(503).json({ error: 'Картка тимчасово недоступна. Спробуйте ще раз.' });
    }
};
const notFound = res => res.status(404).json({ error: 'Картку не знайдено.' });

router.get('/', wrap(async (req, res) => {
    res.json({ cards: await cards.viewCards(pool, req.user, String(req.query.ids || '').split(',')) });
}));

router.get('/channel/:channelId', wrap(async (req, res) => {
    res.json({ event: await cards.viewChannelEvent(pool, req.user, req.params.channelId) });
}));

router.get('/rules', requireAction('manage_settings'), wrap(async (_req, res) => {
    res.json({ rules: await cards.loadCardRules(pool) });
}));

router.patch('/rules/:code', requireAction('manage_settings'), wrap(async (req, res) => {
    if (!await cards.backlogConfirmed(pool, req.params.code, req.body?.active, req.body?.backlog)) {
        return res.status(409).json({ error: 'Кількість старих чатів змінилась. Перевірте число ще раз.', rules: await cards.loadCardRules(pool) });
    }
    if (!await cards.setCardRule(pool, req.params.code, req.body?.active)) return res.status(400).json({ error: 'Невідоме налаштування.' });
    log.info(`Event card rule ${req.params.code}: ${req.body.active ? 'on' : 'off'} by ${req.user.username}`);
    return res.json({ rules: await cards.loadCardRules(pool) });
}));

// Cards of records: shared bookings, customers and products, and the rooms to clean. The number is that of the message.
router.get('/records', wrap(async (req, res) => {
    res.json({ cards: await viewRecords(pool, req.user, String(req.query.messages || '').split(',')) });
}));

router.get('/records/:messageId/event', wrap(async (req, res) => {
    const booking = await loadRecordBooking(pool, req.user, req.params.messageId);
    return booking ? res.json({ event: await cards.eventView(pool, req.user, booking) }) : notFound(res);
}));

router.post('/records/:messageId/cleaned', wrap(async (req, res) => {
    const result = await markCleaned(pool, req.user, req.params.messageId);
    if (result.status === 404) return notFound(res);
    return res.status(result.status).json({ card: result.card, ...(result.status === 409 ? { error: 'Не вдалося закрити задачу. Спробуйте ще раз.' } : {}) });
}));

// «Прохання»: the first press creates the task, «Готово» closes it, «Не зможу» gives the request back.
for (const [action, change] of [['take', takeRequest], ['done', finishRequest], ['release', releaseRequest]]) {
    router.post('/records/:messageId/' + action, wrap(async (req, res) => {
        const result = await change(pool, req.user, req.params.messageId);
        if (result.status === 404) return notFound(res);
        return res.status(result.status).json({ card: result.card, ...(result.error ? { error: result.error } : {}) });
    }));
}

router.post('/records/:messageId/feedback', wrap(async (req, res) => {
    const result = await saveFeedback(pool, req.user, req.params.messageId, req.body);
    if (result.status === 404) return notFound(res);
    return res.status(result.status).json({ ...(result.card ? { card: result.card } : {}), ...(result.error ? { error: result.error } : {}) });
}));

// Answers of the team on the page of a booking or a customer. Without the right the list is empty.
router.get('/feedback', wrap(async (req, res) => {
    const { booking, customer } = req.query;
    const customerId = /^\d{1,9}$/.test(customer) ? Number(customer) : null;
    const bookingId = typeof booking === 'string' && booking && booking.length <= 50 ? booking : null;
    if (!customerId === !bookingId) return res.status(400).json({ error: 'Вкажіть бронювання або клієнта.' });
    return res.json({ events: await listFeedback(pool, req.user, { bookingId, customerId }) });
}));

router.get('/:cardId/event', wrap(async (req, res) => {
    const booking = await cards.loadCardBooking(pool, req.user, req.params.cardId);
    return booking ? res.json({ event: await cards.eventView(pool, req.user, booking) }) : notFound(res);
}));

router.post('/:cardId/seen', wrap(async (req, res) => {
    const result = await cards.markSeen(pool, req.user, req.params.cardId, req.body?.revision);
    if (result.status === 404) return notFound(res);
    return res.status(result.status).json({ card: result.card,
        ...(result.status === 409 ? { error: 'Свято змінилось ще раз. Подивіться нову зміну.' } : {}) });
}));

// «Готово» pressed in the sheet: opened from a card or from the header of the event chat.
const markReady = loadBooking => wrap(async (req, res) => {
    const booking = await loadBooking(req);
    if (!booking) return notFound(res);
    const { key, ready } = req.body || {};
    const result = await setServingReady(pool, { user: req.user, bookings: booking.status === 'confirmed' ? [booking] : [], key, ready });
    return res.status(result.status).json(result.error ? { error: result.error } : { ready: result.ready });
});
router.put('/:cardId/ready', markReady(req => cards.loadCardBooking(pool, req.user, req.params.cardId)));
router.put('/records/:messageId/ready', markReady(req => loadRecordBooking(pool, req.user, req.params.messageId)));
router.put('/channel/:channelId/ready', markReady(req => cards.loadChannelBooking(pool, req.user, req.params.channelId)));

module.exports = router;
