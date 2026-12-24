'use strict';

// Ready analytics answers, kept for a few minutes by routes/analytics.js.
const analyticsCache = new Map();

/**
 * Middleware for routers that record money: after a successful write the saved analytics
 * answers are dropped, so the finance overview shows the new payment at once.
 */
function refreshAnalyticsAfterWrite(req, res, next) {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        res.on('finish', () => { if (res.statusCode < 400) analyticsCache.clear(); });
    }
    next();
}

module.exports = { analyticsCache, refreshAnalyticsAfterWrite };
