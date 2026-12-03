'use strict';

const {
    DEFAULT_BUSINESS_CONTEXT, resolveBusinessScope, requireBusinessScope, requireWritableBusinessScope
} = require('./businessContext');

function isBookingRuleEvent(eventType) {
    return typeof eventType === 'string' && eventType.startsWith('booking.');
}

function legacyRuleBusinessSql(alias = '') {
    return `COALESCE(${alias ? alias + '.' : ''}business_context, '${DEFAULT_BUSINESS_CONTEXT}')`;
}

function legacyConfigBusinessSql(filterColumn, alias = '') {
    const prefix = alias ? alias + '.' : '';
    return `legacy_automation_rule_business_context(${prefix}business_context, ${prefix}${filterColumn}, ${prefix}actions)`;
}

function selectLegacyRuleScope(req, res) {
    const scope = resolveBusinessScope(req);
    const allowed = req.method === 'GET'
        ? requireBusinessScope(req, res, scope)
        : requireWritableBusinessScope(req, res, scope);
    return allowed ? scope : null;
}

function checkLegacyRuleScope(req, res, next) {
    req.legacyRuleScope = selectLegacyRuleScope(req, res);
    if (req.legacyRuleScope) return next();
}

async function storedBookingRuleContext(query, payload) {
    const id = payload?.booking_id ?? payload?.bookingId;
    if (typeof id !== 'string' && typeof id !== 'number') return null;
    if (payload.booking_id != null && payload.bookingId != null && String(payload.booking_id) !== String(payload.bookingId)) return null;
    const { rows } = await query.query(
        `SELECT ${legacyRuleBusinessSql()} AS business_context FROM bookings WHERE id = $1`, [String(id)]
    );
    return rows[0]?.business_context || null;
}

async function deletedBookingRuleContext(query, payload) {
    const id = payload?.booking_id;
    if (typeof id !== 'string' || !id || (payload.bookingId != null && String(payload.bookingId) !== id)) return null;
    const { rows } = await query.query(
        `SELECT DISTINCT ${legacyRuleBusinessSql()} AS business_context
         FROM history WHERE action = 'permanent_delete' AND data->>'id' = $1 LIMIT 2`, [id]
    );
    return rows.length === 1 ? rows[0].business_context : null;
}

module.exports = {
    isBookingRuleEvent, legacyRuleBusinessSql, legacyConfigBusinessSql, selectLegacyRuleScope, checkLegacyRuleScope, storedBookingRuleContext,
    deletedBookingRuleContext
};
