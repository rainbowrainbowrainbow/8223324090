'use strict';

/**
 * Cards of the day in the chat of the managers: the morning summary and the handover of the shift.
 * Every answer is cut for the person who asks. Rules: services/chatCards/daily.js, docs/specs/chat-daily-cards.md.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { requireParkWorkModule } = require('../services/parkWorkModuleAccess');
const daily = require('../services/chatCards/daily');

const log = createLogger('ChatDailyCardsAPI');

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
        log.error('Daily card request failed', { code: error?.code, message: error?.message });
        if (!res.headersSent) res.status(503).json({ error: 'Картка тимчасово недоступна. Спробуйте ще раз.' });
    }
};

router.get('/cards', wrap(async (req, res) => {
    res.json({ cards: await daily.viewCards(pool, req.user, String(req.query.ids || '').split(',')) });
}));

const answer = (res, result, conflict) => {
    const error = {
        400: `Нотатка має бути до ${daily.MAX_NOTE} символів.`, 403: 'Вас тимчасово обмежено в цьому чаті.', 404: 'Картку не знайдено.', 409: conflict
    }[result.status];
    return res.status(result.status).json({ ...(result.card ? { card: result.card } : {}), ...(error ? { error } : {}) });
};
router.post('/cards/:cardId/hand-over', wrap(async (req, res) =>
    answer(res, await daily.handOver(pool, req.user, req.params.cardId, req.body?.note), 'Цю зміну вже передали або почалась наступна.')));
router.post('/cards/:cardId/accept', wrap(async (req, res) =>
    answer(res, await daily.accept(pool, req.user, req.params.cardId), 'Прийняти має інша людина, один раз після передачі.')));

router.get('/channel/:channelId/rules', requireAction('manage_settings'), wrap(async (req, res) => {
    res.json({ rules: await daily.loadRules(pool, req.user, req.params.channelId) });
}));
router.patch('/channel/:channelId/rules/:code', requireAction('manage_settings'), wrap(async (req, res) => {
    const { channelId, code } = req.params;
    if (!await daily.setRule(pool, req.user, code, req.body?.active, channelId)) return res.status(400).json({ error: 'Сюди це не надсилається.' });
    log.info(`Daily card rule ${code}: ${req.body.active ? 'on' : 'off'} for channel ${channelId} by ${req.user.username}`);
    return res.json({ rules: await daily.loadRules(pool, req.user, channelId) });
}));

module.exports = router;
