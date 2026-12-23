'use strict';

/**
 * routes/sidebar-favorites.js — menu favorites, the same on every device of one person.
 * Every request works only with the signed-in person's own list.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { authenticateToken } = require('../middleware/auth');
const { businessContextFromRequest, requireBusinessContext } = require('../services/businessContext');
const favorites = require('../services/sidebarFavorites');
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
            return res.json({ success: true, businessContext, favorites: result });
        } catch (error) {
            if (error.statusCode === 400) {
                return res.status(400).json({ success: false, code: error.code, error: error.message });
            }
            log.error('Sidebar favorites request failed', { code: error.code || 'unknown', message: error.message });
            return res.status(500).json({ success: false, error: 'Не вдалося зберегти обране.' });
        }
    };
}

// favorites = null: nothing stored yet, the browser shows its own or the default list.
router.get('/', handle((req, userId, businessContext) =>
    favorites.getFavorites(pool, userId, businessContext)));

router.put('/', handle((req, userId, businessContext) =>
    favorites.saveFavorites(pool, userId, businessContext, req.body)));

module.exports = router;
