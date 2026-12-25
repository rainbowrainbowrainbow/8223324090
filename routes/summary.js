/**
 * routes/summary.js — Chat summary & LLM usage API
 */

const express = require('express');
const router = express.Router();
const { createLogger } = require('../utils/logger');
const summaryAgent = require('../services/summary-agent');
const { pool } = require('../db');
const { authenticateToken, requireAction } = require('../middleware/auth');
const { resolveCapability } = require('../services/accountAccessPolicy');
const { requireLegacyBusinessSurface } = require('../services/legacyBusinessSurface');
const { requireParkWorkModule } = require('../services/parkWorkModuleAccess');
const { canReadParkChatChannel, loadReadableParkChatChannelIds } = require('../services/parkChatAccess');

const log = createLogger('SummaryRoute');

const MAX_SUMMARY_HOURS = 168;

function summaryHours(value) {
    const hours = parseInt(value, 10);
    return hours > 0 ? Math.min(hours, MAX_SUMMARY_HOURS) : 24;
}

function boundedInt(value, fallback, max) {
    const number = parseInt(value, 10);
    return number > 0 ? Math.min(number, max) : fallback;
}

// Same chain as routes/chat.js, plus the separate summary permission.
router.use(authenticateToken);
router.use(requireAction('chat.access'));
router.use((req, res, next) => {
    if (resolveCapability(req.user, '/chat', { type: 'page' }).allowed) return next();
    return res.status(403).json({ error: 'Insufficient permissions' });
});
router.use(requireLegacyBusinessSurface('chat'));
router.use(requireParkWorkModule('chat'));
router.use(requireAction('chat.summary.generate'));

// POST /api/summary/channel/:id — summarize a specific channel
router.post('/channel/:id', async (req, res) => {
    try {
        const channelId = parseInt(req.params.id, 10);
        if (isNaN(channelId)) return res.status(400).json({ error: 'Invalid channel ID' });

        if (!await canReadParkChatChannel(pool, req.user, channelId)) {
            return res.status(403).json({ error: 'Not a member' });
        }

        const hours = summaryHours(req.query.hours);
        const userId = req.user?.id || req.user?.userId;

        const result = await summaryAgent.summarizeChannel(channelId, hours, userId);
        res.json(result);
    } catch (err) {
        log.error('Summary channel error', err);
        res.status(500).json({ error: 'Failed to generate summary' });
    }
});

// POST /api/summary/all — summarize the active channels the user is a member of
router.post('/all', async (req, res) => {
    try {
        const hours = summaryHours(req.query.hours);
        const userId = req.user?.id || req.user?.userId;

        const channelIds = await loadReadableParkChatChannelIds(pool, req.user);
        const result = await summaryAgent.summarizeAll(hours, userId, channelIds);
        res.json(result);
    } catch (err) {
        log.error('Summary all error', err);
        res.status(500).json({ error: 'Failed to generate summaries' });
    }
});

// GET /api/summary/history — recent summaries of the user's own channels
router.get('/history', async (req, res) => {
    try {
        const limit = boundedInt(req.query.limit, 20, 100);
        const channelIds = await loadReadableParkChatChannelIds(pool, req.user);
        const summaries = await summaryAgent.getRecentSummaries(limit, channelIds);
        res.json(summaries);
    } catch (err) {
        log.error('Summary history error', err);
        res.status(500).json({ error: 'Failed to fetch summaries' });
    }
});

// GET /api/summary/usage — LLM usage stats
router.get('/usage', async (req, res) => {
    try {
        const days = boundedInt(req.query.days, 30, 365);
        const stats = await summaryAgent.getUsageStats(days);
        res.json(stats);
    } catch (err) {
        log.error('Usage stats error', err);
        res.status(500).json({ error: 'Failed to fetch usage stats' });
    }
});

module.exports = router;
