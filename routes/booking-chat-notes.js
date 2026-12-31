'use strict';

/**
 * «З чату» in a booking. Reading follows the booking, adding also needs the chat: services/bookingChatNotes.js.
 * Only the Park has a chat, so in any other business there is nothing here.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { DEFAULT_BUSINESS_CONTEXT } = require('../services/businessContext');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { requireParkWorkModule } = require('../services/parkWorkModuleAccess');
const { requireTimelineContext, timelineContextFromRequest } = require('../services/timelineContext');
const notes = require('../services/bookingChatNotes');

const log = createLogger('BookingChatNotesAPI');

router.use(authenticateToken);
router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
router.use((req, res, next) => {
    if (timelineContextFromRequest(req) !== DEFAULT_BUSINESS_CONTEXT) return res.status(404).json({ error: 'Не знайдено.' });
    return requireTimelineContext(req, res, DEFAULT_BUSINESS_CONTEXT) ? next() : undefined;
});

// The same doors as the chat itself (routes/chat.js).
const throughChat = [
    requireAction('chat.access'),
    (req, res, next) => (resolveCapability(req.user, '/chat', { type: 'page' }).allowed ? next() : res.status(403).json({ error: 'Insufficient permissions' })),
    requireLegacyBusinessSurface('chat'),
    requireParkWorkModule('chat')
];

const wrap = handler => async (req, res) => {
    try {
        await handler(req, res);
    } catch (error) {
        log.error('Booking chat notes request failed', { code: error?.code, message: error?.message });
        if (!res.headersSent) res.status(503).json({ error: 'Не вдалося. Спробуйте ще раз.' });
    }
};
const answer = (res, { status, ...body }) => res.status(status).json(body);

router.get('/', wrap(async (req, res) => {
    const { booking, customer } = req.query;
    if (!booking === !customer) return res.status(400).json({ error: 'Вкажіть бронювання або клієнта.' });
    if (customer) return res.json({ events: await notes.listCustomerNotes(pool, req.user, customer) });
    const list = await notes.listBookingNotes(pool, req.user, booking);
    return list ? res.json({ notes: list }) : res.status(404).json({ error: 'Бронювання не знайдено.' });
}));

router.get('/photos/:id', wrap(async (req, res) => {
    const photo = await notes.loadPhoto(pool, req.user, req.params.id);
    if (!photo) return res.status(404).json({ error: 'Фото не знайдено.' });
    res.set({ 'Content-Type': photo.content_type, 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' });
    return res.send(photo.data);
}));

router.get('/targets', throughChat, wrap(async (req, res) => {
    const { message, q } = req.query;
    answer(res, await notes.listTargets(pool, req.user, { messageId: message, query: typeof q === 'string' ? q : '' }));
}));

router.post('/', throughChat, wrap(async (req, res) => {
    const result = await notes.addNote(pool, req.user, { messageId: req.body?.messageId, bookingId: req.body?.bookingId });
    if (result.added) log.info(`Chat note ${result.noteId} added to ${result.bookingId} by account ${req.user.id}`);
    answer(res, result);
}));

router.delete('/:id', wrap(async (req, res) => {
    const result = await notes.removeNote(pool, req.user, req.params.id);
    if (result.removed) log.info(`Chat note ${req.params.id} removed by account ${req.user.id}`);
    answer(res, result);
}));

module.exports = router;
