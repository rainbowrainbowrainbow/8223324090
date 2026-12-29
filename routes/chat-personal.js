'use strict';

/**
 * Cards of the personal «CRM» conversation. Every card belongs to one person and is answered only to that person,
 * computed at that moment. Rules: services/chatCards/personal.js, docs/specs/crm-personal-chat.md.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { requireParkWorkModule } = require('../services/parkWorkModuleAccess');
const personal = require('../services/chatCards/personal');

const log = createLogger('ChatPersonalCardsAPI');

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
        log.error('Personal card request failed', { code: error?.code, message: error?.message });
        if (!res.headersSent) res.status(503).json({ error: 'Повідомлення тимчасово недоступне. Спробуйте ще раз.' });
    }
};

router.get('/cards', wrap(async (req, res) => {
    res.json({ cards: await personal.viewCards(pool, req.user, String(req.query.ids || '').split(',')) });
}));

router.post('/cards/:cardId/acknowledge', wrap(async (req, res) => {
    const result = await personal.acknowledge(pool, req.user, req.params.cardId);
    if (result.status === 404) return res.status(404).json({ error: 'Повідомлення не знайдено.' });
    return res.status(result.status).json({ card: result.card, ...(result.status === 409 ? { error: 'Оголошення вже не діє.' } : {}) });
}));

router.post('/cards/:cardId/answer', wrap(async (req, res) => {
    const result = await personal.answerCard(pool, req.user, req.params.cardId, req.body);
    if (result.status === 404) return res.status(404).json({ error: 'Повідомлення не знайдено.' });
    return res.status(result.status).json({ card: result.card, ...(result.error ? { error: result.error } : {}) });
}));

module.exports = router;
