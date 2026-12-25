'use strict';

/**
 * routes/sidebar-favorites.js — menu favorites and counters, the same on every device of one person.
 * Every request works only with the signed-in person's own choice.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { authenticateToken } = require('../middleware/auth');
const { businessContextFromRequest, requireBusinessContext } = require('../services/businessContext');
const favorites = require('../services/sidebarFavorites');
const tiles = require('../services/sidebarTiles');
const { getPosition } = require('../services/sidebarPosition');
const { createLogger } = require('../utils/logger');

const log = createLogger('SidebarFavorites');

router.use(authenticateToken);

function handle(work) {
    return async (req, res) => {
        const userId = Number(req.user?.id);
        if (!Number.isInteger(userId) || userId <= 0) {
            return res.status(401).json({ success: false, error: 'Потрібна авторизація.' });
        }
        const businessContext = businessContextFromRequest(req);
        if (!requireBusinessContext(req, res, businessContext)) return undefined;
        try {
            const result = await work(req, userId, businessContext);
            res.set('Cache-Control', 'no-store');
            return res.json({ success: true, businessContext, ...result });
        } catch (error) {
            if (error.statusCode === 400) {
                return res.status(400).json({ success: false, code: error.code, error: error.message });
            }
            log.error('Sidebar favorites request failed', { code: error.code || 'unknown', message: error.message });
            return res.status(500).json({ success: false, error: 'Не вдалося зберегти налаштування меню.' });
        }
    };
}

// favorites = null: nothing stored yet, the browser shows its own or the default list.
router.get('/', handle(async (req, userId, businessContext) => {
    const [own, shown, position] = await Promise.all([
        favorites.getFavorites(pool, userId, businessContext),
        tiles.getTiles(pool, userId),
        // The caption under the name must never take the menu itself away.
        getPosition(pool, userId).catch(error => {
            log.error('Sidebar position request failed', { code: error.code || 'unknown', message: error.message });
            return undefined;
        })
    ]);
    return { favorites: own, tiles: shown, position };
}));

router.put('/', handle(async (req, userId, businessContext) => ({
    favorites: await favorites.saveFavorites(pool, userId, businessContext, req.body)
})));

router.put('/tiles', handle(async (req, userId) => ({
    tiles: await tiles.saveTiles(pool, userId, req.body?.tiles)
})));

module.exports = router;
