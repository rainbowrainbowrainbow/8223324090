'use strict';

/**
 * routes/roadmap.js — the internal product roadmap, opened from the profile menu.
 * Who may read or replace it is decided by config/permissionRegistry.js.
 */
const router = require('express').Router();
const { pool } = require('../db');
const { authenticateToken, canUseAction, requireAction } = require('../middleware/auth');
const { logAdminAction } = require('../services/adminAudit');
const roadmap = require('../services/productRoadmap');
const { createLogger } = require('../utils/logger');

const log = createLogger('Roadmap');

router.use(authenticateToken);
router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
});

function handle(work, action = null) {
    return async (req, res) => {
        try {
            const stored = await work(req);
            if (action) {
                logAdminAction(action, 'settings', {
                    username: req.user.username, target: roadmap.KEY,
                    details: { updated: stored.current.updated, sections: stored.current.sections.length },
                    ip: req.ip, requestId: req.headers['x-request-id']
                });
            }
            res.json({
                success: true,
                statuses: roadmap.STATUSES,
                roadmap: stored.current,
                hasPrevious: Boolean(stored.previous),
                canManage: canUseAction(req.user, 'roadmap.manage')
            });
        } catch (error) {
            if (error instanceof roadmap.RoadmapError) {
                return res.status(error.statusCode).json({ success: false, error: error.message });
            }
            log.error('Roadmap request failed', { code: error.code || 'unknown', message: error.message });
            res.status(500).json({ success: false, error: 'Не вдалося виконати запит. Спробуйте ще раз.' });
        }
    };
}

router.get('/', requireAction('roadmap.view'), handle(() => roadmap.load(pool)));
router.put('/', requireAction('roadmap.manage'), handle(req => roadmap.save(pool, req.body), 'roadmap_update'));
router.post('/restore', requireAction('roadmap.manage'), handle(() => roadmap.restorePrevious(pool), 'roadmap_restore'));

module.exports = router;
