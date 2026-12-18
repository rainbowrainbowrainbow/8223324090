'use strict';

// Personal notification-sound preferences («Звуки та сповіщення»).
// Authentication only (like /api/tasks/preferences): a user reads and writes
// their own row, never anyone else's, so no role or capability is involved.
const express = require('express');
const { pool } = require('../db');
const { createLogger } = require('../utils/logger');
const { SoundPolicy } = require('../js/sound-engine');

const router = express.Router();
const log = createLogger('sound-settings');
const MAX_BODY_BYTES = 20000;

function userIdOf(req) {
    const id = Number(req.user?.id ?? req.user?.userId);
    return Number.isInteger(id) && id > 0 ? id : null;
}

// GET /api/sound-settings — { settings: null } means "never chose": the client applies its defaults.
router.get('/', async (req, res) => {
    try {
        const userId = userIdOf(req);
        if (!userId) return res.status(401).json({ success: false, error: 'Unauthenticated' });
        const result = await pool.query('SELECT settings, updated_at FROM user_sound_settings WHERE user_id = $1', [userId]);
        if (!result.rowCount) return res.json({ success: true, userId, settings: null });
        res.json({
            success: true,
            userId,
            settings: SoundPolicy.normalizePrefs(result.rows[0].settings),
            updatedAt: result.rows[0].updated_at
        });
    } catch (err) {
        log.error('Sound settings lookup error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

// PUT /api/sound-settings — replaces the caller's settings with a validated copy.
router.put('/', async (req, res) => {
    try {
        const userId = userIdOf(req);
        if (!userId) return res.status(401).json({ success: false, error: 'Unauthenticated' });
        const raw = req.body && req.body.settings;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return res.status(400).json({ success: false, error: 'settings object required' });
        }
        if (Buffer.byteLength(JSON.stringify(raw)) > MAX_BODY_BYTES) {
            return res.status(413).json({ success: false, error: 'settings too large' });
        }
        const settings = SoundPolicy.normalizePrefs(raw);
        await pool.query(
            `INSERT INTO user_sound_settings (user_id, settings, updated_at)
             VALUES ($1, $2::jsonb, NOW())
             ON CONFLICT (user_id) DO UPDATE SET settings = EXCLUDED.settings, updated_at = NOW()`,
            [userId, JSON.stringify(settings)]
        );
        res.json({ success: true, settings });
    } catch (err) {
        log.error('Sound settings save error', err);
        res.status(500).json({ success: false, error: 'Internal server error' });
    }
});

module.exports = router;
