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

// Records an event can point to by number, and the payload keys that hold the number.
const EVENT_LINKS = Object.freeze([
    ['tasks', ['task_id', 'taskId']],
    ['finance_transactions', ['transactionId']],
    ['event_reviews', ['review_id']],
    ['customers', ['customer_id', 'customerId']]
]);

// One SQL expression per linked record: its business, or NULL when there is no such record.
function eventLinkedBusinessSql(payload) {
    const number = key => `CASE WHEN ${payload}->>'${key}' ~ '^[0-9]{1,9}$' THEN (${payload}->>'${key}')::int END`;
    return [
        `(SELECT ${legacyRuleBusinessSql('linked')} FROM bookings linked
            WHERE linked.id = COALESCE(${payload}->>'booking_id', ${payload}->>'bookingId'))`,
        ...EVENT_LINKS.map(([table, keys]) => `(SELECT ${legacyRuleBusinessSql('linked')} FROM ${table} linked
            WHERE linked.id = COALESCE(${keys.map(number).join(', ')}))`)
    ];
}

// The business of an event: of the record it points to, else what the server wrote into the event.
// NULL means unknown: certificates and support tickets, for example, have no business of their own.
function eventBusinessSql(payload) {
    return `COALESCE(${eventLinkedBusinessSql(payload).join(', ')},
        NULLIF(${payload}->>'business_context', ''), NULLIF(${payload}->>'businessContext', ''))`;
}

// Whether every existing record the event points to belongs to the given business.
async function eventLinksBelongTo(query, payload, context) {
    const { rows } = await query.query(
        `SELECT ARRAY[${eventLinkedBusinessSql('event.payload').join(', ')}]::text[] AS linked
         FROM (SELECT $1::jsonb AS payload) event`, [JSON.stringify(payload)]
    );
    return rows[0].linked.every(value => value === null || value === context);
}

module.exports = {
    eventBusinessSql, eventLinksBelongTo,
    isBookingRuleEvent, legacyRuleBusinessSql, legacyConfigBusinessSql, selectLegacyRuleScope, checkLegacyRuleScope, storedBookingRuleContext,
    deletedBookingRuleContext
};
