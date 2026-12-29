/**
 * routes/event-queue.js — Event Queue + Rule Engine API (v19.1)
 */
const router = require('express').Router();
const { pool } = require('../db');
const { publish: publishEvent, processEventRules, retryFailedEvent } = require('../services/eventBus');
const { withLegacyBookingRuleWrite } = require('../services/bookingTaskRuleStore');
const {
    isBookingRuleEvent, legacyRuleBusinessSql, legacyConfigBusinessSql, selectLegacyRuleScope, checkLegacyRuleScope, storedBookingRuleContext,
    eventBusinessSql, eventLinksBelongTo
} = require('../services/legacyBookingRuleScope');
const { createLogger } = require('../utils/logger');
const { isDeepStrictEqual } = require('node:util');
const { authenticateToken, canUseAction, requireAction } = require('../middleware/auth');
const {
    installRevenueResponseShaper,
    isFinancialFieldKey,
    redactRevenueFields
} = require('../services/revenueAccessPolicy');

const { SERVER_ONLY_EVENTS } = require('../services/chatCards/cards');

const { includesParkRecords } = require('../middleware/businessScopeGuard');
const { DEFAULT_BUSINESS_CONTEXT, canAccessBusinessContext } = require('../services/businessContext');
const { getConfiguredChatId } = require('../services/telegram');

const log = createLogger('EventQueue');
const requireSettingsManagement = requireAction('manage_settings');
const visibleRuleSql = (parameter = '$1') => `${legacyConfigBusinessSql('conditions')} = ANY(${parameter}::text[])`;
const executionScopeJoin = `
    LEFT JOIN rule_definitions rule ON rule.id = rel.rule_id
    LEFT JOIN event_queue event ON rel.business_context IS NULL AND event.id = rel.event_id
    LEFT JOIN bookings booking ON booking.id = COALESCE(event.payload->>'booking_id', event.payload->>'bookingId')`;
// An event is visible in its own business. One whose business is unknown is only for the platform owner.
const visiblePayloadSql = (req, payload, parameter = '$1') =>
    `COALESCE(${eventBusinessSql(payload)} = ANY(${parameter}::text[]), ${canUseAction(req.user, 'events.unscoped.view') ? 'TRUE' : 'FALSE'})`;
const visibleEventSql = (req, table, parameter) => visiblePayloadSql(req, `${table}.payload`, parameter);
// A failed event moves to the dead letters; its log rows stay with the same readers.
const executionPayload = `COALESCE(event.payload, (SELECT dead.payload FROM event_dead_letter dead
    WHERE dead.original_event_id = rel.event_id LIMIT 1))`;
const visibleExecutionSql = req => `(
    COALESCE(rel.trigger_event, rule.trigger_event, event.event_type, '') NOT LIKE 'booking.%'
        AND ${visiblePayloadSql(req, executionPayload)}
    OR rel.business_context = ANY($1::text[])
    OR (rel.business_context IS NULL AND booking.id IS NOT NULL AND rule.id IS NOT NULL
        AND COALESCE(event.payload->>'bookingId', booking.id) = booking.id
        AND ${legacyRuleBusinessSql('booking')} = ${legacyConfigBusinessSql('conditions', 'rule')}
        AND COALESCE(event.payload->>'business_context', ${legacyRuleBusinessSql('booking')}) = ${legacyRuleBusinessSql('booking')}
        AND COALESCE(event.payload->>'businessContext', ${legacyRuleBusinessSql('booking')}) = ${legacyRuleBusinessSql('booking')}
        AND ${legacyRuleBusinessSql('booking')} = ANY($1::text[]))
)`;
const FINANCIAL_EVENT_TOKENS = new Set([
    'amount', 'billing', 'budget', 'cashflow', 'commission', 'cost', 'debt',
    'discount', 'expense', 'fee', 'finance', 'financial', 'gross', 'income',
    'invoice', 'ltv', 'margin', 'markup', 'money', 'net', 'payment', 'payroll',
    'price', 'profit', 'refund', 'revenue', 'spent', 'subtotal', 'tax', 'turnover'
]);
const FINANCIAL_POINTER_KEYS = new Set(['column', 'field', 'key', 'metric', 'path', 'property']);
const FULL_PAYLOAD_SINK_ACTIONS = new Set(['create_print_job']);
const NON_REFERENCE_DOTTED_SUFFIXES = new Set(['app', 'com', 'dev', 'io', 'local', 'net', 'org', 'ua']);
const RESTRICTED_EVENT_DETAIL_KEYS = new Set([
    'payload', 'conditions', 'actions', 'name', 'description', 'error', 'last_error',
    'lastError', 'output', 'idempotency_key', 'idempotencyKey', 'terminal_reason', 'terminalReason'
]);

function hasFinancialEventType(eventType) {
    const source = String(eventType || '');
    if (isFinancialFieldKey(source) || source.trim().toLowerCase() === 'deposit') return true;
    return source
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .some(token => FINANCIAL_EVENT_TOKENS.has(token));
}

function isPlainObject(value) {
    if (!value || Object.prototype.toString.call(value) !== '[object Object]') return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function normalizeJsonContainersForInspection(value) {
    if (typeof value === 'string') {
        const trimmed = value.trim();
        const looksLikeContainer = (trimmed.startsWith('{') && trimmed.endsWith('}'))
            || (trimmed.startsWith('[') && trimmed.endsWith(']'));
        if (!looksLikeContainer) return value;
        try {
            const parsed = JSON.parse(trimmed);
            return parsed && typeof parsed === 'object'
                ? normalizeJsonContainersForInspection(parsed)
                : value;
        } catch {
            return value;
        }
    }
    if (Array.isArray(value)) return value.map(normalizeJsonContainersForInspection);
    if (!value || typeof value !== 'object') return value;
    if (value instanceof Date || Buffer.isBuffer(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, nestedValue]) => [
        key,
        normalizeJsonContainersForInspection(nestedValue)
    ]));
}

function containsFinancialPointer(value) {
    if (Array.isArray(value)) return value.some(containsFinancialPointer);
    if (!value || typeof value !== 'object') return false;
    return Object.entries(value).some(([key, nestedValue]) => {
        if (FINANCIAL_POINTER_KEYS.has(String(key).toLowerCase())
            && typeof nestedValue === 'string'
            && hasFinancialEventType(nestedValue)) {
            return true;
        }
        return containsFinancialPointer(nestedValue);
    });
}

function containsFinancialTemplateReference(value) {
    if (typeof value === 'string') {
        const bracedReferences = [...value.matchAll(/\{\{?\s*([^{}]+?)\s*\}\}?/g)];
        if (bracedReferences.some(match => hasFinancialEventType(match[1]))) return true;

        const textWithoutNetworkAddresses = value
            .replace(/\b(?:https?|ftp):\/\/[^\s<>"']+/giu, ' ')
            .replace(/\b[^\s@]+@[^\s@]+\.[^\s@]+\b/giu, ' ');
        const assignedReferences = [...textWithoutNetworkAddresses.matchAll(/\b([a-z][a-z0-9_-]*)\s*(?==|:)/giu)];
        if (assignedReferences.some(match => hasFinancialEventType(match[1]))) return true;

        const dottedReferences = [
            ...textWithoutNetworkAddresses.matchAll(/\b[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+\b/giu)
        ];
        return dottedReferences.some(match => {
            const reference = match[0];
            const suffix = reference.split('.').at(-1).toLowerCase();
            return !NON_REFERENCE_DOTTED_SUFFIXES.has(suffix) && hasFinancialEventType(reference);
        });
    }
    if (Array.isArray(value)) return value.some(containsFinancialTemplateReference);
    if (!value || typeof value !== 'object') return false;
    return Object.values(value).some(containsFinancialTemplateReference);
}

function containsFullPayloadSink(actions) {
    if (!Array.isArray(actions)) return false;
    return actions.some(action => isPlainObject(action)
        && FULL_PAYLOAD_SINK_ACTIONS.has(String(action.type || '').trim().toLowerCase()));
}

function isFinancialEventPayload(eventType, payload) {
    const inspectablePayload = normalizeJsonContainersForInspection(payload);
    return hasFinancialEventType(eventType)
        || containsFinancialPointer(inspectablePayload)
        || containsFinancialTemplateReference(inspectablePayload)
        || !isDeepStrictEqual(inspectablePayload, redactRevenueFields(inspectablePayload));
}

function isFinancialRuleDefinition(eventType, conditions, actions, metadata = {}) {
    const normalizedConditions = normalizeJsonContainersForInspection(conditions);
    const normalizedActions = normalizeJsonContainersForInspection(actions);
    return isFinancialEventPayload(eventType, {
        name: metadata.name,
        description: metadata.description,
        conditions: normalizedConditions,
        actions: normalizedActions
    }) || containsFullPayloadSink(normalizedActions);
}

function rejectFinancialEventWithoutRevenueAccess(req, res, eventType, payload) {
    if (canUseAction(req.user, 'view_revenue') || !isFinancialEventPayload(eventType, payload)) {
        return false;
    }
    res.status(403).json({ error: 'Insufficient permissions' });
    return true;
}

function rejectFinancialRuleWithoutRevenueAccess(req, res, eventType, conditions, actions, metadata = {}) {
    if (canUseAction(req.user, 'view_revenue')
        || !isFinancialRuleDefinition(eventType, conditions, actions, metadata)) {
        return false;
    }
    res.status(403).json({ error: 'Insufficient permissions' });
    return true;
}

function projectFinancialEventBodies(value) {
    if (Array.isArray(value)) return value.map(projectFinancialEventBodies);
    if (!value || typeof value !== 'object') return value;
    if (value instanceof Date || Buffer.isBuffer(value)) return value;

    const eventType = value.event_type || value.eventType || value.trigger_event || value.triggerEvent;
    const isRuleDefinition = (
        Object.prototype.hasOwnProperty.call(value, 'trigger_event')
        || Object.prototype.hasOwnProperty.call(value, 'triggerEvent')
    ) && (
        Object.prototype.hasOwnProperty.call(value, 'conditions')
        || Object.prototype.hasOwnProperty.call(value, 'actions')
    );
    const hideEventBody = isRuleDefinition
        ? isFinancialRuleDefinition(eventType, value.conditions, value.actions, {
            name: value.name,
            description: value.description
        })
        : isFinancialEventPayload(eventType, {
            payload: value.payload,
            output: value.output,
            error: value.error,
            last_error: value.last_error,
            lastError: value.lastError,
            idempotency_key: value.idempotency_key,
            idempotencyKey: value.idempotencyKey,
            terminal_reason: value.terminal_reason,
            terminalReason: value.terminalReason
        });
    const projected = {};
    for (const [key, nestedValue] of Object.entries(value)) {
        if (hideEventBody && RESTRICTED_EVENT_DETAIL_KEYS.has(key)) continue;
        projected[key] = projectFinancialEventBodies(nestedValue);
    }
    if (hideEventBody) projected.detailsRestricted = true;
    return projected;
}

async function requireStoredRuleRevenueAccess(req, res, next) {
    req.legacyRuleScope = selectLegacyRuleScope(req, res);
    if (!req.legacyRuleScope) return;
    if (canUseAction(req.user, 'view_revenue')) return next();
    try {
        const existing = await pool.query(
            `SELECT name, description, trigger_event, conditions, actions FROM rule_definitions WHERE id = $1
             AND ${visibleRuleSql('$2')}`,
            [req.params.id, req.legacyRuleScope.selectedContexts]
        );
        if (existing.rows.length === 0) {
            return res.status(404).json({ error: 'Правило не знайдено' });
        }
        const currentRule = existing.rows[0];
        if (rejectFinancialRuleWithoutRevenueAccess(
            req, res, currentRule.trigger_event, currentRule.conditions, currentRule.actions, {
                name: currentRule.name,
                description: currentRule.description
            }
        )) return;
        return next();
    } catch (err) {
        log.error('Stored rule access check error', err);
        return res.status(500).json({ error: 'Internal server error' });
    }
}

function requireRuleBodyRevenueAccess(req, res, next) {
    const { name, description, trigger_event, conditions, actions } = req.body || {};
    if (rejectFinancialRuleWithoutRevenueAccess(
        req, res, trigger_event, conditions, actions, { name, description }
    )) return;
    return next();
}

function requirePlainEventPayload(req, res, next) {
    const body = isPlainObject(req.body) ? req.body : {};
    const hasPayload = Object.prototype.hasOwnProperty.call(body, 'payload');
    const payload = hasPayload ? body.payload : {};
    if (!isPlainObject(payload)) {
        return res.status(400).json({ error: 'payload має бути JSON-об’єктом' });
    }
    req.body = { ...body, payload };
    return next();
}

function requireRuleContainers(req, res, next) {
    const body = isPlainObject(req.body) ? req.body : {};
    const hasConditions = Object.prototype.hasOwnProperty.call(body, 'conditions');
    const hasActions = Object.prototype.hasOwnProperty.call(body, 'actions');
    const conditions = hasConditions ? body.conditions : {};
    const actions = hasActions ? body.actions : [];
    if (!isPlainObject(conditions)) {
        return res.status(400).json({ error: 'conditions має бути JSON-об’єктом' });
    }
    if (!Array.isArray(actions)) {
        return res.status(400).json({ error: 'actions має бути JSON-масивом' });
    }
    req.body = { ...body, conditions, actions };
    return next();
}

// All event-queue routes require authentication
router.use(authenticateToken);
router.use((req, res, next) => installRevenueResponseShaper(
    req,
    res,
    next,
    canUseAction(req.user, 'view_revenue')
));

function shapeReadOnlyEventRevenueText(req, res, next) {
    if (canUseAction(req.user, 'view_revenue')) return next();
    const sendJson = res.json.bind(res);
    res.json = payload => sendJson(redactRevenueFields(projectFinancialEventBodies(payload)));
    return next();
}

function shapeEventRuleRevenue(req, res, next) {
    if (canUseAction(req.user, 'view_revenue')) return next();
    const sendJson = res.json.bind(res);
    res.json = payload => sendJson(projectFinancialEventBodies(payload));
    return next();
}

// Rules of events other than bookings run for the whole CRM, so only people of Park start them.
// An event without such a rule is only stored in its own business.
async function startsCommonRules(req, eventType) {
    if (isBookingRuleEvent(eventType) || canAccessBusinessContext(req.user, DEFAULT_BUSINESS_CONTEXT)) return false;
    const { rowCount } = await pool.query('SELECT 1 FROM rule_definitions WHERE trigger_event = $1 AND is_active LIMIT 1', [eventType]);
    return rowCount > 0;
}

function refuseCommonRules(res) {
    return res.status(403).json({ error: 'Такі правила налаштовує ПАРК.', code: 'park_records_only' });
}

// The chat, the common Telegram group and the print queue belong to Park: a rule may write
// there only when the person who saves it also works in Park.
async function writesToPark(req, actions) {
    if (canAccessBusinessContext(req.user, DEFAULT_BUSINESS_CONTEXT)) return false;
    const list = Array.isArray(actions) ? actions : [];
    if (list.some(action => ['chat_message', 'escalate', 'create_print_job'].includes(action?.type)
        || (action?.type === 'send_telegram' && !action.chat_id && action.use_customer_chat !== true))) return true;
    const chats = list.filter(action => action?.type === 'send_telegram' && action.chat_id).map(action => String(action.chat_id));
    return chats.length > 0 && chats.includes(String(await getConfiguredChatId()));
}

function refuseParkDestination(res) {
    return res.status(403).json({ code: 'park_records_only',
        error: 'Чат, спільна група Telegram і друк належать ПАРКУ. Оберіть для правила іншу дію або чат своєї компанії.' });
}

// ============================================
// Event Queue
// ============================================

// The queue holds times, programs and people of every event, and a new event starts the rules.
// No screen uses these routes and the server publishes through services/eventBus: like the rules and
// their log, they are a tool of whoever manages the system settings.
const queueAccess = [requireSettingsManagement, checkLegacyRuleScope];

// POST /api/events/publish — publish event to queue (uses eventBus)
router.post('/publish', queueAccess, requirePlainEventPayload, async (req, res) => {
    try {
        const { event_type, payload, idempotency_key } = req.body;
        if (!event_type) {
            return res.status(400).json({ error: 'event_type обов\'язковий' });
        }
        if (SERVER_ONLY_EVENTS.includes(event_type)) {
            return res.status(403).json({ error: 'Цю подію створює лише сервер.' });
        }
        if (rejectFinancialEventWithoutRevenueAccess(
            req, res, event_type, { payload, idempotency_key }
        )) return;
        if (await startsCommonRules(req, event_type)) return refuseCommonRules(res);
        // The business comes from the access of the person, never from the request.
        const context = req.legacyRuleScope.activeContext;
        if ([payload.business_context, payload.businessContext].some(stated => stated != null && stated !== context)) {
            return res.status(403).json({ error: 'Подію можна створити лише у вибраній компанії.' });
        }
        if (!await eventLinksBelongTo(pool, payload, context)) {
            return res.status(404).json({ error: 'Пов’язаний запис не знайдено' });
        }
        if (isBookingRuleEvent(event_type) && (payload.booking_id != null || payload.bookingId != null || payload.permanent === true)) {
            if (await storedBookingRuleContext(pool, payload) !== context) {
                return res.status(404).json({ error: 'Бронювання не знайдено' });
            }
        }
        const eventPayload = { ...payload, business_context: context, businessContext: context };

        const event = await publishEvent(event_type, eventPayload, idempotency_key);
        if (!event) {
            return res.json({ success: true, duplicate: true, message: 'Подія з таким ключем вже існує' });
        }

        res.json({ success: true, event });
    } catch (err) {
        log.error('Publish event error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/events — list events
router.get('/', queueAccess, shapeReadOnlyEventRevenueText, async (req, res) => {
    try {
        const { status, event_type, limit: lim } = req.query;
        let query = 'SELECT * FROM event_queue';
        const params = [req.legacyRuleScope.selectedContexts];
        const conditions = [visibleEventSql(req, 'event_queue')];
        if (status) { params.push(status); conditions.push(`status = $${params.length}`); }
        if (event_type) { params.push(event_type); conditions.push(`event_type = $${params.length}`); }
        query += ' WHERE ' + conditions.join(' AND ');
        query += ` ORDER BY created_at DESC LIMIT ${Math.max(1, parseInt(lim) || 50)}`;
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (err) {
        log.error('List events error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/events/overview — queue dashboard
router.get('/overview', queueAccess, shapeReadOnlyEventRevenueText, async (req, res) => {
    try {
        const contexts = req.legacyRuleScope.selectedContexts;
        const [queue, deadLetter, rules, executions] = await Promise.all([
            pool.query(`SELECT
                COUNT(*) FILTER (WHERE status = 'pending') as pending,
                COUNT(*) FILTER (WHERE status = 'processed') as processed,
                COUNT(*) FILTER (WHERE status = 'failed') as failed,
                COUNT(*) FILTER (WHERE status = 'terminal_failed') as terminal_failed,
                COUNT(*) FILTER (WHERE status = 'failed' AND attempts < max_attempts AND (next_retry_at IS NULL OR next_retry_at <= NOW())) as retry_due,
                COUNT(*) FILTER (WHERE status = 'failed' AND attempts >= max_attempts) as retry_exhausted,
                COUNT(*) FILTER (WHERE status = 'processed' AND convergence_status = 'accepted') as accepted,
                COUNT(*) FILTER (WHERE status = 'processed' AND convergence_status = 'delivered') as delivered,
                COUNT(*) FILTER (WHERE status = 'processed' AND convergence_status = 'no_action') as no_action,
                COUNT(*) as total
             FROM event_queue WHERE ${visibleEventSql(req, 'event_queue')}`, [contexts]),
            pool.query(`SELECT COUNT(*) as count FROM event_dead_letter WHERE ${visibleEventSql(req, 'event_dead_letter')}`, [contexts]),
            pool.query(`SELECT
                COUNT(*) FILTER (WHERE is_active) as active,
                COUNT(*) as total
             FROM rule_definitions WHERE ${visibleRuleSql()}`, [req.legacyRuleScope.selectedContexts]),
            pool.query(`SELECT
                COUNT(*) FILTER (WHERE rel.result = 'success') as success,
                COUNT(*) FILTER (WHERE rel.result = 'error') as errors,
                COUNT(*) as total
             FROM rule_execution_log rel ${executionScopeJoin}
             WHERE rel.executed_at > NOW() - INTERVAL '24 hours' AND ${visibleExecutionSql(req)}`, [req.legacyRuleScope.selectedContexts])
        ]);

        res.json({
            queue: queue.rows[0],
            dead_letter: deadLetter.rows[0],
            rules: rules.rows[0],
            executions_24h: executions.rows[0]
        });
    } catch (err) {
        log.error('Overview error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/events/:id/retry — retry failed event
router.post('/:id/retry', queueAccess, async (req, res) => {
    try {
        if (!/^\d{1,9}$/.test(req.params.id)) return res.status(404).json({ error: 'Подію не знайдено' });
        const queued = await pool.query(
            `SELECT event_type, payload, last_error, idempotency_key
             FROM event_queue WHERE id = $1 AND status = 'failed' AND ${visibleEventSql(req, 'event_queue', '$2')}`,
            [req.params.id, req.legacyRuleScope.selectedContexts]
        );
        if (queued.rows.length === 0) {
            return res.status(404).json({ error: 'Подію не знайдено або вона не в статусі failed' });
        }
        const queuedEvent = queued.rows[0];
        if (rejectFinancialEventWithoutRevenueAccess(req, res, queuedEvent.event_type, queuedEvent)) return;
        if (await startsCommonRules(req, queuedEvent.event_type)) return refuseCommonRules(res);
        const event = await retryFailedEvent(req.params.id);
        if (!event) {
            return res.status(404).json({ error: 'Подію не знайдено або вона не в статусі failed' });
        }
        res.json({ success: event.status === 'processed', event });
    } catch (err) {
        log.error('Retry event error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/events/dead-letter — dead letter queue
router.get('/dead-letter', queueAccess, shapeReadOnlyEventRevenueText, async (req, res) => {
    try {
        const result = await pool.query(`SELECT * FROM event_dead_letter
            WHERE ${visibleEventSql(req, 'event_dead_letter')}
            ORDER BY moved_at DESC LIMIT 50`, [req.legacyRuleScope.selectedContexts]);
        res.json(result.rows);
    } catch (err) {
        log.error('Dead letter error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ============================================
// Rule Engine
// ============================================

// GET /api/events/rules — list rules
router.get('/rules', requireSettingsManagement, checkLegacyRuleScope, shapeEventRuleRevenue, async (req, res) => {
    try {
        const result = await pool.query(`SELECT rule_definitions.*,
            CASE WHEN trigger_event LIKE 'booking.%' THEN ${legacyConfigBusinessSql('conditions')} ELSE business_context END AS business_context
            FROM rule_definitions WHERE ${visibleRuleSql()}
            ORDER BY priority DESC, created_at LIMIT 500`, [req.legacyRuleScope.selectedContexts]);
        res.json(result.rows);
    } catch (err) {
        log.error('List rules error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// POST /api/events/rules — create rule
router.post('/rules', requireSettingsManagement, requireRuleContainers, requireRuleBodyRevenueAccess, checkLegacyRuleScope, async (req, res) => {
    try {
        const { code, name, description, trigger_event, conditions, actions, priority } = req.body;
        if (!code || !name || typeof trigger_event !== 'string' || !trigger_event.trim()) {
            return res.status(400).json({ error: 'code, name, trigger_event обов\'язкові' });
        }

        const context = isBookingRuleEvent(trigger_event) ? req.legacyRuleScope.activeContext : null;
        // Rules of other events run for the whole CRM, so only Park keeps them.
        if (!context && !includesParkRecords(req)) return refuseCommonRules(res);
        if (await writesToPark(req, actions)) return refuseParkDestination(res);
        const result = await withLegacyBookingRuleWrite(pool, {
            source: 'booking_events', context, filters: conditions, actions: context ? actions : [], isActive: true
        }, client => client.query(
            `INSERT INTO rule_definitions (code, name, description, trigger_event, conditions, actions, priority, created_by, business_context)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
            [code, name, description || null, trigger_event,
             JSON.stringify(conditions || {}), JSON.stringify(actions || []),
             priority || 0, req.user?.username || 'system', context]
        ));

        log.info(`Rule created: ${code}`);
        res.json({ success: true, rule: result.rows[0] });
    } catch (err) {
        if (err.status === 409) return res.status(409).json({ code: err.code, error: 'Увімкнене правило вже створює цю задачу.' });
        if (err.constraint === 'rule_definitions_code_key') {
            return res.status(400).json({ error: 'Правило з таким кодом вже існує' });
        }
        log.error('Create rule error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// PUT /api/events/rules/:id — update rule
router.put('/rules/:id', requireSettingsManagement, requireRuleContainers, requireRuleBodyRevenueAccess, requireStoredRuleRevenueAccess, async (req, res) => {
    try {
        const { name, description, trigger_event, conditions, actions, priority, is_active } = req.body;
        const scopes = req.legacyRuleScope.selectedContexts;
        const existing = await pool.query(`SELECT trigger_event FROM rule_definitions WHERE id = $2 AND ${visibleRuleSql()}`,
            [scopes, req.params.id]);
        if (!existing.rows.length) return res.status(404).json({ error: 'Правило не знайдено' });
        const bookingRule = isBookingRuleEvent(trigger_event);
        if (bookingRule !== isBookingRuleEvent(existing.rows[0].trigger_event)) {
            return res.status(400).json({ error: 'Створіть окреме правило для іншої групи подій.' });
        }
        if (await writesToPark(req, actions)) return refuseParkDestination(res);
        const context = bookingRule ? req.legacyRuleScope.activeContext : null;
        const result = await withLegacyBookingRuleWrite(pool, {
            source: 'booking_events', context, filters: conditions, actions: bookingRule ? actions : [],
            isActive: is_active !== false
        }, client => client.query(
            `UPDATE rule_definitions SET name=$3, description=$4, trigger_event=$5,
             conditions=$6, actions=$7, priority=$8, is_active=$9, updated_at=NOW(),
             business_context=CASE WHEN $10 THEN $11 ELSE business_context END
             WHERE id=$2 AND ${visibleRuleSql()} AND (trigger_event LIKE 'booking.%') = $10 RETURNING *`,
            [scopes, req.params.id, name, description, trigger_event, JSON.stringify(conditions || {}),
             JSON.stringify(actions || []), priority || 0, is_active !== false, bookingRule, context]
        ));
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Правило не знайдено' });
        }
        res.json({ success: true, rule: result.rows[0] });
    } catch (err) {
        if (err.status === 409) return res.status(409).json({ code: err.code, error: 'Увімкнене правило вже створює цю задачу.' });
        log.error('Update rule error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// DELETE /api/events/rules/:id — delete rule
router.delete('/rules/:id', requireSettingsManagement, requireStoredRuleRevenueAccess, async (req, res) => {
    try {
        await pool.query(`DELETE FROM rule_definitions WHERE id = $2 AND ${visibleRuleSql()}`,
            [req.legacyRuleScope.selectedContexts, req.params.id]);
        res.json({ success: true });
    } catch (err) {
        log.error('Delete rule error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// GET /api/events/rules/log — execution log
router.get('/rules/log', requireSettingsManagement, checkLegacyRuleScope, shapeReadOnlyEventRevenueText, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT rel.*
             FROM rule_execution_log rel ${executionScopeJoin}
             WHERE ${visibleExecutionSql(req)}
             ORDER BY rel.executed_at DESC LIMIT 100`, [req.legacyRuleScope.selectedContexts]
        );
        res.json(result.rows);
    } catch (err) {
        log.error('Rule log error', err);
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;
