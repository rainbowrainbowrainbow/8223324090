/**
 * routes/presence.js — CRM presence beacon (dashboard D-02 = B).
 * POST /api/presence/ping records one real user interaction. Polling never calls it.
 */
const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticateToken } = require('../middleware/auth');
const { createLogger } = require('../utils/logger');
const presence = require('../services/presence');

const log = createLogger('Presence');

router.use(authenticateToken);

router.post('/ping', (req, res) => {
    const result = presence.recordInteraction(req.user?.id, {
        businessContext: req.user?.activeBusinessMembership?.businessContext || null
    });
    if (!result.accepted) {
        return res.status(400).json({ success: false, error: 'Unknown user', code: 'PRESENCE_USER_INVALID' });
    }
    if (result.persist) {
        // Fire-and-forget: the "last seen" history must not slow the beacon down.
        presence.persistLastSeen(pool, req.user.id).catch(err => {
            log.warn('Presence last_seen_at write failed', { code: err.code || 'presence_write_failed' });
        });
    }
    res.set('Cache-Control', 'no-store');
    return res.json({
        success: true,
        nextPingAfterMs: presence.CLIENT_PING_INTERVAL_MS,
        onlineWindowMs: presence.ONLINE_WINDOW_MS
    });
});

module.exports = router;
